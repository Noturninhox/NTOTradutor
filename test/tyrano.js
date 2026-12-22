'use strict';
// TyranoBuilder em app.asar: caminhos do Windows, nomes ligados à voz, furigana, linhas que virariam comando e ajuste do texto.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const vm = require('vm');
const Module = require('module');
const { execFileSync } = require('child_process');

// O app roda no Windows, onde path.sep é "\". Simula isso em todo o código que lê os pacotes.
const load = Module._load;
Module._load = function (name, parent, ...rest) {
  if (name === 'path' && parent && /tyrano|asar/.test(parent.filename) && !/test[\\/]/.test(parent.filename) && !Module.checking) return Object.assign({}, path, { sep: '\\' });
  return load.call(this, name, parent, ...rest);
};
const { Project, detect } = require('../src/core/project');
const { Asar } = require('../src/core/formats/asar');

(async () => {
  Module.checking = true; // daqui em diante a biblioteca oficial confere o resultado com os caminhos normais
  const asar = require('@electron/asar');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-tyrano-'));
  const src = path.join(tmp, 'src'), game = path.join(tmp, 'jogo');
  const put = (f, d) => { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.writeFileSync(path.join(src, f), d); };
  put('index.html', '<html><head><script src="./tyrano/tyrano.js"></script></head><body><div id="tyrano_base"></div></body></html>');
  put('data/scenario/system/chara_define.ks', '[chara_new  name="ユイ"  jname="ユイ"  storage="chara/2/0.png"  ]\n;[chara_new name="古い" storage="x.png"]\n[chara_new name="mika" jname="ミカ" storage="m.png"]\n');
  put('data/scenario/1.ks', [
    '*start', '[popopo type="file" chara="ユイ" storage="tik.mp3"]', '[popopo type="file" chara="シャチョウ" storage="shi.mp3"]',
    '#ユイ', '寒いっすね……[save][p]', '#ミカ:happy', 'うん。[p]', '#シャチョウ', '日本[ruby text="きゅう"]救[ruby text="やく"]薬です[p]', '#', 'ため息[p]',
    '[tb_ptext_show x="510" text="&sf.toku"]', '[glink x="350" width="90" height="46" text="試す" target="*a"]', '[mtext text="数年後" x=10]', '[iscript]', 'f.a = "日本語";', '[endscript]', ''].join('\r\n'));
  put('data/video/end.mp4', Buffer.alloc(300000, 7));
  fs.mkdirSync(path.join(game, 'resources'), { recursive: true });
  const file = path.join(game, 'resources/app.asar');
  // montado em outro processo, sem a simulação do Windows
  execFileSync(process.execPath, ['-e', 'require("@electron/asar").createPackage(process.argv[1], process.argv[2])', src, file], { cwd: path.join(__dirname, '..') });
  const original = fs.readFileSync(file);

  assert.strictEqual(detect(game).engines[0].id, 'tyrano');
  const p = new Project({ gamePath: game, dataDir: path.join(tmp, 'dados'), toolsDir: '' });
  const [r] = await p.extract(['tyrano']);
  assert.deepStrictEqual(r.warnings, []);
  const texts = r.units.map(u => u.text);
  assert.ok(texts.includes('寒いっすね……[save][p]'), 'acha os textos com caminhos do Windows');
  assert.ok(texts.includes('日本救薬です[p]'), 'furigana sai do texto que vai para a tradução');
  assert.ok(!texts.some(t => t.includes('&sf.toku') || t.includes('日本語')), 'variáveis e scripts ficam de fora');

  const tr = { 'ユイ': 'Yui', 'ミカ': 'Mika', 'シャチョウ': 'Presidente: geral', '寒いっすね……[save][p]': 'Que frio, né...[save][p]', 'うん。[p]': '@ É [mesmo].[p]', '日本救薬です[p]': 'É a Nihon Kyuuyaku[p]', 'ため息[p]': '*suspiro*[p]', '数年後': 'Anos depois', '試す': 'Experimentar "já"' };
  for (const u of r.units) { assert.ok(tr[u.text], u.text); p.setTranslation('pt', u.key, tr[u.text]); }
  for (let round = 0; round < 2; round++) await p.apply(['tyrano'], { target: 'pt' }); // traduzir de novo não acumula nada

  asar.uncacheAll();
  const get = (f) => asar.extractFile(file, f).toString();
  const ks = get('data/scenario/1.ks'), def = get('data/scenario/system/chara_define.ks');
  assert.ok(ks.includes('#ユイ\r\nQue frio, né...[save][p]'), 'nome interno do personagem fica (voz e animação)');
  assert.ok(ks.includes('#mika:happy\r\n_@ É (mesmo).[p]'), 'nome mostrado vira o interno; colchete e @ não viram comando');
  assert.ok(def.includes('name="ユイ"  jname="Yui"') && def.includes('name="mika" jname="Mika"'), 'nome mostrado traduzido');
  assert.ok(ks.includes('#Presidente geral\r\nÉ a Nihon Kyuuyaku[p]') && ks.includes('chara="Presidente geral"'), 'sem cadastro: nome e voz mudam juntos');
  assert.ok(ks.includes('chara="ユイ"'));
  assert.ok(ks.includes('_*suspiro*[p]'), 'asterisco não vira rótulo');
  assert.ok(ks.includes('text="Experimentar ”já”"') && ks.includes('text="&sf.toku"') && ks.includes('f.a = "日本語";'));
  assert.ok(ks.includes('[mtext text="Anos\u00a0depois" x=10]'), 'texto animado mantém os espaços');
  const html = get('index.html');
  assert.strictEqual(html.split('MutationObserver').length, 2, 'ajuste de texto entra uma vez só');
  new vm.Script(/<script>([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.ok(asar.extractFile(file, 'data/video/end.mp4').equals(Buffer.alloc(300000, 7)), 'resto do pacote intacto');
  // a soma de verificação do índice precisa bater com o conteúdo gravado
  const sha = (b) => require('crypto').createHash('sha256').update(b).digest('hex');
  const a = new Asar(file);
  for (const f of a.list()) assert.strictEqual(a.entries.get(f).integrity.hash, sha(a.read(f)), f);

  p.restore();
  assert.ok(fs.readFileSync(file).equals(original), 'restaurar devolve o jogo original');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('Tyrano: ok');
})().catch(e => { console.error(e); process.exit(1); });
