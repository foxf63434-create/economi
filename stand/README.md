# Локальный стенд ECONOMI — Фаза 0 PoC

**Дата:** 20.12.2026  
**Статус:** каркас локального стенда. Реальный МойСклад JSON API 1.2 не подключён: адаптер работает только на мок-данных.  
**Ветка:** `phase-0/local-stand`  
**Основание:** [ECONOMI-002-FULL-STACK.md](../ECONOMI-002-FULL-STACK.md), слои 2–5.

## 1. Назначение стенда

Стенд нужен для проверки коннектора к учётной системе в контуре Фазы 0:

- агент читает каталог, розничную цену и остаток через адаптер МойСклад;
- политика `default-deny` закрывает всё, что владелец явно не открыл;
- дилерская цена (`price_type: dealer`) агенту не выдаётся и эскалируется человеку;
- каждый шаг пишется в append-only журнал с SHA-256 hash-chain;
- запрос сопровождается цифровым паспортом агента.

Стенд закрывает локальную проверку критерия первого технического результата: разрешённое чтение проходит, запрещённый запрос отклоняется, результат можно повторить без внешнего аккаунта МойСклад.

## 2. Как поднять стенд

Требования: Node.js ≥ 20. Для контейнерного запуска — Docker и Docker Compose.

### 2.1. Docker

Из каталога `stand/`:

```bash
docker compose up --build
```

Сервер слушает `http://127.0.0.1:3000`. Журнал пишется в `stand/data/audit.ndjson`.

Остановка:

```bash
docker compose down
```

### 2.2. Локально на Node.js

Из каталога `stand/`:

```bash
node src/server.js
# или
npm start
```

Порт по умолчанию — `3000`. Его можно сменить переменной `PORT`.

Демо-сценарий без HTTP-сервера:

```bash
npm run demo
```

Проверки:

```bash
npm test
```

Примеры запросов при запущенном сервере:

```bash
curl -s http://127.0.0.1:3000/health
curl -s "http://127.0.0.1:3000/api/products"
curl -s "http://127.0.0.1:3000/api/price?productId=11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa1&price_type=retail"
curl -s "http://127.0.0.1:3000/api/stock?productId=11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa1&warehouseId=d4444444-4444-4444-8444-444444444444"
curl -s "http://127.0.0.1:3000/api/price?productId=11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa1&price_type=dealer"
curl -s -X POST http://127.0.0.1:3000/api/demo/run
curl -s http://127.0.0.1:3000/api/audit
```

Если заголовок `X-Economi-Passport` не передан, стенд подставляет демонстрационный паспорт из `config/demo-passport.json`.

## 3. Структура файлов

```
stand/
  README.md                              этот документ
  package.json                           Node.js ≥ 20, скрипты start / demo / test
  Dockerfile                             образ локального сервера
  docker-compose.yml                     запуск на порту 3000
  config/
    policy.yaml                          политика default-deny
    demo-passport.json                   тестовый паспорт агента
  data/
    .gitkeep                             каталог журнала; audit.ndjson создаётся при работе
  src/
    server.js                            HTTP-сервер стенда
    adapters/moysklad.js                 интерфейс адаптера МойСклад + мок
    mocks/moysklad-data.js               товары, склады, розничные и дилерские цены
    core/policy.js                       проверка политики
    core/passport.js                     структура и проверка паспорта
    core/audit-log.js                    NDJSON-журнал с hash-chain
    core/gateway.js                      конвейер: паспорт → политика → адаптер → журнал
    core/yaml.js                         разбор policy.yaml без внешних пакетов
    core/units.js                        нормализация единиц в ОКЕИ
    demo/dealer-price-escalation.js      демо эскалации дилерской цены
  test/
    stand.test.js                        проверки адаптера, политики, журнала и демо
```

Внешних npm-зависимостей нет: используются встроенные модули `http`, `crypto`, `fs`, `path`, `url`.

## 4. Интерфейс адаптера МойСклад

Файл: `src/adapters/moysklad.js`. Класс `MoySkladAdapter`. Режим по умолчанию — `mock`. Попытка включить `live` завершается ошибкой: реальный API на этом стенде не вызывается.

| Метод | Будущий вызов МойСклад JSON API 1.2 | Что возвращает стенд |
|---|---|---|
| `get_products(filter)` | `GET /api/remap/1.2/entity/product` | список `Product` |
| `get_price(productId, options)` | `GET /api/remap/1.2/entity/product/{id}` → `salePrices` | `Price`; `options.price_type`: `retail` или `dealer` |
| `get_stock(productId, warehouseId)` | `GET /api/remap/1.2/report/stock/bystore` | `Stock` |

Канонический формат — слой 2 ECONOMI-002:

- `Product`: `id`, `sku`, `name.ru`, `unit` в ОКЕИ, `source.system = moysklad`;
- `Price`: `amount` строкой с двумя знаками, `currency = RUB`, `price_type`;
- `Stock`: `quantity`, `reserved`, `available`, `availability`.

Нормализация:

- `"шт"` → ОКЕИ `796`, `"кг"` → `166`, `"упак"` → `778`;
- цены источника хранятся в копейках и делятся на 100;
- валюта источника — ISO 4217 `RUB`.

### Что замокировано

В `src/mocks/moysklad-data.js` лежат ответы в форме МойСклад JSON API 1.2:

- организация ООО «СеверСнаб»;
- 5 товаров: перфоратор, кабель, перчатки, краска, саморезы;
- 2 склада: основной и розничный магазин;
- типы цен «Цена продажи», «Дилерская», «Закупочная»;
- остатки `stock` / `reserve` / `inTransit`.

Закупочная цена и поставщик есть в моке источника, но политика `hidden_always` не отдаёт их агенту.

Демо-сценарий `src/demo/dealer-price-escalation.js`:

1. агент запросил розничную цену — получил `12990.00 RUB`;
2. агент запросил остаток — получил доступное количество;
3. агент запросил дилерскую цену — получил отказ `default-deny`;
4. стенд создал заявку на подтверждение владельцу и записал все шаги в журнал.

## 5. Политика, паспорт и журнал

- `config/policy.yaml` — `default: deny`. Проверенному агенту открыты `get_products`, `get_price` (`retail`) и `get_stock`. `Price.dealer` и `Price.purchase` закрыты.
- `src/core/passport.js` — минимальная структура паспорта ECONOMI-002 §4: агент, оператор, принципал, trust, статус, срок. Подпись Ed25519 на стенде не проверяется.
- `src/core/audit-log.js` — append-only NDJSON, поля `prev_hash` / `entry_hash` / `payload_hash`.

HTTP-эндпоинты сервера:

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/health` | живость стенда |
| GET | `/api/products` | каталог |
| GET | `/api/price` | цена; `price_type=dealer` даёт 403 и заявку владельцу |
| GET | `/api/stock` | остаток |
| GET/POST | `/api/demo/run` | прогон демо-сценария |
| GET | `/api/audit` | журнал и проверка hash-chain |

## 6. Что остаётся сделать вручную для реального МойСклад JSON API 1.2

Стенд специально не ходит в боевой аккаунт. Для подключения живого источника нужно:

1. Создать тестовый аккаунт МойСклад или получить токен владельца. Токен хранить только на стороне шлюза, не отдавать агенту.
2. Реализовать HTTP-клиент к `https://api.moysklad.ru/api/remap/1.2` с заголовком авторизации и режимом `live` в `MoySkladAdapter`.
3. Подключить чтение `GET /entity/product` с пагинацией `limit`/`offset` и фильтром `search`.
4. Сопоставить фактические имена типов цен аккаунта (`salePrices[].priceType.name`) с `retail` / `dealer` / `purchase`. На стенде имена заданы моком: «Цена продажи», «Дилерская», «Закупочная».
5. Подключить `GET /report/stock/bystore` или `GET /report/stock/all` и выбрать склад демо-аккаунта.
6. Проверить единицы измерения аккаунта и дополнить справочник ОКЕИ, если встретятся нестандартные `uom.name`.
7. Включить safety-гейт: запись документов МойСклад на стенде не реализована и должна оставаться закрытой.
8. Прогнать контрактные тесты на обезличенных фикстурах живых ответов и повторить демо: розница разрешена, дилерская цена эскалируется.
9. Зафиксировать версию API и дату проверки в отчёте PoC. Не выдавать мок-стенд за подключённый живой коннектор.
