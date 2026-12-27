# NotiGift Bot

Приватный Telegram-бот и Mini App для отслеживания NFT-подарков, фильтров и алертов по Telegram, MRKT, Portals и Fragment. Стек: Cloudflare Workers, D1 и Pages.

## Подготовка

1. Создайте D1 database с именем `notigift-db` и скопируйте её ID в `wrangler.toml`.
2. Укажите адрес опубликованного Mini App в `WEBAPP_URL` и адрес Worker в `public/app.js` (`API_BASE`).
3. Установите зависимости и примените схему:

   ```sh
   npm install
   npm run db:init
   ```

4. Добавьте секреты Worker. Никогда не сохраняйте токены в Git:

   ```sh
   npx wrangler secret put BOT_TOKEN
   npx wrangler secret put INGEST_SECRET
   # Необязательные ключи источников:
   npx wrangler secret put MRKT_TOKEN
   npx wrangler secret put PORTALS_AUTH
   ```

5. Задайте свой Telegram ID в `ALLOWED_USER_IDS` (несколько ID разделяйте запятыми), затем выполните:

   ```sh
   npm run check
   npm run deploy
   ```

6. В BotFather настройте webhook на `https://<worker-host>/webhook`, затем опубликуйте каталог `public/` через Cloudflare Pages и установите адрес Pages как URL кнопки Mini App.

## Данные маркетов

- Fragment опрашивается Worker по cron раз в три минуты; для ограничения набора коллекций задайте `FRAGMENT_COLLECTIONS` в виде списка slug через запятую.
- Для MRKT и Portals укажите соответствующие Cloudflare secrets. Источники могут менять API и требовать обновления парсеров.
- Telegram Market требует MTProto-коллектор. Внешний коллектор может отправлять подготовленные listings на `POST /api/ingest`, передав `X-Ingest-Secret`. `collector/ingest_example.py` показывает форму запроса; получение данных с маркетов намеренно не входит в пример.

Для локальной разработки используйте `npm run db:init:local` и `npm run dev`. Настройки D1 и секреты для локальной среды задаются через Wrangler.

## API и безопасность

- Mini App API принимает только Telegram `initData`, проверенную HMAC подписью бота.
- `/api/ingest` требует `INGEST_SECRET`; webhook следует задавать только для собственного бота.
- После изменения `schema.sql` примените миграцию к D1: `npx wrangler d1 execute notigift-db --remote --file=./schema.sql`.
- Профиль использует `/api/profile`, `/api/keys`, `/api/keys/create`, `/api/keys/redeem` и `/api/subscription/test`; просмотр лота учитывается через `/api/listings/:id/view`.
- Не отправляйте токен BotFather или другие секреты в чат, коммиты или клиентский код. Если секрет случайно опубликован, немедленно отзовите его у провайдера.
