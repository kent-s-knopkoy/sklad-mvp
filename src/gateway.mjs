import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildSchema, graphql, GraphQLError } from 'graphql';
import { call, DomainError, json, readJson, server } from './http.mjs';

const ROOT = new URL('../public/', import.meta.url);
const schema = buildSchema(await readFile(new URL('./schema.graphql', import.meta.url), 'utf8'));
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);

export function createGateway(inventoryUrl, logisticsUrl, env = process.env) {
  const accounts = new Map([
    ['warehouse', { role: 'WAREHOUSE', password: env.WAREHOUSE_PASSWORD ?? 'warehouse-demo' }],
    ['logistics', { role: 'LOGISTICS', password: env.LOGISTICS_PASSWORD ?? 'logistics-demo' }],
  ]);
  const sessions = new Map();

  function login({ username, password }) {
    const account = accounts.get(username);
    const candidate = Buffer.from(password);
    const expected = Buffer.from(account?.password ?? '');
    if (!account || candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      throw new DomainError('UNAUTHENTICATED', 'Неверный логин или пароль', 401);
    }
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expires <= now) sessions.delete(token);
    }
    if (sessions.size >= 1000) throw new DomainError('SESSION_LIMIT', 'Лимит сеансов исчерпан', 503);
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, { role: account.role, expires: now + 8 * 60 * 60 * 1000 });
    return { token, role: account.role };
  }

  function guarded(role, run) {
    return async (args, context) => {
      const session = sessions.get(context.token);
      if (!session || session.expires <= Date.now()) {
        throw new DomainError('UNAUTHENTICATED', 'Войдите в систему', 401);
      }
      if (session.role !== role) throw new DomainError('FORBIDDEN', 'Операция недоступна для этой роли', 403);
      return run(args);
    };
  }

  const warehouse = run => guarded('WAREHOUSE', run);
  const logistics = run => guarded('LOGISTICS', run);
  const operations = {
    login,
    products: warehouse(() => call(inventoryUrl, '/products')),
    movements: warehouse(() => call(inventoryUrl, '/movements')),
    addProduct: warehouse(args => call(inventoryUrl, '/products', args)),
    receiveStock: warehouse(({ input }) => call(inventoryUrl, '/receive', input)),
    issueStock: warehouse(({ input }) => call(inventoryUrl, '/issue', input)),
    issues: logistics(() => call(inventoryUrl, '/issues')),
    shipments: logistics(() => call(logisticsUrl, '/shipments')),
    createShipment: logistics(args => call(logisticsUrl, '/shipments', args)),
    changeShipmentStatus: logistics(args => call(logisticsUrl, '/shipment-status', args)),
  };
  const rootValue = Object.fromEntries(Object.entries(operations).map(([name, run]) => [
    name, async (args, context) => {
      try {
        return await run(args, context);
      } catch (error) {
        if (!(error instanceof DomainError)) {
          console.error(error);
          throw new GraphQLError('Внутренняя ошибка', { extensions: { code: 'INTERNAL_ERROR' } });
        }
        throw new GraphQLError(error.message, { extensions: { code: error.code } });
      }
    },
  ]));

  return server(async (request, response) => {
    const path = new URL(request.url, 'http://local').pathname;
    if (request.method === 'GET') {
      if (path === '/health') return json(response, 200, { ok: true });
      const asset = assets.get(path);
      if (asset) {
        const [file, contentType] = asset;
        const body = await readFile(new URL(file, ROOT));
        response.writeHead(200, {
          'Content-Type': contentType + '; charset=utf-8',
          'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff',
        });
        return response.end(body);
      }
    }
    if (request.method === 'POST' && path === '/graphql') {
      const { query, variables, operationName } = await readJson(request);
      if (typeof query !== 'string') throw new DomainError('INVALID_INPUT', 'Требуется поле query');
      const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1];
      const result = await graphql({ schema, source: query, variableValues: variables, operationName, rootValue, contextValue: { token } });
      return json(response, 'data' in result ? 200 : 400, result);
    }
    throw new DomainError('NOT_FOUND', 'Маршрут не найден', 404);
  });
}
