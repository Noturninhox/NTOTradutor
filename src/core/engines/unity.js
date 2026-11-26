'use strict';
// Unity: instala BepInEx + XUnity.AutoTranslator já configurados com o idioma escolhido.
// Os textos são traduzidos enquanto o jogo roda e ficam salvos num arquivo de tradução dentro do jogo.
const path = require('path');
const fs = require('../fsx');
const AdmZip = require('adm-zip');

function unityInfo(ctx) {
  const root = ctx.list('', { recursive: false });
  const dataDirs = [...new Set(ctx.list('', { recursive: true, filter: f => /^[^/]+_Data\/(globalgamemanagers|data\.unity3d|mainData|Managed\/Assembly-CSharp\.dll|il2cpp_data\/)/i.test(f) }).map(f => f.split('/')[0]))];
  if (!dataDirs.length) return null;
  const dataDir = dataDirs[0];
  const exeName = dataDir.replace(/_Data$/, '') + '.exe';
  const il2cpp = root.includes('GameAssembly.dll');
  let arch = 'x64';
  const peFile = root.includes('UnityPlayer.dll') ? 'UnityPlayer.dll' : (root.includes(exeName) ? exeName : null);
  if (peFile) {
    try {
      const b = ctx.readFile(peFile);
      const pe = b.readUInt32LE(0x3c);
      arch = b.readUInt16LE(pe + 4) === 0x14c ? 'x86' : 'x64';
    } catch { /* mantém x64 */ }
  }
  return {
    dataDir, exeName, il2cpp, arch,
    hasBepInEx: ctx.exists('BepInEx/core/BepInEx.dll') || ctx.exists('BepInEx/core/BepInEx.Core.dll') || ctx.exists('BepInEx/core/BepInEx.Unity.IL2CPP.dll'),
    hasMelon: root.includes('version.dll') && ctx.list('MelonLoader', { recursive: false }).length > 0,
  };
}

function detect(ctx) {
  const i = unityInfo(ctx);
  if (!i) return null;
  return { score: 90, label: `Unity (${i.il2cpp ? 'IL2CPP' : 'Mono'}, ${i.arch})`, details: `Pasta de dados: ${i.dataDir}` };
}

async function extract(ctx) {
  const i = unityInfo(ctx);
  const warnings = [];
  if (i.il2cpp && i.arch === 'x86') warnings.push('Jogo IL2CPP 32 bits: não há BepInEx compatível incluído no app.');
  if (i.hasMelon) warnings.push('Este jogo já usa MelonLoader. Remova o MelonLoader ou instale a versão MelonLoader do XUnity.AutoTranslator manualmente.');
  return { units: [], info: i, warnings, runtime: true };
}

const ENDPOINTS = { google: 'GoogleTranslateV2', deepl: 'DeepLTranslateLegitimate', bing: 'BingTranslate' };

function configIni(opts) {
  const endpoint = ENDPOINTS[opts.provider] || 'GoogleTranslateV2';
  const from = !opts.source || opts.source === 'auto' ? (opts.unitySourceLang || 'en') : opts.source;
  const lines = [
    '[Service]', `Endpoint=${endpoint}`, 'FallbackEndpoint=GoogleTranslate', '',
    '[General]', `Language=${opts.target}`, `FromLanguage=${from}`, '',
    '[Behaviour]', 'MaxCharactersPerTranslation=2500', 'EnableUIResizing=True', 'ForceSplitTextAfterCharacters=0', '',
  ];
  if (opts.provider === 'deepl' && opts.apiKey) {
    lines.push('[DeepLLegitimate]', `ApiKey=${opts.apiKey.trim()}`, `Free=${opts.apiKey.trim().endsWith(':fx') ? 'True' : 'False'}`, '');
  }
  return lines.join('\r\n');
}

function installZip(ctx, zipPath, { overwrite = true } = {}) {
  const zip = new AdmZip(zipPath);
  let n = 0;
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue;
    const rel = e.entryName.replace(/\\/g, '/');
    if (!overwrite && fs.existsSync(ctx.abs(rel))) continue;
    ctx.writeFile(rel, e.getData());
    n++;
  }
  return n;
}

async function apply(ctx, lookup, opts = {}) {
  const i = unityInfo(ctx);
  if (i.hasMelon) throw new Error('Este jogo já usa MelonLoader; a instalação automática foi cancelada para não quebrar o jogo.');
  const tools = path.join(opts.toolsDir, 'unity');
  const warnings = [];
  if (!i.hasBepInEx) {
    ctx.trackAddedDir('BepInEx');
    let zip;
    if (i.il2cpp) {
      if (i.arch !== 'x64') throw new Error('Jogo Unity IL2CPP 32 bits não é suportado.');
      zip = 'BepInEx-Unity.IL2CPP-win-x64-6.0.0-pre.2.zip';
      warnings.push('Na primeira vez que abrir o jogo, o BepInEx prepara os arquivos e pode demorar alguns minutos. É normal.');
    } else {
      zip = i.arch === 'x86' ? 'BepInEx_win_x86_5.4.23.2.zip' : 'BepInEx_win_x64_5.4.23.2.zip';
    }
    installZip(ctx, path.join(tools, zip));
  }
  installZip(ctx, path.join(tools, i.il2cpp ? 'XUnity.AutoTranslator-BepInEx-IL2CPP-5.4.5.zip' : 'XUnity.AutoTranslator-BepInEx-5.4.5.zip'));
  ctx.writeFile('BepInEx/config/AutoTranslatorConfig.ini', Buffer.from(configIni(opts), 'utf8'));
  if (opts.provider === 'claude' || opts.provider === 'openai') {
    warnings.push('Em jogos Unity a tradução acontece dentro do jogo pelo XUnity, que não usa Claude/OpenAI; foi configurado o Google Tradutor.');
  }
  warnings.push('Os textos vão sendo traduzidos na hora em que aparecem e ficam salvos. Atalhos no jogo: ALT+T liga/desliga a tradução, ALT+0 abre o painel do tradutor.');
  return { translated: 0, warnings, installed: true };
}

module.exports = { id: 'unity', name: 'Unity', mode: 'runtime', detect, extract, apply, _internal: { configIni } };
