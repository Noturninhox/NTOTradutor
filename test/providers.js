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
  // IA local (Ollama / LM Studio): sem chave; a IA devolve número errado de itens -> divide e tenta de novo
  let calls = 0;
  global.fetch = async (url, o) => {
    calls++;
    ok(url.startsWith('http://localhost:11434/v1/') && !o.headers.Authorization, 'IA local sem chave');
    const arr = JSON.parse(JSON.parse(o.body).messages[1].content);
    const out = arr.length > 2 ? arr.slice(1) : arr.map(s => s.toUpperCase());
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(out) } }] }) };
  };
  const oa = await PROVIDERS.local.translateBatch(['a', 'b', 'c', 'd'], 'en', 'pt', { baseUrl: 'http://localhost:11434/v1' });
  ok(JSON.stringify(oa) === JSON.stringify(['A', 'B', 'C', 'D']), `IA local divide lote quando erra (${calls} chamadas)`);
  // endereço de serviço pago é recusado
  let paidCalled = false;
  global.fetch = async () => { paidCalled = true; return { ok: true, json: async () => ({}) }; };
  try { await PROVIDERS.local.translateBatch(['x'], 'en', 'pt', { baseUrl: 'https://api.openai.com/v1' }); ok(false, 'aceitou endereço pago'); }
  catch (e) { ok(!paidCalled && /seu PC/.test(e.message), 'endereço de serviço pago é recusado sem chamar a internet'); }
  ok(Object.keys(PROVIDERS).filter(k => k !== 'pseudo').join() === 'google,local', 'só serviços grátis: ' + Object.keys(PROVIDERS).join());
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
