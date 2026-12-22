'use strict';
// Teste ponta a ponta: detectar -> extrair -> traduzir (tradutor de teste) -> aplicar -> conferir -> restaurar.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const path = require('path');
const crypto = require('crypto');
const { Project, detect } = require('../src/core/project');

const FX = process.argv[2] || '/tmp/fx';
const DATA = '/tmp/nto_data';
const TOOLS = path.join(__dirname, '..', 'resources', 'tools');
fs.rmSync(DATA, { recursive: true, force: true });

const hashTree = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex'); } };
  walk(dir); return out;
};

let failures = 0;
const check = (cond, msg) => { if (!cond) { failures++; console.log('   ✗ FALHOU:', msg); } else console.log('   ✓', msg); };

async function runGame(name, expectEngine, verify) {
  const dir = path.join(FX, name);
  console.log(`\n=== ${name}`);
  const before = hashTree(dir);
  const det = detect(dir);
  console.log('   motores:', det.engines.map(e => `${e.id}(${e.score}) ${e.details}`).join(' | '));
  check(det.engines[0] && det.engines[0].id === expectEngine, `motor detectado = ${expectEngine}`);
  const p = new Project({ gamePath: dir, dataDir: DATA, toolsDir: TOOLS });
  const engines = [det.engines[0].id];
  const ex = await p.extract(engines);
  const units = ex.flatMap(r => r.units);
  ex.forEach(r => r.warnings.forEach(w => console.log('   aviso:', w)));
  console.log(`   ${units.length} textos:`, JSON.stringify(units.filter(u => u.selected).slice(0, 40).map(u => u.text)));
  const settings = { provider: 'pseudo', target: 'pt', source: 'auto' };
  if (det.engines[0].mode !== 'runtime') await p.translate(settings, () => {});
  const res = await p.apply(engines, settings);
  res.forEach(r => (r.warnings || []).forEach(w => console.log('   aviso:', w)));
  console.log('   aplicado:', res.map(r => `${r.engine}: ${r.translated}`).join(', '));
  await verify(dir, units, res);
  const n = p.restore();
  const after = hashTree(dir);
  check(JSON.stringify(before) === JSON.stringify(after), `restauração deixou a pasta idêntica ao original (${n} arquivos)`);
}

(async () => {
  await runGame('renpy_game', 'renpy', async (dir, units) => {
    const texts = units.map(u => u.text);
    check(texts.includes('Hello there, {b}[player]{/b}! Welcome to the station.'), 'fala do .rpyc RPC2');
    check(texts.includes('Legacy format line.'), 'fala do .rpyc formato antigo');
    check(texts.includes('Chapter two begins in the archive.'), 'fala de .rpyc dentro do .rpa');
    check(texts.includes('Text from a plain rpy inside the archive.') && texts.includes('Choice inside rpy'), '.rpy dentro do .rpa');
    check(texts.includes('Run away') && texts.includes('What do you do?'), 'escolhas do menu');
    check(texts.includes('Start Game'), 'texto de interface (tela)');
    check(!texts.includes('Bonjour déjà traduit'), 'ignora traduções já existentes em tl/');
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'game/nto_traducao.json'), 'utf8'));
    check(j.say['Hello there, {b}[player]{/b}! Welcome to the station.'] === '[pt] Hello there, {b}[player]{/b}! Welcome to the station.', 'tags {b} e [player] preservadas');
    check(fs.readFileSync(path.join(dir, 'game/zz_nto_traducao.rpy'), 'utf8').includes('say_menu_text_filter'), 'script de tradução instalado');
  });

  await runGame('rpgmv_game', 'rpgmv', async (dir) => {
    const map = JSON.parse(fs.readFileSync(path.join(dir, 'www/data/Map001.json'), 'utf8'));
    const list = map.events[1].pages[0].list;
    const msgs = list.filter(c => c.code === 401).map(c => c.parameters[0]);
    console.log('   mensagens:', JSON.stringify(msgs));
    check(msgs.join(' ').includes('\\N[1]') && msgs.join(' ').includes('\\C[2]'), 'códigos \\N[1] e \\C[2] preservados');
    check(msgs[0].startsWith('[pt]'), 'mensagem traduzida');
    check(list.find(c => c.code === 102).parameters[0][0] === '[pt] Yes', 'escolha traduzida');
    check(list.find(c => c.code === 402).parameters[1] === '[pt] Yes', 'ramo da escolha (402) acompanha');
    check(list.find(c => c.code === 101).parameters[4] === '[pt] Harold', 'nome do falante (MZ)');
    check(list.find(c => c.code === 355).parameters[0].includes('Do not translate'), 'script não foi mexido');
    check(map.displayName === '[pt] Old Town' && map.events[1].name === 'EV001', 'nome do mapa sim, nome interno do evento não');
    const sys = JSON.parse(fs.readFileSync(path.join(dir, 'www/data/System.json'), 'utf8'));
    check(sys.airship.bgm.name === 'Ship3' && sys.sounds[0].name === 'Cursor2', 'nomes de áudio intactos');
    check(sys.terms.messages.actionFailure === '[pt] There was no effect on %1!' && sys.elements[1] === '[pt] Fire', 'termos do sistema');
    check(sys.switches[1] === 'door_open', 'nomes de switches intactos');
    const items = JSON.parse(fs.readFileSync(path.join(dir, 'www/data/Items.json'), 'utf8'));
    check(items[1].name === '[pt] Potion' && items[1].description.startsWith('[pt]'), 'itens');
  });

  await runGame('rpgace_game', 'rpgace', async (dir) => {
    check(!fs.existsSync(path.join(dir, 'Game.rgss3a')), 'arquivo .rgss3a tirado do caminho');
    check(fs.existsSync(path.join(dir, 'Graphics/Pictures/title.png')), 'gráficos extraídos do .rgss3a');
    const { execFileSync } = require('child_process');
    const rb = `
      module RPG; class EventCommand; attr_reader :code, :parameters; end; class Event; attr_reader :pages; class Page; attr_reader :list; end; end; class Map; attr_reader :display_name, :events; end
        class Actor; attr_reader :name, :description, :face_name; end; class System; attr_reader :game_title, :terms, :switches; class Terms; attr_reader :commands; end; end; end
      class Table; def self._load(s); s; end; end
      m = Marshal.load(File.binread(ARGV[0] + "/Data/Map001.rvdata2"))
      l = m.events[1].pages[0].list
      puts m.display_name
      l.each { |c| puts "#{c.code}|#{c.parameters.inspect}|#{(c.parameters[0].encoding rescue '')}" }
      a = Marshal.load(File.binread(ARGV[0] + "/Data/Actors.rvdata2"))[1]
      puts a.name, a.description, a.face_name
      s = Marshal.load(File.binread(ARGV[0] + "/Data/System.rvdata2"))
      puts s.game_title, s.terms.commands.inspect, s.switches.inspect
      puts Marshal.load(File.binread(ARGV[0] + "/Data/Scripts.rvdata2")).inspect.length > 0`;
    const out = execFileSync('ruby', ['-e', rb, dir]).toString();
    console.log(out.split('\n').map(l => '   | ' + l).join('\n'));
    check(out.includes('[pt] Castle Gate'), 'nome do mapa (Ruby lê o arquivo gravado)');
    check(out.includes('\\\\N[1]') && out.includes('UTF-8'), 'código \\N[1] e codificação UTF-8 preservados');
    check(out.includes('[pt] Ação com acentuação.') || out.includes('acentua'), 'acentos preservados');
    check(out.includes('"[pt] Accept"'), 'escolhas');
    check(out.includes('[pt] Eric') && out.includes('Actor1'), 'ator traduzido, arquivo de rosto intacto');
    check(out.includes('[pt] Ace Quest') && out.includes('"flag_a"'), 'título traduzido, switches intactos');
  });

  await runGame('gm_game', 'gamemaker', async (dir, units) => {
    const sel = units.filter(u => u.selected).map(u => u.text);
    check(sel.includes('Hello, traveler. The bridge is out.') && sel.includes('Yes') && sel.includes('Continue'), 'textos do jogador selecionados');
    check(!sel.includes('obj_player') && !sel.includes('sounds/door.ogg'), 'nomes internos/arquivos ignorados');
    const { execFileSync } = require('child_process');
    const py = `
import struct,sys
b=open(sys.argv[1]+'/data.win','rb').read()
assert b[:4]==b'FORM' and struct.unpack_from('<I',b,4)[0]==len(b)-8, 'tamanho FORM'
pos=8; ch={}
while pos<len(b):
    n=b[pos:pos+4].decode(); s=struct.unpack_from('<I',b,pos+4)[0]; ch[n]=(pos+8,s); pos+=8+s
assert pos==len(b), 'blocos encadeados'
d,s=ch['STRG']; c=struct.unpack_from('<I',b,d)[0]
for i in range(c):
    p=struct.unpack_from('<I',b,d+4+4*i)[0]; l=struct.unpack_from('<I',b,p)[0]; print(b[p+4:p+4+l].decode(), '| nul ok' if b[p+4+l]==0 else '| SEM NUL')
ad,asz=ch['AUDO']; print('AUDO', b[ad:ad+18])`;
    const out = execFileSync('python3', ['-c', py, dir]).toString();
    console.log(out.split('\n').map(l => '   | ' + l).join('\n'));
    check(out.includes('[pt] Hello, traveler. The bridge is out. | nul ok'), 'string nova legível pela tabela STRG');
    check(out.includes('obj_player | nul ok'), 'strings internas intactas');
    check(out.includes("AUDIO-DATA"), 'áudio intacto');
  });

  await runGame('unreal_game', 'unreal', async (dir, units) => {
    const texts = units.map(u => u.text);
    check(texts.includes('Where am I? Everything is dark.') && texts.includes('New Game'), 'textos do .locres (en) dentro do .pak zlib');
    check(!texts.includes('Nouvelle partie'), 'outras línguas ignoradas');
    const patch = path.join(dir, 'Signal/Content/Paks/zzz_NTO_Traducao_P.pak');
    check(fs.existsSync(patch), 'pacote de patch criado');
    const { execFileSync } = require('child_process');
    const py = `
import struct,sys,hashlib
b=open(sys.argv[1],'rb').read()
# rodapé v3: enc(1) magic ver off size hash
f=b[-45:]; enc,magic,ver,off,size=struct.unpack_from('<BIIQQ',f,0)
assert magic==0x5A6F12E1, hex(magic)
idx=b[off:off+size]; assert hashlib.sha1(idx).digest()==f[25:45], 'hash do índice'
def fs(buf,p):
    n=struct.unpack_from('<i',buf,p)[0]; p+=4
    if n>=0: return buf[p:p+n-1].decode(), p+n
    return buf[p:p+(-n-1)*2].decode('utf-16-le'), p+(-n)*2
mount,p=fs(idx,0); cnt=struct.unpack_from('<I',idx,p)[0]; p+=4
print('ver',ver,'mount',mount,'count',cnt)
for i in range(cnt):
    name,p=fs(idx,p); o,cs,us,comp=struct.unpack_from('<QQQI',idx,p); p+=28+20; fl=idx[p]; p+=5
    data=b[o+53:o+53+us]
    assert hashlib.sha1(data).digest()==b[o+28:o+48], 'hash da entrada'
    print(name, len(data))
    # locres v2
    ao=struct.unpack_from('<q',data,17)[0]; n=struct.unpack_from('<I',data,ao)[0]; q=ao+4
    for k in range(n):
        s,q=fs(data,q); q+=4; print('  ', s)`;
    const out = execFileSync('python3', ['-c', py, patch]).toString();
    console.log(out.split('\n').map(l => '   | ' + l).join('\n'));
    check(out.includes('Signal/Content/Localization/Game/en/Game.locres') && out.includes('[pt] Where am I? Everything is dark.'), 'patch legível por leitor independente');
  });

  // no Tyrano o "[pt]" do tradutor de teste vira "(pt)": colchete solto seria lido como comando
  await runGame('tyrano_game', 'tyrano', async (dir, units) => {
    const texts = units.map(u => u.text);
    check(!texts.some(t => t.includes('should not translate')), 'iscript ignorado');
    const ks = fs.readFileSync(path.join(dir, 'data/scenario/first.ks'), 'utf8');
    console.log(ks.split('\r\n').map(l => '   | ' + l).join('\n'));
    check(ks.includes('#akane:happy'), 'falante cadastrado: liga pelo nome interno (voz e rosto preservados)');
    check(ks.includes('(pt) Good morning! Did you sleep well?[p]'), 'fala com tag [p]');
    check(ks.includes('text="(pt) Yes, very well" size=20'), 'escolha glink');
    check(ks.includes('jname="[pt] Akane"') && ks.includes('storage="akane.png"'), 'jname traduzido, arquivo intacto');
    check(ks.includes('@ptext text="(pt) Chapter One"'), 'tag @ptext');
    check(ks.includes('\r\n'), 'quebras de linha CRLF mantidas');
  });

  // Tyrano empacotado em app.asar (Electron)
  {
    const asar = require('@electron/asar');
    const src = '/tmp/asar_src';
    fs.rmSync(src, { recursive: true, force: true });
    fs.mkdirSync(path.join(src, 'data/scenario'), { recursive: true });
    fs.writeFileSync(path.join(src, 'data/scenario/scene1.ks'), '*start\n#Ren\nThe train is late again.[p]\n[glink text="Wait" target="*a"]\n');
    fs.writeFileSync(path.join(src, 'index.html'), '<html></html>');
    fs.mkdirSync(path.join(FX, 'tyrano_asar_game/resources'), { recursive: true });
    await asar.createPackage(src, path.join(FX, 'tyrano_asar_game/resources/app.asar'));
    fs.writeFileSync(path.join(FX, 'tyrano_asar_game/Game.exe'), 'MZ');
  }
  await runGame('tyrano_asar_game', 'tyrano', async (dir) => {
    const asar = require('@electron/asar');
    asar.uncacheAll();
    const ks = asar.extractFile(path.join(dir, 'resources/app.asar'), 'data/scenario/scene1.ks').toString();
    console.log('   ks no asar:', JSON.stringify(ks));
    check(ks.includes('(pt) The train is late again.[p]') && ks.includes('text="(pt) Wait"'), 'cenário dentro do app.asar traduzido');
    check(asar.extractFile(path.join(dir, 'resources/app.asar'), 'index.html').toString() === '<html></html>', 'resto do asar intacto');
  });

  await runGame('generic_game', 'generic', async (dir) => {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'lang/en.json'), 'utf8'));
    check(j.menu.start === '[pt] Start the journey' && j.dialogue[1] === '[pt] Stay close to me.', 'JSON traduzido');
    check(j.id === 'ui_main' && j.icon === 'img/icon.png', 'ids e caminhos intactos');
    const csv = fs.readFileSync(path.join(dir, 'localization/strings.csv'), 'utf8');
    console.log('   csv:', JSON.stringify(csv));
    check(csv.includes('"[pt] Hello, friend."') && csv.includes('Hola amigo'), 'CSV: só a coluna en');
    const po = fs.readFileSync(path.join(dir, 'locale/en.po'), 'utf8');
    check(po.includes('msgstr "[pt] Open the door"') && po.includes('msgstr "[pt] The night is long"'), 'PO');
  });

  await runGame('unity_game', 'unity', async (dir) => {
    check(fs.existsSync(path.join(dir, 'winhttp.dll')) && fs.existsSync(path.join(dir, 'BepInEx/core/BepInEx.dll')), 'BepInEx instalado');
    check(fs.existsSync(path.join(dir, 'BepInEx/plugins/XUnity.AutoTranslator/XUnity.AutoTranslator.Plugin.Core.dll')), 'XUnity instalado');
    const ini = fs.readFileSync(path.join(dir, 'BepInEx/config/AutoTranslatorConfig.ini'), 'utf8');
    check(/Language=pt/.test(ini) && /Endpoint=GoogleTranslateV2/.test(ini), 'configurado para português');
    // simula arquivos que o jogo gera ao rodar
    fs.mkdirSync(path.join(dir, 'BepInEx/Translation/pt/Text'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'BepInEx/Translation/pt/Text/_AutoGeneratedTranslations.txt'), 'Hello=Olá');
  });

  // Reaplicar duas vezes não pode acumular "[pt] [pt]"
  {
    const dir = path.join(FX, 'rpgmv_game');
    console.log('\n=== reaplicar tradução');
    const p = new Project({ gamePath: dir, dataDir: DATA, toolsDir: TOOLS });
    for (let i = 0; i < 2; i++) { await p.extract(['rpgmv']); await p.translate({ provider: 'pseudo', target: 'pt' }); await p.apply(['rpgmv'], { target: 'pt' }); }
    const items = JSON.parse(fs.readFileSync(path.join(dir, 'www/data/Items.json'), 'utf8'));
    check(items[1].name === '[pt] Potion', 'aplicar 2x parte sempre do original');
    p.restore();
  }

  console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
