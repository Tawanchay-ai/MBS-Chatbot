// Admin page (/admin): edit the chatbot's database tables and handbook.
// Talks only to /api/admin; the login token stays in this browser tab (sessionStorage).
import { chunkDoc, docTitle, PLACEHOLDER } from './handbook-chunks.js';
import { backupFiles } from './table-backup.js';

const $ = sel => document.querySelector(sel);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
};

// What each table is used for, shown under its title.
const TABLE_HELP = {
  academic_calendar: 'แชตบอตใช้ตอบคำถามเรื่องวันเปิดเรียน ลงทะเบียน สอบกลางภาค สอบปลายภาค',
  programs: 'แชตบอตใช้ตอบคำถามเรื่องสาขาทุกระดับ ค่าเรียน แผนการเรียน คุณสมบัติผู้สมัคร และอาชีพหลังจบ',
  courses: 'แชตบอตใช้ตอบคำถามว่าวิชานี้เรียนอะไร กี่หน่วยกิต และแต่ละสาขาเรียนวิชาอะไรบ้าง',
  admission_schedule: 'แชตบอตใช้ตอบคำถามเรื่องวันสอบสัมภาษณ์ ประกาศผล ยืนยันสิทธิ์ และรายงานตัวของ TCAS แต่ละรอบ',
  admissions: 'แชตบอตใช้ตอบคำถามเรื่องรอบรับสมัครและวันเปิด–ปิดรับ',
  internships: 'แชตบอตใช้ตอบคำถามเรื่องฝึกงานและสหกิจศึกษา ระยะเวลา ขั้นตอน เอกสาร และรอบเวลา',
  advisors: 'แชตบอตใช้ตอบคำถามว่าใครเป็นอาจารย์ที่ปรึกษาของแต่ละสาขาและชั้นปี และใครเป็นอาจารย์ผู้รับผิดชอบหลักสูตร ช่อง "บทบาท" บอกว่าแถวนั้นเป็นแบบไหน',
  contacts: 'แชตบอตใช้ตอบคำถามว่าติดต่อหน่วยงานไหน เบอร์อะไร เปิดกี่โมง',
};

// ---------------- session ----------------
const store = {
  get() { try { return JSON.parse(sessionStorage.getItem('mbs-admin') || 'null'); } catch { return null; } },
  set(v) { try { v ? sessionStorage.setItem('mbs-admin', JSON.stringify(v)) : sessionStorage.removeItem('mbs-admin'); } catch { /* private mode */ } },
};
let auth = store.get();

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call(action, args = {}, retried = false) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  let res;
  try {
    res = await fetch('/api/admin', { method: 'POST', headers, body: JSON.stringify({ action, ...args }) });
  } catch {
    throw new ApiError(0, 'network', 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401 && data.error === 'expired' && !retried && auth?.refresh_token && action !== 'refresh') {
    try {
      auth = await call('refresh', { refresh_token: auth.refresh_token }, true);
      store.set(auth);
      return call(action, args, true);
    } catch { /* fall through to sign-in */ }
  }
  if (res.status === 401 && action !== 'login') {
    signOut('หมดเวลาเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่');
  }
  throw new ApiError(res.status, data.error || 'server', data.message || 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง');
}

// ---------------- small UI helpers ----------------
let toastTimer;
function toast(message, kind = '', action = null) {
  const t = $('#toast');
  t.replaceChildren(...[el('span', { text: message }),
    action ? el('button', { class: 'btn small', type: 'button', text: action.label, onclick: () => { t.hidden = true; action.run(); } }) : null].filter(Boolean));
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 15000 : kind === 'error' ? 7000 : 3500);
}

function confirmBox(text, yesLabel = 'ยืนยัน') {
  const dlg = $('#confirmDialog');
  $('#confirmText').textContent = text;
  $('#confirmYes').textContent = yesLabel;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true }));
}

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
function thaiDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${Number(m[3])} ${TH_MONTHS[Number(m[2]) - 1]} ${Number(m[1]) + 543}` : '';
}
function thaiDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543} ${time} น.`;
}

function download(name, blob) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------------- sign in / out ----------------
function showLogin(message) {
  $('#appView').hidden = true;
  $('#loginView').hidden = false;
  const err = $('#loginError');
  err.hidden = !message;
  err.textContent = message || '';
  $('#loginEmail').focus();
}

function signOut(message) {
  auth = null;
  store.set(null);
  dirty = false;
  showLogin(message);
}

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn');
  btn.disabled = true;
  btn.textContent = 'กำลังเข้าสู่ระบบ…';
  try {
    auth = await call('login', { email: $('#loginEmail').value, password: $('#loginPassword').value });
    store.set(auth);
    $('#loginPassword').value = '';
    await start();
  } catch (err) {
    showLogin(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'เข้าสู่ระบบ';
  }
});

$('#logoutBtn').addEventListener('click', async () => {
  if (dirty && !(await confirmBox('มีข้อความที่ยังไม่ได้บันทึก ออกจากระบบเลยไหม', 'ออกโดยไม่บันทึก'))) return;
  // Revoke the login on the server too (its token is read before signOut clears it); this tab signs out either way.
  call('logout', {}, true).catch(() => {});
  signOut();
});

// ---------------- app shell ----------------
let schema = null;
let dirty = false;  // handbook editor has unsaved text

window.addEventListener('beforeunload', e => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});

async function start() {
  $('#loginView').hidden = true;
  $('#appView').hidden = false;
  $('#who').textContent = auth.email || '';
  if (!schema) schema = await call('schema');
  renderNav();
  route();
  refreshDrafts();
}

function renderNav() {
  const nav = $('#nav');
  nav.replaceChildren(
    el('h2', { text: 'ภาพรวม' }),
    el('a', { href: '#/stats', 'data-key': 'stats' }, el('span', { text: 'สถิติการใช้งาน' })),
    el('h2', { text: 'คู่มือการเรียน' }),
    el('a', { href: '#/handbook', 'data-key': 'handbook' }, el('span', { text: 'แก้คู่มือ' })),
    el('h2', { text: 'ตารางข้อมูล' }),
    ...Object.entries(schema.tables).map(([name, t]) =>
      el('a', { href: `#/table/${name}`, 'data-key': name }, el('span', { text: t.label }), el('span', { class: 'count', 'data-count': name }))),
  );
}

function setNavCount(name, n) {
  const c = document.querySelector(`[data-count="${name}"]`);
  if (c) c.textContent = String(n);
}

let lastHash = location.hash;
window.addEventListener('hashchange', async () => {
  if (dirty && !(await confirmBox('มีข้อความที่ยังไม่ได้บันทึก ออกจากหน้านี้เลยไหม', 'ออกโดยไม่บันทึก'))) {
    history.replaceState(null, '', lastHash || '#/handbook');
    return;
  }
  dirty = false;
  route();
});

// Each navigation gets a number; a slow request from an earlier page must not draw over a newer one.
let renderId = 0;

function route() {
  renderId++;
  lastHash = location.hash;
  const [, kind, arg] = (location.hash || '').split('/');
  const key = kind === 'table' && schema.tables[arg] ? arg : kind === 'stats' ? 'stats' : 'handbook';
  for (const a of document.querySelectorAll('#nav a')) {
    if (a.dataset.key === key) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (key === 'handbook') renderHandbook(arg ? decodeURIComponent(arg) : null);
  else if (key === 'stats') renderStats(Number(arg) || 30);
  else renderTable(key);
}

// ---------------- tables ----------------
async function renderTable(name) {
  const mine = ++renderId;
  const spec = schema.tables[name];
  const content = $('#content');
  content.replaceChildren(el('p', { class: 'loading', text: 'กำลังโหลด…' }));
  let rows;
  try {
    ({ rows } = await call('rows', { table: name }));
  } catch (err) {
    if (mine === renderId) content.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  if (mine !== renderId) return;
  setNavCount(name, rows.length);
  const listCols = spec.columns.filter(c => c.list);
  const search = el('input', { type: 'search', placeholder: 'ค้นหาในตาราง', 'aria-label': 'ค้นหาในตาราง' });
  const tbody = el('tbody');

  const cell = (col, v) => {
    if (v === null || v === undefined || v === '') return el('td', { class: 'empty-cell', text: '–' });
    if (col.type === 'date') return el('td', { class: 'num', text: thaiDate(v) });
    if (col.type === 'int' || col.type === 'number') return el('td', { class: 'num', text: String(v) });
    return el('td', { text: String(v) });
  };

  function draw() {
    const q = search.value.trim().toLowerCase();
    const shown = q ? rows.filter(r => Object.values(r).some(v => String(v ?? '').toLowerCase().includes(q))) : rows;
    tbody.replaceChildren(...shown.map(r => el('tr', { onclick: () => editRow(name, r, renderTable.bind(null, name)) },
      ...listCols.map(c => cell(c, r[c.name])),
      el('td', { class: 'actions' },
        el('button', { class: 'btn small', type: 'button', text: 'แก้ไข', onclick: e => { e.stopPropagation(); editRow(name, r, () => renderTable(name)); } }),
        ' ',
        el('button', { class: 'btn small danger', type: 'button', text: 'ลบ', onclick: e => { e.stopPropagation(); removeRow(name, r); } })),
    )));
    if (!shown.length) {
      tbody.replaceChildren(el('tr', {}, el('td', { colspan: listCols.length + 1, class: 'empty', text: rows.length ? 'ไม่พบแถวที่ตรงกับคำค้น' : 'ยังไม่มีข้อมูล กด "เพิ่มแถว" เพื่อเริ่ม' })));
    }
  }
  search.addEventListener('input', draw);
  draw();

  content.replaceChildren(
    el('div', { class: 'page-head' },
      el('div', {}, el('h1', { text: spec.label }), el('p', { text: `${TABLE_HELP[name] || ''} · ${rows.length} แถว · แก้แล้วแชตบอตใช้ข้อมูลใหม่ภายใน 10 นาที` })),
      el('div', { class: 'toolbar' }, search,
        el('button', {
          class: 'btn', type: 'button', text: BACKUP_LABEL, onclick: e => exportTables(e.currentTarget),
          title: 'ดาวน์โหลดข้อมูลทุกตาราง พร้อมไฟล์ SQL สำหรับกู้คืน ควรกดก่อนรัน seed_real.sql ซึ่งลบข้อมูลที่แก้ในหน้านี้',
        }),
        el('button', { class: 'btn primary', type: 'button', text: '+ เพิ่มแถว', onclick: () => editRow(name, null, () => renderTable(name)) }))),
    el('div', { class: 'card table-wrap' },
      el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, ...listCols.map(c => el('th', { text: c.label })), el('th', {}))),
        tbody)),
  );
}

function editRow(name, row, done) {
  const spec = schema.tables[name];
  const dlg = $('#rowDialog');
  $('#rowDialogTitle').textContent = row ? `แก้ไข · ${spec.label}` : `เพิ่มแถว · ${spec.label}`;
  $('#rowError').hidden = true;
  const inputs = {};
  $('#rowFields').replaceChildren(...spec.columns.map(col => {
    const value = row?.[col.name] ?? '';
    let input;
    if (col.type === 'longtext') {
      input = el('textarea', { rows: 4 });
      input.value = value;
    } else {
      const type = { int: 'number', number: 'number', date: 'date', url: 'url', email: 'email' }[col.type] || 'text';
      input = el('input', { type, step: col.type === 'number' ? 'any' : col.type === 'int' ? '1' : null });
      input.value = value;
    }
    if (col.required) input.required = true;
    inputs[col.name] = input;
    return el('label', {},
      el('span', {}, col.label, col.required ? el('span', { class: 'req', text: ' *' }) : null),
      input,
      col.hint ? el('span', { class: 'hint', text: col.hint }) : null);
  }));

  const form = $('#rowForm');
  const onSubmit = async e => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
    const btn = $('#rowSave');
    btn.disabled = true;
    try {
      if (row) await call('update', { table: name, id: row.id, row: values });
      else await call('insert', { table: name, row: values });
      dlg.close();
      toast('บันทึกแล้ว แชตบอตใช้ข้อมูลใหม่ภายใน 10 นาที');
      done();
    } catch (err) {
      $('#rowError').textContent = err.message;
      $('#rowError').hidden = false;
    } finally {
      btn.disabled = false;
    }
  };
  form.addEventListener('submit', onSubmit);
  dlg.addEventListener('close', () => form.removeEventListener('submit', onSubmit), { once: true });
  dlg.showModal();
  (Object.values(inputs)[0])?.focus();
}

async function removeRow(name, row) {
  const spec = schema.tables[name];
  const label = spec.columns.filter(c => c.list).slice(0, 3).map(c => row[c.name]).filter(Boolean).join(' · ');
  if (!(await confirmBox(`ลบแถว "${label}" ออกจาก${spec.label}? ลบแล้วกู้คืนไม่ได้`, 'ลบ'))) return;
  try {
    await call('remove', { table: name, id: row.id });
    toast('ลบแล้ว');
    renderTable(name);
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------------- usage statistics ----------------
const ROUTE_NAMES = [
  ['document', 'ตอบจากคู่มือ'], ['api', 'ตอบจากตาราง'], ['hybrid', 'คู่มือ + ตาราง'],
  ['chat', 'ทักทาย'], ['abstain', 'งดตอบ'], ['stopped', 'ผู้ใช้กดหยุด'], ['errors', 'ระบบขัดข้อง'],
];
const fmt = n => Number(n || 0).toLocaleString('th-TH');
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
const shortDate = iso => { const [, m, d] = iso.split('-').map(Number); return `${d} ${TH_MONTHS[m - 1]}`; };
let statsTab = 'abstained';

async function renderStats(days) {
  const mine = ++renderId;
  const content = $('#content');
  content.replaceChildren(el('p', { class: 'loading', text: 'กำลังโหลดสถิติ…' }));
  let data;
  try {
    data = await call('stats', { days });
  } catch (err) {
    if (mine === renderId) content.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  if (mine !== renderId) return;
  const d = data.daily;
  const sum = k => d.reduce((n, r) => n + (r[k] || 0), 0);
  const total = sum('questions');
  // Greetings are not questions that need an answer, and a stopped answer has no outcome:
  // neither counts here, the same as in "answered" (admin_daily_stats).
  const asked = total - sum('chat') - sum('stopped');
  const today = d[d.length - 1];
  const peak = d.reduce((a, r) => (r.questions > a.questions ? r : a), d[0]);

  const tile = (label, value, note, extra = '') => el('div', { class: `card tile ${extra}` },
    el('div', { class: 'tile-label', text: label }), el('div', { class: 'tile-value', text: value }),
    note ? el('div', { class: 'tile-note', text: note }) : null);

  content.replaceChildren(
    el('div', { class: 'page-head' },
      el('div', {}, el('h1', { text: 'สถิติการใช้งาน' }),
        el('p', { text: 'นับจากบันทึกการถามตอบของแชตบอต ตามวันเวลาไทย ไม่เก็บชื่อหรือข้อมูลส่วนตัวของผู้ถาม' })),
      el('div', { class: 'seg', role: 'group', 'aria-label': 'ช่วงเวลา' },
        ...[7, 30, 90].map(n => el('a', { class: 'btn small', href: `#/stats/${n}`, 'aria-current': n === data.days ? 'true' : null, text: `${n} วัน` })))),
    el('div', { class: 'tiles' },
      tile(`คำถามใน ${data.days} วัน`, fmt(total), `สูงสุด ${fmt(peak.questions)} คำถาม (${shortDate(peak.day)})`),
      tile('วันนี้', fmt(today.questions), `เรียก AI ประมาณ ${fmt(today.ai_calls)} ครั้ง`),
      tile('ตอบได้', pct(sum('answered'), asked), `${fmt(sum('answered'))} จาก ${fmt(asked)} คำถาม (ไม่นับคำทักทายและที่ผู้ใช้กดหยุด)`),
      tile('ผู้ใช้กดว่า', `👍 ${fmt(sum('thumbs_up'))} · 👎 ${fmt(sum('thumbs_down'))}`, 'ตอบตรง · ตอบไม่ตรง'),
      tile('ระบบขัดข้อง', fmt(sum('errors')), sum('errors') ? 'ดูรายการด้านล่าง' : 'ไม่มี', sum('errors') ? 'warn' : '')),
    el('p', { class: 'quota-note', text: `จำนวนครั้งที่เรียก AI เป็นค่าประมาณ (ตอบ 1 คำถาม ≈ 2 ครั้ง) ใช้เทียบกับโควตาต่อวัน (RPD) ของ Gemini ที่ aistudio.google.com ซึ่งรีเซ็ตทุกวันเวลา 15:00 น.` }),
    el('section', { class: 'card chart-card', 'aria-label': 'จำนวนคำถามรายวัน' },
      el('h2', { text: 'จำนวนคำถามรายวัน' }), barChart(d), dailyTable(d)),
    el('section', { class: 'card chart-card' }, el('h2', { text: `แหล่งที่บอตใช้ตอบ (${data.days} วัน)` }), routeBars(d, total)),
    logLists(data),
  );
}

// Single series → one hue, no legend; every bar has a hover/focus tooltip; a table view sits under it.
function barChart(d) {
  const W = 720, H = 220, L = 34, R = 8, T = 10, B = 26;
  const max = Math.max(4, ...d.map(r => r.questions));
  const step = max <= 10 ? 2 : max <= 40 ? 10 : max <= 100 ? 20 : Math.ceil(max / 5 / 50) * 50;
  const top = Math.ceil(max / step) * step;
  const y = v => T + (H - T - B) * (1 - v / top);
  const colW = (W - L - R) / d.length;
  const barW = Math.max(2, Math.min(28, colW - 2));  // 2px surface gap between bars
  const ns = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}, text) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'bars', role: 'img', 'aria-label': 'กราฟแท่งจำนวนคำถามรายวัน ดูตัวเลขได้ในตารางด้านล่าง' });
  for (let v = 0; v <= top; v += step) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }));
    svg.append(svgEl('text', { x: L - 6, y: y(v) + 4, class: 'tick', 'text-anchor': 'end' }, fmt(v)));
  }
  const every = Math.ceil(d.length / 8);
  const tip = el('div', { class: 'chart-tip', hidden: true, role: 'status' });
  const show = (r, x) => {
    tip.replaceChildren(el('b', { text: shortDate(r.day) }),
      el('div', { text: `${fmt(r.questions)} คำถาม · ${fmt(r.sessions)} ผู้ใช้` }),
      el('div', { text: `ตอบได้ ${fmt(r.answered)} · งดตอบ ${fmt(r.abstain)} · ทักทาย ${fmt(r.chat)}` }),
      el('div', { text: `เรียก AI ≈ ${fmt(r.ai_calls)} ครั้ง${r.avg_ms ? ` · ตอบเฉลี่ย ${(r.avg_ms / 1000).toFixed(1)} วิ` : ''}` }));
    tip.style.left = `${(x / W) * 100}%`;
    tip.hidden = false;
  };
  d.forEach((r, i) => {
    const cx = L + colW * i + colW / 2;
    const g = svgEl('g', { class: 'col', tabindex: '0', 'aria-label': `${shortDate(r.day)} ${r.questions} คำถาม` });
    g.append(svgEl('rect', { x: L + colW * i, y: T, width: colW, height: H - T - B, class: 'hit' }));
    if (r.questions) {
      const h = H - B - y(r.questions);
      const rr = Math.min(4, barW / 2, h);
      // rounded top only, flat on the baseline
      g.append(svgEl('path', {
        class: 'bar',
        d: `M${cx - barW / 2},${H - B} V${y(r.questions) + rr} Q${cx - barW / 2},${y(r.questions)} ${cx - barW / 2 + rr},${y(r.questions)} H${cx + barW / 2 - rr} Q${cx + barW / 2},${y(r.questions)} ${cx + barW / 2},${y(r.questions) + rr} V${H - B} Z`,
      }));
    }
    // x labels are counted back from today, so the last two never crowd
    if ((d.length - 1 - i) % every === 0) svg.append(svgEl('text', { x: cx, y: H - 8, class: 'tick', 'text-anchor': 'middle' }, shortDate(r.day)));
    for (const ev of ['mouseenter', 'focus']) g.addEventListener(ev, () => show(r, cx));
    for (const ev of ['mouseleave', 'blur']) g.addEventListener(ev, () => { tip.hidden = true; });
    svg.append(g);
  });
  return el('div', { class: 'chart-wrap' }, svg, tip);
}

function dailyTable(d) {
  return el('details', { class: 'table-view' }, el('summary', { text: 'ดูเป็นตาราง' }),
    el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
      el('thead', {}, el('tr', {}, ...['วันที่', 'คำถาม', 'ผู้ใช้', 'ตอบได้', 'งดตอบ', 'ทักทาย', 'ขัดข้อง', '👍', '👎', 'เรียก AI ≈'].map(h => el('th', { text: h })))),
      el('tbody', {}, ...[...d].reverse().filter(r => r.questions).map(r => el('tr', {},
        el('td', { text: thaiDate(r.day) }),
        ...['questions', 'sessions', 'answered', 'abstain', 'chat', 'errors', 'thumbs_up', 'thumbs_down', 'ai_calls'].map(k => el('td', { class: 'num', text: fmt(r[k]) }))))))));
}

// Share of answers by source: one hue (magnitude), labels and numbers in text color.
function routeBars(d, total) {
  const rows = ROUTE_NAMES.map(([k, name]) => [name, d.reduce((n, r) => n + (r[k] || 0), 0)]).filter(([, n]) => n);
  if (!rows.length) return el('p', { class: 'empty', text: 'ยังไม่มีคำถามในช่วงนี้' });
  const max = Math.max(...rows.map(([, n]) => n));
  return el('ul', { class: 'hbars' }, ...rows.map(([name, n]) => el('li', {},
    el('span', { class: 'hb-name', text: name }),
    el('span', { class: 'hb-track' }, el('span', { class: 'hb-fill', style: `width:${Math.max(1, (100 * n) / max)}%` })),
    el('span', { class: 'hb-num', text: `${fmt(n)} (${pct(n, total)})` }))));
}

// Steps of one answer as logged by api/chat.js (chat_logs.timings, milliseconds).
const STEP_NAMES = [['router', 'เข้าใจคำถาม'], ['docs', 'ค้นคู่มือ'], ['db', 'ค้นตาราง'], ['answer', 'เขียนคำตอบ']];
const secs = ms => `${(ms / 1000).toFixed(1)} วิ`;
function timingText(r) {
  const steps = STEP_NAMES.filter(([k]) => Number.isFinite(r.timings?.[k])).map(([k, name]) => `${name} ${secs(r.timings[k])}`);
  // Rows logged before step times were kept have the total only.
  return steps.length ? steps.join(' · ') : 'ไม่มีเวลาแยกขั้น (บันทึกก่อนเริ่มเก็บ)';
}

function logLists(data) {
  const slow = data.slow || [];
  const tabs = [
    ['abstained', `ไม่มีข้อมูลตอบ (${data.abstained.length})`, 'คำถามที่บอตงดตอบ หรือตอบว่าไม่พบข้อมูล ถ้าเป็นเรื่องที่ควรตอบได้ ให้เพิ่มหรือแก้คู่มือ (ล่าสุด 50 รายการในช่วงที่เลือก)'],
    ['disliked', `ผู้ใช้กดว่าไม่ตรง (${data.disliked.length})`, 'คำตอบที่ผู้ใช้กด 👎 ตรวจว่าคู่มือผิด ขาด หรือบอตเข้าใจคำถามผิด (ล่าสุด 50 รายการในช่วงที่เลือก)'],
    ['errors', `ระบบขัดข้อง (${data.errors.length})`, 'ส่วนใหญ่เกิดจากโควตา AI หมดหรือผู้ให้บริการไม่ว่าง (ล่าสุด 50 รายการในช่วงที่เลือก)'],
    ['slow', `ตอบช้า (${slow.length})`, 'คำถามที่ใช้เวลานานที่สุด 20 รายการในช่วงที่เลือก แยกเวลาแต่ละขั้น ถ้าช้าที่ "เขียนคำตอบ" มักเป็นเพราะคำตอบยาวหรือ AI ไม่ว่าง'],
  ];
  const box = el('section', { class: 'card logs' });
  const draw = () => {
    const [, , help] = tabs.find(([k]) => k === statsTab);
    const rows = statsTab === 'slow' ? slow : data[statsTab];
    const third = { errors: 'สาเหตุ', slow: 'ใช้เวลา' }[statsTab] || 'คำตอบของบอต';
    const detail = r => {
      if (statsTab === 'slow') return [el('b', { text: secs(r.latency_ms) }), ' ', el('span', { class: 'muted', text: timingText(r) })];
      return [
        // Had evidence, but the AI said the answer was not in it (see NOT_FOUND in api/admin.js).
        statsTab === 'abstained' && r.route !== 'abstain' ? [el('span', { class: 'badge', text: 'AI ตอบว่าไม่พบ' }), ' '] : null,
        (statsTab === 'errors' ? r.error : r.answer) || '–',
      ];
    };
    box.replaceChildren(
      el('div', { class: 'seg', role: 'tablist' }, ...tabs.map(([k, label]) => el('button', {
        class: 'btn small', type: 'button', role: 'tab', 'aria-selected': String(k === statsTab), text: label,
        onclick: () => { statsTab = k; draw(); },
      }))),
      el('p', { class: 'muted', text: help }),
      rows.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'data' },
        el('thead', {}, el('tr', {}, el('th', { text: 'เวลา' }), el('th', { text: 'คำถาม' }), el('th', { text: third }))),
        el('tbody', {}, ...rows.map(r => el('tr', { class: 'static' },
          el('td', { class: 'num', text: thaiDateTime(r.created_at) }),
          el('td', { text: r.question }),
          el('td', { class: 'answer-cell' }, detail(r)))))))
        : el('p', { class: 'empty', text: 'ไม่มีรายการในช่วงนี้' }),
    );
  };
  draw();
  return box;
}

// ---------------- handbook ----------------
let docs = [];
let current = null;  // { id, slug, content, searchable, updated_at } of the open document, or a new one

async function renderHandbook(openId) {
  const mine = ++renderId;
  const content = $('#content');
  content.replaceChildren(el('p', { class: 'loading', text: 'กำลังโหลด…' }));
  try {
    ({ docs } = await call('docs'));
  } catch (err) {
    if (mine === renderId) content.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    return;
  }
  if (mine !== renderId) return;

  const listBox = el('ul');
  const search = el('input', { type: 'search', placeholder: 'ค้นหาเรื่อง', 'aria-label': 'ค้นหาเรื่อง' });
  const editorBox = el('section', { class: 'card editor', 'aria-label': 'แก้ไขเรื่อง' });

  function drawList() {
    const q = search.value.trim().toLowerCase();
    const shown = docs.filter(d => !q || `${d.slug} ${d.title}`.toLowerCase().includes(q));
    listBox.replaceChildren(...shown.map(d => el('li', {},
      el('button', {
        type: 'button',
        'aria-current': current?.id === d.id ? 'true' : null,
        onclick: () => { location.hash = `#/handbook/${d.id}`; },
      },
      el('span', { class: 'doc-title', text: d.title || d.slug }),
      el('span', { class: 'doc-meta' },
        d.searchable ? el('span', { class: 'badge ok', text: `ใช้ตอบ · ${d.chunks} หัวข้อ` }) : el('span', { class: 'badge off', text: 'ไม่ใช้ตอบ' }),
        d.source_pdf_name ? el('span', { class: 'badge', title: d.source_pdf_name, text: 'PDF' }) : null,
        ` แก้ล่าสุด ${thaiDateTime(d.updated_at)}`)))));
    if (!shown.length) listBox.replaceChildren(el('li', { class: 'empty', text: 'ไม่พบเรื่อง' }));
  }
  search.addEventListener('input', drawList);

  content.replaceChildren(
    el('div', { class: 'page-head' },
      el('div', {},
        el('h1', { text: 'คู่มือการเรียน' }),
        el('p', { text: `ข้อมูลหลักที่แชตบอตใช้ตอบ ${docs.length} เรื่อง กดบันทึกแล้วระบบสร้างดัชนีค้นหาให้อัตโนมัติ แชตบอตใช้ข้อมูลใหม่ภายใน 10 นาที` })),
      el('div', { class: 'toolbar' },
        el('button', { class: 'btn', type: 'button', text: 'ดาวน์โหลดทั้งหมด (.zip)', onclick: exportAll }),
        el('button', { class: 'btn', type: 'button', text: 'สร้างจาก PDF', onclick: openPdfDialog }),
        el('button', { class: 'btn primary', type: 'button', text: '+ เรื่องใหม่', onclick: () => { location.hash = '#/handbook/new'; } }))),
    el('div', { class: 'hb' },
      el('aside', { class: 'card doc-list', 'aria-label': 'รายชื่อเรื่อง' }, el('div', { id: 'draftBox' }), search, listBox),
      editorBox),
  );

  if (openId === 'new') {
    current = { id: null, slug: '', content: '# ชื่อเรื่อง\n\nแหล่งที่มา: \nปรับปรุงล่าสุด: \n\n## หัวข้อย่อยแรก\n\nเนื้อหา\n', searchable: true, updated_at: null };
    drawList();
    drawDrafts();
    drawEditor(editorBox, drawList);
    return;
  }
  if (String(openId).startsWith('draft-')) {
    current = null;
    drawList();
    drawDrafts();
    editorBox.replaceChildren(el('p', { class: 'loading', text: 'กำลังเปิดร่าง…' }));
    try {
      const { draft, viewUrl } = await call('draftGet', { id: openId.slice(6) });
      if (mine !== renderId) return;
      current = {
        id: null, slug: suggestSlug(draft.text || ''), content: draft.text || '', searchable: true, updated_at: null,
        fromPdf: { draftId: draft.id, path: draft.path, name: draft.name, viewUrl },
      };
      drawDrafts();
      drawEditor(editorBox, drawList);
    } catch (err) {
      if (mine === renderId) editorBox.replaceChildren(el('p', { class: 'form-error', text: err.message }));
    }
    return;
  }
  drawDrafts();
  const pick = docs.find(d => String(d.id) === String(openId)) || docs.find(d => d.searchable) || docs[0];
  if (!pick) {
    current = null;
    drawList();
    editorBox.replaceChildren(el('p', { class: 'empty', text: 'ยังไม่มีเรื่องในคู่มือ กด "+ เรื่องใหม่" เพื่อเริ่ม' }));
    return;
  }
  current = { id: pick.id };
  drawList();
  editorBox.replaceChildren(el('p', { class: 'loading', text: 'กำลังเปิดเรื่อง…' }));
  try {
    const { doc } = await call('doc', { id: pick.id });
    if (mine !== renderId) return;
    current = doc;
    if (String(openId) !== String(doc.id)) history.replaceState(null, '', `#/handbook/${doc.id}`);
    lastHash = location.hash;
    drawEditor(editorBox, drawList);
  } catch (err) {
    if (mine === renderId) editorBox.replaceChildren(el('p', { class: 'form-error', text: err.message }));
  }
}

function drawEditor(box, redrawList) {
  const doc = current;
  const isNew = !doc.id;
  const slug = el('input', { type: 'text', required: true, 'aria-describedby': 'slugHint' });
  slug.value = doc.slug;
  const searchable = el('input', { type: 'checkbox' });
  searchable.checked = doc.searchable !== false;
  const text = el('textarea', { spellcheck: 'false', 'aria-label': 'เนื้อหา (Markdown)' });
  text.value = doc.content;
  const outline = el('div', { class: 'outline', 'aria-live': 'polite' });
  const warnings = el('div', { class: 'warnings' });
  const status = el('span', { class: 'status' });
  const saveBtn = el('button', { class: 'btn primary', type: 'button', text: 'บันทึก' });

  // A draft made from a PDF counts as unsaved from the start, so leaving the page asks first.
  const original = doc.fromPdf ? '' : JSON.stringify([doc.slug, doc.content, doc.searchable !== false]);
  function update() {
    dirty = JSON.stringify([slug.value, text.value, searchable.checked]) !== original;
    status.textContent = dirty ? '● มีการแก้ไขที่ยังไม่ได้บันทึก' : (isNew ? 'เรื่องใหม่ ยังไม่ได้บันทึก' : `บันทึกล่าสุด ${thaiDateTime(doc.updated_at)}${doc.updated_by ? ` โดย ${doc.updated_by}` : ''}`);
    status.className = `status${dirty ? ' dirty' : ''}`;

    const chunks = chunkDoc(slug.value || 'ใหม่', text.value);
    const warn = [];
    if (!/^#\s+\S/m.test(text.value)) warn.push('ยังไม่มีชื่อเรื่อง ให้ขึ้นบรรทัดแรกด้วย "# ชื่อเรื่อง"');
    if (text.value.includes(PLACEHOLDER)) warn.push(`ยังมีช่อง ${PLACEHOLDER} ...] ที่ไม่ได้กรอก บันทึกไม่ได้จนกว่าจะกรอกหรือลบออก`);
    const emptyHeads = text.value.replace(/\r\n/g, '\n').split(/\n##\s+/).slice(1)
      .filter(part => !part.split('\n').slice(1).join('\n').trim()).length;
    if (emptyHeads) warn.push(`มี ${emptyHeads} หัวข้อที่ไม่มีเนื้อหา หัวข้อนี้จะไม่ถูกใช้ตอบ`);
    if (chunks.some(c => c.content.length > 3000)) warn.push('บางหัวข้อยาวเกิน 3,000 ตัวอักษร ลองแบ่งเป็นหลายหัวข้อ (##) เพื่อให้แชตบอตค้นเจอแม่นขึ้น');
    if (!searchable.checked) warn.push('เรื่องนี้ตั้งเป็น "ไม่ใช้ตอบ" แชตบอตจะไม่เห็นเนื้อหานี้');
    const unsure = (text.value.match(/^.*⚠️.*$/gm) || []).length;
    if (doc.fromPdf && unsure) warn.push(`AI ทำเครื่องหมายไว้ ${unsure} จุดที่อ่านไม่ชัด ตรวจกับต้นฉบับแล้วแก้หรือลบเครื่องหมายก่อนบันทึก`);
    warnings.replaceChildren(...warn.map(w => el('p', { text: `⚠️ ${w}` })));

    outline.replaceChildren(
      el('h3', { text: `แชตบอตจะเห็นเรื่องนี้เป็น ${chunks.length} หัวข้อ` }),
      el('p', { class: 'muted', text: 'แต่ละบรรทัดที่ขึ้นต้นด้วย ## คือ 1 หัวข้อ แชตบอตค้นและหยิบมาตอบทีละหัวข้อ จึงควรตั้งชื่อหัวข้อให้บอกเรื่องชัดเจน' }),
      el('ol', {}, ...chunks.map(c => el('li', { class: c.content.length > 3000 ? 'warn' : null },
        c.heading, ' ', el('small', { text: `${c.content.length.toLocaleString()} ตัวอักษร` })))));
  }
  for (const i of [slug, text]) i.addEventListener('input', update);
  searchable.addEventListener('change', update);

  async function save() {
    if (!slug.value.trim()) { slug.focus(); toast('ตั้งชื่อรหัสของเรื่องก่อน', 'error'); return; }
    saveBtn.disabled = true;
    saveBtn.textContent = 'กำลังบันทึกและสร้างดัชนีค้นหา…';
    try {
      const res = await call('saveDoc', {
        id: doc.id, slug: slug.value, content: text.value, searchable: searchable.checked, updated_at: doc.updated_at,
      });
      dirty = false;
      if (isNew && doc.fromPdf) {
        try {
          await call('pdfAttach', { id: res.doc.id, path: doc.fromPdf.path, name: doc.fromPdf.name });
          if (doc.fromPdf.draftId) await call('draftDelete', { id: doc.fromPdf.draftId });
          refreshDrafts();
        } catch (err) {
          toast(`บันทึกเรื่องแล้ว แต่ผูก PDF ต้นฉบับไม่สำเร็จ (${err.message}) ใช้ปุ่ม "แนบ PDF" ได้`, 'error');
        }
      }
      toast(res.doc.searchable
        ? `บันทึกแล้ว ${res.chunks} หัวข้อ (สร้างดัชนีใหม่ ${res.embedded} หัวข้อ) แชตบอตใช้ข้อมูลใหม่ภายใน 10 นาที`
        : 'บันทึกแล้ว (ไม่ใช้ตอบ)');
      if (isNew) location.hash = `#/handbook/${res.doc.id}`;
      else renderHandbook(String(res.doc.id));
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'บันทึก';
    }
  }
  saveBtn.addEventListener('click', save);
  text.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  });

  async function remove() {
    if (!(await confirmBox(`ลบเรื่อง "${doc.title || doc.slug}"? แชตบอตจะตอบเรื่องนี้ไม่ได้อีก (ประวัติการแก้ไขยังเก็บไว้)`, 'ลบเรื่องนี้'))) return;
    try {
      await call('removeDoc', { id: doc.id });
      dirty = false;
      toast('ลบเรื่องแล้ว');
      location.hash = '#/handbook';
      if (location.hash === lastHash) renderHandbook(null);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  box.replaceChildren(...[
    el('div', { class: 'editor-head' },
      el('h2', { text: isNew ? 'เรื่องใหม่' : (doc.title || doc.slug) }),
      el('div', { class: 'toolbar' },
        isNew ? null : el('button', { class: 'btn', type: 'button', text: 'ประวัติการแก้ไข', onclick: () => openHistory(doc, text, update) }),
        !isNew && doc.source_pdf ? el('button', { class: 'btn', type: 'button', text: 'PDF ต้นฉบับ ↗', title: doc.source_pdf_name || '', onclick: () => viewPdf(doc.id) }) : null,
        isNew ? null : el('button', {
          class: 'btn', type: 'button', text: doc.source_pdf ? 'เปลี่ยน PDF' : 'แนบ PDF',
          onclick: async () => {
            if (dirty && !(await confirmBox('มีข้อความที่ยังไม่ได้บันทึก แนบ PDF แล้วหน้านี้จะโหลดใหม่ ทำต่อไหม', 'ทำต่อ'))) return;
            dirty = false;
            attachPdf(doc, () => renderHandbook(String(doc.id)));
          },
        }),
        el('button', {
          class: 'btn', type: 'button', text: 'ดาวน์โหลด .md',
          onclick: () => download(`${slug.value || 'handbook'}.md`, new Blob([text.value], { type: 'text/markdown;charset=utf-8' })),
        }),
        isNew ? null : el('button', { class: 'btn danger', type: 'button', text: 'ลบเรื่อง', onclick: remove }))),
    el('div', { class: 'editor-fields' },
      el('label', {}, 'รหัสเรื่อง', slug,
        el('span', { class: 'hint', id: 'slugHint', text: 'ใช้เรียงลำดับและอ้างอิง เช่น 15-หอพักนิสิต (ไม่มีช่องว่าง)' })),
      el('label', { class: 'check' }, searchable, 'ให้แชตบอตใช้ตอบ')),
    doc.fromPdf ? el('p', { class: 'draft-banner' },
      el('span', { text: `ร่างนี้ AI ถอดจาก «${doc.fromPdf.name}» ตรวจตัวเลข วันที่ และชื่อแบบฟอร์มกับต้นฉบับทุกจุดก่อนกดบันทึก ถ้ามีเรื่องเดิมที่ข้อมูลซ้ำกัน ให้แก้เรื่องนั้นให้ตรงกันด้วย` }),
      el('a', { class: 'btn small', href: doc.fromPdf.viewUrl, target: '_blank', rel: 'noopener', text: 'เปิด PDF ต้นฉบับ ↗' })) : null,
    warnings,
    el('div', { class: 'editor-body' },
      el('label', {}, el('span', {}, 'เนื้อหา ', el('span', { class: 'hint', text: '# ชื่อเรื่อง · ## หัวข้อย่อย · **ตัวหนา** · - รายการ' })), text),
      outline),
    el('div', { class: 'editor-foot' }, status, el('span', { class: 'toolbar' }, el('span', { class: 'hint', text: 'Ctrl+S' }), saveBtn)),
  ].filter(Boolean));  // replaceChildren() would print a skipped (null) part as the text "null"
  update();
  redrawList();
}

async function openHistory(doc, textArea, onChange) {
  const dlg = $('#historyDialog');
  const list = $('#revList');
  $('#revText').hidden = true;
  $('#revActions').hidden = true;
  $('#revHint').hidden = false;
  list.replaceChildren(el('li', { class: 'loading', text: 'กำลังโหลด…' }));
  dlg.showModal();
  let revisions;
  try {
    ({ revisions } = await call('revisions', { id: doc.id }));
  } catch (err) {
    list.replaceChildren(el('li', { class: 'form-error', text: err.message }));
    return;
  }
  let chosen = null;
  list.replaceChildren(...revisions.map((r, i) => el('li', {}, el('button', {
    type: 'button',
    onclick: async e => {
      for (const b of list.querySelectorAll('button')) b.removeAttribute('aria-current');
      e.currentTarget.setAttribute('aria-current', 'true');
      $('#revHint').hidden = true;
      $('#revText').hidden = false;
      $('#revText').textContent = 'กำลังโหลด…';
      try {
        ({ revision: chosen } = await call('revision', { revision_id: r.id }));
        $('#revText').textContent = chosen.content;
        $('#revActions').hidden = false;
      } catch (err) {
        $('#revText').textContent = err.message;
      }
    },
  }, el('span', { text: `${thaiDateTime(r.saved_at)}${i === 0 ? ' (ฉบับปัจจุบัน)' : ''}` }), el('small', { text: r.saved_by || '' })))));
  if (!revisions.length) list.replaceChildren(el('li', { class: 'empty', text: 'ยังไม่มีประวัติ' }));

  $('#revUse').onclick = () => {
    if (!chosen) return;
    textArea.value = chosen.content;
    onChange();
    dlg.close();
    toast('นำฉบับเก่ามาไว้ในช่องแก้ไขแล้ว กด "บันทึก" เพื่อใช้ฉบับนี้');
  };
}
// ---------------- create a draft from a PDF ----------------
// ---------- drafts being read in the background ----------
// The AI reading runs in its own request (draftRun) and stores the result on the server,
// so it keeps going while staff work on other pages; this page only polls the status.
let draftList = [];
let draftPoll = null;
const draftSeen = new Map();  // id → last status shown, to announce each finished draft once

function runDraft(draftId) {
  draftSeen.set(draftId, 'reading');
  call('draftRun', { id: draftId }).catch(() => {}).finally(refreshDrafts);
  refreshDrafts();
}

async function refreshDrafts() {
  if (!auth) return;
  try {
    ({ drafts: draftList } = await call('drafts'));
  } catch { return; }
  for (const d of draftList) {
    const before = draftSeen.get(d.id);
    if (before === 'reading' && d.status === 'ready') {
      toast(`ร่างจาก «${d.name}» เสร็จแล้ว`, '', { label: 'เปิดร่าง', run: () => { location.hash = `#/handbook/draft-${d.id}`; } });
    } else if (before === 'reading' && d.status === 'failed') {
      toast(`อ่าน «${d.name}» ไม่สำเร็จ: ${d.error}`, 'error');
    }
    draftSeen.set(d.id, d.status);
  }
  drawDrafts();
  clearTimeout(draftPoll);
  if (draftList.some(d => d.status === 'reading')) draftPoll = setTimeout(refreshDrafts, 5000);
}

function drawDrafts() {
  const box = document.getElementById('draftBox');
  if (!box) return;
  if (!draftList.length) { box.replaceChildren(); return; }
  const since = d => Math.max(0, Math.round((Date.now() - Date.parse(d.created_at)) / 1000));
  const open = location.hash.startsWith('#/handbook/draft-') ? location.hash.slice(17) : '';
  box.replaceChildren(
    el('h3', { class: 'draft-head', text: 'ร่างจาก PDF' }),
    el('ul', { class: 'draft-list' }, ...draftList.map(d => el('li', { class: `draft ${d.status}` },
      el('div', { class: 'draft-name', title: d.name, text: d.name }),
      el('div', { class: 'draft-state' },
        d.status === 'reading' ? el('span', { class: 'badge', text: `กำลังอ่าน… ${since(d)} วินาที` })
          : d.status === 'ready' ? el('span', { class: 'badge ok', text: 'พร้อมตรวจ' })
            : el('span', { class: 'badge off', title: d.error || '', text: 'ไม่สำเร็จ' }),
        d.status === 'ready' ? el('button', {
          class: 'btn small', type: 'button', text: String(d.id) === open ? 'เปิดอยู่' : 'เปิดร่าง', disabled: String(d.id) === open,
          onclick: () => { location.hash = `#/handbook/draft-${d.id}`; },
        }) : null,
        d.status === 'failed' ? el('button', { class: 'btn small', type: 'button', text: 'ลองใหม่', onclick: () => runDraft(d.id) }) : null,
        d.status !== 'reading' ? el('button', {
          class: 'btn small danger', type: 'button', text: 'ลบ',
          onclick: async () => {
            if (!(await confirmBox(`ลบร่างจาก «${d.name}»? (ไฟล์ PDF จะถูกลบภายหลังถ้าไม่ได้แนบกับเรื่องใด)`, 'ลบร่าง'))) return;
            try {
              await call('draftDelete', { id: d.id });
              if (String(d.id) === open) { dirty = false; location.hash = '#/handbook'; }
              refreshDrafts();
            } catch (err) { toast(err.message, 'error'); }
          },
        }) : null),
      d.status === 'failed' && d.error ? el('div', { class: 'draft-error', text: d.error }) : null))),
  );
}

// Next free number + the title, e.g. "21-ประกาศค่าธรรมเนียม-2570"
function suggestSlug(draft) {
  const next = Math.max(0, ...docs.map(d => Number((/^(\d+)-/.exec(d.slug) || [])[1]) || 0)) + 1;
  const title = docTitle(draft, 'เรื่องใหม่').replace(/[^\p{L}\p{M}\p{N}\s._-]/gu, ' ').trim().replace(/\s+/g, '-').slice(0, 60);
  return `${String(next).padStart(2, '0')}-${title}`;
}

// Uploads straight to Storage through a one-time link; returns the stored path.
async function uploadPdf(file) {
  const { path, uploadUrl } = await call('pdfUpload', { name: file.name, size: file.size });
  const up = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: file });
  if (!up.ok) throw new Error('อัปโหลดไฟล์ไม่สำเร็จ ลองใหม่อีกครั้ง');
  return path;
}

// Opens a document's source PDF. The tab is opened first so the browser does not block it as a pop-up.
async function viewPdf(docId) {
  const tab = window.open('', '_blank');
  try {
    const { url } = await call('pdfView', { id: docId });
    if (tab) tab.location = url; else location.assign(url);
  } catch (err) {
    if (tab) tab.close();
    toast(err.message, 'error');
  }
}

// Attaches (or replaces) the source PDF of a saved document without asking the AI.
function attachPdf(doc, done) {
  const input = el('input', { type: 'file', accept: 'application/pdf,.pdf' });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { toast('ไฟล์ใหญ่เกิน 20 MB', 'error'); return; }
    toast('กำลังอัปโหลด PDF…');
    try {
      const path = await uploadPdf(file);
      await call('pdfAttach', { id: doc.id, path, name: file.name });
      toast(`แนบ «${file.name}» เป็นต้นฉบับของเรื่องนี้แล้ว`);
      done();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  input.click();
}

let pdfBusy = false;
function openPdfDialog() {
  const dlg = $('#pdfDialog');
  $('#pdfFile').value = '';
  $('#pdfHint').value = '';
  $('#pdfError').hidden = true;
  $('#pdfSteps').hidden = true;
  for (const li of document.querySelectorAll('#pdfSteps li')) li.className = '';
  $('#pdfStart').disabled = false;
  dlg.showModal();
}
const closePdf = () => { if (!pdfBusy) $('#pdfDialog').close(); };
$('#pdfClose').addEventListener('click', closePdf);
$('#pdfCancel').addEventListener('click', closePdf);
$('#pdfDialog').addEventListener('cancel', e => { if (pdfBusy) e.preventDefault(); });

$('#pdfStart').addEventListener('click', async () => {
  const file = $('#pdfFile').files[0];
  const err = $('#pdfError');
  err.hidden = true;
  if (!file) { err.textContent = 'เลือกไฟล์ PDF ก่อน'; err.hidden = false; return; }
  // The AI reads at most 14 MB (MAX_AI_PDF in api/admin.js); a source PDF attached to a document may be 20 MB.
  if (file.size > 14 * 1024 * 1024) { err.textContent = 'ไฟล์ใหญ่เกิน 14 MB AI อ่านไม่ได้ แบ่งไฟล์หรือบีบอัดก่อน'; err.hidden = false; return; }
  const step = (name, state) => { document.querySelector(`#pdfSteps li[data-step="${name}"]`).className = state; };
  pdfBusy = true;
  $('#pdfStart').disabled = true;
  $('#pdfSteps').hidden = false;
  try {
    step('upload', 'active');
    const path = await uploadPdf(file);
    step('upload', 'done');
    const { draft } = await call('draftCreate', { path, name: file.name, hint: $('#pdfHint').value });
    runDraft(draft.id);
    pdfBusy = false;
    $('#pdfDialog').close();
    toast(`กำลังอ่าน «${file.name}» ในเบื้องหลัง ทำงานอื่นต่อได้เลย ระบบจะแจ้งเมื่อร่างเสร็จ`);
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
    $('#pdfStart').disabled = false;
  } finally {
    pdfBusy = false;
  }
});

for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

async function exportAll() {
  try {
    const { docs: all } = await call('exportDocs');
    const enc = new TextEncoder();
    const zip = makeZip(all.map(d => ({ name: `${d.slug}.md`, data: enc.encode(d.content.endsWith('\n') ? d.content : `${d.content}\n`) })));
    const day = new Date().toISOString().slice(0, 10);
    download(`mbs-handbook-${day}.zip`, new Blob([zip], { type: 'application/zip' }));
  } catch (err) {
    toast(err.message, 'error');
  }
}

// Every row of every table, fetched page by page (see exportRows in api/admin.js), saved as a .zip of
// SQL files that put the rows back and CSV files to read (js/table-backup.js).
const BACKUP_LABEL = 'สำรองทุกตาราง (.zip)';
async function exportTables(btn) {
  btn.disabled = true;
  try {
    const tables = {};
    for (const [name, spec] of Object.entries(schema.tables)) {
      btn.textContent = `กำลังสำรอง ${spec.label}…`;
      const rows = [];
      let after = null;
      do {
        const page = await call('exportRows', after === null ? { table: name } : { table: name, after });
        rows.push(...page.rows);
        after = page.next;
      } while (after !== null && after !== undefined);
      tables[name] = { label: spec.label, rows };
    }
    const now = new Date();
    const enc = new TextEncoder();
    const files = backupFiles(tables, { stamp: thaiDateTime(now.toISOString()) });
    const zip = makeZip(files.map(f => ({ name: f.name, data: enc.encode(f.text) })));
    download(`mbs-tables-${now.toISOString().slice(0, 10)}.zip`, new Blob([zip], { type: 'application/zip' }));
    toast('ดาวน์โหลดไฟล์สำรองแล้ว วิธีกู้คืนอยู่ใน README.txt ในไฟล์ .zip');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = BACKUP_LABEL;
  }
}

// Minimal ZIP writer (files stored uncompressed, UTF-8 names) so the backup needs no library.
function makeZip(files) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = data => {
    let c = 0xFFFFFFFF;
    for (const b of data) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  };
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);  // UTF-8 file names
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, f.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, f.data.length, true);
    cd.setUint32(24, f.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)]);
}

// ---------------- boot ----------------
if (auth?.access_token) {
  start().catch(err => showLogin(err.message));
} else {
  showLogin();
}
