import { randomUUID } from 'node:crypto';
import { call, DomainError, json, readJson, server, textField } from './http.mjs';
import { openDatabase } from './storage.mjs';

const NEXT_STATUS = { CREATED: 'IN_TRANSIT', IN_TRANSIT: 'DELIVERED' };

export function createLogistics(databasePath, inventoryUrl) {
  const db = openDatabase(databasePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS shipments (
      id TEXT PRIMARY KEY, issueId TEXT NOT NULL UNIQUE, destination TEXT NOT NULL,
      productId TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0),
      status TEXT NOT NULL CHECK (status IN ('CREATED','IN_TRANSIT','DELIVERED')),
      createdAt TEXT NOT NULL
    );
  `);

  async function createShipment(input) {
    const issueId = textField(input.issueId, 'Выдача', 64);
    if (!/^[a-f0-9-]{36}$/.test(issueId)) throw new DomainError('INVALID_INPUT', 'Некорректный номер выдачи');
    const destination = textField(input.destination, 'Пункт назначения', 150);
    const find = db.prepare('SELECT * FROM shipments WHERE issueId = ?');
    if (!find.get(issueId)) {
      const issue = await call(inventoryUrl, '/issues/' + issueId);
      db.prepare(`
        INSERT INTO shipments (id, issueId, destination, productId, quantity, status, createdAt)
        VALUES (?, ?, ?, ?, ?, 'CREATED', ?) ON CONFLICT(issueId) DO NOTHING
      `).run(randomUUID(), issueId, destination, issue.productId, issue.quantity, new Date().toISOString());
    }
    const shipment = find.get(issueId);
    if (shipment.destination !== destination) {
      throw new DomainError('SHIPMENT_EXISTS', 'По выдаче уже оформлено отправление', 409);
    }
    return shipment;
  }

  function changeStatus(input) {
    const id = textField(input.id, 'Отправление', 64);
    const current = db.prepare('SELECT * FROM shipments WHERE id = ?').get(id);
    if (!current) throw new DomainError('SHIPMENT_NOT_FOUND', 'Отправление не найдено', 404);
    if (current.status === input.status) return current;
    if (NEXT_STATUS[current.status] !== input.status) {
      throw new DomainError('INVALID_STATUS_TRANSITION', 'Такой переход статуса запрещён', 409);
    }
    return db.prepare('UPDATE shipments SET status = ? WHERE id = ? RETURNING *').get(input.status, id);
  }

  const app = server(async (request, response) => {
    switch (request.method + ' ' + new URL(request.url, 'http://local').pathname) {
      case 'GET /health': return json(response, 200, { ok: true });
      case 'GET /shipments': return json(response, 200, db.prepare('SELECT * FROM shipments ORDER BY rowid DESC LIMIT 100').all());
      case 'POST /shipments': return json(response, 200, await createShipment(await readJson(request)));
      case 'POST /shipment-status': return json(response, 200, changeStatus(await readJson(request)));
      default: throw new DomainError('NOT_FOUND', 'Маршрут не найден', 404);
    }
  });
  app.on('close', () => db.close());
  return app;
}
