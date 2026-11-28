'use strict';
// Testa que a tradução nunca para: rodízio entre servidores grátis, espera quando todos pedem
// pausa, troca para o grátis quando a cota/chave do serviço pago falha e memória global.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { PROVIDERS, makeFreeChain, serviceError } = require('../src/core/translators');
const { Project } = require('../src/core/project');

const resp = (status, body, headers = {}) => ({
  ok: status === 200, status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

(async () => {
  // 1) rodízio: Google 1 e 2 pedem pausa -> Microsoft traduz
  const hits = [];
  global.fetch = async (url, o) => {
    const host = new URL(url).host;
    hits.push(host);
    if (host === 'translate.googleapis.com' || host === 'clients5.google.com') return resp(429, 'too many');
    if (host === 'edge.microsoft.com') return resp(200, 'TOKEN');
    if (host === 'api-edge.cognitive.microsofttranslator.com') {
      assert.strictEqual(o.headers.Authorization, 'Bearer TOKEN');
      assert.ok(url.includes('to=pt'));
      return resp(200, JSON.parse(o.body).map(x => ({ translations: [{ text: 'MS:' + x.Text }] })));
    }
    throw new Error('host inesperado ' + host);
  };
  const out = await PROVIDERS.google.translateBatch(['Hello', 'Bye'], 'en', 'pt', {});
  assert.deepStrictEqual(out, ['MS:Hello', 'MS:Bye']);
  assert.strictEqual(PROVIDERS.google.chain.status, 'Microsoft');
  // na próxima chamada os Google estão em pausa e nem são chamados
  hits.length = 0;
  await PROVIDERS.google.translateBatch(['x'], 'en', 'pt', {});
  assert.deepStrictEqual(hits, ['api-edge.cognitive.microsofttranslator.com']);
  console.log('ok rodízio Google → Microsoft');

  // 2) Google servidor 2 (formato dict-chrome-ex)
  const chain2 = makeFreeChain([
    { id: 'a', name: 'A', batch: async () => { throw serviceError('LIMIT', 'pausa', 120); } },
    PROVIDERS.google.chain.backends[1],
  ]);
  global.fetch = async (url) => {
    const qs = new URL(url).searchParams.getAll('q');
    return resp(200, qs.map(q => [q.replace('Hello', 'Olá'), 'en']));
  };
  assert.deepStrictEqual(await chain2.translateBatch(['Hello\nthere', 'Hello'], 'auto', 'pt', {}), ['Olá\nthere', 'Olá']);
  console.log('ok Google servidor 2');

  // 3) todos em pausa -> erro LIMIT com tempo de espera (o app espera esse tempo)
  const chain3 = makeFreeChain([{ id: 'a', name: 'A', batch: async () => { throw serviceError('LIMIT', 'pausa', 7); } }]);
  await assert.rejects(chain3.translateBatch(['x'], 'en', 'pt', {}), (e) => e.code === 'LIMIT' && e.retryAfter >= 5);
  console.log('ok espera informada quando todos pausam');

  // 4) Project.translate: serviço pede pausa 2 vezes e depois funciona -> termina tudo
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-nonstop-'));
  const game = path.join(tmp, 'jogo'); fs.mkdirSync(game);
  const mkProject = (dataDir) => {
    const p = new Project({ gamePath: game, dataDir, toolsDir: tmp });
    p.extracted.set('generic', { units: ['Hello', 'Good morning', 'See you', 'Bye'].map(t => ({ key: t, text: t, kind: 'generic', selected: true })) });
    return p;
  };
  let calls = 0;
  PROVIDERS.flaky = {
    id: 'flaky', batchSize: 2, batchChars: 1000, concurrency: 1,
    async translateBatch(texts) {
      calls++;
      if (calls <= 2) throw serviceError('LIMIT', 'pausa', 1);
      if (calls === 3) throw serviceError('NET', 'caiu', 1);
      return texts.map(t => 'PT ' + t);
    },
  };
  const waits = [];
  const data1 = path.join(tmp, 'dados1');
  const r = await mkProject(data1).translate({ provider: 'flaky', target: 'pt' }, (p) => { if (p.waiting) waits.push(p.message); });
  assert.strictEqual(r.done, 4); assert.strictEqual(r.total, 4);
  assert.ok(waits.length >= 3, 'mostrou a espera na tela');
  console.log('ok tradução continua sozinha depois de pausas e queda');

  // 5) cota do serviço pago acaba -> termina com o grátis
  PROVIDERS.paid = {
    id: 'paid', batchSize: 1, batchChars: 1000, concurrency: 1, n: 0,
    async translateBatch(texts) { if (++this.n > 1) throw serviceError('QUOTA', 'acabou'); return texts.map(t => 'PAGO ' + t); },
  };
  global.fetch = async (url) => {
    const q = new URL(url).searchParams.get('q');
    return resp(200, [q.split('\n').map(s => ['GRÁTIS ' + s, s])]);
  };
  PROVIDERS.google.chain.backends.forEach(() => {});
  const fresh = makeFreeChain(PROVIDERS.google.chain.backends);
  PROVIDERS.google.chain = fresh;
  const origGoogle = PROVIDERS.google.translateBatch;
  PROVIDERS.google.translateBatch = (t, f, to, o) => fresh.translateBatch(t, f, to, o);
  const data2 = path.join(tmp, 'dados2');
  const r2 = await mkProject(data2).translate({ provider: 'paid', target: 'es' }, () => {});
  assert.strictEqual(r2.done, 4);
  assert.ok(r2.notes.some(n => /parou de responder/.test(n)), 'avisa que trocou de serviço');
  PROVIDERS.google.translateBatch = origGoogle;
  console.log('ok serviço parou → continua no grátis');

  // 6) memória global: outro jogo com as mesmas frases não chama a internet
  const game2 = path.join(tmp, 'jogo2'); fs.mkdirSync(game2);
  const p2 = new Project({ gamePath: game2, dataDir: data1, toolsDir: tmp });
  p2.extracted.set('generic', { units: ['Hello', 'Bye'].map(t => ({ key: t, text: t, kind: 'generic', selected: true })) });
  PROVIDERS.never = { id: 'never', batchSize: 10, batchChars: 1000, concurrency: 1, async translateBatch() { throw new Error('não devia chamar'); } };
  const r3 = await p2.translate({ provider: 'never', target: 'pt' }, () => {});
  assert.strictEqual(r3.done, 2);
  assert.strictEqual(p2.memory.get('pt', 'Hello'), 'PT Hello');
  console.log('ok memória global entre jogos');
})().catch((e) => { console.error(e); process.exit(1); });
