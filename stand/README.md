# Локальный стенд ECONOMI — Фаза 0 PoC

**Дата:** 20.12.2026  
**Статус:** локальный стенд с режимами `mock` и `live` для МойСклад JSON API 1.2. Реальные токены в репозиторий не записываются.  
**Ветка:** `phase-0/local-stand`  
**Основание:** [ECONOMI-002-FULL-STACK.md](../ECONOMI-002-FULL-STACK.md), слои 2–5.

## 1. Назначение стенда

Стенд нужен для проверки коннектора к учётной системе в контуре Фазы 0:

- агент читает каталог, розничную цену и остаток через адаптер МойСклад;
- политика `default-deny` закрывает всё, что владелец явно не открыл;
- дилерская цена (`price_type: dealer`) агенту не выдаётся и эскалируется человеку;
- каждый шаг пишется в append-only журнал с SHA-256 hash-chain;
- запрос сопровождается цифровым паспортом агента.

Оффлайн-проверка идёт в режиме `mock`. Живой контур читает тестовый или рабочий аккаунт МойСклад по токену из `.env.local`.

## 2. Как поднять стенд

Требования: Node.js ≥ 20. Для контейнерного запуска — Docker и Docker Compose.

### 2.1. Секреты и `.env.local`

Скопируйте пример и подставьте токен только локально:

```bash
cp .env.example .env.local
```

Переменные:

| Переменная | Смысл |
|---|---|
| `MOYSKLAD_MODE` | `live` или `mock`. Если не задана: `live` при наличии `MOYSKLAD_TOKEN`, иначе `mock` |
| `MOYSKLAD_TOKEN` | Bearer-токен МойСклад. Не коммитить |
| `MOYSKLAD_API_BASE` | `https://api.moysklad.ru/api/remap/1.2` |
| `MOYSKLAD_RETAIL_PRICE_TYPE` | Точное имя розничного типа цены; иначе берётся розничная / первая цена из `salePrices` |
| `MOYSKLAD_DEALER_PRICE_TYPE` | Имя дилерского или оптового типа цены |
| `PRODUCT_ID` | UUID товара для live-демо; иначе берётся первый товар из `get_products({ limit: 5 })` |

Загрузчик `src/core/env.js` читает `.env.local`, затем `.env`, и не перезаписывает уже заданные `process.env`. Файлы `.env`, `.env.local` и `*.env.local` указаны в `.gitignore`.

### 2.2. Docker

Из каталога `stand/`:

```bash
docker compose up --build
```

Сервер слушает `http://127.0.0.1:3000`. Журнал пишется в `stand/data/audit.ndjson`. Если рядом лежит `.env.local`, Compose подхватывает его без записи токена в образ.

Остановка:

```bash
docker compose down
```

### 2.3. Локально на Node.js

Оффлайн, без токена:

```bash
MOYSKLAD_MODE=mock npm start
MOYSKLAD_MODE=mock npm run demo
```

Живой API после заполнения `.env.local`:

```bash
npm start
npm run demo
```

Порт по умолчанию — `3000`. Его можно сменить переменной `PORT`.

Проверки:

```bash
npm test
```

Примеры запросов при запущенном сервере:

```bash
curl -s http://127.0.0.1:3000/health
curl -s "http://127.0.0.1:3000/api/products?limit=5"
curl -s "http://127.0.0.1:3000/api/price?productId=<uuid-или-prd_id>&price_type=retail"
curl -s "http://127.0.0.1:3000/api/stock?productId=<uuid-или-prd_id>"
curl -s "http://127.0.0.1:3000/api/price?productId=<uuid-или-prd_id>&price_type=dealer"
curl -s -X POST http://127.0.0.1:3000/api/demo/run
curl -s http://127.0.0.1:3000/api/audit
```

Если заголовок `X-Economi-Passport` не передан, стенд подставляет демонстрационный паспорт из `config/demo-passport.json`.

## 3. Структура файлов

```
stand/
  README.md                              этот документ
  package.json                           Node.js ≥ 20, скрипты start / demo / test
  .env.example                           шаблон переменных МойСклад без секретов
  Dockerfile                             образ локального сервера
  docker-compose.yml                     запуск на порту 3000
  config/
    policy.yaml                          политика default-deny
    demo-passport.json                   тестовый паспорт агента
  data/
    .gitkeep                             каталог журнала; audit.ndjson создаётся при работе
  src/
    server.js                            HTTP-сервер стенда
    adapters/moysklad.js                 адаптер МойСклад: mock и live GET-клиент
    mocks/moysklad-data.js               товары, склады, розничные и дилерские цены
    core/env.js                          загрузчик .env.local / .env
    core/policy.js                       проверка политики
    core/passport.js                     структура и проверка паспорта
    core/audit-log.js                    NDJSON-журнал с hash-chain
    core/gateway.js                      конвейер: паспорт → политика → адаптер → журнал
    core/yaml.js                         разбор policy.yaml без внешних пакетов
    core/units.js                        нормализация единиц в ОКЕИ
    demo/dealer-price-escalation.js      демо эскалации дилерской цены
  test/
    stand.test.js                        mock, live HTTP-клиент, политика, журнал, демо
```

Внешних npm-зависимостей нет: используются встроенные модули `http`, `crypto`, `fs`, `path`, `url` и нативный `fetch`.

## 4. Интерфейс адаптера МойСклад

Файл: `src/adapters/moysklad.js`. Класс `MoySkladAdapter`.

| Метод | Вызов МойСклад JSON API 1.2 | Что возвращает стенд |
|---|---|---|
| `get_products(filter)` | `GET /entity/product?limit=&offset=&expand=uom` | список `Product` |
| `get_price(productId, { priceType })` | `GET /entity/product/{id}` → `salePrices` | `Price`; `retail` или `dealer` |
| `get_stock(productId, warehouseId)` | `GET /report/stock/all` или `GET /report/stock/bystore` | `Stock` |

Клиент отправляет только GET с заголовками `Authorization: Bearer …`, `Accept: application/json;charset=utf-8`, `Accept-Encoding: gzip`. Мутации закрыты safety-гейтом.

Ошибки API (401, 403, 404, 429, 5xx) пробрасываются как `MoySkladApiError`: точный HTTP-статус и дословное тело ответа. Значение токена в текст ошибки и логи не попадает.

Канонический формат — слой 2 ECONOMI-002:

- `Product`: `id`, `sku`, `name.ru`, `unit` в ОКЕИ, `source.system = moysklad`;
- `Price`: `amount` строкой с двумя знаками, `currency = RUB`, `price_type`;
- `Stock`: `quantity`, `reserved` / `reserve`, `inTransit`, `available`, `availability`.

Нормализация:

- `"шт"` → ОКЕИ `796`, `"кг"` → `166`, `"упак"` → `778`;
- цены источника хранятся в копейках и делятся на 100;
- валюта источника — ISO 4217 `RUB`.

### Режим mock

В `src/mocks/moysklad-data.js` лежат ответы в форме МойСклад JSON API 1.2:

- организация ООО «СеверСнаб»;
- 5 товаров: перфоратор, кабель, перчатки, краска, саморезы;
- 2 склада: основной и розничный магазин;
- типы цен «Цена продажи», «Дилерская», «Закупочная»;
- остатки `stock` / `reserve` / `inTransit`.

Закупочная цена и поставщик есть в моке источника, но политика `hidden_always` не отдаёт их агенту.

### Демо-сценарий

`src/demo/dealer-price-escalation.js`:

1. в `live` читает `get_products({ limit: 5 })` и берёт первый товар или `PRODUCT_ID`;
2. агент запрашивает розничную цену;
3. агент запрашивает остаток;
4. агент запрашивает дилерскую цену и получает отказ `default-deny`;
5. стенд создаёт заявку `pending_owner` и пишет шаги в журнал.

Если каталог пуст или API вернул ошибку, демо печатает дословный текст ответа и завершается с кодом `!= 0`.

В mock-режиме розничная цена демо-товара — `12990.00 RUB`.

## 5. Политика, паспорт и журнал

- `config/policy.yaml` — `default: deny`. Проверенному агенту открыты `get_products`, `get_price` (`retail`) и `get_stock`. `Price.dealer` и `Price.purchase` закрыты.
- `src/core/passport.js` — минимальная структура паспорта ECONOMI-002 §4: агент, оператор, принципал, trust, статус, срок. Подпись Ed25519 на стенде не проверяется.
- `src/core/audit-log.js` — append-only NDJSON, поля `prev_hash` / `entry_hash` / `payload_hash`.

HTTP-эндпоинты сервера:

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/health` | живость стенда и текущий режим адаптера |
| GET | `/api/products` | каталог |
| GET | `/api/price` | цена; `price_type=dealer` даёт 403 и заявку владельцу |
| GET | `/api/stock` | остаток |
| GET/POST | `/api/demo/run` | прогон демо-сценария |
| GET | `/api/audit` | журнал и проверка hash-chain |

## 6. Что остаётся сделать вручную для живого аккаунта

Клиент чтения уже есть. Для проверки на реальном аккаунте нужно:

1. Создать тестовый аккаунт МойСклад или получить токен владельца и записать его только в `.env.local`.
2. Указать точные имена типов цен в `MOYSKLAD_RETAIL_PRICE_TYPE` и `MOYSKLAD_DEALER_PRICE_TYPE`, если они отличаются от «Цена продажи» / «Дилерская».
3. При необходимости задать `PRODUCT_ID` и склад для демо.
4. Проверить единицы измерения аккаунта и дополнить справочник ОКЕИ.
5. Оставить запись документов закрытой safety-гейтом.
6. Прогнать `npm run demo` на живых данных: розница разрешена, дилерская цена эскалируется.
7. Зафиксировать версию API и дату проверки в отчёте PoC. Не коммитить токен и не выдавать mock-прогон за живое подключение.
