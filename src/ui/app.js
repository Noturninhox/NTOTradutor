'use strict';
/* global nto */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  init: null, config: {}, game: null, engines: [], summary: null, busy: false,
  review: { page: 0, pageSize: 100, total: 0 },
};

const PROVIDER_HINTS = {
  google: 'Grátis e sem cadastro. Usa Google e Microsoft em rodízio: se um pedir pausa, troca para o outro e, se precisar, espera sozinho e continua até terminar. Frases já traduzidas em outros jogos são reaproveitadas.',
  deepl: 'Ótima qualidade. Crie a chave grátis (500 mil caracteres/mês) em <a data-url="https://www.deepl.com/pro-api">deepl.com/pro-api</a>.',
  claude: 'Melhor para histórias: entende o contexto e o tom dos personagens. Chave em <a data-url="https://console.anthropic.com/">console.anthropic.com</a> (pago por uso).',
  openai: 'ChatGPT com chave paga, ou um modelo local gratuito no seu PC (Ollama / LM Studio) — nesse caso deixe a chave vazia e troque o endereço.',
};

// ---------- utilidades ----------
function fmtTime(s) {
  if (s == null || !isFinite(s)) return '';
  if (s < 60) return `~${Math.ceil(s)} s restantes`;
  if (s < 3600) return `~${Math.ceil(s / 60)} min restantes`;
  return `~${Math.floor(s / 3600)} h ${Math.ceil((s % 3600) / 60)} min restantes`;
}
function settings() {
  const provider = $('provider').value;
  return {
    provider, target: $('target').value, source: $('source').value,
    apiKey: $('apiKey').value, model: $('model').value.trim(), baseUrl: $('baseUrl').value.trim(),
    wrapWidth: Number($('wrapWidth').value) || 0, aesKey: $('aesKey').value.trim(),
    sourceCulture: $('gameCulture').value.trim() || undefined, unitySourceLang: $('gameCulture').value.trim() || undefined,
    gameName: state.game ? state.game.name : '',
    keepAccents: $('keepAccents').checked,
  };
}
function saveCfg() {
  const c = state.config;
  c.target = $('target').value; c.source = $('source').value; c.provider = $('provider').value;
  const cur = state.curProvider || c.provider;
  c.keys = c.keys || {}; c.keys[cur] = $('apiKey').value;
  c.models = c.models || {}; c.models[cur] = $('model').value;
  c.baseUrl = $('baseUrl').value; c.wrapWidth = $('wrapWidth').value;
  c.keepAccents = $('keepAccents').checked;
  nto.saveConfig(c);
}
function setBusy(b) {
  state.busy = b;
  ['pickFolder', 'pickFile', 'changeGame', 'restoreBtn', 'target', 'source', 'provider', 'applyReview'].forEach(id => { $(id).disabled = b; });
  document.querySelectorAll('#engineChips input, #groups input').forEach(i => { i.disabled = b; });
  $('goBtn').classList.toggle('hidden', b);
  $('cancelBtn').classList.toggle('hidden', !b);
  updateAction();
}

// ---------- navegação ----------
document.querySelectorAll('.nav').forEach(b => b.addEventListener('click', () => {
  if (b.disabled) return;
  document.querySelectorAll('.nav').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + b.dataset.page));
  if (b.dataset.page === 'review') loadUnits();
}));
document.addEventListener('click', (e) => { const a = e.target.closest('a[data-url]'); if (a) { e.preventDefault(); nto.openUrl(a.dataset.url); } });

// ---------- escolher jogo ----------
async function openGame(p) {
  if (!p || state.busy) return;
  try {
    const det = await nto.detect(p);
    state.game = det;
    state.summary = null;
    $('drop').classList.add('hidden');
    $('gameInfo').classList.remove('hidden');
    $('gameName').textContent = det.name;
    $('gamePath').textContent = det.dir;
    $('gamePath').title = det.dir;
    $('backupBanner').classList.toggle('hidden', !det.hasBackup);
    $('noEngine').classList.toggle('hidden', det.engines.length > 0);
    const main = det.engines.find(e => e.id !== 'generic');
    state.engines = main ? [main.id] : det.engines.map(e => e.id);
    renderChips();
    $('result').classList.add('hidden');
    $('progressWrap').classList.add('hidden');
    await extract();
  } catch (e) { showResult(false, e.message); }
}
function renderChips() {
  $('engineChips').innerHTML = state.game.engines.map(e => `
    <label class="chip ${state.engines.includes(e.id) ? 'on' : ''}" title="${esc(e.details || '')}">
      <input type="checkbox" value="${e.id}" ${state.engines.includes(e.id) ? 'checked' : ''}>
      <span>${esc(e.name)}</span><small>${esc(e.details || '')}</small>
    </label>`).join('');
  $('engineChips').querySelectorAll('input').forEach(i => i.addEventListener('change', async () => {
    state.engines = [...$('engineChips').querySelectorAll('input:checked')].map(x => x.value);
    renderChips();
    await extract();
  }));
}
$('pickFolder').onclick = async () => openGame(await nto.pickGame('folder'));
$('pickFile').onclick = async () => openGame(await nto.pickGame('file'));
$('changeGame').onclick = async () => openGame(await nto.pickGame('folder'));
$('openGame').onclick = () => state.game && nto.openFolder(state.game.dir);
const drop = $('drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'dragleave' && e.relatedTarget) return; drop.classList.remove('over'); }));
document.addEventListener('drop', (e) => {
  const f = e.dataTransfer.files[0];
  if (f) openGame(nto.pathForFile(f));
});

// ---------- extrair ----------
async function extract() {
  $('groups').innerHTML = ''; $('warnings').innerHTML = ''; $('runtimeInfo').classList.add('hidden');
  $('groupsEmpty').classList.add('hidden');
  if (!state.engines.length) { $('groupsEmpty').textContent = 'Marque pelo menos um motor acima.'; $('groupsEmpty').classList.remove('hidden'); state.summary = null; updateAction(); return; }
  $('groupsLoading').classList.remove('hidden');
  setBusy(true); $('cancelBtn').classList.add('hidden');
  try {
    state.summary = await nto.extract({ gamePath: state.game.dir, engines: state.engines, opts: { aesKey: $('aesKey').value.trim(), sourceCulture: $('gameCulture').value.trim() || undefined } });
    renderSummary();
    $('log').textContent = '';
  } catch (e) {
    $('warnings').innerHTML = `<div class="w">Erro ao ler o jogo: ${esc(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))}</div>`;
    state.summary = null;
  } finally {
    $('groupsLoading').classList.add('hidden');
    setBusy(false);
  }
}
function renderSummary() {
  const s = state.summary;
  $('navReview').disabled = !s || s.total === 0;
  if (s.runtime) {
    $('runtimeInfo').classList.remove('hidden');
    const u = s.info.unity || {};
    $('runtimeInfo').innerHTML = `<b>Jogo Unity (${esc(u.il2cpp ? 'IL2CPP' : 'Mono')}, ${esc(u.arch || '')}).</b><br>
      O app instala o tradutor automático (BepInEx + XUnity.AutoTranslator) dentro do jogo, já no idioma escolhido.
      Os textos são traduzidos enquanto você joga e ficam salvos.`;
  }
  $('groups').innerHTML = s.groups.map(g => `
    <label class="group">
      <input type="checkbox" data-group="${esc(g.engine + '::' + g.group)}" ${g.selected ? 'checked' : ''} ${g.selected && g.selected < g.total ? 'data-partial="1"' : ''}>
      <span class="gname" title="${esc(g.group)}">${esc(g.group)}</span>
      <span class="gcount">${g.selected < g.total ? `${g.selected} de ` : ''}${g.total.toLocaleString('pt-BR')}</span>
    </label>`).join('') + (s.total ? `<div class="totals"><b>${s.selected.toLocaleString('pt-BR')}</b> textos selecionados de ${s.total.toLocaleString('pt-BR')} encontrados</div>` : '');
  $('groups').querySelectorAll('input').forEach(i => {
    if (i.dataset.partial) i.indeterminate = true;
    i.addEventListener('change', async () => {
      state.summary = await nto.setSelected({ group: i.dataset.group, selected: i.checked });
      renderSummary();
    });
  });
  if (!s.total && !s.runtime) $('groups').innerHTML = '<div class="muted">Nenhum texto encontrado com os motores marcados.</div>';
  const notes = Object.values(s.info || {}).map(i => i && i.note).filter(Boolean);
  $('warnings').innerHTML = notes.map(n => `<div class="n">${esc(n)}</div>`).join('') + s.warnings.slice(0, 6).map(w => `<div class="w">${esc(w)}</div>`).join('') + (s.warnings.length > 6 ? `<div class="w">…e mais ${s.warnings.length - 6} avisos.</div>` : '');
  refreshGroupFilter();
  updateAction();
}
async function updateAction() {
  const s = state.summary;
  const go = $('goBtn');
  if (!state.game || !s) { $('actionTitle').textContent = 'Pronto para traduzir'; $('actionSub').textContent = state.game ? 'Marque o que deve ser traduzido.' : 'Escolha um jogo para começar.'; go.disabled = true; return; }
  if (s.runtime) {
    $('actionTitle').textContent = 'Instalar tradução no jogo';
    $('actionSub').textContent = `Idioma: ${$('target').selectedOptions[0].text}. O jogo traduz os textos sozinho enquanto roda.`;
    go.textContent = 'Instalar tradução no jogo'; go.disabled = state.busy; return;
  }
  const st = await nto.stats($('target').value);
  const missing = st.total - st.done;
  go.textContent = missing ? 'Traduzir e aplicar no jogo' : 'Aplicar no jogo';
  go.disabled = state.busy || st.total === 0;
  $('actionTitle').textContent = missing ? `${missing.toLocaleString('pt-BR')} textos para traduzir` : (st.total ? 'Tudo traduzido' : 'Nada selecionado');
  $('actionSub').textContent = st.done ? `${st.done.toLocaleString('pt-BR')} já traduzidos e salvos (não serão traduzidos de novo).` : `Para ${$('target').selectedOptions[0].text}, usando ${$('provider').selectedOptions[0].text}.`;
}

// ---------- traduzir + aplicar ----------
function showResult(ok, html) {
  const r = $('result');
  r.className = 'result ' + (ok ? 'ok' : 'err');
  r.innerHTML = html;
  r.classList.remove('hidden');
  setTimeout(() => r.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
  r.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.act === 'open') nto.openFolder(state.game.dir);
    if (b.dataset.act === 'retry') $('goBtn').click();
    if (b.dataset.act === 'review') document.querySelector('.nav[data-page=review]').click();
  }));
}
nto.on('progress', (p) => {
  $('progressWrap').classList.remove('hidden');
  const pct = p.total ? (p.done / p.total) * 100 : 0;
  $('progressFill').style.width = pct.toFixed(1) + '%';
  $('progressText').textContent = `${p.done.toLocaleString('pt-BR')} de ${p.total.toLocaleString('pt-BR')} (${pct.toFixed(0)}%)`;
  $('progressEta').textContent = fmtTime(p.eta);
  if (p.server) state.lastServer = p.server;
  if (p.waiting) {
    const w = p.waiting < 60 ? `${p.waiting} s` : `${Math.floor(p.waiting / 60)} min ${String(p.waiting % 60).padStart(2, '0')} s`;
    $('log').textContent = `${p.message} ${w}… (nada se perde: o que já foi traduzido está salvo)`;
  } else if (p.message || p.sample) {
    $('log').textContent = state.lastServer ? `Traduzindo… (${state.lastServer})` : 'Traduzindo…';
  }
  if (p.sample) $('sample').innerHTML = `<span class="muted">${esc(p.sample.from.slice(0, 90))}</span><span class="arrow">→</span>${esc(String(p.sample.to).slice(0, 90))}`;
});
nto.on('log', (m) => { $('log').textContent = m; });

async function applyNow() {
  const res = await nto.apply({ engines: state.engines, settings: settings() });
  $('log').textContent = '';
  if (!res.ok) { showResult(false, `<b>Não foi possível gravar a tradução.</b><br>${esc(res.error)}`); return false; }
  const warns = [...(state.lastNotes || []), ...res.results.flatMap(r => r.warnings || [])];
  state.lastNotes = [];
  const n = res.results.reduce((a, r) => a + (r.translated || 0), 0);
  const installed = res.results.some(r => r.installed);
  showResult(true, `<b>${installed ? 'Tradução instalada no jogo!' : `Pronto! ${n.toLocaleString('pt-BR')} textos traduzidos foram gravados no jogo.`}</b>
    <div class="muted">Abra o jogo normalmente. Os arquivos originais estão guardados — use "Restaurar original" para desfazer.</div>
    ${warns.length ? `<ul>${warns.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    <div class="row"><button class="btn small" data-act="open">Abrir pasta do jogo</button>${installed ? '' : '<button class="btn ghost small" data-act="review">Revisar textos</button>'}</div>`);
  $('backupBanner').classList.remove('hidden');
  return true;
}

$('goBtn').onclick = async () => {
  if (!state.summary) return;
  saveCfg();
  const s = settings();
  const prov = state.init.providers.find(p => p.id === s.provider) || { needsKey: false };
  if (prov.needsKey && !s.apiKey && !(s.provider === 'openai' && /localhost|127\.0\.0\.1/.test(s.baseUrl)) && !state.summary.runtime) {
    showResult(false, 'Informe a chave de API do serviço escolhido (ou use o Google Tradutor grátis).');
    return;
  }
  $('result').classList.add('hidden');
  setBusy(true);
  try {
    if (!state.summary.runtime) {
      $('progressWrap').classList.remove('hidden');
      $('sample').innerHTML = '';
      $('actionCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      $('log').textContent = 'Traduzindo…';
      const r = await nto.translate(s);
      state.lastNotes = r.notes || [];
      if (!r.ok) {
        if (r.cancelled) {
          showResult(true, `<b>Pausado.</b> ${r.done.toLocaleString('pt-BR')} de ${r.total.toLocaleString('pt-BR')} textos traduzidos e salvos. Clique de novo para continuar de onde parou, ou aplique o que já foi traduzido.
            <div class="row"><button class="btn small" data-act="retry">Continuar</button></div>`);
          $('log').textContent = '';
          return;
        }
        showResult(false, `<b>A tradução parou:</b> ${esc(r.error)}<br><span class="muted">${r.done.toLocaleString('pt-BR')} de ${r.total.toLocaleString('pt-BR')} já estão salvos.</span>
          <div class="row"><button class="btn small" data-act="retry">Tentar de novo</button></div>`);
        $('log').textContent = '';
        return;
      }
    }
    $('log').textContent = 'Gravando nos arquivos do jogo…';
    await applyNow();
  } finally { setBusy(false); }
};
$('cancelBtn').onclick = () => { nto.cancel(); $('log').textContent = 'Pausando…'; };

$('restoreBtn').onclick = async () => {
  if (!state.game) return;
  if (!confirm('Restaurar os arquivos originais do jogo? A tradução será removida do jogo (as traduções continuam salvas no app).')) return;
  const r = await nto.restore(state.game.dir);
  if (r.ok) {
    $('backupBanner').classList.add('hidden');
    showResult(true, `<b>Jogo restaurado ao original.</b> ${r.count} arquivo(s) voltaram ao estado inicial.`);
  } else showResult(false, esc(r.error));
};

// ---------- revisar ----------
function refreshGroupFilter() {
  const sel = $('groupFilter');
  const cur = sel.value;
  sel.innerHTML = '<option value="">Todos os grupos</option>' + (state.summary ? state.summary.groups.map(g => `<option value="${esc(g.engine + '::' + g.group)}">${esc(g.group)} (${g.total})</option>`).join('') : '');
  sel.value = cur;
}
let searchTimer = null;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.review.page = 0; loadUnits(); }, 250); });
$('groupFilter').onchange = () => { state.review.page = 0; loadUnits(); };
$('onlyMissing').onchange = () => { state.review.page = 0; loadUnits(); };
$('prevPage').onclick = () => { if (state.review.page > 0) { state.review.page--; loadUnits(); } };
$('nextPage').onclick = () => { if ((state.review.page + 1) * state.review.pageSize < state.review.total) { state.review.page++; loadUnits(); } };

async function loadUnits() {
  if (!state.summary) return;
  const target = $('target').value;
  const r = await nto.units({ target, search: $('search').value.trim(), group: $('groupFilter').value, onlyMissing: $('onlyMissing').checked, page: state.review.page, pageSize: state.review.pageSize });
  state.review.total = r.total;
  const pages = Math.max(1, Math.ceil(r.total / state.review.pageSize));
  $('pageInfo').textContent = `Página ${state.review.page + 1} de ${pages} · ${r.total.toLocaleString('pt-BR')} textos`;
  $('unitRows').innerHTML = r.items.map((u, i) => `
    <tr class="${u.selected ? '' : 'off'}" data-i="${i}">
      <td class="c-sel"><input type="checkbox" ${u.selected ? 'checked' : ''} title="Traduzir este texto"></td>
      <td class="orig">${esc(u.text)}<small>${esc(u.group || '')}</small></td>
      <td><textarea rows="${Math.min(6, Math.max(1, Math.ceil(u.text.length / 60)))}" placeholder="(sem tradução)">${esc(u.translation)}</textarea></td>
    </tr>`).join('') || '<tr><td colspan="3" class="muted" style="padding:20px">Nada encontrado.</td></tr>';
  $('unitRows').querySelectorAll('tr[data-i]').forEach(tr => {
    const u = r.items[Number(tr.dataset.i)];
    tr.querySelector('input').addEventListener('change', async (e) => {
      state.summary = await nto.setSelected({ keys: [u.key], selected: e.target.checked });
      tr.classList.toggle('off', !e.target.checked);
      renderSummary();
    });
    tr.querySelector('textarea').addEventListener('change', async (e) => {
      await nto.setTranslation({ target, key: u.key, value: e.target.value });
      updateAction();
    });
  });
}
$('applyReview').onclick = async () => {
  setBusy(true);
  try {
    document.querySelector('.nav[data-page=translate]').click();
    $('log').textContent = 'Gravando nos arquivos do jogo…';
    await applyNow();
  } finally { setBusy(false); }
};

// ---------- configurações ----------
function onProvider() {
  const id = $('provider').value;
  const p = state.init.providers.find(x => x.id === id) || { needsKey: false };
  $('providerHint').innerHTML = PROVIDER_HINTS[id] || '';
  $('keyField').classList.toggle('hidden', !p.needsKey);
  $('modelField').classList.toggle('hidden', !p.defaultModel);
  $('baseUrlField').classList.toggle('hidden', id !== 'openai');
  const c = state.config;
  state.curProvider = id;
  $('apiKey').value = (c.keys && c.keys[id]) || '';
  $('model').value = (c.models && c.models[id]) || p.defaultModel || '';
  updateAction();
}

(async function boot() {
  const init = state.init = await nto.init();
  state.config = init.config || {};
  $('version').textContent = 'versão ' + init.version;
  $('target').innerHTML = init.languages.map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  $('source').innerHTML = init.sourceLanguages.map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  $('provider').innerHTML = init.providers.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  const pick = (id, v, def) => { $(id).value = v || def; if (!$(id).value) $(id).value = def; };
  pick('target', state.config.target, 'pt');
  pick('source', state.config.source, 'auto');
  pick('provider', state.config.provider, 'google');
  $('baseUrl').value = state.config.baseUrl || '';
  $('wrapWidth').value = state.config.wrapWidth || 0;
  $('keepAccents').checked = !!state.config.keepAccents;
  onProvider();
  $('provider').onchange = () => { saveCfg(); onProvider(); saveCfg(); };
  $('target').onchange = () => { saveCfg(); updateAction(); if (document.querySelector('#page-review.active')) loadUnits(); };
  $('source').onchange = saveCfg;
  ['apiKey', 'model', 'baseUrl', 'wrapWidth', 'keepAccents'].forEach(id => $(id).addEventListener('change', saveCfg));
  $('toggleKey').onclick = () => { $('apiKey').type = $('apiKey').type === 'password' ? 'text' : 'password'; };
})();
