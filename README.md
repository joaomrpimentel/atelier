# <img src="public/logo.svg" width="36" align="top"> atelier

Caderno de direção criativa entre você e o Claude: um canvas infinito de cortiça com ideias, referências, personagens, histórias, mockups e geração de imagem, sincronizado em tempo real.

É uma camada de tradução: quando você não sabe descrever o que quer, o Claude pergunta com opções visuais; o que você escolhe vira a bíblia do projeto, e a bíblia guia cada prompt e cada imagem gerada.

Você mexe no navegador. O Claude mexe pelo MCP: lê o board, **vê** o board (snapshot em PNG), adiciona notas, busca referências com licença aberta, conecta ideias e gera imagens com o Gemini. Tudo aparece ao vivo pros dois.

## Rodando

```bash
npm install
npm start            # http://localhost:4777
```

Com Claude Code, abra o Claude nesta pasta: o `.mcp.json` registra o servidor `atelier`. Pra usar em qualquer pasta:

```bash
claude mcp add atelier --scope user -- node /caminho/para/atelier/src/mcp.js
```

O MCP sobe o servidor web sozinho se ele não estiver rodando.

## No navegador

| Ação | Como |
|---|---|
| Mover canvas | arrastar no vazio, roda do mouse/trackpad, espaço + arrastar |
| Zoom | Ctrl + roda, `+` `-`, `0` enquadra tudo (ou a seleção) |
| Nova nota | duplo clique no vazio, ou `N` |
| Texto, frame, seta, prompt | `T`, `F`, `A` (clique origem → destino), `P` |
| Pergunta visual, bíblia, mockup | `Q`, `B`, `M` |
| Personagem, cena | `C`, `S` (solte uma imagem na ficha pra virar retrato) |
| Editar | duplo clique ou Enter · Esc/Ctrl+Enter termina |
| Selecionar em área | Shift + arrastar |
| Imagens | colar, soltar arquivo/link, ou botão 🖼 |
| Frame | arraste pelo título; leva junto o que está dentro |
| Apagar / duplicar | Del · Ctrl+D |
| Boards | seletor no topo, ou `?b=nome` na URL |

Selos mostram o que veio de IA: **CLAUDE** (índigo) no que o Claude criou, **GEMINI** (gradiente) nas imagens geradas. Notas do Claude têm barra lateral; imagens de IA, contorno.

## Geração de imagem

**Card de prompt** (✦ na barra): o texto é o prompt. Imagens com seta apontando pro card viram referência.

- **Com `GEMINI_API_KEY`** no `.env` (veja `.env.example`), o botão **Gerar** chama o Gemini e coloca o resultado abaixo do card, ligado às referências.
- **Sem chave** (plano grátis do app): **Copiar**, gere no [Gemini](https://gemini.google.com), arraste a imagem de volta **pra dentro do card**. Ela entra registrada como resultado daquele prompt.

O modelo padrão é `gemini-2.5-flash-image`. Troque com `GEMINI_IMAGE_MODEL`. A API de imagem do Gemini, pelo que se vê hoje, não tem cota grátis; o app tem limite diário grátis.

## Ferramentas MCP

| Ferramenta | O que faz |
|---|---|
| `board_read` | JSON compacto do board + seleção e área visível do usuário |
| `board_snapshot` | PNG do board, de um frame, de itens ou do que o usuário está vendo |
| `board_selection` | o que o usuário selecionou ("essa imagem aqui") |
| `board_add` | notas, textos, imagens (arquivo ou URL), frames, prompts; posicionamento automático |
| `board_update` / `board_delete` | editar / remover |
| `board_connect` | setas com rótulo |
| `refs_search` | busca no Openverse (Wikimedia, museus, Flickr CC) com folha de contato numerada |
| `image_generate` | Gemini com referências do board |
| `canvas_export` / `canvas_import` | JSON Canvas (Obsidian): exporta pra uma pasta/vault, importa um `.canvas` |
| `mockup_create` / `mockup_update` | interface em HTML vivo (HUD, menu, tela de app) num card com moldura; devolve o screenshot |
| `mockup_view` | screenshot novo do mockup (largura/altura à escolha) e, se pedir, o código |
| `briefing_ask` / `briefing_answers` | pergunta visual com opções (✓/✕) e o que a pessoa escolheu |
| `bible_read` / `bible_update` | bíblia do projeto: paleta, regras, estilo, glossário, referências aprovadas |
| `prompt_translate` | card com o que a pessoa disse e o prompt traduzido pra IA |
| `image_generate_guided` | gera aplicando a bíblia e as referências aprovadas |
| `character_upsert` / `scene_upsert` | fichas de personagem e cenas numeradas |
| `story_outline` / `story_arrange` | resumo da história e organização das cenas no board |

## Obsidian / JSON Canvas

O Atelier fala [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/), o formato aberto do Obsidian Canvas.

- **Sincronização automática:** a cada gravação o board também escreve `boards/<nome>/<nome>.canvas`. Abra a pasta do board como vault no Obsidian (ou coloque-a dentro de um) e o canvas aparece com as imagens de `assets/`. É só leitura nesse sentido: mudanças feitas no Obsidian voltam pelo import.
- **No navegador:** botão de arquivo ao lado do seletor de board → *Exportar* (baixa o `.canvas`), *Importar…* (ao lado do conteúdo atual) ou *Substituir pelo arquivo…*. Selecione o `.canvas` junto com as imagens dele pra trazê-las.
- **Pelo Claude:** `canvas_export` (com `path`, grava `<board>.canvas` + `assets/` numa pasta, ex: um vault; `vault` ajusta os caminhos se for subpasta) e `canvas_import` (lê um `.canvas` do disco, acha as imagens relativas a ele ou à raiz do vault).
- **HTTP:** `GET /api/<board>/export.canvas` e `POST /api/<board>/import?mode=merge|replace` com o documento (ou `{ canvas, files: { "<caminho>": base64 } }`).

Mapeamento: nota → nó `text`; texto → `text` com `# título`; prompt → `text` começando com `**Prompt**` (o pedido original vai como citação); imagem → nó `file` (`assets/…`); frame → `group`; tipos customizados (personagem, cena…) → `text` com markdown legível dos campos. Na volta, `text`/`file`/`link`/`group` viram nota/título/prompt, imagem, nota com o link e frame.

Fidelidade: cada nó e aresta leva uma propriedade extra `"atelier"` com o item original (o formato permite campos extras; o Obsidian ignora). Ao importar, o item é restaurado exatamente, com ids novos só se colidirem, e o que foi mudado fora (posição, tamanho, texto, título do grupo, cor) prevalece.

## Mockups

Cards de HTML vivo (ferramenta `M` na barra, ou `mockup_create` pelo Claude), com moldura de desktop, celular ou nenhuma. O card arrasta como qualquer item; **duplo clique** (ou o botão *interagir*) libera a interface, **Esc** ou clique fora volta. O HTML fica em `assets/<hash>.html` e roda num iframe `sandbox="allow-scripts"` com CSP sem rede: não enxerga o app nem a internet. Imagens do board entram por `../assets/<arquivo>` ou data URI.

Screenshots (miniatura no snapshot e retorno pro Claude) usam o Chrome/Chromium instalado, pela linha de comando, sem puppeteer. Ele é procurado em `ATELIER_CHROME` e depois `google-chrome-stable`, `chromium`, `chromium-browser`, `google-chrome` no PATH. Sem Chrome, o mockup funciona igual no navegador; o snapshot mostra só o título.

## Dados

Cada board fica em `boards/<nome>/board.json` + `assets/` (+ `<nome>.canvas`, cópia em JSON Canvas). Arquivos simples, dá pra versionar, copiar, fazer backup. Mude o local com `ATELIER_DATA`.

## Arquitetura

```
public/        app web, JS puro, sem build
src/server.js  HTTP + SSE, só em 127.0.0.1
src/board.js   estado, persistência, posicionamento automático
src/render.js  snapshot SVG → PNG (resvg)
src/services.js Gemini, Openverse
src/mcp.js     servidor MCP (stdio), sem SDK
```

Uma dependência: `@resvg/resvg-js`.

## Licenças das referências

`refs_search` traz licença e fonte de cada imagem e elas ficam na legenda. Pra uso comercial, prefira CC0/PD (`commercial: true` filtra). CC BY exige atribuição; NC proíbe uso comercial.

## Licença

MIT

## Créditos

Fonte [Instrument Serif](https://github.com/Instrument/instrument-serif) (SIL OFL 1.1, em `public/fonts/`). Textura de cortiça gerada por `scripts/cork.js`.
