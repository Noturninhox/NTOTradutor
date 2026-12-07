'use strict';
// Protege códigos do jogo (variáveis, cores, tags) para o tradutor não estragar.

const PATTERNS = {
  rpgmaker: [
    /\\[A-Za-z]+\[[^\]]*\]/g,          // \V[1] \N[2] \C[3] \I[64]
    /\\[A-Za-z]+<[^>]*>/g,              // \fn<Arial> (plugins)
    /\\[{}.|!><^$\\]/g,                 // \{ \. \| \! \> \< \^ \$ \\
    /\\[A-Za-z]{1,3}(?![A-Za-z[])/g,    // \G \FB \FI ...
    /<[^<>\n]{1,40}>/g,                 // tags de plugins <WordWrap>
  ],
  renpy: [
    /\{\{|\}\}|\[\[/g,
    /\{[^{}\n]*\}/g,                    // {b} {/b} {w=0.5} {color=#f00}
    /\[[^\[\]\n]*\]/g,                  // [player_name]
    /%\([A-Za-z_]+\)[sd]/g,
  ],
  tyrano: [
    /\[[^\]\n]*\]/g,                    // [l] [r] [p] [ruby text=...]
    /&[A-Za-z_][\w.]*/g,                // &f.nome
  ],
  atlus: [
    /\[[FC]:[0-9A-Fa-f ]+\]|\[\[\]/g,       // [F:F1 41] códigos do jogo, [C:8140] caracteres especiais
  ],
  godot: [
    /\[img[^\]]*\][^\[]*\[\/img\]|\[url[^\]]*\]|https?:\/\/\S+/g,      // imagens e links inteiros
    /\[\/?[a-zA-Z_][^\]\n]*\]|\{[^{}\n]*\}|%[-+0-9.]*[sdifxXoc%]|\$[A-Za-z_]\w*/g,  // [b] [color=red] {nome} %s $var
  ],
  falcom: [
    /#-?\d*[A-Za-z]+(?:\[[^\]]*\]|_-?\d+)*/g,  // #E_0 #M[9] #500W #K
  ],
  generic: [
    /\$\{[^}]+\}/g, /\{\d+\}/g, /\{[A-Za-z_][\w.]*\}/g,
    /%(\d+\$)?[-+ 0#]*\d*(\.\d+)?[sdifxXc@]/g,
    /<\/?[A-Za-z][^<>\n]{0,60}>/g,      // rich text <color=red> </b> <br>
    /\\[nrt]/g,                          // \n literal
    /\[[A-Za-z_][\w.]*\]/g,             // [NOME]
    /@\w+/g,
  ],
};

const TOKEN_RE = /⟦\s*(\d+)\s*⟧/g;

function protect(text, kind = 'generic') {
  const pats = [...(PATTERNS[kind] || []), ...(kind !== 'generic' ? [/%(\d+\$)?[sd]/g] : [])];
  const found = [];
  // Marca intervalos ocupados para evitar sobreposição.
  const taken = [];
  for (const re of pats) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      const s = m.index, e = s + m[0].length;
      if (taken.some(([a, b]) => s < b && e > a)) continue;
      taken.push([s, e]);
      found.push({ s, e, v: m[0] });
    }
  }
  found.sort((a, b) => a.s - b.s);
  let out = '', last = 0;
  const codes = [];
  for (const f of found) {
    out += text.slice(last, f.s) + `⟦${codes.length}⟧`;
    codes.push(f.v);
    last = f.e;
  }
  out += text.slice(last);
  return { text: out, codes };
}

function restore(text, codes) {
  if (!codes.length) return text.replace(TOKEN_RE, '');
  const used = new Set();
  let out = text.replace(TOKEN_RE, (m, i) => {
    const n = Number(i);
    if (n < codes.length) { used.add(n); return codes[n]; }
    return '';
  });
  // códigos que o tradutor perdeu: coloca de volta (início se era início, senão no fim)
  codes.forEach((c, i) => {
    if (!used.has(i)) out = i === 0 ? c + out : out + c;
  });
  return out;
}

// Texto "só de códigos" não precisa traduzir
function hasTranslatableText(text, kind) {
  const p = protect(text, kind).text.replace(TOKEN_RE, '');
  return /\p{L}/u.test(p);
}

module.exports = { protect, restore, hasTranslatableText };
