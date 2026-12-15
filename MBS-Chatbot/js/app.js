// UI: chat, sidebar, evidence pane. Talks to the data layer only through MbsAPI.ask().
(() => {
  const cfg = window.MBS_CONFIG;
  const D = window.MBS_DATA;
  const api = window.MbsAPI;
  const MAX = cfg.maxQuestionLength;

  const $ = id => document.getElementById(id);
  const chat = $('chat'), input = $('q'), send = $('send'), count = $('count');
  // Kiosk mode for the exhibition booth: open /kiosk (or add ?kiosk to the URL).
  const KIOSK = /^\/kiosk\/?$/.test(location.pathname) || new URLSearchParams(location.search).has('kiosk');

  let messages = [];
  let busy = false;
  let controller = null; // aborts the answer being written (stop button)
  let editingId = null;  // question being edited in place (its bubble becomes a text box)
  let lastBotId = null;  // only the newest answer gets the retry button
  let uid = 0;
  let chatId = null; // id of the saved chat on screen; null until its first question is answered

  // ---------- Chat history (this browser only, never sent anywhere) ----------
  // Off in kiosk mode: the booth screen is shared, so one visitor must not see another's questions.
  const HISTORY_KEY = 'mbs-chat-history-v1';
  const HISTORY_MAX = 30;
  const KEEP_ROLES = ['welcome', 'user', 'bot'];

  function loadChats() {
    try {
      const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch { return []; }
  }
  function storeChats(list) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))); } catch { /* storage full or blocked */ }
  }

  // Saves the chat on screen as the newest entry. Called after each answer and feedback change.
  function saveChat() {
    if (KIOSK) return;
    const kept = messages.filter(m => KEEP_ROLES.includes(m.role));
    const firstQ = kept.find(m => m.role === 'user');
    if (!firstQ) return;
    if (!chatId) chatId = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const list = loadChats().filter(c => c.id !== chatId);
    list.unshift({ id: chatId, title: firstQ.text.slice(0, 80), updated: Date.now(), session: api.getSession(), messages: kept });
    storeChats(list);
    renderHistory();
  }

  function openChat(id) {
    if (busy || id === chatId) return;
    const c = loadChats().find(x => x.id === id);
    if (!c) { renderHistory(); return; }
    chatId = c.id;
    editingId = null;
    messages = c.messages;
    uid = Math.max(uid, ...messages.map(m => m.id || 0));
    if (c.session) api.setSession(c.session); else api.newSession();
    renderHistory();
    render();
    closeDrawer(false);
    input.focus();
  }

  // Deleting the open chat while its answer is still coming in stops the answer; when it ends, a new chat
  // starts instead of the answer saving the deleted chat back.
  let deleteOpenChat = false;
  function deleteChat(id) {
    storeChats(loadChats().filter(c => c.id !== id));
    if (id === chatId && busy) { deleteOpenChat = true; if (controller) controller.abort(); renderHistory(); }
    else if (id === chatId) seed(); else renderHistory();
    toast('ลบแชทแล้ว');
  }

  const whenText = ts => {
    const d = new Date(ts), now = new Date();
    const time = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return `วันนี้ ${time}`;
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return `เมื่อวาน ${time}`;
    return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) + ` ${time}`;
  };

  function renderHistory() {
    const box = $('historySection');
    if (KIOSK) { box.hidden = true; return; }
    const list = loadChats();
    $('historyEmpty').hidden = list.length > 0;
    $('history').innerHTML = list.map(c => `
      <li class="hist-item${c.id === chatId ? ' current' : ''}">
        <button class="hist-open" type="button" data-chat="${esc(c.id)}"${c.id === chatId ? ' aria-current="true"' : ''}>
          <span class="hist-title">${esc(c.title)}</span>
          <span class="hist-time">${whenText(c.updated)}</span>
        </button>
        <button class="hist-del" type="button" data-del-chat="${esc(c.id)}" data-tip="ลบแชทนี้" aria-label="ลบแชท ${esc(c.title)}">${icon('trash')}</button>
      </li>`).join('');
  }

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The model marks sources as [E1]; sources are not shown, so the markers are dropped.
  const stripCites = html => html.replace(/\s*\[E\d+\]/g, '');
  // Answers use a small subset of Markdown: **bold**, "1." and "- " lists, "### heading" lines and bare URLs.
  // The text is escaped first, so only these few tags can ever appear.
  const inlineHTML = s => s
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    // A URL ends at a space or a quote (already escaped here to &quot; &#39; &lt; &gt;, or Thai “ ”);
    // punctuation right after it (".", ",", ")") stays outside the link.
    .replace(/https?:\/\/[^\s<“”]+/g, found => {
      const url = found.split(/&quot;|&#39;|&lt;|&gt;/)[0].replace(/[.,)\]]+$/, '');
      if (!/^https?:\/\/[^/]/.test(url)) return found;
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${found.slice(url.length)}`;
    });
  function textToHTML(text) {
    let html = '';
    let para = [];
    let list = null;
    const flushPara = () => { if (para.length) { html += `<p>${para.join('<br>')}</p>`; para = []; } };
    const flushList = () => {
      if (!list) return;
      const start = list.tag === 'ol' && list.start > 1 ? ` start="${list.start}"` : '';
      html += `<${list.tag}${start}>${list.items.map(i => `<li>${i}</li>`).join('')}</${list.tag}>`;
      list = null;
    };
    for (const raw of esc(text).split('\n')) {
      const line = raw.trim();
      let m;
      if (!line) { flushPara(); flushList(); continue; }
      if ((m = line.match(/^#{1,4}\s+(.+)$/))) {
        flushPara(); flushList();
        html += `<p class="ans-h">${m[1].replace(/\*\*/g, '')}</p>`;
      } else if ((m = line.match(/^(\d+)[.)]\s+(.+)$/))) {
        flushPara();
        if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', start: +m[1], items: [] }; }
        list.items.push(m[2]);
      } else if ((m = line.match(/^[-•*]\s+(.+)$/))) {
        flushPara();
        if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
        list.items.push(m[1]);
      } else {
        flushList();
        para.push(line);
      }
    }
    flushPara(); flushList();
    return inlineHTML(stripCites(html));   // markers go first, so a URL next to [E1] still links correctly
  }

  // The answer may end with "ถามต่อ: q1 | q2 | q3" (suggested next questions). It is split off and shown
  // as buttons. While streaming, a half-written "ถาม..." line at the end is hidden too.
  const FOLLOW = /\n*\s*ถามต่อ\s*[:：]([\s\S]*)$/;
  function splitFollow(text) {
    const t = String(text || '');
    const m = t.match(FOLLOW);
    if (!m) return { body: t.replace(/\n\s*ถ(?:า(?:ม(?:ต(?:่(?:อ)?)?)?)?)?\s*$/, ''), follows: [] };
    const follows = m[1].split(/[|\n]/).map(s => s.replace(/^[\s\-•\d.]+/, '').replace(/\[E\d+\]/g, '').trim())
      .filter(s => s && s.length <= 80).slice(0, 3);
    return { body: t.slice(0, m.index).trimEnd(), follows };
  }
  const answerText = a => splitFollow(a.text).body;
  const bodyHTML = a => a.html ? a.html : textToHTML(answerText(a));
  const plainText = a => answerText(a).replace(/\s*\[E\d+\]/g, '').replace(/\*\*/g, '').replace(/^#{1,4}\s+/gm, '').trim();
  const followHTML = a => {
    const { follows } = a.html ? { follows: [] } : splitFollow(a.text);
    if (!follows.length) return '';
    return `<div class="follow-row" aria-label="คำถามที่ถามต่อได้"><span class="follow-label">ถามต่อ</span>${
      follows.map(q => `<button class="sample follow" type="button" data-fq="${esc(q)}">${esc(q)}</button>`).join('')}</div>`;
  };

  // Plain Thai names for where an answer came from (shown to users instead of technical names).
  const SOURCE_LABEL = {
    document: 'คู่มือการเรียน', calendar: 'ปฏิทินการศึกษา', program: 'หลักสูตร', admission: 'การรับสมัคร', course: 'รายวิชา', tcas: 'กำหนดการรับสมัคร',
    internship: 'ฝึกงาน', advisor: 'ข้อมูลอาจารย์', contact: 'ช่องทางติดต่อ',
  };
  const chipsHTML = a => `<span class="route ${a.route}">${D.ROUTE_LABEL[a.route] || a.route}</span>` +
    (a.backends || []).filter(b => SOURCE_LABEL[b]).map(b => `<span class="backend">${SOURCE_LABEL[b]}</span>`).join('');

  // Screen readers hear finished answers only (the chat itself is redrawn while text streams in).
  const announce = text => { const el = $('srStatus'); el.textContent = ''; setTimeout(() => { el.textContent = text; }, 50); };

  $('appName').textContent = cfg.appName;
  $('tagline').textContent = cfg.tagline;
  document.title = cfg.appName;
  count.textContent = `0/${MAX}`;

  // ---------- Messages ----------
  const AVATAR = '<div class="avatar" aria-hidden="true"><img src="/assets/mbs-logo.png" alt=""></div>';

  // Lucide icons (lucide.dev, ISC license), inlined so the page needs no extra request.
  const ICON_PATHS = {
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    up: '<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>',
    book: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
    calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/>',
    cap: '<path d="M21.42 10.92a1 1 0 0 0-.02-1.84L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
    clipboard: '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    briefcase: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
    retry: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    edit: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    down: '<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>',
  };
  const icon = (name, size = 16) => `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;

  // Topic cards on the welcome screen. Tapping one asks its example question.
  const TOPICS = [
    { icon: 'book', title: 'หลักสูตรและรายวิชา', q: 'คณะมีสาขาอะไรบ้าง' },
    { icon: 'calendar', title: 'ปฏิทินการศึกษา', q: 'ภาคเรียนที่ 2 เปิดเรียนวันไหน' },
    { icon: 'cap', title: 'รับสมัคร TCAS', q: 'TCAS รอบ 1 Portfolio สอบสัมภาษณ์วันไหน' },
    { icon: 'clipboard', title: 'ลงทะเบียนและสอบ', q: 'ถ้าตารางสอบซ้อนกันต้องทำอย่างไร' },
    { icon: 'wallet', title: 'ค่าเทอมและทุน', q: 'ค่าเทอมเท่าไร กู้ กยศ. ได้ไหม' },
    { icon: 'briefcase', title: 'ฝึกงานและสหกิจ', q: 'สหกิจศึกษาต้องมีคุณสมบัติอะไรบ้าง' },
  ];
  const heroHTML = () => `
    <div class="hero">
      <img class="hero-logo" src="/assets/mbs-logo.png" width="72" height="72" alt="">
      <h2>สวัสดีครับ ถามเรื่องเรียนได้เลย</h2>
      <p class="hero-sub">${KIOSK ? 'แตะหัวข้อด้านล่าง หรือพิมพ์คำถามในช่องด้านล่างสุด' : 'เลือกหัวข้อเพื่อเริ่ม หรือพิมพ์คำถามของคุณเอง'}</p>
      <div class="topics">
        ${TOPICS.map(t => `<button class="topic" type="button" data-fq="${esc(t.q)}">
          <span class="topic-icon" aria-hidden="true">${icon(t.icon, 20)}</span>
          <span class="topic-text"><span class="topic-title">${t.title}</span><span class="topic-q">${esc(t.q)}</span></span>
        </button>`).join('')}
      </div>
      <p class="hero-note">ถ้าเรื่องที่ถามไม่มีในระบบ แชตบอตจะบอกตรง ๆ ว่าไม่พบ แทนการเดาคำตอบ</p>
    </div>`;

  function botHTML(m) {
    const a = m.data;
    // In kiosk mode (touch screen, no hover) each icon also shows a short text label.
    const label = t => `<span class="btn-label">${t}</span>`;
    return `
      <div class="answer">
        <div class="meta-row">${chipsHTML(a)}${m.sample ? '<span class="sample-tag">ตัวอย่างข้อความ</span>' : ''}${m.stopped ? '<span class="stopped-tag">หยุดก่อนตอบจบ</span>' : ''}${m.incomplete ? '<span class="stopped-tag">ตอบไม่จบ</span>' : ''}</div>
        ${bodyHTML(a)}
        ${m.incomplete ? '' : followHTML(a)}
        ${m.incomplete ? `<div class="incomplete-note"><p>${esc(m.incomplete)}</p>${
          m.id === lastBotId ? `<button class="retry-btn" type="button" data-retry="${m.id}">${icon('retry')}ส่งอีกครั้ง</button>` : ''}</div>` : ''}
      </div>
      <div class="foot-row">
        <div class="actions">
          <button class="icon-btn" type="button" data-copy="${m.id}" data-tip="คัดลอก" aria-label="คัดลอกคำตอบ">${icon('copy')}${label('คัดลอก')}</button>
          ${m.incomplete ? '' /* an unfinished answer has no log row to rate */ : `
          <button class="icon-btn fb" type="button" data-fb="up" data-id="${m.id}" data-tip="ตอบตรงคำถาม" aria-label="ตอบตรงคำถาม" aria-pressed="${m.fb === 'up'}">${icon('up')}${label('ตรง')}</button>
          <button class="icon-btn fb" type="button" data-fb="down" data-id="${m.id}" data-tip="ตอบไม่ตรงคำถาม" aria-label="ตอบไม่ตรงคำถาม" aria-pressed="${m.fb === 'down'}">${icon('down')}${label('ไม่ตรง')}</button>`}
          ${m.id === lastBotId && !m.incomplete ? `<button class="icon-btn" type="button" data-retry="${m.id}" data-tip="ตอบใหม่" aria-label="ตอบคำถามนี้ใหม่">${icon('retry')}${label('ตอบใหม่')}</button>` : ''}
        </div>
        <span class="time">ตอบใน ${m.secs.toFixed(1)} วินาที</span>
      </div>
`;
  }

  function messageHTML(m) {
    switch (m.role) {
      case 'user':
        if (m.id === editingId) {
          return `<div class="msg user editing"><div class="edit-box">
            <textarea class="edit-input" data-edit-input="${m.id}" rows="2" maxlength="${MAX}" aria-label="แก้คำถาม">${esc(m.text)}</textarea>
            <div class="edit-actions">
              <button class="edit-cancel" type="button" data-edit-cancel="${m.id}">ยกเลิก</button>
              <button class="edit-send" type="button" data-edit-send="${m.id}">ส่ง</button>
            </div>
          </div></div>`;
        }
        return `<div class="msg user"><div class="user-col">
          <div class="bubble">${esc(m.text)}</div>
          <div class="actions user-actions">
            <button class="icon-btn" type="button" data-edit="${m.id}" data-tip="แก้คำถาม" aria-label="แก้คำถามแล้วถามใหม่">${icon('edit')}<span class="btn-label">แก้</span></button>
            <button class="icon-btn" type="button" data-copy="${m.id}" data-tip="คัดลอก" aria-label="คัดลอกคำถาม">${icon('copy')}<span class="btn-label">คัดลอก</span></button>
          </div>
        </div></div>`;
      case 'welcome':
        return `<div class="msg bot">${AVATAR}<div class="bubble"><div class="answer">
          <p><b>สวัสดีครับ</b> ถามเรื่องการเรียน หลักสูตร ปฏิทินการศึกษา การรับสมัคร ค่าเทอมและทุน หอพัก หรือฝึกงานได้เลย</p>
          ${KIOSK
            ? '<p><b>แตะคำถามตัวอย่างด้านซ้าย</b> หรือพิมพ์คำถามของคุณในช่องด้านล่าง</p>'
            : '<p>ถ้าเรื่องที่ถามไม่มีในระบบ จะบอกตรง ๆ ว่าไม่พบ</p>'}
        </div></div></div>`;
      case 'pending': {
        // Typing dots, the step in progress ("ค้นคู่มือการเรียน…") and a thin bar of the steps so far.
        const secs = ((performance.now() - m.start) / 1000).toFixed(1);
        const status = m.steps[m.at] ? `${m.steps[m.at]}…` : 'กำลังอ่านคำถาม…';
        const bar = m.steps.map((_, i) => `<span class="${i < m.at ? 'done' : i === m.at ? 'now' : ''}"></span>`).join('');
        return `<div class="msg bot">${AVATAR}<div class="bubble" data-mid="${m.id}"><div class="progress">
          <div class="progress-head"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><strong>${status}</strong><span data-elapsed>${secs} วินาที</span></div>
          ${bar ? `<div class="steps" aria-hidden="true">${bar}</div>` : ''}
        </div></div></div>`;
      }
      case 'error':
        return `<div class="msg bot">${AVATAR}<div class="bubble"><div class="answer error">
          <p>${esc(m.text)}</p>
          <button class="retry-btn" type="button" data-retry="${m.id}">${icon('retry')}ส่งอีกครั้ง</button>
        </div></div></div>`;
      case 'streaming':
        return `<div class="msg bot">${AVATAR}<div class="bubble" data-mid="${m.id}">${streamingHTML(m)}</div></div>`;
      default:
        return `<div class="msg bot">${AVATAR}<div class="bubble" data-mid="${m.id}">${botHTML(m)}</div></div>`;
    }
  }

  // The answer being written: only this part of the chat is repainted while text streams in.
  const streamingHTML = m => `<div class="answer">
          <div class="meta-row">${chipsHTML(m.data)}</div>${textToHTML(answerText(m.data))}<span class="caret" aria-hidden="true"></span>
        </div>`;

  // Scrolling done by the page jumps at once: the pane's smooth scrolling would lag behind a streaming answer
  // and look like the reader had scrolled away. (The jump-to-newest button still scrolls smoothly.)
  function setScroll(top) {
    chat.style.scrollBehavior = 'auto';
    chat.scrollTop = top;
    chat.style.scrollBehavior = '';
  }
  // The reader is at (or very near) the newest message, so new text may pull the view along.
  const atBottom = () => chat.scrollHeight - chat.scrollTop - chat.clientHeight < 64;

  // scroll: 'bottom' jumps to the newest message, 'keep' stays put,
  // 'follow' goes to the bottom only if the reader was already there (they may have scrolled up to read).
  function render(scroll = 'bottom') {
    // Before the first question: the welcome screen with topic cards. After it the greeting is not repeated.
    const fresh = messages.length === 1 && messages[0].role === 'welcome';
    const prevTop = chat.scrollTop;
    const follow = scroll === 'bottom' || (scroll === 'follow' && atBottom());
    const lastBot = busy ? null : [...messages].reverse().find(m => m.role === 'bot');
    lastBotId = lastBot ? lastBot.id : null;
    document.body.classList.toggle('has-hero', fresh);
    chat.innerHTML = fresh ? heroHTML() : messages.filter(m => m.role !== 'welcome').map(messageHTML).join('');
    setScroll(fresh ? 0 : follow ? chat.scrollHeight : prevTop);
    updateToBottom();
  }

  // Round button above the box that jumps back to the newest message after scrolling up.
  const toBottom = $('toBottom');
  function updateToBottom() {
    const away = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
    toBottom.hidden = document.body.classList.contains('has-hero') || away < 160;
  }
  chat.addEventListener('scroll', updateToBottom, { passive: true });
  toBottom.addEventListener('click', () => chat.scrollTo({ top: chat.scrollHeight, behavior: 'smooth' }));

  // ---------- Editing a question ----------
  function startEdit(id) {
    if (busy) return;
    editingId = id;
    render('keep');
    const box = chat.querySelector(`[data-edit-input="${id}"]`);
    if (!box) return;
    box.style.height = box.scrollHeight + 'px';
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }
  function cancelEdit() {
    editingId = null;
    render('keep');
  }
  // Sending an edited question drops it and everything after it, then asks the new text.
  function sendEdit(id) {
    const box = chat.querySelector(`[data-edit-input="${id}"]`);
    const text = box ? box.value.trim() : '';
    if (!text || busy) return;
    const i = messages.findIndex(x => x.id === id);
    editingId = null;
    if (i >= 0) messages.splice(i);
    ask(text);
  }
  chat.addEventListener('keydown', e => {
    const box = e.target.closest('[data-edit-input]');
    if (!box) return;
    if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendEdit(+box.dataset.editInput); }
  });
  chat.addEventListener('input', e => {
    const box = e.target.closest('[data-edit-input]');
    if (box) { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; }
  });

  // ---------- Asking ----------
  // Last few turns, sent so the Router understands follow-up questions.
  function recentHistory() {
    return messages
      .filter(m => m.role === 'user' || (m.role === 'bot' && m.data && m.data.text))
      .slice(-4)
      .map(m => (m.role === 'user' ? { role: 'user', content: m.text } : { role: 'assistant', content: answerText(m.data) }));
  }

  // While an answer streams in, its bubble is repainted at most once per animation frame. The rest of the chat
  // is left alone, so the reader can scroll up and select text; the view follows only from the bottom.
  let frameQueued = false;
  function paintSoon(m) {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(() => {
      frameQueued = false;
      if (m.role !== 'streaming' || !messages.includes(m)) return;   // already finished or replaced
      const bubble = chat.querySelector(`.bubble[data-mid="${m.id}"]`);
      if (!bubble) { render('follow'); return; }
      const follow = atBottom();
      bubble.innerHTML = streamingHTML(m);
      if (follow) setScroll(chat.scrollHeight);
      updateToBottom();
    });
  }

  async function ask(text, preset, fresh = false) {
    text = text.trim();
    if (busy || !text || text.length > MAX) return;
    busy = true;
    controller = new AbortController();
    updateSend();

    const history = recentHistory();
    messages.push({ id: ++uid, role: 'user', text });
    const pending = { id: ++uid, role: 'pending', steps: [], at: 0, start: performance.now() };
    messages.push(pending);
    render();

    const tick = setInterval(() => {
      const el = chat.querySelector('[data-elapsed]');
      if (el) el.textContent = ((performance.now() - pending.start) / 1000).toFixed(1) + ' วินาที';
    }, 100);

    // Live answers stream in: the progress box is replaced by the growing answer.
    let meta = null;
    let streamMsg = null;
    const onDelta = (_piece, full) => {
      if (!streamMsg) {
        streamMsg = { id: pending.id, role: 'streaming', data: { ...(meta || { route: 'abstain', backends: [] }), text: full } };
        messages.splice(messages.indexOf(pending), 1, streamMsg);
        clearInterval(tick);
      }
      streamMsg.data.text = full;
      paintSoon(streamMsg);
    };

    let next;
    try {
      const answer = await api.ask(text, {
        preset,
        history,
        fresh,
        signal: controller.signal,
        onPlan: steps => { pending.steps = steps; render('follow'); },
        onStep: i => { pending.at = i; render('follow'); },
        onMeta: m => { meta = m; },
        onDelta,
      });
      next = {
        id: pending.id, role: 'bot', question: text, data: answer,
        secs: (performance.now() - pending.start) / 1000,
        sample: cfg.mode === 'mock',
      };
      const spoken = answer.html
        ? Object.assign(document.createElement('div'), { innerHTML: answer.html }).textContent
        : plainText(answer);
      announce(`คำตอบ: ${spoken.replace(/\s+/g, ' ').trim()}`);
    } catch (err) {
      if (controller.signal.aborted) {
        // Stopped by the user: keep whatever was written so far, or drop the question if nothing was.
        next = streamMsg && answerText(streamMsg.data).trim()
          ? { id: pending.id, role: 'bot', question: text, data: { ...streamMsg.data, evidence: streamMsg.data.evidence || [], gate: streamMsg.data.gate || { pass: false, text: '' } },
            secs: (performance.now() - pending.start) / 1000, stopped: true }
          : null;
        announce('หยุดคำตอบแล้ว');
      } else {
        const reason = err && err.message;
        const errText = reason === 'busy'
          ? 'ตอนนี้มีคนถามพร้อมกันเยอะ รอสักครู่แล้วกดส่งอีกครั้ง'
          : reason === 'timeout'
            ? 'ใช้เวลาตอบนานเกินไป กดส่งอีกครั้งได้เลย'
            : `ระบบตอบไม่ได้ในตอนนี้ กดส่งอีกครั้งได้เลย${KIOSK ? ' ถ้ายังไม่ได้ แจ้งเจ้าหน้าที่ที่บูธ' : ''}`;
        // Text already written stays on screen, marked unfinished, with the resend button under it.
        next = streamMsg && answerText(streamMsg.data).trim()
          ? { id: pending.id, role: 'bot', question: text, preset,
            data: { ...streamMsg.data, evidence: streamMsg.data.evidence || [], gate: streamMsg.data.gate || { pass: false, text: '' } },
            secs: (performance.now() - pending.start) / 1000, incomplete: errText }
          : { id: pending.id, role: 'error', question: text, preset, text: errText };
        announce(next.role === 'bot' ? `คำตอบไม่จบ ${errText}` : errText);
      }
    } finally {
      clearInterval(tick);
    }
    const current = streamMsg || pending;
    if (next) {
      messages.splice(messages.indexOf(current), 1, next);
    } else {
      // Nothing was written: remove the question too and put it back in the box to edit.
      messages.splice(messages.indexOf(current) - 1, 2);
      if (!input.value) { input.value = text; autosize(); }
    }
    controller = null;
    busy = false;
    updateSend();
    if (deleteOpenChat) { deleteOpenChat = false; seed(); return; }
    render('follow');
    if (next && next.role === 'bot') saveChat();
  }

  // Removes a question and its answer (or error), then asks it again.
  function retry(id) {
    const i = messages.findIndex(x => x.id === id);
    if (i < 0 || busy) return;
    const failed = messages[i];
    const removeFrom = messages[i - 1] && messages[i - 1].role === 'user' ? i - 1 : i;
    messages.splice(removeFrom);
    ask(failed.question, failed.preset, failed.role === 'bot');
  }

  function seed() {
    const ex = D.QA.exam;
    chatId = null;
    editingId = null;
    messages = [{ id: ++uid, role: 'welcome' }];
    if (cfg.mode === 'mock') {
      messages.push({ id: ++uid, role: 'user', text: ex.q });
      const first = { id: ++uid, role: 'bot', question: ex.q, data: ex, secs: 17.7, sample: true };
      messages.push(first);
    }
    renderHistory();
    render();
  }

  // ---------- Sample questions (sidebar list) ----------
  function renderSamples() {
    const html = D.SAMPLE_ORDER.map(k => `<button class="sample" type="button" data-q="${k}">${D.QA[k].q}</button>`).join('');
    $('samples').innerHTML = html;
  }

  // ---------- Events ----------
  document.addEventListener('click', e => {
    const t = e.target.closest('button');
    if (!t) return;

    if (t.dataset.chat) {
      openChat(t.dataset.chat);
    } else if (t.dataset.delChat) {
      deleteChat(t.dataset.delChat);
    } else if (t.dataset.fq) {
      ask(t.dataset.fq);
    } else if (t.dataset.q) {
      const qa = D.QA[t.dataset.q];
      ask(qa.q, cfg.mode === 'mock' ? qa : undefined);
    } else if (t.dataset.retry) {
      retry(+t.dataset.retry);
    } else if (t.dataset.edit) {
      startEdit(+t.dataset.edit);
    } else if (t.dataset.editCancel) {
      cancelEdit();
    } else if (t.dataset.editSend) {
      sendEdit(+t.dataset.editSend);
    } else if (t.dataset.copy) {
      const m = messages.find(x => x.id === +t.dataset.copy);
      let text = m.role === 'user' ? m.text : plainText(m.data);
      if (!text && m.role !== 'user') {
        const tmp = document.createElement('div');
        tmp.innerHTML = bodyHTML(m.data);
        text = tmp.textContent.replace(/\s+\n/g, '\n').trim();
      }
      const iconOnly = t.innerHTML;
      Promise.resolve()
        .then(() => navigator.clipboard.writeText(text))
        .then(() => {
          t.innerHTML = icon('check') + '<span class="btn-label">คัดลอกแล้ว</span>';
          t.dataset.tip = 'คัดลอกแล้ว';
          showTip(t);
          setTimeout(() => { t.innerHTML = iconOnly; t.dataset.tip = 'คัดลอก'; }, 1500);
        })
        .catch(() => toast('คัดลอกไม่ได้ ให้เลือกข้อความแล้วคัดลอกเอง'));
    } else if (t.dataset.fb) {
      const m = messages.find(x => x.id === +t.dataset.id);
      m.fb = m.fb === t.dataset.fb ? null : t.dataset.fb;
      t.parentElement.querySelectorAll('[data-fb]').forEach(b => b.setAttribute('aria-pressed', String(m.fb === b.dataset.fb)));
      const value = m.fb === 'up' ? 1 : m.fb === 'down' ? -1 : 0;
      if (m.fb) toast('ขอบคุณสำหรับความเห็น');
      if (chatId) saveChat();
      // Saved in chat_logs so wrong answers can be reviewed; the UI keeps working even if saving fails.
      api.feedback(m.data && m.data.logId, value);
    }
  });

  // ---------- Tooltips for icon buttons ----------
  // One floating tooltip, placed in viewport coordinates so the chat pane never clips it.
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.appendChild(tip);

  function showTip(el) {
    if (!el.dataset.tip) return;
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
    const top = r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  document.addEventListener('mouseover', e => {
    const el = e.target.closest('[data-tip]');
    if (el) showTip(el); else hideTip();
  });
  document.addEventListener('focusin', e => {
    const el = e.target.closest('[data-tip]');
    if (el && el.matches(':focus-visible')) showTip(el);
  });
  document.addEventListener('focusout', hideTip);
  chat.addEventListener('scroll', hideTip, { passive: true });

  $('newChat').addEventListener('click', () => { if (!busy) { api.newSession(); seed(); } });

  // ---------- History drawer on phones ----------
  const historyBtn = $('historyBtn');
  const phone = window.matchMedia('(max-width: 760px)');
  function openDrawer() {
    renderHistory();
    document.body.classList.add('drawer-open');
    historyBtn.setAttribute('aria-expanded', 'true');
    const first = document.querySelector('#sidePane .hist-open') || $('drawerClose');
    setTimeout(() => first.focus(), 50);
  }
  function closeDrawer(returnFocus = true) {
    if (!document.body.classList.contains('drawer-open')) return;
    document.body.classList.remove('drawer-open');
    historyBtn.setAttribute('aria-expanded', 'false');
    if (returnFocus) historyBtn.focus();
  }
  historyBtn.addEventListener('click', () => (document.body.classList.contains('drawer-open') ? closeDrawer() : openDrawer()));
  $('drawerClose').addEventListener('click', () => closeDrawer());
  $('drawerBackdrop').addEventListener('click', () => closeDrawer());
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
  phone.addEventListener('change', () => closeDrawer(false));

  // A short placeholder on phones, so it fits on one line of the box.
  const setPlaceholder = () => {
    input.placeholder = phone.matches ? 'พิมพ์คำถามเรื่องเรียน…' : 'พิมพ์คำถาม เช่น ถ้าตารางสอบซ้อนกันต้องทำอย่างไร';
  };
  setPlaceholder();
  phone.addEventListener('change', setPlaceholder);

  function updateSend() {
    const len = input.value.length;
    count.textContent = `${len}/${MAX}`;
    count.classList.toggle('over', len > MAX);
    // While an answer is being written the send button becomes a stop button.
    send.classList.toggle('stop', busy);
    send.setAttribute('aria-label', busy ? 'หยุดคำตอบ' : 'ส่งคำถาม');
    send.disabled = busy ? false : (!input.value.trim() || len > MAX);
  }
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
  }
  input.addEventListener('input', () => { updateSend(); autosize(); });
  input.addEventListener('keydown', e => {
    // Thai/other IME: Enter that confirms a composed word must not send (keyCode 229 covers older Safari).
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!busy) $('form').requestSubmit(); // Enter never stops an answer; only the stop button does
    }
  });
  $('form').addEventListener('submit', e => {
    e.preventDefault();
    if (busy) { if (controller) controller.abort(); return; }
    if (send.disabled) return;
    const text = input.value;
    input.value = '';
    autosize();
    ask(text);
  });

  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 1800);
  }

  // ---------- Kiosk mode (/kiosk): big text, QR code, auto-reset for the next visitor ----------
  function startKiosk() {
    document.body.classList.add('kiosk');
    document.title = `${cfg.appName} · บูธ`;
    const overlay = $('idleOverlay');
    const countEl = $('idleCount');
    const IDLE_MS = (cfg.kioskIdleSec || 90) * 1000;
    const COUNTDOWN = cfg.kioskCountdownSec || 10;
    let lastActive = Date.now();
    let countdown = null;

    const hasConversation = () => messages.some(m => m.role === 'user') || input.value.trim();

    function resetForNextVisitor() {
      stopCountdown();
      input.value = '';
      autosize();
      updateSend();
      api.newSession();
      seed();
      chat.scrollTop = 0;
    }

    function stopCountdown() {
      clearInterval(countdown);
      countdown = null;
      overlay.hidden = true;
    }

    function startCountdown() {
      let left = COUNTDOWN;
      countEl.textContent = left;
      overlay.hidden = false;
      $('idleStay').focus();
      countdown = setInterval(() => {
        left -= 1;
        countEl.textContent = left;
        if (left <= 0) resetForNextVisitor();
      }, 1000);
    }

    const markActive = () => {
      lastActive = Date.now();
      if (countdown) stopCountdown();
    };
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(evt =>
      document.addEventListener(evt, markActive, { passive: true, capture: true }));
    chat.addEventListener('scroll', markActive, { passive: true });
    $('idleStay').addEventListener('click', markActive);

    // Check once a second; never interrupt while an answer is still coming in.
    setInterval(() => {
      if (countdown || busy) return;
      if (Date.now() - lastActive >= IDLE_MS && hasConversation()) startCountdown();
    }, 1000);

    $('fullscreen').addEventListener('click', () => {
      const el = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (req) Promise.resolve(req.call(el)).catch(() => toast('เบราว์เซอร์นี้เปิดเต็มจอไม่ได้ ให้กด F11 แทน'));
    });
  }

  if (KIOSK) startKiosk();
  renderSamples();
  seed();
  updateSend();
})();
