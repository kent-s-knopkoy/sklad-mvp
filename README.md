# Складской учёт и логистика

Учебное клиент-серверное приложение для одного склада. Inventory Service ведёт карточки товаров, остатки и журнал. Logistics Service создаёт отправления по проведённым выдачам. API Gateway предоставляет браузеру GraphQL и выполняет проверку сеанса и роли. У каждого предметного сервиса отдельная база SQLite.

## Локальный запуск

Требуется Node.js 24.

```sh
npm ci
npm test
npm start
```

Откройте http://127.0.0.1:3080. Демонстрационные учётные записи предназначены для локального стенда:

| Роль | Логин | Учебный пароль |
| --- | --- | --- |
| Кладовщик | warehouse | warehouse-demo |
| Логист | logistics | logistics-demo |

Сценарий проверки: добавьте товар, оприходуйте 10 единиц, выдайте 4 и убедитесь, что остаток равен 6. Попробуйте выдать 7. Войдите как логист, создайте отправление по успешной выдаче и проведите его до статуса «Доставлено».

В файлах data/inventory.sqlite и data/logistics.sqlite хранятся данные локального запуска. Значение DATA_DIR задаёт другой каталог. Пароли можно задать переменными WAREHOUSE_PASSWORD и LOGISTICS_PASSWORD. После перезапуска шлюза требуется повторный вход.

## Docker Compose

```sh
docker compose up -d --build
docker compose ps
```

Шлюз публикуется на 127.0.0.1:3080, предметные сервисы доступны внутри сети Compose. Файлы SQLite записываются в отдельные именованные тома.

## Kubernetes

Для локального kind-кластера с StorageClass по умолчанию:

```sh
kind create cluster --name sklad
docker build -t sklad-mvp:local .
kind load docker-image sklad-mvp:local --name sklad
kubectl --context kind-sklad apply -f k8s/stack.yaml
kubectl --context kind-sklad wait --for=condition=available deployment --all --timeout=120s
kubectl --context kind-sklad port-forward service/gateway 3080:3080
```

Каждая записывающая служба использует один экземпляр и отдельный PVC. Для установки в существующий кластер предоставьте приложению свой образ и настройте класс хранилища.

## Jenkins и диаграммы

Jenkinsfile требует агента с Node.js 24 и Docker. Конвейер устанавливает закреплённые версии зависимостей, выполняет интеграционные тесты и собирает образ.

GraphQL SDL находится в src/schema.graphql. Редактируемые схемы и SVG находятся в docs/diagrams. Для пересборки укажите PLANTUML_JAR и запустите docs/diagrams/render.sh с установленными Java и Graphviz.
