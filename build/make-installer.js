'use strict';
// Coloca ícone/nome no .exe e gera o instalador Setup.exe com o NSIS (sem precisar de Wine).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const APP = path.join(ROOT, 'dist', 'win-unpacked');
const EXE = path.join(APP, 'NTO Tradutor.exe');
const OUT = path.join(ROOT, 'dist', `NTO-Tradutor-Setup-${pkg.version}.exe`);

async function patchExe() {
  const R = await import('resedit');
  const exe = R.NtExecutable.from(fs.readFileSync(EXE), { ignoreCert: true });
  const res = R.NtExecutableResource.from(exe);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups.length ? groups[0] : { id: 1, lang: 1033 };
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, target.id, target.lang, ico.icons.map(i => i.data));
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  let vi = R.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (!vi) vi = R.Resource.VersionInfo.createEmpty();
  const langs = vi.getAllLanguagesForStringValues();
  const lang = langs[0] || { lang: 1033, codepage: 1200 };
  vi.setStringValues(lang, {
    FileDescription: 'NTO Tradutor', ProductName: 'NTO Tradutor', CompanyName: 'Noturninhox',
    LegalCopyright: `© ${new Date().getFullYear()} Noturninhox`, OriginalFilename: 'NTO Tradutor.exe', InternalName: 'NTO Tradutor',
    FileVersion: pkg.version, ProductVersion: pkg.version,
  });
  vi.setFileVersion(major, minor, patch, 0, lang.lang);
  vi.setProductVersion(major, minor, patch, 0, lang.lang);
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(EXE, Buffer.from(exe.generate()));
  console.log('ícone e versão gravados no .exe');
}

function nsi() {
  const b = (f) => path.join(__dirname, f);
  return `Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!define APPNAME "NTO Tradutor"
!define APPEXE "NTO Tradutor.exe"
!define VERSION "${pkg.version}"
!define UNINSTKEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NTOTradutor"

Name "\${APPNAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\\Programs\\NTO Tradutor"
InstallDirRegKey HKCU "Software\\NTOTradutor" "InstallDir"
RequestExecutionLevel user
BrandingText "NTO Tradutor \${VERSION}"
VIProductVersion "\${VERSION}.0"
VIAddVersionKey /LANG=1046 "ProductName" "\${APPNAME}"
VIAddVersionKey /LANG=1046 "FileDescription" "Instalador do \${APPNAME}"
VIAddVersionKey /LANG=1046 "CompanyName" "Noturninhox"
VIAddVersionKey /LANG=1046 "LegalCopyright" "Noturninhox"
VIAddVersionKey /LANG=1046 "FileVersion" "\${VERSION}"
VIAddVersionKey /LANG=1046 "ProductVersion" "\${VERSION}"

!define MUI_ICON "${b('icon.ico')}"
!define MUI_UNICON "${b('icon.ico')}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${b('installerSidebar.bmp')}"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${b('installerSidebar.bmp')}"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${b('installerHeader.bmp')}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Bem-vindo ao NTO Tradutor"
!define MUI_WELCOMEPAGE_TEXT "Este assistente vai instalar o NTO Tradutor \${VERSION} no seu computador.$\\r$\\n$\\r$\\nCom ele você traduz jogos de história para o seu idioma: o app altera os arquivos do jogo e entrega ele traduzido, guardando os originais para desfazer quando quiser.$\\r$\\n$\\r$\\nClique em Avançar para continuar."
!define MUI_FINISHPAGE_RUN "$INSTDIR\\\${APPEXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir o NTO Tradutor agora"

Var DesktopCheck
Var DesktopState

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom DesktopPageCreate DesktopPageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

Function .onInit
  StrCpy $DesktopState \${BST_CHECKED}
FunctionEnd

Function DesktopPageCreate
  !insertmacro MUI_HEADER_TEXT "Atalho na área de trabalho" "Escolha se deseja um atalho para abrir o app mais rápido."
  nsDialogs::Create 1018
  Pop $0
  \${NSD_CreateLabel} 0 0 100% 24u "Quer que o instalador crie um atalho do NTO Tradutor na sua área de trabalho?"
  Pop $0
  \${NSD_CreateCheckbox} 0 30u 100% 12u "Criar atalho na área de trabalho"
  Pop $DesktopCheck
  \${NSD_SetState} $DesktopCheck $DesktopState
  nsDialogs::Show
FunctionEnd

Function DesktopPageLeave
  \${NSD_GetState} $DesktopCheck $DesktopState
FunctionEnd

Section "Install"
  nsExec::Exec 'taskkill /IM "\${APPEXE}" /F'
  Sleep 300
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\\resources"
  File /r "${APP}/*.*"
  WriteUninstaller "$INSTDIR\\Desinstalar NTO Tradutor.exe"
  CreateShortCut "$SMPROGRAMS\\NTO Tradutor.lnk" "$INSTDIR\\\${APPEXE}" "" "$INSTDIR\\\${APPEXE}" 0
  \${If} $DesktopState == \${BST_CHECKED}
    CreateShortCut "$DESKTOP\\NTO Tradutor.lnk" "$INSTDIR\\\${APPEXE}" "" "$INSTDIR\\\${APPEXE}" 0
  \${EndIf}
  WriteRegStr HKCU "Software\\NTOTradutor" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "\${UNINSTKEY}" "DisplayName" "\${APPNAME}"
  WriteRegStr HKCU "\${UNINSTKEY}" "DisplayVersion" "\${VERSION}"
  WriteRegStr HKCU "\${UNINSTKEY}" "Publisher" "Noturninhox"
  WriteRegStr HKCU "\${UNINSTKEY}" "DisplayIcon" "$INSTDIR\\\${APPEXE}"
  WriteRegStr HKCU "\${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "\${UNINSTKEY}" "UninstallString" '"$INSTDIR\\Desinstalar NTO Tradutor.exe"'
  WriteRegDWORD HKCU "\${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "\${UNINSTKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "\${UNINSTKEY}" "EstimatedSize" ${Math.round(dirSize(APP) / 1024)}
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /IM "\${APPEXE}" /F'
  Sleep 300
  Delete "$DESKTOP\\NTO Tradutor.lnk"
  Delete "$SMPROGRAMS\\NTO Tradutor.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "\${UNINSTKEY}"
  DeleteRegKey HKCU "Software\\NTOTradutor"
SectionEnd
`;
}

function dirSize(d) {
  let s = 0;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    s += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return s;
}

(async () => {
  if (!fs.existsSync(EXE)) throw new Error('Rode antes: electron-builder --win dir --x64');
  await patchExe();
  const script = path.join(ROOT, 'dist', 'installer.nsi');
  fs.writeFileSync(script, '﻿' + nsi(), 'utf8');
  execFileSync('makensis', ['-V2', script], { stdio: 'inherit' });
  console.log('Instalador:', OUT, (fs.statSync(OUT).size / 1048576).toFixed(1) + ' MB');
})().catch(e => { console.error(e); process.exit(1); });
