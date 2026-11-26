'use strict';
// Serviços de tradução. Cada um recebe uma lista de textos e devolve a lista traduzida na mesma ordem.
const { byCode } = require('./languages');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function fetchRetry(url, opts, { retries = 4, signal } = {}) {
  let wait = 1500;
  for (let attempt = 0; ; attempt++) {
    if (signal && signal.aborted) throw new Error('cancelado');
    let res;
    try {
      res = await fetch(url, { ...opts, signal });
    } catch (e) {
      if (signal && signal.aborted) throw new Error('cancelado');
      if (attempt >= retries) throw new Error('Sem conexão com o serviço de tradução: ' + e.message);
      await sleep(wait); wait *= 2; continue;
    }
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(wait); wait *= 2; continue;
    }
    if (res.status === 401 || res.status === 403) throw new Error(`Chave de API inválida ou sem permissão (${res.status}). ${body.slice(0, 200)}`);
    if (res.status === 429) throw new Error('Limite de uso do serviço atingido. Espere alguns minutos e continue (o progresso fica salvo).');
    throw new Error(`Erro ${res.status} do serviço de tradução: ${body.slice(0, 300)}`);
  }
}

const langName = (code) => code === 'auto' ? 'the original language (detect it)' : `${byCode(code).name} (${code})`;

// ---------- Google (gratuito) ----------
const google = {
  id: 'google', name: 'Google Tradutor (grátis)', needsKey: false,
  batchChars: 1800, batchSize: 40, concurrency: 3,
  async translateOne(text, from, to, signal) {
    const tl = to === 'pt-PT' ? 'pt-PT' : to;
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetchRetry(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, { signal });
    const data = await res.json();
    return (data[0] || []).map(seg => seg[0] || '').join('');
  },
  async translateBatch(texts, from, to, opts) {
    // junta várias linhas numa requisição; se a contagem de linhas não bater, traduz uma por uma
    const joined = texts.map(t => t.replace(/\r?\n/g, ' ⟦99⟧ ')).join('\n');
    try {
      const out = (await this.translateOne(joined, from, to, opts.signal)).split('\n');
      if (out.length === texts.length) return out.map(t => t.replace(/\s*⟦\s*99\s*⟧\s*/g, '\n').trim());
    } catch (e) { if (opts.signal && opts.signal.aborted) throw e; if (/conexão|Limite/.test(e.message)) throw e; }
    const res = [];
    for (const t of texts) res.push(await this.translateOne(t, from, to, opts.signal));
    return res;
  },
};

// ---------- DeepL ----------
const deepl = {
  id: 'deepl', name: 'DeepL (chave de API)', needsKey: true,
  batchChars: 20000, batchSize: 50, concurrency: 2,
  async translateBatch(texts, from, to, opts) {
    const key = (opts.apiKey || '').trim();
    if (!key) throw new Error('Informe a chave de API do DeepL nas configurações.');
    const host = key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
    const target = byCode(to).deepl;
    if (!target) throw new Error(`O DeepL não traduz para ${byCode(to).name}. Escolha outro serviço.`);
    const body = { text: texts, target_lang: target, preserve_formatting: true };
    if (from && from !== 'auto') body.source_lang = from.split('-')[0].toUpperCase();
    const res = await fetchRetry(`${host}/v2/translate`, {
      method: 'POST',
      headers: { 'Authorization': `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, { signal: opts.signal });
    const data = await res.json();
    return data.translations.map(t => t.text);
  },
};

// ---------- Modelos de IA (Claude / OpenAI / local) ----------
function llmPrompt(texts, from, to, gameName) {
  return {
    system: `You are a professional video game localizer. Translate each string of the JSON array from ${langName(from)} into ${langName(to)}.` +
      ` The text comes from the story game "${gameName || 'unknown'}" (dialogue, narration, menu choices and UI).` +
      ' Keep the tone, character voice and meaning; make it sound natural to native players.' +
      ' Tokens like ⟦0⟧, ⟦1⟧ are game codes: keep every one of them exactly, in a sensible position.' +
      ' Keep line breaks (\\n). Do not merge, split, skip or explain strings.' +
      ' Reply with ONLY a JSON array of strings with exactly the same number of items, in the same order.',
    user: JSON.stringify(texts),
  };
}

function parseJsonArray(text, n) {
  const s = text.indexOf('['), e = text.lastIndexOf(']');
  if (s < 0 || e < s) throw new Error('A IA não devolveu uma lista JSON.');
  const arr = JSON.parse(text.slice(s, e + 1));
  if (!Array.isArray(arr) || arr.length !== n) throw new Error(`A IA devolveu ${Array.isArray(arr) ? arr.length : 0} itens em vez de ${n}.`);
  return arr.map(x => String(x));
}

async function llmBatch(callFn, texts, from, to, opts) {
  try {
    return parseJsonArray(await callFn(texts), texts.length);
  } catch (e) {
    if (opts.signal && opts.signal.aborted) throw e;
    if (/Chave|Limite|conexão|Informe/.test(e.message) || texts.length === 1) throw e;
    // divide o lote ao meio e tenta de novo
    const mid = Math.ceil(texts.length / 2);
    return [...await llmBatch(callFn, texts.slice(0, mid), from, to, opts), ...await llmBatch(callFn, texts.slice(mid), from, to, opts)];
  }
}

const claude = {
  id: 'claude', name: 'Claude (Anthropic, chave de API)', needsKey: true, defaultModel: 'claude-haiku-5-5',
  batchChars: 6000, batchSize: 40, concurrency: 3,
  async translateBatch(texts, from, to, opts) {
    const key = (opts.apiKey || '').trim();
    if (!key) throw new Error('Informe a chave de API da Anthropic nas configurações.');
    const call = async (arr) => {
      const p = llmPrompt(arr, from, to, opts.gameName);
      const res = await fetchRetry('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: opts.model || this.defaultModel, max_tokens: 8192, system: p.system, messages: [{ role: 'user', content: p.user }] }),
      }, { signal: opts.signal });
      const data = await res.json();
      return (data.content || []).map(c => c.text || '').join('');
    };
    return llmBatch(call, texts, from, to, opts);
  },
};

const openai = {
  id: 'openai', name: 'OpenAI / compatível (ChatGPT, LM Studio, Ollama)', needsKey: true, defaultModel: 'gpt-4o-mini',
  batchChars: 6000, batchSize: 40, concurrency: 3,
  async translateBatch(texts, from, to, opts) {
    const base = (opts.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const isLocal = /localhost|127\.0\.0\.1/.test(base);
    const key = (opts.apiKey || '').trim();
    if (!key && !isLocal) throw new Error('Informe a chave de API da OpenAI nas configurações (ou um endereço local, como o Ollama).');
    const call = async (arr) => {
      const p = llmPrompt(arr, from, to, opts.gameName);
      const res = await fetchRetry(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ model: opts.model || this.defaultModel, temperature: 0.3, messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }] }),
      }, { signal: opts.signal, retries: isLocal ? 1 : 4 });
      const data = await res.json();
      return data.choices?.[0]?.message?.content || '';
    };
    return llmBatch(call, texts, from, to, opts);
  },
};

// Tradutor de teste (sem internet): usado nos testes automáticos.
const pseudo = {
  id: 'pseudo', name: 'Teste (sem internet)', needsKey: false, hidden: true,
  batchChars: 100000, batchSize: 500, concurrency: 1,
  async translateBatch(texts, from, to) { return texts.map(t => `[${to}] ${t}`); },
};

const PROVIDERS = { google, deepl, claude, openai, pseudo };

module.exports = { PROVIDERS };
