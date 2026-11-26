"""Gera jogos falsos de cada motor para testar o NTO Tradutor (formatos reais, conteúdo mínimo)."""
import json, os, pickle, struct, sys, types, zlib, shutil, subprocess, hashlib

OUT = sys.argv[1]
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(OUT)

def w(path, data):
    path = os.path.join(OUT, path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb' if isinstance(data, bytes) else 'w', **({} if isinstance(data, bytes) else {'encoding': 'utf-8', 'newline': ''})) as f:
        f.write(data)

# ---------------- Ren'Py ----------------
renpy = types.ModuleType('renpy'); ast = types.ModuleType('renpy.ast')
sl2 = types.ModuleType('renpy.sl2'); slast = types.ModuleType('renpy.sl2.slast')
sys.modules.update({'renpy': renpy, 'renpy.ast': ast, 'renpy.sl2': sl2, 'renpy.sl2.slast': slast})

class Node:
    __slots__ = ['filename', 'linenumber', 'next']
class Say(Node):
    __slots__ = ['who', 'what', 'with_', 'interact', 'attributes']
class Menu(Node):
    __slots__ = ['items', 'set', 'with_']
class Translate(Node):
    __slots__ = ['identifier', 'language', 'block']
class Label(Node):
    __slots__ = ['name', 'block', 'parameters']
class PyExpr(str):
    def __new__(cls, s, filename, linenumber):
        self = str.__new__(cls, s); self.filename = filename; self.linenumber = linenumber; return self
    def __getnewargs__(self):
        return (str(self), self.filename, self.linenumber)
class SLDisplayable:
    def __init__(self, positional, displayable):
        self.positional = positional; self.displayable = displayable; self.keyword = []
def textbutton(): pass
for c in (Node, Say, Menu, Translate, Label, PyExpr):
    c.__module__ = 'renpy.ast'; setattr(ast, c.__name__, c)
SLDisplayable.__module__ = 'renpy.sl2.slast'; slast.SLDisplayable = SLDisplayable
textbutton.__module__ = 'renpy.sl2.slast'; textbutton.__qualname__ = 'textbutton'; slast.textbutton = textbutton

def mk(cls, **kw):
    o = cls.__new__(cls)
    for k, v in kw.items(): setattr(o, k, v)
    return o

say1 = mk(Say, filename='script.rpy', linenumber=1, who='e', what='Hello there, {b}[player]{/b}! Welcome to the station.', with_=None, interact=True, attributes=None, next=None)
say2 = mk(Say, filename='script.rpy', linenumber=2, who=None, what='The lights flicker.', with_=None, interact=True, attributes=None, next=None)
menu = mk(Menu, filename='script.rpy', linenumber=3, items=[('What do you do?', PyExpr('True', 'script.rpy', 3), None), ('Open the door', PyExpr('True', 'script.rpy', 4), [say2]), ('Run away', PyExpr('True', 'script.rpy', 5), [])], set=None, with_=None, next=None)
tl_say = mk(Say, filename='tl/french/script.rpy', linenumber=1, who='e', what='Bonjour déjà traduit', with_=None, interact=True, attributes=None, next=None)
tl = mk(Translate, filename='tl/french/script.rpy', linenumber=1, identifier='start_123', language='french', block=[tl_say], next=None)
label = mk(Label, filename='script.rpy', linenumber=0, name='start', block=[say1, menu], parameters=None, next=None)
screen = SLDisplayable([PyExpr('_("Start Game")', 'screens.rpy', 10)], textbutton)

def rpyc(stmts, proto=2):
    data = zlib.compress(pickle.dumps(({'version': 5003000, 'key': 'unlocked'}, stmts), protocol=proto))
    header = b'RENPY RPC2'
    slots = struct.pack('<III', 1, 10 + 24, len(data)) + struct.pack('<III', 0, 0, 0)
    return header + slots + data

w('renpy_game/renpy/__init__.py', '# engine\n')
w('renpy_game/game/script.rpyc', rpyc([label, tl, screen]))
w('renpy_game/game/old.rpyc', zlib.compress(pickle.dumps(({}, [mk(Say, filename='old.rpy', linenumber=1, who=None, what='Legacy format line.', with_=None, interact=True, attributes=None, next=None)]), protocol=2)))
# RPA-3.0 com um rpyc (protocolo 4) e um rpy
inner = rpyc([mk(Say, filename='ch2.rpy', linenumber=1, who='m', what='Chapter two begins in the archive.', with_=None, interact=True, attributes=None, next=None)], proto=4)
rpy_src = b'label extra:\n    m "Text from a plain rpy inside the archive."\n    menu:\n        "Choice inside rpy":\n            pass\n'
key = 0x42424242
body = b''; index = {}
off = 34
for name, data in (('ch2.rpyc', inner), ('extra.rpy', rpy_src)):
    index[name] = [(off ^ key, len(data) ^ key, b'')]
    body += data; off += len(data)
idx = zlib.compress(pickle.dumps(index, protocol=2))
hdr = ('RPA-3.0 %016x %08x\n' % (off, key)).encode()
assert len(hdr) == 34
w('renpy_game/game/archive.rpa', hdr + body + idx)

# ---------------- RPG Maker MV ----------------
mv = 'rpgmv_game/www/data/'
w('rpgmv_game/www/js/rpg_core.js', '//')
w(mv + 'System.json', json.dumps({"gameTitle": "Lost Signal", "currencyUnit": "G", "elements": ["", "Fire", "Ice"],
    "terms": {"basic": ["Level", "Lv"], "commands": ["Fight", "Escape", None], "params": ["Max HP"], "messages": {"actionFailure": "There was no effect on %1!"}},
    "switches": ["", "door_open"], "airship": {"bgm": {"name": "Ship3", "pan": 0}}, "sounds": [{"name": "Cursor2"}]}))
w(mv + 'Actors.json', json.dumps([None, {"id": 1, "name": "Harold", "nickname": "The Brave", "profile": "A young hero.", "faceName": "Actor1", "battlerName": "Actor1_1"}]))
w(mv + 'Items.json', json.dumps([None, {"id": 1, "name": "Potion", "description": "Restores 500 HP.", "iconIndex": 176}]))
w(mv + 'Map001.json', json.dumps({"displayName": "Old Town", "events": [None, {"id": 1, "name": "EV001", "pages": [{"list": [
    {"code": 101, "indent": 0, "parameters": ["Actor1", 0, 0, 2, "Harold"]},
    {"code": 401, "indent": 0, "parameters": ["Hello \\N[1], the gate is closed."]},
    {"code": 401, "indent": 0, "parameters": ["You need \\C[2]the key\\C[0] to pass."]},
    {"code": 102, "indent": 0, "parameters": [["Yes", "No"], 1, 0, 2, 0]},
    {"code": 402, "indent": 0, "parameters": [0, "Yes"]},
    {"code": 401, "indent": 1, "parameters": ["Great!"]},
    {"code": 0, "indent": 1, "parameters": []},
    {"code": 402, "indent": 0, "parameters": [1, "No"]},
    {"code": 0, "indent": 1, "parameters": []},
    {"code": 404, "indent": 0, "parameters": []},
    {"code": 355, "indent": 0, "parameters": ["$gameVariables.setValue(1, 'Do not translate')"]},
    {"code": 0, "indent": 0, "parameters": []}]}]}]}))
w(mv + 'CommonEvents.json', json.dumps([None, {"id": 1, "name": "intro", "list": [{"code": 405, "indent": 0, "parameters": ["Long ago, the world was quiet."]}, {"code": 0, "indent": 0, "parameters": []}]}]))
w(mv + 'Animations.json', json.dumps([None, {"name": "Hit Physical"}]))

# ---------------- RPG Maker VX Ace (Ruby Marshal + rgss3a) ----------------
ruby = r'''
module RPG
  class EventCommand; def initialize(c, i, p); @code = c; @indent = i; @parameters = p; end; end
  class Event; class Page; def initialize(l); @list = l; end; end; def initialize(n, p); @id = 1; @name = n; @pages = p; end; end
  class Map; def initialize(d, e); @display_name = d; @events = e; end; end
  class Actor; def initialize(n, nick, d); @id = 1; @name = n; @nickname = nick; @description = d; @face_name = "Actor1"; end; end
  class System; class Terms; def initialize; @basic = ["Level", "Lv"]; @params = ["Max HP"]; @etypes = ["Weapon"]; @commands = ["Fight", "Escape"]; end; end
    def initialize; @game_title = "Ace Quest"; @currency_unit = "G"; @elements = [nil, "Fire"]; @terms = Terms.new; @switches = [nil, "flag_a"]; end; end
end
class Table; def initialize(d); @d = d; end; def _dump(l); @d; end; def self._load(s); new(s); end; end
cmds = [RPG::EventCommand.new(101, 0, ["Actor1", 0, 0, 2]),
        RPG::EventCommand.new(401, 0, ["Welcome to Ace Quest, \\N[1]!"]),
        RPG::EventCommand.new(401, 0, ["Ação com acentuação."]),
        RPG::EventCommand.new(102, 0, [["Accept", "Refuse"], 2]),
        RPG::EventCommand.new(402, 0, [0, "Accept"]),
        RPG::EventCommand.new(0, 1, []),
        RPG::EventCommand.new(0, 0, [])]
map = RPG::Map.new("Castle Gate", {1 => RPG::Event.new("EV001", [RPG::Event::Page.new(cmds)])})
map.instance_variable_set(:@data, Table.new("\x01\x02\x03".b))
File.binwrite(ARGV[0] + "/Map001.rvdata2", Marshal.dump(map))
File.binwrite(ARGV[0] + "/Actors.rvdata2", Marshal.dump([nil, RPG::Actor.new("Eric", "Knight", "Brave knight of the realm.")]))
File.binwrite(ARGV[0] + "/System.rvdata2", Marshal.dump(RPG::System.new))
File.binwrite(ARGV[0] + "/Scripts.rvdata2", Marshal.dump([[1, "Main", Zlib::Deflate.deflate("p 'hello'")]]))
'''
tmp = os.path.join(OUT, '_ace'); os.makedirs(tmp)
with open(os.path.join(tmp, 'gen.rb'), 'w') as f: f.write("require 'zlib'\n" + ruby)
subprocess.check_call(['ruby', os.path.join(tmp, 'gen.rb'), tmp])

def rgss3a(files):
    seed = 0x1234
    key = (seed * 9 + 3) & 0xffffffff
    entries = []
    header_len = 8 + 4 + sum(16 + len(n.encode()) for n, _ in files) + 16
    off = header_len
    body = b''
    meta = b''
    for i, (name, data) in enumerate(files):
        fkey = (0xABCD0000 + i) & 0xffffffff
        nb = name.encode()
        meta += struct.pack('<IIII', off ^ key, len(data) ^ key, fkey ^ key, len(nb) ^ key)
        meta += bytes(b ^ ((key >> (8 * (j % 4))) & 0xff) for j, b in enumerate(nb))
        # dados
        k = fkey; out = bytearray(data)
        j = 0
        while j + 4 <= len(out):
            v = struct.unpack_from('<I', out, j)[0] ^ k; struct.pack_into('<I', out, j, v); k = (k * 7 + 3) & 0xffffffff; j += 4
        for m in range(len(out) - j): out[j + m] ^= (k >> (8 * m)) & 0xff
        body += bytes(out); off += len(data)
    meta += struct.pack('<IIII', 0 ^ key, 0, 0, 0)
    return b'RGSSAD\x00\x03' + struct.pack('<I', seed) + meta + body

ace_files = [('Data\\' + n, open(os.path.join(tmp, n), 'rb').read()) for n in ('Map001.rvdata2', 'Actors.rvdata2', 'System.rvdata2', 'Scripts.rvdata2')]
ace_files.append(('Graphics\\Pictures\\title.png', b'\x89PNG fake'))
w('rpgace_game/Game.rgss3a', rgss3a(ace_files))
w('rpgace_game/Game.ini', '[Game]\r\nLibrary=System\\RGSS301.dll\r\n')
shutil.rmtree(tmp)

# ---------------- GameMaker data.win ----------------
def chunk(name, data): return name.encode() + struct.pack('<I', len(data)) + data
strings = ['obj_player', 'Hello, traveler. The bridge is out.', 'spr_wall', 'Yes', 'scr_move', 'Do you want to save?', 'sounds/door.ogg', 'Continue']
def build_gm():
    head = chunk('GEN8', b'\x00' * 16) + chunk('CODE', struct.pack('<I', 1) + b'\x00' * 12)
    base = 8 + len(head) + 8  # início dos dados do STRG
    n = len(strings)
    table_len = 4 + 4 * n
    ptrs = []; body = b''
    cur = base + table_len
    for s in strings:
        b = s.encode()
        ptrs.append(cur); entry = struct.pack('<I', len(b)) + b + b'\x00'
        entry += b'\x00' * ((4 - len(entry) % 4) % 4)
        body += entry; cur += len(entry)
    strg = struct.pack('<I', n) + b''.join(struct.pack('<I', p) for p in ptrs) + body
    rest = chunk('STRG', strg) + chunk('TXTR', struct.pack('<I', 0)) + chunk('AUDO', struct.pack('<I', 1) + struct.pack('<I', 0) + b'AUDIO-DATA')
    content = head + rest
    return b'FORM' + struct.pack('<I', len(content)) + content
w('gm_game/data.win', build_gm())
w('gm_game/options.ini', '[Windows]\n')

# ---------------- Unreal (.locres + .pak v3 com zlib, gerados aqui) ----------------
MAGIC = bytes([0x0E, 0x14, 0x74, 0x75, 0x67, 0x4A, 0x03, 0xFC, 0x4A, 0x15, 0x90, 0x9D, 0xC3, 0x37, 0x7F, 0x1B])
def fstr(s):
    if s == '': return struct.pack('<i', 0)
    try:
        b = s.encode('ascii') + b'\x00'; return struct.pack('<i', len(b)) + b
    except UnicodeEncodeError:
        b = s.encode('utf-16-le') + b'\x00\x00'; return struct.pack('<i', -(len(s) + 1)) + b
def locres_v2(ns_keys):
    strings = []; idx = {}
    for ns, keys in ns_keys:
        for k, v in keys:
            if v not in idx: idx[v] = len(strings); strings.append(v)
    body = b''
    entries = sum(len(k) for _, k in ns_keys)
    body += struct.pack('<I', entries) + struct.pack('<I', len(ns_keys))
    for ns, keys in ns_keys:
        body += struct.pack('<I', 111) + fstr(ns) + struct.pack('<I', len(keys))
        for k, v in keys:
            body += struct.pack('<I', 222) + fstr(k) + struct.pack('<I', 333) + struct.pack('<i', idx[v])
    head_len = 16 + 1 + 8
    arr_off = head_len + len(body)
    arr = struct.pack('<I', len(strings)) + b''.join(fstr(s) + struct.pack('<i', 1) for s in strings)
    return MAGIC + bytes([2]) + struct.pack('<q', arr_off) + body + arr
loc = locres_v2([('Dialogue', [('D1', 'Where am I? Everything is dark.'), ('D2', 'Find the exit before the signal fades.')]), ('UI', [('Start', 'New Game'), ('Quit', 'Quit')])])
loc_fr = locres_v2([('UI', [('Start', 'Nouvelle partie')])])

def pak_v3(files, mount='../../../'):
    # entradas: zlib em um bloco (offsets absolutos, versão 3)
    out = b''; entries = []
    for name, data in files:
        comp = zlib.compress(data)
        hdr_len = 8 + 8 + 8 + 4 + 20 + 4 + 16 + 1 + 4
        start = len(out) + hdr_len
        blocks = struct.pack('<I', 1) + struct.pack('<QQ', start, start + len(comp))
        rec = struct.pack('<QQQI', 0, len(comp), len(data), 1) + hashlib.sha1(comp).digest() + blocks + b'\x00' + struct.pack('<I', 65536)
        entries.append((name, len(out), len(comp), len(data), blocks))
        out += rec + comp
    index = fstr(mount) + struct.pack('<I', len(entries))
    for name, off, csz, usz, blocks in entries:
        index += fstr(name) + struct.pack('<QQQI', off, csz, usz, 1) + b'\x00' * 20 + blocks + b'\x00' + struct.pack('<I', 65536)
    footer = b'\x00' + struct.pack('<IIQQ', 0x5A6F12E1, 3, len(out), len(index)) + hashlib.sha1(index).digest()
    return out + index + footer
w('unreal_game/Signal/Content/Paks/Signal-WindowsNoEditor.pak', pak_v3([
    ('Signal/Content/Localization/Game/en/Game.locres', loc),
    ('Signal/Content/Localization/Game/fr/Game.locres', loc_fr),
    ('Signal/Content/Maps/Level01.umap', b'binary-map-data' * 10)]))
w('unreal_game/Signal.exe', b'MZ')

# ---------------- Tyrano ----------------
w('tyrano_game/data/scenario/first.ks', '\r\n'.join([
    ';comentário', '*start', '[cm]', '#Akane:happy', 'Good morning! Did you sleep well?[p]',
    '[glink target="*yes" text="Yes, very well" size=20]', '[glink target="*no" text="Not really"]',
    '[iscript]', 'f.name = "should not translate"', '[endscript]',
    '[chara_new name="akane" storage="akane.png" jname="Akane"]', '@ptext text="Chapter One" layer=0',
    'Line with a [ruby text="kanji"]tag inside.[l][r]', '[s]']))
w('tyrano_game/tyrano/tyrano.js', '//')

# ---------------- genérico ----------------
w('generic_game/lang/en.json', json.dumps({"menu": {"start": "Start the journey", "quit": "Quit"}, "dialogue": ["I can hear something in the walls.", "Stay close to me."], "id": "ui_main", "icon": "img/icon.png"}, indent=4))
w('generic_game/localization/strings.csv', 'key,en,es\r\nintro,"Hello, friend.",Hola amigo\r\nbye,Goodbye for now,Adiós\r\n')
w('generic_game/locale/en.po', 'msgid ""\nmsgstr ""\n\nmsgid "Open the door"\nmsgstr ""\n\nmsgid "The night is long"\nmsgstr "The night is long"\n')
w('generic_game/MyGame.exe', b'MZ')

# ---------------- Unity ----------------
w('unity_game/MyUnityGame_Data/globalgamemanagers', b'unity')
w('unity_game/MyUnityGame_Data/Managed/Assembly-CSharp.dll', b'MZ')
pe = bytearray(0x100); pe[0:2] = b'MZ'; struct.pack_into('<I', pe, 0x3c, 0x80); pe[0x80:0x84] = b'PE\x00\x00'; struct.pack_into('<H', pe, 0x84, 0x8664)
w('unity_game/UnityPlayer.dll', bytes(pe))
w('unity_game/MyUnityGame.exe', bytes(pe))
print('ok', OUT)
