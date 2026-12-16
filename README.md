# QR Table Ordering System

A dependency-light, single-restaurant-capable QR table ordering system built with Node.js (CommonJS), Express 4, Socket.IO 4, vanilla HTML/CSS/JS and a local JSON database. Customers scan a table QR, browse the live menu, customize items/deals and place an order. Staff manage the menu and move orders through statuses from a reception dashboard.

Money examples use PKR, but the currency is configurable per restaurant.

## Requirements

- Node.js **18 or newer** (`engines.node >= 18`)
- No build step, no frontend framework

## Quick start

```bash
cd qr-menu-system
npm install
cp .env.example .env      # Windows: copy .env.example .env
# edit .env: set ADMIN_PASSWORD and SESSION_SECRET at minimum
npm start
```

Open:

- Customer menu: <http://localhost:5050/q/blanco/T1>
- Staff login: <http://localhost:5050/login>
- Reception dashboard: <http://localhost:5050/dashboard/blanco>
- Admin / QR setup: <http://localhost:5050/admin/blanco>
- Health: <http://localhost:5050/api/health>

`ADMIN_PASSWORD` is required in production; startup fails if it is missing or still the placeholder value. `SESSION_SECRET` must also be a long random value in production. In development an unset password locks admin endpoints until configured.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm start` | Start the server. |
| `npm run dev` | Same as start. |
| `npm test` | Run the plain-Node smoke test suite (isolated temp DB, no live data touched). |
| `npm run seed` | Seed/refresh the Blanco demo restaurant from `MENU_DATA_PATH`. Existing orders are kept. |
| `npm run seed -- --reset-orders` | Same, but intentionally clears orders. Use only for test data. |

## Environment variables

See `.env.example`. Key options:

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `5050` | HTTP port. |
| `NODE_ENV` | `development` | `production` enables secure cookies and strict startup checks. |
| `ADMIN_PASSWORD` | empty | Required in production; admin/staff login password. |
| `SESSION_SECRET` | insecure dev default | HMAC signing key for the httpOnly session cookie. Required in production. |
| `PUBLIC_BASE_URL` | `http://localhost:<PORT>` | Base URL encoded into QR codes. Set to your real HTTPS domain before printing. |
| `ALLOWED_ORIGIN` | empty | Comma-separated list of allowed CORS origins. Empty means same-origin/localhost dev only. |
| `ASSETS_DIR` | `./public/assets` | Directory served at `/assets`. `./public/assets/placeholder.svg` is always available as a fallback. |
| `MENU_DATA_PATH` | `../Craving spot/js/menu-data.js` | Source file used only by `npm run seed`. |
| `DB_PATH` | `<project>/data/db.json` | Optional override used by tests/deployments. |

## Project structure

```text
qr-menu-system/
├─ server.js               Express API, auth, Socket.IO rooms, static pages
├─ store.js                Atomic, serialized JSON store + helpers
├─ data/
│  ├─ db.json              Live data (restaurants, orders, counters)
│  └─ db.backup.json       Rolling backup of the previous good file
├─ public/
│  ├─ menu.html            Customer menu page
│  ├─ dashboard.html       Reception dashboard page
│  ├─ admin.html           Admin / QR setup page
│  ├─ login.html           Staff login page
│  ├─ css/app.css          Shared styles, print sheet rules
│  ├─ js/menu.js           Menu, cart, order, status UI
│  ├─ js/dashboard.js      Live orders, sound, elapsed time, fallback polling
│  ├─ js/admin.js          Admin CRUD, categories, tables, QR
│  └─ assets/              Menu images and placeholder.svg
└─ scripts/
   ├─ seed-blanco.js       Blanco demo seed (never wipes orders by default)
   └─ smoke-test.js        npm test suite
```

## Data and backups

- `store.js` writes through `db.json.tmp` and `fs.renameSync`, so a crash cannot leave a half-written `db.json`.
- Writes are serialized through a promise queue; concurrent order submissions cannot clobber each other.
- Before each write, the previous good `db.json` is copied to `data/db.backup.json`.
- If `db.json` is missing or corrupt, the server attempts to restore from the backup; if that also fails it initializes an empty DB and logs the error. **Keep external backups of `data/db.json` for production.**

Seeding never deletes orders unless `--reset-orders` is passed.

## QR codes and `PUBLIC_BASE_URL`

QR links have the stable form:

```text
PUBLIC_BASE_URL/q/:slug/:tableCode
```

For example, `http://localhost:5050/q/blanco/T1`. QR codes are generated locally by the `qrcode` package via authenticated `GET /api/admin/qr?data=...`; no external QR service is contacted.

Before printing, set `PUBLIC_BASE_URL` to the public HTTPS origin (for example `https://menu.example.com`). The admin page shows a warning if a localhost base is used with `NODE_ENV=production`. Scanning a QR from a phone requires a hostname reachable by the phone, not `localhost`.

Admin page → **Tables & QR codes** lets you rename tables, deactivate/reactivate them and print a QR sheet via **Print QR sheet**.

## Auth, privacy and rooms

- Login posts to `POST /api/auth/login` and sets a signed, httpOnly, `SameSite=Lax` cookie (`Secure` in production). Login attempts are rate limited.
- `/admin/:slug`, `/dashboard/:slug`, `/api/admin/*`, the order list and order status PATCH require that cookie.
- Customers only get `GET /api/restaurants/:slug/orders/:orderId/status`, returning `{ id, status, updatedAt }`.
- Socket.IO rooms:
  - `menu:<slug>` — public menu update notifications (no order data).
  - `order:<id>` — status-only updates for that order.
  - `rest:<slug>` — authenticated staff room receiving full order events.

`POST /api/restaurants/:slug/orders` is rate limited (60/minute) and accepts an optional `clientOrderId` for idempotent retries within a 2-minute window.

## Order correctness

- Server recalculates all prices from the current menu; client-supplied prices, totals and status are ignored.
- Items must be available, belong to an active category, and the table must be active with `ordering.enabled === true`.
- Sizes and modifier groups/options are validated against the restaurant data; required/min/max/single/multi rules are enforced.
- Status transitions are validated: `placed → accepted/preparing/cancelled`, `accepted → preparing/cancelled`, `preparing → ready/cancelled`, `ready → served/cancelled`; terminal states cannot change.
- `shortCode` comes from a per-restaurant, per-day sequential counter stored in `db.meta.counters`, not from the current time.

## Deployment notes

Run behind TLS (reverse proxy such as Caddy/Nginx/Cloudflare Tunnel). Set:

```env
NODE_ENV=production
ADMIN_PASSWORD=<strong-password>
SESSION_SECRET=<long-random-secret>
PUBLIC_BASE_URL=https://menu.example.com
```

Behind a proxy, `app.set('trust proxy', 1)` is already enabled. Same-origin CORS is the default; set `ALLOWED_ORIGIN` only if the dashboard/admin are served from another trusted origin.

## Known limitations

- Local JSON DB is suitable for a single Node process / small operation. For multiple processes or high volume, move to SQLite/Postgres.
- Networking/payment is intentionally out of scope: flow is **pay at counter**.
- Auth is one shared admin password (no per-user accounts or roles beyond admin/staff).
- Image paths in seeded data point to `/assets/images/...`; replace files in `public/assets` or set `ASSETS_DIR`. Missing images fall back to `/assets/placeholder.svg`.
- There is no automated browser UI test; `npm test` covers HTTP APIs, auth, validation, privacy, QR and concurrent DB writes.
