'use strict';
// Serviços de tradução. Cada um recebe uma lista de textos e devolve a lista traduzida na mesma ordem.
const { byCode } = require('./languages');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Erros que não são culpa do usuário: o serviço pediu pausa (LIMIT), acabou a cota (QUOTA)
// ou a internet/servidor falhou (NET). A tradução espera e continua sozinha nesses casos.
function serviceError(code, msg, retryAfter = null) {
  const e = new Error(msg); e.code = code; e.retryAfter = retryAfter; return e;
}

async function fetchRetry(url, opts, { retries = 2, signal, blockAsLimit = false } = {}) {
  let wait = 1500;
  for (let attempt = 0; ; attempt++) {
    if (signal && signal.aborted) throw new Error('cancelado');
    let res;
    try {
      res = await fetch(url, { ...opts, signal });
    } catch (e) {
      if (signal && signal.aborted) throw new Error('cancelado');
      if (attempt >= retries) throw serviceError('NET', 'Sem conexão com o serviço de tradução: ' + e.message);
      await sleep(wait); wait *= 2; continue;
    }
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    const ra = Number(res.headers && res.headers.get ? res.headers.get('retry-after') : NaN);
    const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(retryAfter ? Math.min(retryAfter * 1000, 15000) : wait); wait *= 2; continue;
    }
    if (res.status === 456) throw serviceError('QUOTA', 'A cota do serviço acabou.');
    if (res.status === 429 || (blockAsLimit && (res.status === 403 || res.status === 503))) throw serviceError('LIMIT', 'O serviço pediu uma pausa.', retryAfter);
    if (res.status >= 500) throw serviceError('NET', `O serviço de tradução está instável (${res.status}).`);
    if (res.status === 401 || res.status === 403) throw new Error(`Chave de API inválida ou sem permissão (${res.status}). ${body.slice(0, 200)}`);
    throw new Error(`Erro ${res.status} do serviço de tradução: ${body.slice(0, 300)}`);
  }
}

const langName = (code) => code === 'auto' ? 'the original language (detect it)' : `${byCode(code).name} (${code})`;

// ---------- Grátis: Google + Microsoft, com rodízio automático ----------
// Usa os mesmos acessos gratuitos das extensões de navegador. Quando um servidor pede pausa,
// passa para o próximo; se todos estiverem em pausa, avisa quanto tempo falta e o app espera.
const MS_CODE = { pt: 'pt', 'pt-PT': 'pt-pt', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', no: 'nb', tl: 'fil', he: 'he' };
const PROTECT_NL = (t) => t.replace(/\r?\n/g, ' ⟦99⟧ ');
const RESTORE_NL = (t) => t.replace(/\s*⟦\s*99\s*⟧\s*/g, '\n').trim();

const googleGtx = {
  id: 'google-gtx', name: 'Google',
  async one(text, from, to, signal) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetchRetry(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, { signal, retries: 1, blockAsLimit: true });
    const data = await res.json();
    return (data[0] || []).map(seg => seg[0] || '').join('');
  },
  async batch(texts, from, to, signal) {
    // junta várias linhas numa requisição; se a contagem não bater, traduz uma por uma
    const joined = texts.map(PROTECT_NL).join('\n');
    try {
      const out = (await this.one(joined, from, to, signal)).split('\n');
      if (out.length === texts.length) return out.map(RESTORE_NL);
    } catch (e) { if (e.code || /cancelado/.test(e.message)) throw e; }
    const res = [];
    for (const t of texts) res.push(RESTORE_NL(await this.one(PROTECT_NL(t), from, to, signal)));
    return res;
  },
};

const googleDict = {
  id: 'google-dict', name: 'Google (servidor 2)',
  async batch(texts, from, to, signal) {
    const qs = texts.map(t => 'q=' + encodeURIComponent(PROTECT_NL(t))).join('&');
    const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}&${qs}`;
    const res = await fetchRetry(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, { signal, retries: 1, blockAsLimit: true });
    let data = await res.json();
    if (texts.length === 1 && !Array.isArray(data[0]) && typeof data[0] !== 'string') data = [data];
    if (!Array.isArray(data) || data.length !== texts.length) throw serviceError('NET', 'Resposta inesperada do Google (servidor 2).');
    return data.map(x => RESTORE_NL(Array.isArray(x) ? String(x[0]) : String(x)));
  },
};

const microsoft = {
  id: 'microsoft', name: 'Microsoft',
  token: null, tokenAt: 0,
  async auth(signal) {
    if (this.token && Date.now() - this.tokenAt < 8 * 60 * 1000) return this.token;
    const res = await fetchRetry('https://edge.microsoft.com/translate/auth', { headers: { 'User-Agent': 'Mozilla/5.0' } }, { signal, retries: 1, blockAsLimit: true });
    this.token = (await res.text()).trim(); this.tokenAt = Date.now();
    return this.token;
  },
  async batch(texts, from, to, signal) {
    const token = await this.auth(signal);
    const params = new URLSearchParams({ 'api-version': '3.0', to: MS_CODE[to] || to, textType: 'plain' });
    if (from && from !== 'auto') params.set('from', MS_CODE[from] || from);
    const res = await fetchRetry(`https://api-edge.cognitive.microsofttranslator.com/translate?${params}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0' },
      body: JSON.stringify(texts.map(t => ({ Text: t }))),
    }, { signal, retries: 1, blockAsLimit: true }).catch((e) => { if (e.code === 'LIMIT') this.token = null; throw e; });
    const data = await res.json();
    if (!Array.isArray(data) || data.length !== texts.length) throw serviceError('NET', 'Resposta inesperada da Microsoft.');
    return data.map(d => (d.translations && d.translations[0] ? d.translations[0].text : ''));
  },
};

function makeFreeChain(backends) {
  const state = new Map(backends.map(b => [b.id, { until: 0, strikes: 0 }]));
  return {
    backends,
    status: null, // último servidor usado (para mostrar na tela)
    async translateBatch(texts, from, to, opts) {
      const tl = to;
      let lastErr = null;
      for (const b of backends) {
        const st = state.get(b.id);
        if (Date.now() < st.until) continue;
        try {
          const out = await b.batch(texts, from, tl, opts.signal);
          st.strikes = 0;
          this.status = b.name;
          return out;
        } catch (e) {
          if (!e.code) throw e; // erro de verdade (ex.: cancelado)
          lastErr = e;
          st.strikes++;
          // pausa crescente para esse servidor: 30 s, 1 min, 2 min... até 10 min
          const pause = e.retryAfter ? e.retryAfter * 1000 : Math.min(30000 * 2 ** (st.strikes - 1), 600000);
          st.until = Date.now() + pause;
        }
      }
      const next = Math.min(...[...state.values()].map(s => s.until)) - Date.now();
      throw serviceError((lastErr && lastErr.code) || 'LIMIT', 'Todos os servidores gratuitos pediram uma pausa.', Math.max(5, Math.ceil(next / 1000)));
    },
  };
}

const freeChain = makeFreeChain([googleGtx, googleDict, microsoft]);
const google = {
  id: 'google', name: 'Grátis (Google + Microsoft, automático)', needsKey: false,
  batchChars: 1800, batchSize: 40, concurrency: 3,
  translateBatch: (texts, from, to, opts) => freeChain.translateBatch(texts, from, to, opts),
  chain: freeChain,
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
    if (e.code || /Chave|Informe|cancelado/.test(e.message) || texts.length === 1) throw e;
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
      }, { signal: opts.signal, retries: isLocal ? 1 : 3 });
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

module.exports = { PROVIDERS, makeFreeChain, serviceError };
