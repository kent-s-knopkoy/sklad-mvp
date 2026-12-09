const $ = id => document.getElementById(id);
let session;
let pendingMovement;
const statusLabels = { CREATED: 'Создано', IN_TRANSIT: 'В пути', DELIVERED: 'Доставлено' };
const nextStatus = { CREATED: 'IN_TRANSIT', IN_TRANSIT: 'DELIVERED' };
const movementFields = 'id productId kind quantity balanceAfter createdAt';
const shipmentFields = 'id issueId destination quantity status';

function message(text, isError = false) {
  $('message').hidden = !text;
  $('message').textContent = text ?? '';
  $('message').classList.toggle('error', isError);
}
async function gql(query, variables = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (session) headers.Authorization = 'Bearer ' + session.token;
  const response = await fetch('/graphql', {
    method: 'POST', headers, body: JSON.stringify({ query, variables }),
  });
  const result = await response.json();
  if (result.errors?.length || !response.ok) {
    const error = result.errors?.[0];
    if (error?.extensions?.code === 'UNAUTHENTICATED' && session) signOut();
    const failure = new Error(error?.message ?? result.message ?? 'Ошибка запроса');
    failure.code = error?.extensions?.code;
    throw failure;
  }
  return result.data;
}

function table(id, rows, empty) {
  const body = $(id);
  body.replaceChildren();
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = body.parentElement.tHead.rows[0].cells.length;
    cell.textContent = empty;
    return;
  }
  for (const data of rows) {
    const row = body.insertRow();
    for (const value of data) {
      const cell = row.insertCell();
      if (value instanceof HTMLElement) cell.append(value);
      else cell.textContent = value;
    }
  }
}

function options(select, choices, placeholder) {
  const previous = select.value;
  select.replaceChildren(new Option(placeholder, ''), ...choices.map(([id, label]) => new Option(label, id)));
  if (choices.some(([id]) => id === previous)) select.value = previous;
}

async function showWarehouse() {
  const { products, movements } = await gql('{ products { id sku name quantity } movements { ' + movementFields + ' } }');
  const names = new Map(products.map(product => [product.id, product.name]));
  options($('movement').elements.productId, products.map(p => [p.id, p.sku + ' · ' + p.name]), 'Выберите товар');
  table('products', products.map(p => [p.sku, p.name, p.quantity]), 'Товаров пока нет');
  table('movements', movements.map(m => [
    new Date(m.createdAt).toLocaleString('ru-RU'), names.get(m.productId), m.kind === 'ISSUE' ? 'Выдача' : 'Приход',
    m.quantity, m.balanceAfter,
  ]), 'Движений пока нет');
}

async function showLogistics() {
  const { issues, shipments } = await gql('{ issues { id quantity } shipments { ' + shipmentFields + ' } }');
  const used = new Set(shipments.map(shipment => shipment.issueId));
  options($('shipment').elements.issueId, issues.filter(issue => !used.has(issue.id))
    .map(issue => [issue.id, issue.id.slice(0, 8) + ' · ' + issue.quantity + ' шт.']), 'Выберите выдачу');
  table('shipments', shipments.map(shipment => {
    const next = nextStatus[shipment.status];
    if (!next) return [shipment.issueId.slice(0, 8), shipment.destination, shipment.quantity, statusLabels[shipment.status], '—'];
    const action = document.createElement('button');
    action.textContent = next === 'DELIVERED' ? 'Отметить доставку' : 'Отправить';
    action.onclick = async () => {
      action.disabled = true;
      try {
        await gql('mutation($id:ID!,$status:ShipmentStatus!){ changeShipmentStatus(id:$id,status:$status){id} }', {
          id: shipment.id, status: next,
        });
        message('Статус обновлён');
        await showLogistics();
      } catch (error) {
        message(error.message, true);
      } finally {
        action.disabled = false;
      }
    };
    return [shipment.issueId.slice(0, 8), shipment.destination, shipment.quantity, statusLabels[shipment.status], action];
  }), 'Отправлений пока нет');
}

function signOut() {
  session = undefined;
  pendingMovement = undefined;
  $('warehouse-view').hidden = $('logistics-view').hidden = $('logout').hidden = true;
  $('login-view').hidden = false;
  message('');
}
$('logout').onclick = signOut;

function onSubmit(id, action) {
  const form = $(id);
  form.onsubmit = async event => {
    event.preventDefault();
    const buttons = [...form.querySelectorAll('button')];
    const fields = Object.fromEntries(new FormData(form));
    buttons.forEach(button => { button.disabled = true; });
    try {
      await action(fields, event.submitter?.value);
    } catch (error) {
      message(error.message, true);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  };
}

onSubmit('login', async credentials => {
  const data = await gql('mutation($username:String!,$password:String!){ login(username:$username,password:$password){token role} }', credentials);
  session = data.login;
  $('login').reset();
  $('login-view').hidden = true;
  $('logout').hidden = false;
  const isWarehouse = session.role === 'WAREHOUSE';
  $(isWarehouse ? 'warehouse-view' : 'logistics-view').hidden = false;
  message('');
  await (isWarehouse ? showWarehouse() : showLogistics());
});
onSubmit('add-product', async fields => {
  await gql('mutation($sku:String!,$name:String!){ addProduct(sku:$sku,name:$name){id} }', fields);
  $('add-product').reset();
  message('Товар добавлен');
  await showWarehouse();
});
onSubmit('movement', async (fields, operation = 'receiveStock') => {
  const signature = JSON.stringify([operation, fields.productId, fields.quantity]);
  if (pendingMovement?.signature !== signature) pendingMovement = { signature, id: crypto.randomUUID() };
  try {
    await gql('mutation($input:MovementInput!){ ' + operation + '(input:$input){id} }', {
      input: { productId: fields.productId, quantity: Number(fields.quantity), requestId: pendingMovement.id },
    });
  } catch (error) {
    if (error.code && error.code !== 'SERVICE_UNAVAILABLE' && error.code !== 'INTERNAL_ERROR') pendingMovement = undefined;
    throw error;
  }
  pendingMovement = undefined;
  $('movement').elements.quantity.value = '';
  message(operation === 'issueStock' ? 'Выдача проведена' : 'Приход проведён');
  await showWarehouse();
});
onSubmit('shipment', async fields => {
  await gql('mutation($issue:ID!,$destination:String!){ createShipment(issueId:$issue,destination:$destination){id} }', {
    issue: fields.issueId, destination: fields.destination,
  });
  $('shipment').reset();
  message('Отправление создано');
  await showLogistics();
});
