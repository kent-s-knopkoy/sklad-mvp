import { randomUUID } from 'node:crypto';
import { DomainError, json, readJson, server, textField } from './http.mjs';
import { openDatabase, transaction } from './storage.mjs';

export function createInventory(databasePath) {
  const db = openDatabase(databasePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity BETWEEN 0 AND 1000000000)
    );
    CREATE TABLE IF NOT EXISTS movements (
      id TEXT PRIMARY KEY, productId TEXT NOT NULL REFERENCES products(id),
      kind TEXT NOT NULL CHECK (kind IN ('RECEIPT','ISSUE')),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      balanceAfter INTEGER NOT NULL CHECK (balanceAfter >= 0),
      requestId TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL
    );
  `);

  function addProduct(input) {
    const sku = textField(input.sku, 'Артикул', 40).toUpperCase();
    const name = textField(input.name, 'Название');
    const product = { id: randomUUID(), sku, name, quantity: 0 };
    const result = db.prepare(
      'INSERT INTO products (id, sku, name) VALUES (?, ?, ?) ON CONFLICT(sku) DO NOTHING'
    ).run(product.id, sku, name);
    if (!result.changes) throw new DomainError('DUPLICATE_SKU', 'Артикул уже существует', 409);
    return product;
  }

  function postMovement(kind, input) {
    const productId = textField(input.productId, 'Товар', 64);
    const requestId = textField(input.requestId, 'Ключ заявки', 64);
    const { quantity } = input;
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 1_000_000) {
      throw new DomainError('INVALID_INPUT', 'Количество должно быть целым числом от 1 до 1000000');
    }

    return transaction(db, () => {
      const previous = db.prepare('SELECT * FROM movements WHERE requestId = ?').get(requestId);
      if (previous) {
        if (previous.productId === productId && previous.kind === kind && previous.quantity === quantity) {
          return previous;
        }
        throw new DomainError('REQUEST_CONFLICT', 'Ключ уже использован для другой операции', 409);
      }
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);

      const delta = kind === 'ISSUE' ? -quantity : quantity;
      const updated = db.prepare(`
        UPDATE products SET quantity = quantity + ?
        WHERE id = ? AND quantity + ? BETWEEN 0 AND 1000000000
        RETURNING quantity
      `).get(delta, productId, delta);
      if (!updated) {
        if (kind === 'ISSUE') throw new DomainError('INSUFFICIENT_STOCK', 'На складе недостаточно товара', 409);
        throw new DomainError('STOCK_LIMIT', 'Превышен допустимый остаток', 409);
      }

      const movement = { id: randomUUID(), productId, kind, quantity,
        balanceAfter: updated.quantity, requestId, createdAt: new Date().toISOString() };
      db.prepare(`
        INSERT INTO movements (id, productId, kind, quantity, balanceAfter, requestId, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(movement.id, productId, kind, quantity, movement.balanceAfter, requestId, movement.createdAt);
      return movement;
    });
  }

  const app = server(async (request, response) => {
    const path = new URL(request.url, 'http://local').pathname;
    const route = request.method + ' ' + path;
    switch (route) {
      case 'GET /health': return json(response, 200, { ok: true });
      case 'GET /products': return json(response, 200, db.prepare('SELECT * FROM products ORDER BY sku').all());
      case 'GET /movements': return json(response, 200, db.prepare('SELECT * FROM movements ORDER BY rowid DESC LIMIT 100').all());
      case 'GET /issues': return json(response, 200, db.prepare("SELECT * FROM movements WHERE kind = 'ISSUE' ORDER BY rowid DESC LIMIT 100").all());
      case 'POST /products': return json(response, 200, addProduct(await readJson(request)));
      case 'POST /receive': return json(response, 200, postMovement('RECEIPT', await readJson(request)));
      case 'POST /issue': return json(response, 200, postMovement('ISSUE', await readJson(request)));
    }
    const match = /^\/issues\/([a-f0-9-]+)$/.exec(path);
    if (request.method === 'GET' && match) {
      const issue = db.prepare("SELECT * FROM movements WHERE id = ? AND kind = 'ISSUE'").get(match[1]);
      if (issue) return json(response, 200, issue);
      throw new DomainError('ISSUE_NOT_FOUND', 'Выдача не найдена', 404);
    }
    throw new DomainError('NOT_FOUND', 'Маршрут не найден', 404);
  });
  app.on('close', () => db.close());
  return app;
}
