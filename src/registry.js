// Registro de extensões. Cada feature (src/features/*.js) registra aqui seus
// tipos de item, renderizadores de snapshot, ferramentas MCP e rotas HTTP.
// Sem dependências: board.js, render.js, server.js e mcp.js importam daqui.

// name -> { w: largura padrão, h?: (item, spec) => altura, autoHeight?: bool }
export const itemTypes = {};

// name -> (it, ctx) => string SVG. ctx: { board, esc, wrap, textBlock, aiBadge, FONT, INK, CLAUDE }
export const renderers = {};

// Ferramentas MCP: { name, description, inputSchema, run(args, ctx) }.
// ctx: { api(path, opts), b(args) -> nome do board codificado, text(x), image(buf) }
export const tools = [];

// Rotas HTTP: (ctx) => Promise<boolean>; retorna true se respondeu.
// ctx: { req, res, url, parts, method, board() (getBoard(parts[1]), cria se não existir), sub (= parts[2]), send, readJson, readBody, HttpError }
export const routes = [];

export function registerItemType(name, def) { itemTypes[name] = def; }
export function registerRenderer(name, fn) { renderers[name] = fn; }
export function registerTool(tool) { tools.push(tool); }
export function registerRoute(fn) { routes.push(fn); }
