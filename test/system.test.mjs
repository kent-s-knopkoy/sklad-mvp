import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createInventory } from '../src/inventory.mjs';
import { createLogistics } from '../src/logistics.mjs';
import { createGateway } from '../src/gateway.mjs';

let dir, inventory, logistics, gateway, address, warehouse, dispatcher, product, receipt, issue, shipment;
const endpoint = app => 'http://127.0.0.1:' + app.address().port;
async function listen(app, port = 0) {
  app.listen(port, '127.0.0.1');
  await once(app, 'listening');
  return app;
}
const close = app => new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve()));
async function query(source, variables = {}, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(address + '/graphql', {
    method: 'POST', headers, body: JSON.stringify({ query: source, variables }),
  });
  return { status: response.status, ...(await response.json()) };
}
async function value(operation, source, variables, token) {
  const result = await query(source, variables, token);
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  return result.data[operation];
}
const errorCode = result => result.errors?.[0]?.extensions?.code;
const movement = (name, input, token = warehouse) => query(
  'mutation($input:MovementInput!){ ' + name + '(input:$input){id requestId quantity balanceAfter} }', { input }, token,
);
const newMovement = quantity => ({ productId: product.id, quantity, requestId: randomUUID() });
const logIn = 'mutation($username:String!,$password:String!){ login(username:$username,password:$password){token role} }';
const add = 'mutation($sku:String!,$name:String!){ addProduct(sku:$sku,name:$name){id sku quantity} }';
const send = 'mutation($issue:ID!,$destination:String!){createShipment(issueId:$issue,destination:$destination){id status quantity}}';
const status = 'mutation($id:ID!,$status:ShipmentStatus!){changeShipmentStatus(id:$id,status:$status){id status}}';

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sklad-test-'));
  inventory = await listen(createInventory(join(dir, 'inventory.sqlite')));
  logistics = await listen(createLogistics(join(dir, 'logistics.sqlite'), endpoint(inventory)));
  gateway = await listen(createGateway(endpoint(inventory), endpoint(logistics), {}));
  address = endpoint(gateway);
});
after(async () => {
  await Promise.all([gateway, logistics, inventory].map(close));
  await rm(dir, { recursive: true, force: true });
});

test('01 Gateway serves the web client', async () => {
  const response = await fetch(address);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Складской учёт/);
});
test('02 Anonymous request is rejected', async () => {
  assert.equal(errorCode(await query('{products{id}}')), 'UNAUTHENTICATED');
});
test('03 Both demo roles authenticate', async () => {
  const first = await value('login', logIn, { username: 'warehouse', password: 'warehouse-demo' });
  const second = await value('login', logIn, { username: 'logistics', password: 'logistics-demo' });
  assert.equal(first.role, 'WAREHOUSE');
  assert.equal(second.role, 'LOGISTICS');
  warehouse = first.token;
  dispatcher = second.token;
});
test('04 Warehouse adds an item with zero balance', async () => {
  product = await value('addProduct', add, { sku: 'BOX-01', name: 'Коробка' }, warehouse);
  assert.equal(product.quantity, 0);
});
test('05 Duplicate SKU is rejected', async () => {
  assert.equal(errorCode(await query(add, { sku: 'box-01', name: 'Повтор' }, warehouse)), 'DUPLICATE_SKU');
});
test('06 Receipt sets the balance to 5', async () => {
  receipt = (await movement('receiveStock', newMovement(5))).data.receiveStock;
  assert.equal(receipt.balanceAfter, 5);
});
test('07 Two concurrent issues of 4 produce one issue and balance 1', async () => {
  const requests = [newMovement(4), newMovement(4)];
  const replies = await Promise.all(requests.map(input => movement('issueStock', input)));
  const successes = replies.flatMap(result => result.data?.issueStock ?? []);
  assert.equal(successes.length, 1);
  assert.equal(replies.filter(result => errorCode(result) === 'INSUFFICIENT_STOCK').length, 1);
  [issue] = successes;
  assert.equal(issue.balanceAfter, 1);
});
test('08 Retry preserves the original movement and rejects a different payload', async () => {
  const input = { productId: product.id, quantity: 4, requestId: issue.requestId };
  assert.deepEqual((await movement('issueStock', input)).data.issueStock, issue);
  assert.equal(errorCode(await movement('issueStock', { ...input, quantity: 1 })), 'REQUEST_CONFLICT');
  assert.equal(errorCode(await movement('issueStock', newMovement(2))), 'INSUFFICIENT_STOCK');
  const data = await query('{ products {quantity} movements {kind} }', {}, warehouse);
  assert.equal(data.data.products[0].quantity, 1);
  assert.deepEqual(data.data.movements.map(entry => entry.kind), ['ISSUE', 'RECEIPT']);
});
test('09 Logistics cannot change warehouse stock', async () => {
  assert.equal(errorCode(await movement('issueStock', newMovement(1), dispatcher)), 'FORBIDDEN');
});
test('10 Shipment accepts only an issue and deduplicates concurrent requests', async () => {
  assert.equal(errorCode(await query(send, { issue: receipt.id, destination: 'Пункт А' }, dispatcher)), 'ISSUE_NOT_FOUND');
  const input = { issue: issue.id, destination: 'Пункт А' };
  const shipments = await Promise.all([0, 1].map(() => value('createShipment', send, input, dispatcher)));
  assert.deepEqual(shipments[0], shipments[1]);
  [shipment] = shipments;
  assert.equal(shipment.quantity, 4);
  assert.equal(errorCode(await query(send, { ...input, destination: 'Пункт Б' }, dispatcher)), 'SHIPMENT_EXISTS');
});
test('11 Shipment follows CREATED → IN_TRANSIT → DELIVERED', async () => {
  const { id } = shipment;
  assert.equal(errorCode(await query(status, { id, status: 'DELIVERED' }, dispatcher)), 'INVALID_STATUS_TRANSITION');
  assert.equal((await value('changeShipmentStatus', status, { id, status: 'IN_TRANSIT' }, dispatcher)).status, 'IN_TRANSIT');
  assert.equal((await value('changeShipmentStatus', status, { id, status: 'DELIVERED' }, dispatcher)).status, 'DELIVERED');
});
test('12 Both databases persist across service restarts', async () => {
  const inventoryPort = inventory.address().port;
  const logisticsPort = logistics.address().port;
  const inventoryAddress = endpoint(inventory);
  await Promise.all([close(inventory), close(logistics)]);
  inventory = await listen(createInventory(join(dir, 'inventory.sqlite')), inventoryPort);
  logistics = await listen(createLogistics(join(dir, 'logistics.sqlite'), inventoryAddress), logisticsPort);
  assert.deepEqual(await value('products', '{ products{quantity} }', {}, warehouse), [{ quantity: 1 }]);
  assert.deepEqual(await value('shipments', '{ shipments{status} }', {}, dispatcher), [{ status: 'DELIVERED' }]);
});
