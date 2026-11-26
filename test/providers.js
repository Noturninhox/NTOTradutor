'use strict';
// Testa os serviços de tradução com respostas simuladas (sem internet).
const { PROVIDERS } = require('../src/core/translators');
const ph = require('../src/core/placeholders');
let fail = 0;
const ok = (c, m) => { console.log(c ? '  ✓' : '  ✗ FALHOU:', m); if (!c) fail++; };
(async () => {
  // Google: junta linhas com \n e separa de volta
  global.fetch = async (url) => {
    const q = decodeURIComponent(new URL(url).searchParams.get('q'));
    const segs = q.split(/(?<=\n)/).map(s => [s.replace(/Hello/g, 'Olá').replace(/door/g, 'porta'), s]);
    return { ok: true, json: async () => [segs] };
  };
  const g = await PROVIDERS.google.translateBatch(['Hello ⟦0⟧', 'Open the door\nnow', 'Bye'], 'auto', 'pt', {});
  ok(JSON.stringify(g) === JSON.stringify(['Olá ⟦0⟧', 'Open the porta\nnow', 'Bye']), 'Google em lote: ' + JSON.stringify(g));
  // Claude: resposta JSON com texto em volta
  global.fetch = async (url, o) => {
    const body = JSON.parse(o.body); const arr = JSON.parse(body.messages[0].content);
    ok(o.headers['x-api-key'] === 'k' && body.model, 'Claude recebe chave e modelo');
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Aqui está:\n' + JSON.stringify(arr.map(s => 'PT:' + s)) }] }) };
  };
  const c = await PROVIDERS.claude.translateBatch(['a', 'b ⟦0⟧'], 'en', 'pt', { apiKey: 'k' });
  ok(JSON.stringify(c) === JSON.stringify(['PT:a', 'PT:b ⟦0⟧']), 'Claude devolve lista');
  // OpenAI: IA devolve número errado de itens no lote grande -> divide e tenta de novo
  let calls = 0;
  global.fetch = async (url, o) => {
    calls++; const arr = JSON.parse(JSON.parse(o.body).messages[1].content);
    const out = arr.length > 2 ? arr.slice(1) : arr.map(s => s.toUpperCase());
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(out) } }] }) };
  };
  const oa = await PROVIDERS.openai.translateBatch(['a', 'b', 'c', 'd'], 'en', 'pt', { baseUrl: 'http://localhost:11434/v1' });
  ok(JSON.stringify(oa) === JSON.stringify(['A', 'B', 'C', 'D']) && calls === 3, `OpenAI/Ollama local sem chave, divide lote quando a IA erra (${calls} chamadas)`);
  // DeepL: chave free usa api-free
  global.fetch = async (url, o) => { ok(url.startsWith('https://api-free.deepl.com') && JSON.parse(o.body).target_lang === 'PT-BR', 'DeepL free + PT-BR'); return { ok: true, json: async () => ({ translations: [{ text: 'x' }] }) }; };
  await PROVIDERS.deepl.translateBatch(['y'], 'auto', 'pt', { apiKey: 'abc:fx' });
  // Erro 401 vira mensagem clara
  global.fetch = async () => ({ ok: false, status: 401, text: async () => 'bad key' });
  try { await PROVIDERS.deepl.translateBatch(['y'], 'auto', 'pt', { apiKey: 'abc' }); ok(false, '401'); } catch (e) { ok(/Chave de API inválida/.test(e.message), 'erro 401 explicado: ' + e.message.slice(0, 50)); }
  // Placeholders
  const cases = [
    ['rpgmaker', '\\C[2]Hello\\C[0], \\N[1]! \\. Wait\\|'],
    ['renpy', '{i}Hi{/i} [player], {w=0.5}ok {{literal}}'],
    ['tyrano', 'Hi[l][r]bye [ruby text="x"]y'],
    ['generic', 'You have %d coins and {0} gems <color=red>!</color> ${name}'],
  ];
  for (const [k, t] of cases) {
    const p = ph.protect(t, k);
    const back = ph.restore(p.text.replace(/⟦(\d+)⟧/g, '⟦ $1 ⟧'), p.codes);
    ok(back === t && !/[\\{}<$%]/.test(p.text.replace(/⟦\d+⟧/g, '')), `${k}: "${p.text}"`);
  }
  const lost = ph.restore('Olá', ['\\C[2]', '\\C[0]']);
  ok(lost === '\\C[2]Olá\\C[0]', 'códigos perdidos pelo tradutor voltam: ' + lost);
  console.log(fail ? `${fail} falha(s)` : 'serviços OK');
  process.exit(fail ? 1 : 0);
})();
