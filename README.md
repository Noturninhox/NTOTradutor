# NTO Tradutor

Aplicativo para Windows que traduz jogos de história / visual novels (com escolhas) para qualquer idioma.
O app **abre a pasta do jogo, reconhece o motor, tira os textos de dentro dos arquivos, traduz e grava de volta** —
o jogo fica traduzido de verdade. Os arquivos originais ficam guardados em `NTO_Tradutor_Backup` dentro da pasta do jogo,
e o botão **Restaurar original** desfaz tudo.

## Download

Baixe o instalador mais recente em **[Releases](https://github.com/Noturninhox/NTOTradutor/releases/latest)** (`NTO-Tradutor-Setup-x.y.z.exe`), abra e siga os passos.

## Motores suportados

| Motor | Como traduz |
|---|---|
| **Ren'Py** | Lê `.rpyc` (inclusive dentro de `.rpa`) e instala `zz_nto_traducao.rpy` + `nto_traducao.json` na pasta `game` (diálogos, escolhas e textos de tela). Scripts originais não são alterados. |
| **RPG Maker MV / MZ** | Mensagens, escolhas, nomes de falante, itens, habilidades, atores e termos do sistema em `data/*.json`, com quebra de linha automática. |
| **RPG Maker XP / VX / VX Ace** | Abre `.rgssad / .rgss2a / .rgss3a`, traduz os dados (Ruby Marshal) e deixa os arquivos soltos para o jogo ler. |
| **Unity** (Mono e IL2CPP 64 bits) | Instala BepInEx + XUnity.AutoTranslator já configurados no idioma escolhido; a tradução acontece enquanto o jogo roda e fica salva. |
| **Unreal Engine 4 / 5** | Lê os `.locres` dentro dos `.pak` (v3–v11, zlib, AES opcional) e grava o patch `zzz_NTO_Traducao_P.pak`. |
| **GameMaker** | Strings do `data.win` (seleção automática do que é texto do jogador; editável na aba Revisar). |
| **TyranoBuilder / TyranoScript** | Cenários `.ks` soltos, em `app.asar` ou em `package.nw`. |
| **Qualquer outro** | Modo universal: arquivos de idioma soltos (JSON, CSV, TSV, PO, INI, XML, TXT, YAML). |

## Serviços de tradução
Google Tradutor (grátis, padrão) · DeepL (chave) · Claude (chave) · OpenAI ou modelos locais (Ollama / LM Studio).
Códigos do jogo (`\N[1]`, `{b}`, `[player]`, `%s`, `<color>`…) são protegidos antes de traduzir.
As traduções ficam salvas por jogo: pausar e continuar não refaz nada.

## Desenvolvimento
```bash
npm install
npm start          # abre o app
npm test           # gera jogos de teste de cada motor e testa extrair → traduzir → gravar → restaurar
npm run dist       # gera dist/NTO-Tradutor-Setup-<versão>.exe (precisa do makensis)
```

Use em jogos single-player. Alterar arquivos de jogos online ou com anti-cheat pode causar banimento.
