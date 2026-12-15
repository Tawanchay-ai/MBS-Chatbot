// LLM and embedding providers: OpenAI or Gemini, chosen by environment variables.
//   LLM_PROVIDER    = "openai" (default) | "gemini"     ใช้สำหรับ Router และการตอบ
//   EMBED_PROVIDER  = ค่าเริ่มต้นเท่ากับ LLM_PROVIDER    ใช้สำหรับ embedding (ต้องตรงกับตอน ingest)
// Called with plain fetch so the project needs no npm dependencies.

export const EMBED_DIM = 768;

export class ProviderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function env(name, fallback) {
  const v = process.env[name];
  if (v) return v;
  if (fallback !== undefined) return fallback;
  throw new ProviderError(500, `Missing environment variable ${name}`);
}

const llmProvider = () => env('LLM_PROVIDER', 'openai').toLowerCase();
const embedProvider = () => (process.env.EMBED_PROVIDER || llmProvider()).toLowerCase();

// Provider overload or hiccup (e.g. Gemini 503 "high demand") usually clears within a second or two,
// so these are retried. 429 (our own quota) is not retried: waiting a moment would not help.
const RETRY_STATUS = new Set([500, 502, 503, 504]);
const RETRY_DELAYS_MS = [700, 1800];

// signal (optional) cancels the request, e.g. when the user stops the answer and the browser disconnects.
async function post(url, headers, body, signal) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
    if (res.ok) return res;
    const detail = await res.text().catch(() => '');
    if (RETRY_STATUS.has(res.status) && attempt < RETRY_DELAYS_MS.length) {
      console.warn(`[llm] ${res.status} from ${url.split('?')[0]}, retrying (${attempt + 1})`);
      await new Promise(r => setTimeout(r, RETRY_DELAYS_MS[attempt]));
      continue;
    }
    throw new ProviderError(res.status, `${url.split('?')[0]} → ${res.status} ${detail.slice(0, 300)}`);
  }
}

// An answer with no text (e.g. blocked by the provider's safety filter, or every token spent on thinking)
// is an error, not an empty reply. reason is the provider's finish or block reason, kept for the log.
function noText(provider, reason) {
  return new ProviderError(502, `${provider} returned no text (finish reason: ${reason || 'none'})`);
}

// Reads a Server-Sent Events body and calls onData with each "data:" payload.
// A payload that is not valid JSON (onData throws SyntaxError) is skipped, so one broken piece
// does not lose the whole answer.
async function readSSE(res, handle) {
  const onData = data => {
    try { handle(data); } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      console.warn('[llm] skipped an unreadable stream line:', data.slice(0, 80));
    }
  };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith('data:')) onData(line.slice(5).trim());
    }
  }
  const rest = buffer.trim();
  if (rest.startsWith('data:')) onData(rest.slice(5).trim());
}

// ---------------- OpenAI ----------------
const OPENAI = 'https://api.openai.com/v1';
const openaiAuth = () => ({ Authorization: `Bearer ${env('OPENAI_API_KEY')}` });
const openaiModel = () => env('OPENAI_MODEL', 'gpt-4o-mini');

async function openaiJSON(system, messages, { signal } = {}) {
  const res = await post(`${OPENAI}/chat/completions`, openaiAuth(), {
    model: openaiModel(),
    temperature: 0,
    max_tokens: 400,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, ...messages],
  }, signal);
  const json = await res.json();
  return json.choices?.[0]?.message?.content || '';
}

async function openaiStream(system, messages, onDelta, { signal } = {}) {
  const res = await post(`${OPENAI}/chat/completions`, openaiAuth(), {
    model: openaiModel(),
    temperature: 0.2,
    max_tokens: 800,
    stream: true,
    messages: [{ role: 'system', content: system }, ...messages],
  }, signal);
  let full = '';
  let finish = '';
  await readSSE(res, data => {
    if (!data || data === '[DONE]') return;
    const choice = JSON.parse(data).choices?.[0];
    finish = choice?.finish_reason || finish;
    const text = choice?.delta?.content;
    if (text) { full += text; onDelta(text); }
  });
  if (!full.trim()) throw noText('OpenAI', finish);
  return full;
}

async function openaiEmbed(texts, signal) {
  const res = await post(`${OPENAI}/embeddings`, openaiAuth(), {
    model: env('OPENAI_EMBED_MODEL', 'text-embedding-3-small'),
    input: texts,
    dimensions: EMBED_DIM,
  }, signal);
  const json = await res.json();
  return json.data.sort((a, b) => a.index - b.index).map(d => d.embedding);
}

// ---------------- Gemini ----------------
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const geminiAuth = () => ({ 'x-goog-api-key': env('GEMINI_API_KEY') });
const geminiModel = () => env('GEMINI_MODEL', 'gemini-3.5-flash-lite');
const geminiContents = messages => messages.map(m => ({
  role: m.role === 'assistant' ? 'model' : 'user',
  parts: [{ text: m.content }],
}));
const geminiText = json => (json.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');

async function geminiJSON(system, messages, { signal } = {}) {
  const res = await post(`${GEMINI}/models/${geminiModel()}:generateContent`, geminiAuth(), {
    systemInstruction: { parts: [{ text: system }] },
    contents: geminiContents(messages),
    generationConfig: { temperature: 0, maxOutputTokens: 2048, responseMimeType: 'application/json' },
  }, signal);
  return geminiText(await res.json());
}

// reasoning: true turns on Gemini "thinking" for questions with several conditions.
// It costs a little more time and tokens, so simple questions skip it. GEMINI_THINKING_LEVEL=off disables it.
async function geminiStream(system, messages, onDelta, { reasoning = false, signal } = {}) {
  const level = env('GEMINI_THINKING_LEVEL', 'medium');
  const generationConfig = { temperature: 0.2, maxOutputTokens: 4096 };
  if (reasoning && level !== 'off') generationConfig.thinkingConfig = { thinkingLevel: level };
  const res = await post(`${GEMINI}/models/${geminiModel()}:streamGenerateContent?alt=sse`, geminiAuth(), {
    systemInstruction: { parts: [{ text: system }] },
    contents: geminiContents(messages),
    generationConfig,
  }, signal);
  let full = '';
  let finish = '';
  await readSSE(res, data => {
    if (!data) return;
    const json = JSON.parse(data);
    finish = json.candidates?.[0]?.finishReason || json.promptFeedback?.blockReason || finish;
    // Thought summaries (if the API ever sends them) are never shown to the user.
    const text = (json.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
    if (text) { full += text; onDelta(text); }
  });
  if (!full.trim()) throw noText('Gemini', finish);
  return full;
}

async function geminiEmbed(texts, kind, signal) {
  const model = env('GEMINI_EMBED_MODEL', 'gemini-embedding-001');
  const res = await post(`${GEMINI}/models/${model}:batchEmbedContents`, geminiAuth(), {
    requests: texts.map(text => ({
      model: `models/${model}`,
      content: { parts: [{ text }] },
      taskType: kind === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
      outputDimensionality: EMBED_DIM,
    })),
  }, signal);
  const json = await res.json();
  return json.embeddings.map(e => e.values);
}

// ---------------- Reading a PDF (admin "สร้างเรื่องจาก PDF") ----------------
// The whole file goes to the model, so scanned pages (no text layer) are read from the images.
// GEMINI_DRAFT_MODEL / OPENAI_DRAFT_MODEL may name a stronger model for this; it runs a few times a term.
async function geminiPdf(system, prompt, base64) {
  const model = env('GEMINI_DRAFT_MODEL', geminiModel());
  const res = await post(`${GEMINI}/models/${model}:generateContent`, geminiAuth(), {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'application/pdf', data: base64 } }, { text: prompt }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 32768 },
  });
  return geminiText(await res.json());
}

async function openaiPdf(system, prompt, base64, filename) {
  const res = await post(`${OPENAI}/chat/completions`, openaiAuth(), {
    model: env('OPENAI_DRAFT_MODEL', openaiModel()),
    temperature: 0,
    max_tokens: 16000,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: [
        { type: 'file', file: { filename, file_data: `data:application/pdf;base64,${base64}` } },
        { type: 'text', text: prompt },
      ] },
    ],
  });
  const json = await res.json();
  return json.choices?.[0]?.message?.content || '';
}

export function readPdf(system, prompt, base64, filename = 'document.pdf') {
  return llmProvider() === 'gemini' ? geminiPdf(system, prompt, base64) : openaiPdf(system, prompt, base64, filename);
}

// ---------------- Public API ----------------
// options.signal (optional) cancels the request: the user pressed stop, or the chat's time limit ran out.
export function chatJSON(system, messages, options = {}) {
  return llmProvider() === 'gemini' ? geminiJSON(system, messages, options) : openaiJSON(system, messages, options);
}

export function chatStream(system, messages, onDelta, options = {}) {
  return llmProvider() === 'gemini' ? geminiStream(system, messages, onDelta, options) : openaiStream(system, messages, onDelta, options);
}

// kind: "query" for questions, "document" for handbook chunks
export async function embed(texts, kind = 'query', { signal } = {}) {
  const out = [];
  for (let i = 0; i < texts.length; i += 50) {
    const batch = texts.slice(i, i + 50);
    out.push(...(embedProvider() === 'gemini' ? await geminiEmbed(batch, kind, signal) : await openaiEmbed(batch, signal)));
  }
  return out;
}

export const providerInfo = () => ({ llm: llmProvider(), embed: embedProvider() });
