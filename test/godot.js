'use strict';
// Teste do suporte Godot: PCK v1 (Godot 3, embutido no .exe), v2 (Godot 4.0–4.3) e v3 (4.4+, diretório no fim),
// recurso binário com cena (PackedScene) e sub-recurso, tradução compilada (OptimizedTranslation com smaz),
// .tscn, .gd, Dialogic .dtl, Dialogue Manager .dialogue e JSON; gravação, regravação e restauração.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const assert = require('assert');
const g = require('../src/core/formats/godot');
const { GameContext } = require('../src/core/context');
const godot = require('../src/core/engines/godot');
const SMAZ = require('../src/core/formats/smaz_codebook.json');

// ---------- montador de RSRC ----------
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const ustr = (s) => { const u = Buffer.from(s + '\0', 'utf8'); return Buffer.concat([u32(u.length), u]); };
const V = {
  S: (s) => Buffer.concat([u32(5), ustr(s)]),
  INT: (n) => Buffer.concat([u32(3), u32(n)]),
  BOOL: (n) => Buffer.concat([u32(2), u32(n ? 1 : 0)]),
  VEC2: () => Buffer.concat([u32(10), Buffer.alloc(8)]),
  COLOR: () => Buffer.concat([u32(20), Buffer.alloc(16)]),
  NODEPATH: (names) => Buffer.concat([u32(22), Buffer.from([names.length, 0, 0, 0]), ...names.map(n => { const b = Buffer.from(n, 'utf8'); return Buffer.concat([u32((0x80000000 | b.length) >>> 0), b]); })]),
  OBJ: (idx) => Buffer.concat([u32(24), u32(2), u32(idx)]),
  I32: (arr) => Buffer.concat([u32(32), u32(arr.length), ...arr.map(x => { const b = Buffer.alloc(4); b.writeInt32LE(x); return b; })]),
  BYTES: (buf) => Buffer.concat([u32(31), u32(buf.length), buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]),
  PSA: (arr) => Buffer.concat([u32(34), u32(arr.length), ...arr.map(ustr)]),
  ARR: (items) => Buffer.concat([u32(30), u32(items.length), ...items]),
  DICT: (pairs) => Buffer.concat([u32(26), u32(pairs.length), ...pairs.flat()]),
};

function makeRsrc({ major = 4, fmt = 5, type, resources }) {
  // resources: [{path, type, props: [[name, valueBuf]]}] — o último é o principal
  const names = [...new Set(resources.flatMap(r => r.props.map(p => p[0])))];
  const head = [Buffer.from('RSRC'), u32(0), u32(0), u32(major), u32(major === 4 ? 3 : 1), u32(fmt), ustr(type), u64(0)];
  if (major >= 4) head.push(u32(2), u64(1234), Buffer.alloc(11 * 4)); else head.push(Buffer.alloc(14 * 4));
  head.push(u32(names.length), ...names.map(ustr), u32(0), u32(resources.length));
  const headBuf = Buffer.concat(head);
  const bodies = resources.map(r => Buffer.concat([ustr(r.type), u32(r.props.length), ...r.props.map(([n, v]) => Buffer.concat([u32(names.indexOf(n)), v]))]));
  const tableLen = resources.reduce((a, r) => a + ustr(r.path).length + 8, 0);
  let off = headBuf.length + tableLen;
  const table = resources.map((r, i) => { const t = Buffer.concat([ustr(r.path), u64(off)]); off += bodies[i].length; return t; });
  return Buffer.concat([headBuf, ...table, ...bodies, Buffer.from('RSRC')]);
}

function sceneRsrc(major = 4) {
  const names = ['Root', 'Control', 'Label', 'text', 'modulate', 'Button', 'Start', 'menu', 'Hint', 'tooltip_text', 'position', 'theme_override_styles/normal'];
  const variants = [V.S('Hello there, traveler!'), V.COLOR(), V.S('Start Game'), V.VEC2(), V.S('Press [b]Enter[/b] to begin.'), V.NODEPATH(['Root', 'Label']), V.OBJ(0)];
  const N = (n) => names.indexOf(n);
  const nodes = [
    -1, -1, N('Control'), N('Root'), -1, 0, 0,
    0, 0, N('Label'), N('Label') | (1 << 24), -1, 2, N('text'), 0, N('modulate'), 1, 0,
    0, 0, N('Button'), N('Start'), -1, 4, N('text'), 2, N('position'), 3, N('tooltip_text'), 4, N('theme_override_styles/normal'), 6, 1, N('menu'),
  ];
  return makeRsrc({
    major, type: 'PackedScene',
    resources: [
      { path: 'res://main.tscn::StyleBox_1', type: 'StyleBoxFlat', props: [['bg_color', V.COLOR()], ['corner_detail', V.INT(8)]] },
      { path: 'res://main.tscn::Resource_2', type: 'Resource', props: [['description', V.S('A quiet town by the sea.')], ['id', V.S('town_01')]] },
      {
        path: 'local://1', type: 'PackedScene',
        props: [['_bundled', V.DICT([
          [V.S('names'), V.PSA(names)], [V.S('variants'), V.ARR(variants)],
          [V.S('node_count'), V.INT(3)], [V.S('nodes'), V.I32(nodes)], [V.S('conns'), V.I32([])],
          [V.S('node_paths'), V.ARR([])], [V.S('editable_instances'), V.ARR([])], [V.S('version'), V.INT(3)],
        ])]],
      },
    ],
  });
}

// smaz simples (guloso) só para o teste
function smazCompress(s) {
  const b = Buffer.from(s, 'utf8'); const out = [];
  for (let i = 0; i < b.length;) {
    let best = -1, bl = 0;
    SMAZ.forEach((w, k) => { if (w.length > bl && b.toString('latin1', i, i + w.length) === w) { best = k; bl = w.length; } });
    if (best >= 0) { out.push(best); i += bl; } else { out.push(254, b[i]); i++; }
  }
  return Buffer.from(out);
}

function translationRsrc() {
  const e1 = Buffer.from('Continue\0');
  const e2 = smazCompress('Load the saved game\0');
  const strings = Buffer.concat([e1, e2]);
  const bt = [2, 1, 111, 0, e1.length, e1.length, 222, e1.length, e2.length, Buffer.byteLength('Load the saved game\0')];
  return makeRsrc({
    type: 'OptimizedTranslation',
    resources: [{ path: 'local://1', type: 'OptimizedTranslation', props: [['locale', V.S('en')], ['hash_table', V.I32([0])], ['bucket_table', V.I32(bt)], ['strings', V.BYTES(strings)]] }],
  });
}

const TSCN = `[gd_scene load_steps=2 format=3 uid="uid://abc"]

[ext_resource type="Script" path="res://intro.gd" id="1"]

[sub_resource type="Resource" id="Resource_1"]
script = ExtResource("1")
lines = [{"speaker": "Lia", "text": "The light across the street is on again."}, {"speaker": "Lia", "text": "Who lives there?"}]
id = "intro_01"

[node name="Intro" type="Control"]
script = ExtResource("1")

[node name="Title" type="Label" parent="."]
text = "A Luz da \\"Janela\\"
da Frente"
theme_override_colors/font_color = Color(1, 1, 1, 1)
`;

const GD = `extends Control
# "Comentário com aspas" não deve entrar
var greeting = "Welcome to the village!"
var state = "idle"
func _ready():
\tif state == "Game Over":
\t\tpass
\tvar n = get_node("Panel/Label")
\tdialog.append("Who goes there?")
\tif Input.is_action_pressed("ui accept"):
\t\tprint("Debug")
\t$Label.text = 'It\\'s late, go to sleep.'
`;

const DTL = `join Lia (happy) center
Lia (happy): I can't sleep again.
- Look outside [if {Night} > 1]
\tLia: The light is on.
- Go back to bed
[background arg="res://bg.png"]
jump ending
Everything is quiet.
`;

const DIALOGUE = `~ start
Nathan: Hi there! [#greeting]
- First choice => next
- Second choice
=> END
`;

const JSON_DATA = JSON.stringify({ id: 'quest_01', lines: [{ speaker: 'Ann', text: 'Good morning, sunshine!' }], icon: 'res://icon.png' }, null, 2);

// ---------- montador de PCK ----------
function makePck(files, { version = 2, absoluteBase = 0 } = {}) {
  const align = 16;
  const pad = (n) => (align - (n % align)) % align;
  const entries = files.map(([p, data]) => ({ p: 'res://' + p, data, ofs: 0 }));
  const dirOf = (base) => Buffer.concat([u32(entries.length), ...entries.map(e => {
    const pb = Buffer.from(e.p, 'utf8'); const pp = Buffer.alloc((4 - (pb.length % 4)) % 4);
    const parts = [u32(pb.length + pp.length), pb, pp, u64(e.ofs - base), u64(e.data.length), crypto.createHash('md5').update(e.data).digest()];
    if (version >= 2) parts.push(u32(0));
    return Buffer.concat(parts);
  })]);
  const hdr = [u32(0x43504447), u32(version), u32(version === 1 ? 3 : 4), u32(version === 3 ? 4 : version === 1 ? 6 : 3), u32(0)];
  if (version >= 2) hdr.push(u32(version === 3 ? 2 : 0), u64(0));
  if (version === 3) hdr.push(u64(0));
  hdr.push(Buffer.alloc(64));
  let head = Buffer.concat(hdr);
  if (version === 3) {
    // dados primeiro, diretório no fim
    let pos = head.length + pad(head.length);
    const fileBase = pos;
    const blobs = [];
    for (const e of entries) { e.ofs = pos; blobs.push(e.data, Buffer.alloc(pad(e.data.length))); pos += e.data.length + pad(e.data.length); }
    const dir = dirOf(fileBase);
    head.writeBigUInt64LE(BigInt(fileBase), 24); head.writeBigUInt64LE(BigInt(pos), 32);
    return Buffer.concat([head, Buffer.alloc(pad(head.length)), ...blobs, dir]);
  }
  // v1/v2: diretório logo após o cabeçalho
  const dirLen = dirOf(0).length;
  let pos = head.length + dirLen; pos += pad(pos);
  const fileBase = version === 2 ? pos : 0;
  const blobs = [];
  for (const e of entries) { e.ofs = pos + absoluteBase; blobs.push(e.data, Buffer.alloc(pad(e.data.length))); pos += e.data.length + pad(e.data.length); }
  if (version === 2) head.writeBigUInt64LE(BigInt(fileBase), 24);
  const dir = dirOf(version === 2 ? fileBase : 0);
  return Buffer.concat([head, dir, Buffer.alloc(pad(head.length + dirLen)), ...blobs]);
}

const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

const FILES = () => [
  ['project.binary', Buffer.from('ECFG....')],
  ['.godot/exported/133200997/export-1-main.scn', sceneRsrc(4)],
  ['main.tscn.remap', Buffer.from('[remap]\npath="res://.godot/exported/133200997/export-1-main.scn"\n')],
  ['.godot/imported/text.en-abc.translation', translationRsrc()],
  ['intro.tscn', Buffer.from(TSCN)],
  ['intro.gd', Buffer.from(GD)],
  ['dialogic/timeline.dtl', Buffer.from(DTL)],
  ['dialogue/main.dialogue', Buffer.from(DIALOGUE)],
  ['data/quest.json', Buffer.from(JSON_DATA)],
  ['icon.png', Buffer.from('\x89PNG....')],
];

const TR = {
  'Hello there, traveler!': 'Olá, viajante!',
  'Start Game': 'Começar',
  'Press [b]Enter[/b] to begin.': 'Aperte [b]Enter[/b] para começar.',
  'A quiet town by the sea.': 'Uma cidade tranquila à beira-mar.',
  Continue: 'Continuar',
  'Load the saved game': 'Carregar o jogo salvo',
  'The light across the street is on again.': 'A luz do outro lado da rua acendeu de novo.',
  'A Luz da "Janela"\nda Frente': 'A Luz da "Janela"\nda Frente (PT)',
  'Welcome to the village!': 'Bem-vindo à vila!',
  'Who goes there?': 'Quem está aí?',
  "It's late, go to sleep.": 'Está tarde, vá dormir.',
  "I can't sleep again.": 'Não consigo dormir de novo.',
  'Look outside': 'Olhar lá fora',
  'Everything is quiet.': 'Tudo está quieto.',
  'Hi there!': 'Oi!',
  'First choice': 'Primeira escolha',
  'Good morning, sunshine!': 'Bom dia, flor do dia!',
};

function checkTranslated(read) {
  const scene = g.rsrcTexts(read('.godot/exported/133200997/export-1-main.scn'));
  const vals = scene.found.filter(f => f.node).map(f => f.node.v);
  for (const t of ['Olá, viajante!', 'Começar', 'Aperte [b]Enter[/b] para começar.', 'Uma cidade tranquila à beira-mar.']) assert.ok(vals.includes(t), 'cena: ' + t + ' em ' + JSON.stringify(vals));
  // a cena continua legível de ponta a ponta (deslocamentos internos corrigidos)
  const parsed = g.parseRsrc(read('.godot/exported/133200997/export-1-main.scn'));
  assert.deepStrictEqual(parsed.resources.map(r => r.type), ['StyleBoxFlat', 'Resource', 'PackedScene']);
  assert.strictEqual(parsed.resources[1].props.find(p => p.name === 'id').value.v, 'town_01', 'id interno intacto');
  const tr = read('.godot/imported/text.en-abc.translation');
  const t = g.rsrcTexts(tr);
  const el = g.optimizedEntries(tr, t.found[0].optimized, false).map(e => e.text);
  assert.deepStrictEqual(el, ['Continuar', 'Carregar o jogo salvo']);
  const tscn = read('intro.tscn').toString();
  assert.ok(tscn.includes('"text": "A luz do outro lado da rua acendeu de novo."') && tscn.includes('"text": "Who lives there?"') && tscn.includes('id = "intro_01"'));
  assert.ok(tscn.includes('text = "A Luz da \\"Janela\\"\nda Frente (PT)"'));
  const gds = read('intro.gd').toString();
  assert.ok(gds.includes('"Bem-vindo à vila!"') && gds.includes('"Quem está aí?"') && gds.includes("'Está tarde, vá dormir.'"));
  assert.ok(gds.includes('"Game Over"') && gds.includes('get_node("Panel/Label")') && gds.includes('"ui accept"') && gds.includes('print("Debug")') && gds.includes('"idle"'));
  const dtl = read('dialogic/timeline.dtl').toString();
  assert.ok(dtl.includes('Lia (happy): Não consigo dormir de novo.') && dtl.includes('- Olhar lá fora [if {Night} > 1]') && dtl.includes('[background arg="res://bg.png"]') && dtl.includes('jump ending') && dtl.includes('Tudo está quieto.'));
  const dlg = read('dialogue/main.dialogue').toString();
  assert.ok(dlg.includes('Nathan: Oi! [#greeting]') && dlg.includes('- Primeira escolha => next') && dlg.includes('=> END'));
  const js = JSON.parse(read('data/quest.json').toString());
  assert.strictEqual(js.lines[0].text, 'Bom dia, flor do dia!'); assert.strictEqual(js.id, 'quest_01');
}

async function runGame(tmp, name, build) {
  const game = path.join(tmp, name);
  fs.mkdirSync(game, { recursive: true });
  const { file, mode } = build(game);
  const before = sha(path.join(game, file));
  const ctx = new GameContext(game);
  const det = godot.detect(ctx);
  assert.ok(det && det.score >= 90, 'detecta Godot ' + name);
  const ex = await godot.extract(ctx);
  const texts = ex.units.map(u => u.text);
  for (const k of Object.keys(TR)) assert.ok(texts.includes(k), `${name}: extraiu "${k}"`);
  for (const k of ['town_01', 'intro_01', 'Game Over', 'Panel/Label', 'idle', 'Debug', 'res://bg.png', 'quest_01', 'Root', 'menu']) assert.ok(!texts.includes(k), `${name}: ignorou "${k}"`);
  const r = await godot.apply(ctx, (k) => TR[k]);
  assert.ok(r.files >= 7, JSON.stringify(r));
  const pck = new g.PckFile(path.join(game, file));
  assert.strictEqual(pck.mode, mode);
  const read = (p) => pck.read(pck.entries.find(e => e.path === p));
  checkTranslated(read);
  assert.ok(read('icon.png').equals(FILES().find(f => f[0] === 'icon.png')[1]), 'arquivos não tocados intactos');
  for (const e of pck.entries) assert.ok(crypto.createHash('md5').update(pck.read(e)).digest().equals(e.md5), 'md5 ok ' + e.path);
  pck.close();
  // de novo com menos traduções: parte do original
  await godot.apply(new GameContext(game), (k) => (k === 'Start Game' ? 'Iniciar' : undefined));
  const p2 = new g.PckFile(path.join(game, file));
  const vals = g.rsrcTexts(p2.read(p2.entries.find(e => e.path.endsWith('main.scn')))).found.filter(f => f.node).map(f => f.node.v);
  assert.ok(vals.includes('Iniciar') && vals.includes('Hello there, traveler!'));
  p2.close();
  new GameContext(game).restore();
  assert.strictEqual(sha(path.join(game, file)), before, name + ': restauração byte a byte');
  console.log('ok ' + name);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-godot-'));
  // formatos isolados
  const sc = sceneRsrc();
  assert.deepStrictEqual(g.rsrcTexts(sc).found.filter(f => f.node).map(f => f.node.v).sort(), ['A quiet town by the sea.', 'Hello there, traveler!', 'Press [b]Enter[/b] to begin.', 'Start Game'].sort());
  assert.strictEqual(g.smazDecompress(smazCompress('Load the saved game')), 'Load the saved game');
  console.log('ok RSRC/cena/smaz');
  // Godot 4.0–4.3: .pck separado (v2)
  await runGame(tmp, 'Godot4-pck', (game) => { fs.writeFileSync(path.join(game, 'Jogo.exe'), 'MZ fake'); fs.writeFileSync(path.join(game, 'Jogo.pck'), makePck(FILES(), { version: 2 })); return { file: 'Jogo.pck', mode: 'file' }; });
  // Godot 4.4+: diretório no fim (v3)
  await runGame(tmp, 'Godot44-pck', (game) => { fs.writeFileSync(path.join(game, 'Jogo.pck'), makePck(FILES(), { version: 3 })); return { file: 'Jogo.pck', mode: 'file' }; });
  // Godot 3: pacote embutido no .exe (v1, deslocamentos absolutos + rodapé)
  await runGame(tmp, 'Godot3-exe', (game) => {
    const stub = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(4094)]);
    const pck = makePck(FILES(), { version: 1, absoluteBase: stub.length });
    const trailer = Buffer.concat([u64(pck.length), u32(0x43504447)]);
    fs.writeFileSync(path.join(game, 'Jogo.exe'), Buffer.concat([stub, pck, trailer]));
    return { file: 'Jogo.exe', mode: 'trailer' };
  });
  // jogo com idiomas em .po (como Unfriendly Friend): a tradução vai para o en.po
  {
    const EN_PO = 'msgid ""\nmsgstr ""\n"Language: en\\n"\n\nmsgid "[shake]MENU_PLAY[/shake]"\nmsgstr "[shake]Play[/shake]"\n\nmsgid "Volume"\nmsgstr "Volume"\n';
    const ES_PO = 'msgid ""\nmsgstr ""\n"Language: es_ES\\n"\n\nmsgid "[shake]MENU_PLAY[/shake]"\nmsgstr "[shake]Jugar[/shake]"\n\n' +
      Array.from({ length: 60 }, (_, i) => `msgid "Line number ${i} of the story."\nmsgstr ""\n`).join('\n') +
      '\nmsgctxt "dialogue"\nmsgid "Mom"\nmsgstr "Mamá"\n\nmsgid ""\n"Two\\n"\n"lines here."\nmsgstr ""\n';
    const DM = '[gd_resource type="Resource" script_class="DialogueResource" format=3]\n\n[resource]\nraw_text = "~ start\nMom: Line number 1 of the story.\nMom: Not in the po file at all.\n"\nlines = {\n"1": {\n&"character": "Mom",\n&"id": "1",\n&"tags": PackedStringArray("font_size=64"),\n&"text": "Line number 1 of the story.",\n&"type": "dialogue"\n},\n"2": {\n&"character": "Mom",\n&"text": "Not in the po file at all.",\n&"type": "dialogue"\n}\n}\n';
    const files = [
      ['project.binary', Buffer.from('ECFG\0\0internationalization/locale/translations\0res://assets/l10n/en.po\0res://assets/l10n/es_ES.po\0')],
      ['assets/l10n/en.po', Buffer.from(EN_PO)], ['assets/l10n/es_ES.po', Buffer.from(ES_PO)], ['assets/l10n/tr.po', Buffer.from(ES_PO.replace('es_ES', 'tr'))],
      ['addons/dialogue_manager/l10n/en.po', Buffer.from(EN_PO.replace('Volume', 'Editor only'))],
      ['.godot/imported/home.dialogue-0123abcd.tres', Buffer.from(DM)],
      ['.godot/exported/1/export-aa-menu.scn', sceneRsrc(4)], ['scenes/menu.tscn.remap', Buffer.from('[remap]\npath="res://.godot/exported/1/export-aa-menu.scn"\n')],
      ['assets/l10n/old.en.translation', translationRsrc()],
    ];
    const game = path.join(tmp, 'GodotPo'); fs.mkdirSync(game);
    fs.writeFileSync(path.join(game, 'Jogo.pck'), makePck(files, { version: 3 }));
    const before = sha(path.join(game, 'Jogo.pck'));
    const ex = await godot.extract(new GameContext(game));
    const texts = ex.units.map(u => u.text);
    assert.ok(ex.info.po && texts.includes('[shake]Play[/shake]') && texts.includes('Line number 59 of the story.') && texts.includes('Mom') && texts.includes('Two\nlines here.'), 'textos do .po');
    assert.ok(texts.includes('Not in the po file at all.'), 'diálogo fora do .po');
    for (const t of ['Editor only', 'Hello there, traveler!', 'Continue', 'font_size=64', '~ start\nMom: Line number 1 of the story.\nMom: Not in the po file at all.\n']) assert.ok(!texts.includes(t), 'ignorou ' + t);
    await godot.apply(new GameContext(game), (k) => 'PT ' + k);
    const pck = new g.PckFile(path.join(game, 'Jogo.pck'));
    const rd = (p) => pck.read(pck.entries.find(e => e.path === p)).toString();
    const enpo = require('../src/core/formats/gettext').parsePo(rd('assets/l10n/en.po'));
    const get = (id, ctx = null) => (enpo.entries.find(e => e.id === id && e.ctx === ctx) || {}).str;
    assert.strictEqual(get('[shake]MENU_PLAY[/shake]'), 'PT [shake]Play[/shake]');
    assert.strictEqual(get('Line number 7 of the story.'), 'PT Line number 7 of the story.');
    assert.strictEqual(get('Mom', 'dialogue'), 'PT Mom');
    assert.strictEqual(get('Two\nlines here.'), 'PT Two\nlines here.');
    const dm = rd('.godot/imported/home.dialogue-0123abcd.tres');
    assert.ok(dm.includes('&"text": "Line number 1 of the story."') && dm.includes('&"text": "PT Not in the po file at all."') && dm.includes('"font_size=64"') && dm.includes('raw_text = "~ start'), 'diálogo: só o que o .po não cobre');
    assert.strictEqual(rd('assets/l10n/es_ES.po'), ES_PO, 'outros idiomas intactos');
    assert.ok(rd('.godot/exported/1/export-aa-menu.scn') === sceneRsrc(4).toString(), 'cenas intactas quando o jogo usa .po');
    pck.close();
    new GameContext(game).restore();
    assert.strictEqual(sha(path.join(game, 'Jogo.pck')), before);
    console.log('ok jogo com idiomas em .po');
  }
  // projeto solto (sem exportar)
  const proj = path.join(tmp, 'Projeto');
  for (const [p, d] of FILES()) { if (p.startsWith('.godot/imported')) continue; fs.mkdirSync(path.dirname(path.join(proj, p)), { recursive: true }); fs.writeFileSync(path.join(proj, p), d); }
  fs.writeFileSync(path.join(proj, 'project.godot'), 'config_version=5\n');
  const ctx = new GameContext(proj);
  const ex = await godot.extract(ctx);
  assert.ok(ex.units.some(u => u.text === 'Welcome to the village!'));
  await godot.apply(ctx, (k) => TR[k]);
  assert.ok(fs.readFileSync(path.join(proj, 'dialogic/timeline.dtl'), 'utf8').includes('Não consigo dormir de novo.'));
  new GameContext(proj).restore();
  assert.ok(fs.readFileSync(path.join(proj, 'dialogic/timeline.dtl'), 'utf8').includes("I can't sleep again."));
  console.log('ok projeto solto');
})().catch((e) => { console.error(e); process.exit(1); });
