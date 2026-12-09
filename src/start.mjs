import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInventory } from './inventory.mjs';
import { createLogistics } from './logistics.mjs';
import { createGateway } from './gateway.mjs';

const mode = process.argv[2] ?? 'all';
if (!['all', 'inventory', 'logistics', 'gateway'].includes(mode)) throw new Error('Неизвестный режим: ' + mode);
const data = process.env.DATA_DIR ?? 'data';
if (mode !== 'gateway') await mkdir(data, { recursive: true });
const host = process.env.HOST ?? '127.0.0.1';
const inventoryUrl = process.env.INVENTORY_URL ?? 'http://127.0.0.1:3101';
const logisticsUrl = process.env.LOGISTICS_URL ?? 'http://127.0.0.1:3102';
const apps = [];
function start(name, port, app) {
  app.listen(port, host, () => console.log(name + ' http://' + host + ':' + app.address().port));
  apps.push(app);
}
if (mode === 'all' || mode === 'inventory') start('inventory', 3101, createInventory(join(data, 'inventory.sqlite')));
if (mode === 'all' || mode === 'logistics') start('logistics', 3102, createLogistics(join(data, 'logistics.sqlite'), inventoryUrl));
if (mode === 'all' || mode === 'gateway') start('gateway', Number(process.env.PORT ?? 3080), createGateway(inventoryUrl, logisticsUrl));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => apps.forEach(app => app.close()));
}
