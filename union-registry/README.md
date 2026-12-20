# Реестр Союза (`union-registry`)

Минимальный рабочий прототип реестра цифровых паспортов ИИ-агентов контура «Союз». Спецификация: [`UNION-PASSPORT-SPEC.md`](../UNION-PASSPORT-SPEC.md).

Прототип на Node.js ≥ 20 без внешних зависимостей: встроенные `http`, `crypto`, `fs`, `path`, `url`. Хранилище в памяти, опционально пишется в JSON-файл.

## Запуск локально

```bash
cd union-registry
npm start
```

Сервер слушает `process.env.PORT || 4000`. Для деплоя, например на Railway, достаточно задать `PORT`.

Тонкий срез сайта «Союз ИИ» отдаётся тем же процессом: `GET /` — HTML, `/styles.css` и `/app.js` — статика. JSON API реестра не меняет пути.

Полезные переменные окружения:

| Переменная | Смысл |
|---|---|
| `PORT` | Порт HTTP, по умолчанию `4000` |
| `UNION_JWT_SECRET` | Секрет HS256. Для локального запуска есть dev-значение; на общем стенде задайте свой секрет |
| `UNION_STORE_PATH` | Путь к JSON-файлу персистенции. Если не задан, данные живут только в памяти процесса |
| `UNION_ISSUANCE_URL` | URL страницы автономной выдачи паспорта, попадает в `passport_issuance_url` |

Проверка живости:

```bash
curl -s http://127.0.0.1:4000/health
```

## Как проверить 3 основных эндпоинта

Ниже — полный автономный поток MVP: email → согласие → внешний ID → выдача, затем проверка и мгновенный отзыв.

### 1. Онбординг и `POST /v1/passports` (выдача)

```bash
# Старт email-подтверждения. В прототипе токен возвращается в ответе.
START=$(curl -s -X POST http://127.0.0.1:4000/v1/onboarding/email/start \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.ru"}')
echo "$START"
TOKEN=$(node -e "console.log(JSON.parse(process.argv[1]).confirm_token)" "$START")
SESSION=$(node -e "console.log(JSON.parse(process.argv[1]).session_id)" "$START")

# Подтверждение владения агентом
curl -s -X POST http://127.0.0.1:4000/v1/onboarding/email/confirm \
  -H 'Content-Type: application/json' \
  -d "{\"token\":\"$TOKEN\",\"consent\":\"agent_ownership_confirmed\",\"session_metadata\":{\"user_agent\":\"curl\"}}"

# Привязка внешнего ID (локальный callback прототипа)
curl -s -X POST http://127.0.0.1:4000/v1/onboarding/external-id/callback \
  -H 'Content-Type: application/json' \
  -d "{\"session_id\":\"$SESSION\",\"provider\":\"sber_id\",\"subject\":\"demo-sub-1\",\"state\":\"local\"}"

# Выдача активного паспорта без ручного апрува
ISSUE=$(curl -s -X POST http://127.0.0.1:4000/v1/passports \
  -H 'Content-Type: application/json' \
  -d "{\"session_id\":\"$SESSION\",\"agent\":{\"label\":\"Закупщик\",\"description\":\"Читает цены\"},\"mandate\":{\"operations\":[\"read_prices\",\"read_stock\",\"sign_precontract\",\"confirm_payment\"],\"limits\":{\"max_amount\":{\"amount\":\"15000.00\",\"currency\":\"RUB\"}}}}")
echo "$ISSUE"
PASSPORT_ID=$(node -e "console.log(JSON.parse(process.argv[1]).passport_id)" "$ISSUE")
JWT=$(node -e "console.log(JSON.parse(process.argv[1]).token)" "$ISSUE")
```

Ожидается `status: "active"`, поля `passport_id`, `token` (JWT схемы Союза) и запись в реестре.

### 2. `POST /v1/passports/verify` (проверка за один вызов)

```bash
curl -s -X POST http://127.0.0.1:4000/v1/passports/verify \
  -H 'Content-Type: application/json' \
  -H 'X-Union-Client: economi-gateway' \
  -d "{\"token\":\"$JWT\",\"action\":\"read_prices\"}"
```

Ожидается `valid: true`, `status: "active"`, `reason: "ok"`.

Первый контакт без паспорта:

```bash
curl -s -X POST http://127.0.0.1:4000/v1/passports/verify \
  -H 'Content-Type: application/json' \
  -d '{"action":"read_prices"}'
```

Ожидается `valid: false`, `reason: "passport_missing"`, `verification_hint: "доступно с верификацией"`.

Эскалация оплаты человеку:

```bash
curl -s -X POST http://127.0.0.1:4000/v1/passports/verify \
  -H 'Content-Type: application/json' \
  -d "{\"token\":\"$JWT\",\"action\":\"confirm_payment\"}"
```

Ожидается `valid: true`, `escalation_required: true`, `reason: "human_escalation_required"`.

### 3. `POST /v1/passports/:id/revoke` (мгновенный отзыв)

```bash
curl -s -X POST "http://127.0.0.1:4000/v1/passports/$PASSPORT_ID/revoke" \
  -H 'Content-Type: application/json' \
  -d '{"reason":"owner_request","actor":"account_owner"}'

curl -s -X POST http://127.0.0.1:4000/v1/passports/verify \
  -H 'Content-Type: application/json' \
  -d "{\"token\":\"$JWT\",\"action\":\"read_prices\"}"
```

Сразу после отзыва проверка возвращает `valid: false`, `reason: "passport_revoked"`.

## Раскрытие личности

```bash
curl -s -X POST http://127.0.0.1:4000/v1/disclosures \
  -H 'Content-Type: application/json' \
  -d "{\"passport_id\":\"$PASSPORT_ID\",\"requester\":{\"type\":\"economi_operator\",\"id\":\"ecn_ops_1\"},\"case_id\":\"dispute_1\",\"basis\":\"спор по преддоговору\",\"fields\":[\"email\",\"external_id_ref\"]}"

curl -s http://127.0.0.1:4000/v1/disclosures/log
```

Сайт первого прохода: лендинг, мастер из 4 шагов, карточка паспорта с отзывом и публичная проверка. В MVP, пока нет почтового шлюза, после `POST /v1/onboarding/email/start` на странице появляется кнопка «Подтвердить по ссылке». Привязка внешнего ID идёт через локальный callback прототипа и не выдаётся за живой OIDC.

Публичная карточка без персональных данных:

```bash
AGENT_ID=$(node -e "console.log(JSON.parse(process.argv[1]).agent_id)" "$ISSUE")
curl -s "http://127.0.0.1:4000/v1/registry/agents/$AGENT_ID"
```

## Тесты

```bash
cd union-registry
npm test
```
