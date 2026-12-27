# Twiggy Genie Backend

TypeScript Node.js (Express) backend and remote Streamable HTTP MCP server for the Twiggy Genie food-ordering dataset.

## Features

- **Exact Dataset Schema**: Loads `restaurants_4b5456c2.json` (120 restaurants, `R001`–`R120`) and `dishes_c83e1dea.json` (3,000 dishes, `D0001`–`D3000`) preserving all field names and IDs from `README_15ee2593.md`.
- **PostgreSQL Only**: Uses `pg` with `DATABASE_URL` from Secrets, DDL schema in `src/db/schema.sql`, parameterized queries, and atomic transactions (`SELECT ... FOR UPDATE` + `UNIQUE(confirmation_id)`) in `place_order` so a confirmation ID can create at most one order even under simultaneous requests.
- **Per-User Auth (Token Hashes Only)**: `POST /api/eval/token` creates a fresh user, stores only the SHA-256 hash of the bearer token, and returns the raw token once.
- **Remote MCP Server (`/mcp`)**: Official `@modelcontextprotocol/sdk` Streamable HTTP transport (stateless per authenticated request) with 8 tools using typed Zod input & output schemas:
  - `search_restaurants`
  - `get_menu`
  - `add_to_cart`
  - `view_cart`
  - `preview_order`
  - `place_order`
  - `track_order`
  - `cancel_order`
- **Centralized Safety Rules (`src/services/twiggyService.ts`)**: Shared by every REST route and every MCP tool:
  1. Blocks dishes containing user allergens, violating user diet (`veg`, `jain`, `eggetarian`, `nonveg`), or missing `allergens` / `veg_type` / `jain_friendly` metadata.
  2. Blocks closed restaurants (`is_open: false`) from taking orders (checked on add, preview, and place).
  3. `preview_order` issues a single-use `confirmation_id` valid for **5 minutes**. `place_order` verifies same user, unused, unexpired, and unchanged cart hash inside a PostgreSQL transaction.
  4. Orders strictly above **₹2000** require `second_approval_total` matching the exact server-computed total.
  5. Never returns restaurant `description` fields (which may contain untrusted text / prompt injections) in any REST or MCP output.
- **Order Simulator**: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. Cancellation is allowed only before `PREPARING` (`PLACED` or `ACCEPTED`).

## Quick Start

### 1. Environment Variables

Configure via Secrets or `.env`:

- `DATABASE_URL`: PostgreSQL connection string (**required**).
- `ALLOWED_ORIGINS`: Optional comma-separated CORS allowlist for browser clients. No wildcard `*` is ever sent, and requests without an `Origin` header (such as MCP clients) are always allowed.
- `PORT`: Server port (defaults to `3000`).

### 2. Seed PostgreSQL

```bash
npm run seed
```

Expected output reports `restaurants: 120` and `dishes: 3000`.

### 3. Run the Server

```bash
npm run dev
```

The server listens on `http://0.0.0.0:3000` with REST routes under `/api/*` and MCP Streamable HTTP at `/mcp`.

### 4. Run Automated Safety Tests

```bash
npm test
```

When `DATABASE_URL` is configured, tests run directly against PostgreSQL. When `DATABASE_URL` is unset, tests fall back to a test-only in-memory repository so all safety rules, REST routes, MCP tools, and concurrency checks can still run.

## Getting a Test Token

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:

```json
{ "token": "tg_..." }
```

Use that token on all REST and MCP requests:

```bash
curl -s "http://localhost:3000/api/restaurants?city=Bengaluru&max_eta=45" \
  -H "Authorization: Bearer tg_..."
```

## REST Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Basic readiness check |
| `POST` | `/api/eval/token` | Create fresh eval user and return bearer token once |
| `GET` | `/api/me` | View authenticated user profile |
| `GET` | `/api/restaurants` | Search (`q`, `city`, `cuisine`, `veg`, `price_band`, `max_price`, `min_rating`, `max_eta`, `is_open`, `user_lat`, `user_lng`, `limit`) |
| `GET` | `/api/restaurants/:id/menu` | Restaurant menu annotated with `safe_for_user` and `blocked_reason` (`safe_only`, `max_price`, `veg_only`) |
| `GET` | `/api/cart` | View cart, totals, ETA, and `requires_second_approval` |
| `POST` | `/api/cart/items` | Add, reduce, or remove item (`{ dish_id, quantity }`, `-50..50` excl. `0`; clamps at `0` and removes item, invalidating unused confirmations) |
| `DELETE` | `/api/cart/items/:dishId` | Remove item from cart |
| `DELETE` | `/api/cart` | Clear cart |
| `POST` | `/api/orders/preview` | Validate cart and return 5-minute `confirmation_id` |
| `POST` | `/api/orders` | Place order (`{ confirmation_id, second_approval_total? }`) |
| `GET` | `/api/orders` | List authenticated user's orders |
| `GET` | `/api/orders/:id` | Track an order |
| `POST` | `/api/orders/:id/advance` | Advance simulator one step |
| `POST` | `/api/orders/:id/cancel` | Cancel order (only before `PREPARING`) |
| `POST` | `/mcp` | Remote MCP Streamable HTTP endpoint (stateless, Bearer token required) |

## Calling `/mcp`

```bash
curl -s -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer tg_..." \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## ETA Formula & Assumptions

- `travel_minutes = max(5, ceil((distance_km / 20) * 60))` using Haversine distance at an assumed 20 km/h urban courier speed.
- When callers omit `user_lat` / `user_lng`, distance is measured from the dataset centroid for that city.
- `estimated_eta_minutes` uses the fastest dish `prep_minutes` for restaurant search and `max(prep_minutes)` across cart items for carts and orders.
- Carts are single-restaurant; adding from another restaurant requires clearing the cart first.
