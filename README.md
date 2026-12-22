# NTO Tradutor

Aplicativo para Windows, **grátis**, que traduz jogos de história / visual novels (com escolhas) para qualquer idioma.
Funciona com Ren'Py, RPG Maker, Unity, Unreal, **Godot**, GameMaker, TyranoBuilder, Persona, Yakuza, Trails, NieR:Automata e arquivos de texto em geral.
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
| **Godot 3 / 4** (até 4.4+) | Lê o pacote do jogo (`.pck` separado ou embutido no `.exe`) ou o projeto solto. Traduz textos das cenas (`.scn` binárias e `.tscn`), recursos (`.res`/`.tres`), traduções compiladas do jogo (`.translation`), scripts `.gd`, diálogos do **Dialogic** (`.dtl`) e do **Dialogue Manager** (`.dialogue`) e JSON (inclusive **Ink**). Grava no próprio `.pck` por anexo: o backup guarda só o diretório. Scripts compilados (`.gdc`) e pacotes criptografados ainda não. |
| **TyranoBuilder / TyranoScript** | Cenários `.ks` soltos, em `app.asar` ou em `package.nw`: falas, escolhas, nomes e textos de tela. A voz e a animação de cada personagem continuam funcionando, e a letra diminui sozinha quando a tradução não cabe na caixa. Texto desenhado em imagem fica no original. |
| **Persona 3 Portable / 4 Golden / 5 Royal** (Atlus) | Falas, escolhas e nomes dos scripts `.bmd` / `.bf` (também dentro de `.pak`/`.bin`) nos pacotes CRI `.cpk`. Grava no próprio `.cpk`: o arquivo traduzido vai para o fim e só o índice (TOC) muda — o backup guarda só o índice. |
| **Yakuza 0 / Kiwami / Kiwami 2** (Ryu Ga Gotoku) | Tabelas ARMP (`.bin`, com ou sem SLLZ) nos `.par` de texto (`db.par` etc.) e em `data/db/`. Grava no `.par` do mesmo jeito (anexo + índice). |
| **Trails** (Falcom, motor Kuro: *Trails through Daybreak*…) | Scripts de cena `.dat` (`#scp`) e tabelas `.tbl` soltos em `script*` / `table*`. Arquivos criptografados (CLE) e pacotes `.pac` ainda não. |
| **NieR:Automata** | Interface (`.tmd`) e legendas (`.smd`) dos pacotes `_us.dat` dentro dos `.cpk`; grava arquivos soltos em `data/` que o jogo carrega por cima. |
| **Qualquer outro** | Modo universal: arquivos de idioma soltos (JSON, CSV, TSV, PO, INI, XML, TXT, YAML). |

## Serviços de tradução
O app é grátis e só usa serviços grátis, sem conta e sem chave:
- **Grátis (padrão):** Google + Microsoft em rodízio.
- **IA no seu PC:** Ollama ou LM Studio rodando no seu computador (sem internet). O app só aceita endereços locais.

Nenhum serviço pago é usado, nem do usuário nem de ninguém.

**A tradução não para no meio.** Se um servidor grátis pedir pausa, o app troca para outro; se todos pedirem, ele espera sozinho e continua. Queda de internet também só faz esperar. Se a IA do seu PC não responder, o resto é feito pelo serviço grátis. Só para se você clicar em pausar.
Frases já traduzidas em qualquer jogo ficam numa memória global e são reaproveitadas sem usar a internet.
Códigos do jogo (`\N[1]`, `{b}`, `[player]`, `%s`, `<color>`…) são protegidos antes de traduzir.
As traduções ficam salvas por jogo: pausar e continuar não refaz nada.
Nos jogos cuja fonte não tem acentos (Persona, Yakuza, Trails) eles são tirados automaticamente ao gravar (`ação` → `acao`); no NieR só `ã`/`õ` viram `a`/`o`. Dá para manter os acentos em *Opções avançadas*.

## Desenvolvimento
```bash
npm install
npm start          # abre o app
npm test           # gera jogos de teste de cada motor e testa extrair → traduzir → gravar → restaurar
npm run dist       # gera dist/NTO-Tradutor-Setup-<versão>.exe (precisa do makensis)
```

Use em jogos single-player. Alterar arquivos de jogos online ou com anti-cheat pode causar banimento.
