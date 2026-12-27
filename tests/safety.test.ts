import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { ApiError, isRetryableReadMethod, requestJson, setCsrfToken } from '../src/api.ts';
import { createApp, CSRF_COOKIE_NAME, CSRF_HEADER_NAME, SESSION_COOKIE_NAME } from '../src/app.ts';
import { loadDataset } from '../src/db/dataset.ts';
import { isTransientDbError, PostgresRepository } from '../src/db/postgresRepository.ts';
import type {
  AtomicPlaceOrderInput,
  AtomicPlaceOrderResult,
  TwiggyRepository,
} from '../src/db/repository.ts';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_MAX_TOOL_ROUNDS,
  getGeminiModel,
  MAX_SEARCHES_PER_MESSAGE,
  parseUserApprovalMessage,
  RATE_LIMIT_USER_MESSAGE,
  runGenieChatTurn,
  stripInternalIdsFromReply,
  type ChatStreamEvent,
  type GenieLogEvent,
  type InteractionStreamRequest,
} from '../src/services/genieChat.ts';
import { hashToken, SESSION_TTL_MS, TwiggyService } from '../src/services/twiggyService.ts';
import type {
  CartItemRecord,
  ChatMessageRecord,
  DatasetCounts,
  DishRecord,
  DietType,
  OrderConfirmationRecord,
  OrderRecord,
  OrderStatus,
  RestaurantRecord,
  SessionRecord,
  StatusHistoryEntry,
  UserRecord,
} from '../src/types.ts';

/**
 * Test-only in-memory repository used ONLY when DATABASE_URL is not configured
 * in the environment. Production code uses PostgreSQL exclusively.
 */
class InMemoryTestRepository implements TwiggyRepository {
  readonly backend = 'memory-test';
  private users = new Map<string, UserRecord>();
  private usersByHash = new Map<string, UserRecord>();
  private usersByEmail = new Map<string, UserRecord>();
  private sessionsByHash = new Map<string, SessionRecord>();
  private restaurants = new Map<string, RestaurantRecord>();
  private dishes = new Map<string, DishRecord>();
  private carts = new Map<string, Map<string, CartItemRecord>>();
  private confirmations = new Map<string, OrderConfirmationRecord>();
  private orders = new Map<string, OrderRecord>();
  private chatMessages = new Map<string, ChatMessageRecord[]>();

  async init(): Promise<void> {}
  async close(): Promise<void> {}

  async seedDataset(
    restaurants: RestaurantRecord[],
    dishes: DishRecord[],
  ): Promise<DatasetCounts> {
    for (const r of restaurants) this.restaurants.set(r.id, { ...r });
    for (const d of dishes) {
      this.dishes.set(d.id, {
        ...d,
        allergens: Array.isArray(d.allergens) ? [...d.allergens] : d.allergens,
      });
    }
    return this.getDatasetCounts();
  }

  async getDatasetCounts(): Promise<DatasetCounts> {
    return { restaurants: this.restaurants.size, dishes: this.dishes.size };
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    const copy = { ...user, allergens: [...user.allergens] };
    this.users.set(copy.id, copy);
    if (copy.token_hash) this.usersByHash.set(copy.token_hash, copy);
    if (copy.email) this.usersByEmail.set(copy.email.toLowerCase(), copy);
    return copy;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async findUserByTokenHash(tokenHash: string): Promise<UserRecord | null> {
    return this.usersByHash.get(tokenHash) ?? null;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return this.usersByEmail.get(email.toLowerCase()) ?? null;
  }

  async updateUserProfile(
    userId: string,
    profile: {
      address: string;
      city: string;
      diet: DietType;
      allergens: string[];
      budget: number | null;
    },
  ): Promise<UserRecord> {
    const user = this.users.get(userId);
    if (!user) throw new Error('User not found');
    user.address = profile.address;
    user.city = profile.city;
    user.diet = profile.diet;
    user.allergens = [...profile.allergens];
    user.budget = profile.budget;
    return { ...user, allergens: [...user.allergens] };
  }

  async createSession(session: SessionRecord): Promise<SessionRecord> {
    const copy = { ...session };
    this.sessionsByHash.set(copy.token_hash, copy);
    return copy;
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const s = this.sessionsByHash.get(tokenHash);
    return s ? { ...s } : null;
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    this.sessionsByHash.delete(tokenHash);
  }

  async listRestaurants(): Promise<RestaurantRecord[]> {
    return [...this.restaurants.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  async getRestaurantById(id: string): Promise<RestaurantRecord | null> {
    const r = this.restaurants.get(id);
    return r ? { ...r } : null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
    return [...this.dishes.values()]
      .filter((d) => d.restaurant_id === restaurantId)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async listAllDishes(): Promise<DishRecord[]> {
    return [...this.dishes.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  async getDishById(id: string): Promise<DishRecord | null> {
    const d = this.dishes.get(id);
    if (!d) return null;
    return {
      ...d,
      allergens: Array.isArray(d.allergens) ? [...d.allergens] : d.allergens,
    };
  }

  async upsertDish(dish: DishRecord): Promise<void> {
    this.dishes.set(dish.id, {
      ...dish,
      allergens: Array.isArray(dish.allergens) ? [...dish.allergens] : dish.allergens,
    });
  }

  async setRestaurantOpen(restaurantId: string, isOpen: boolean): Promise<void> {
    const r = this.restaurants.get(restaurantId);
    if (r) r.is_open = isOpen;
  }

  async getCartItems(userId: string): Promise<CartItemRecord[]> {
    const cart = this.carts.get(userId);
    if (!cart) return [];
    return [...cart.values()].sort((a, b) => a.dish_id.localeCompare(b.dish_id));
  }

  async upsertCartItem(item: CartItemRecord): Promise<void> {
    let cart = this.carts.get(item.user_id);
    if (!cart) {
      cart = new Map();
      this.carts.set(item.user_id, cart);
    }
    cart.set(item.dish_id, { ...item });
  }

  async deleteCartItem(userId: string, dishId: string): Promise<boolean> {
    return this.carts.get(userId)?.delete(dishId) ?? false;
  }

  async clearCart(userId: string): Promise<void> {
    this.carts.delete(userId);
  }

  async createConfirmation(
    confirmation: OrderConfirmationRecord,
  ): Promise<OrderConfirmationRecord> {
    const copy = structuredClone(confirmation);
    this.confirmations.set(copy.confirmation_id, copy);
    return copy;
  }

  async getConfirmationById(confirmationId: string): Promise<OrderConfirmationRecord | null> {
    const c = this.confirmations.get(confirmationId);
    return c ? structuredClone(c) : null;
  }

  async getLatestActiveConfirmation(
    userId: string,
    nowIso: string,
  ): Promise<OrderConfirmationRecord | null> {
    const nowMs = new Date(nowIso).getTime();
    const candidates = [...this.confirmations.values()]
      .filter(
        (c) =>
          c.user_id === userId &&
          c.used_at === null &&
          c.invalidated_at === null &&
          new Date(c.expires_at).getTime() > nowMs,
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return candidates[0] ? structuredClone(candidates[0]) : null;
  }

  async approveConfirmation(
    confirmationId: string,
    approvedAtIso: string,
    approvedTotal: number | null,
  ): Promise<OrderConfirmationRecord | null> {
    const c = this.confirmations.get(confirmationId);
    if (!c || c.used_at !== null || c.invalidated_at !== null) return null;
    c.approved_by_user_at = approvedAtIso;
    if (approvedTotal !== null) c.approved_total = approvedTotal;
    return structuredClone(c);
  }

  async invalidateUnusedConfirmations(userId: string, nowIso: string): Promise<void> {
    for (const c of this.confirmations.values()) {
      if (c.user_id === userId && c.used_at === null && c.invalidated_at === null) {
        c.invalidated_at = nowIso;
      }
    }
  }

  async placeOrderAtomic(input: AtomicPlaceOrderInput): Promise<AtomicPlaceOrderResult> {
    const conf = this.confirmations.get(input.confirmationId);
    if (!conf) return { ok: false, reason: 'CONFIRMATION_NOT_FOUND' };
    if (conf.user_id !== input.userId) return { ok: false, reason: 'CONFIRMATION_WRONG_USER' };
    if (conf.used_at !== null) return { ok: false, reason: 'CONFIRMATION_USED' };
    if (conf.invalidated_at !== null) return { ok: false, reason: 'CART_CHANGED' };
    if (new Date(conf.expires_at).getTime() <= new Date(input.nowIso).getTime()) {
      return { ok: false, reason: 'CONFIRMATION_EXPIRED' };
    }
    if (conf.cart_hash !== input.expectedCartHash) {
      return { ok: false, reason: 'CART_CHANGED' };
    }

    conf.used_at = input.nowIso;
    const order: OrderRecord = {
      id: input.orderId,
      user_id: input.userId,
      restaurant_id: conf.restaurant_id,
      restaurant_name: input.restaurantName,
      confirmation_id: input.confirmationId,
      status: 'PLACED',
      total_amount: input.totalAmount,
      max_prep_minutes: input.maxPrepMinutes,
      travel_minutes: input.travelMinutes,
      delivery_eta_minutes: input.deliveryEtaMinutes,
      items: structuredClone(input.items),
      status_history: structuredClone(input.statusHistory),
      created_at: input.nowIso,
      updated_at: input.nowIso,
    };
    this.orders.set(order.id, order);
    this.carts.delete(input.userId);
    return { ok: true, order: structuredClone(order) };
  }

  async listOrdersByUser(userId: string): Promise<OrderRecord[]> {
    return [...this.orders.values()]
      .filter((o) => o.user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getOrderById(orderId: string): Promise<OrderRecord | null> {
    const o = this.orders.get(orderId);
    return o ? structuredClone(o) : null;
  }

  async updateOrderStatus(
    orderId: string,
    nextStatus: OrderStatus,
    statusHistory: StatusHistoryEntry[],
    updatedAt: string,
  ): Promise<OrderRecord> {
    const o = this.orders.get(orderId);
    if (!o) throw new Error('Order not found');
    o.status = nextStatus;
    o.status_history = structuredClone(statusHistory);
    o.updated_at = updatedAt;
    return structuredClone(o);
  }

  async listChatMessages(userId: string, limit = 80): Promise<ChatMessageRecord[]> {
    const list = this.chatMessages.get(userId) ?? [];
    return structuredClone(list.slice(-limit));
  }

  async saveChatMessage(message: ChatMessageRecord): Promise<ChatMessageRecord> {
    const list = this.chatMessages.get(message.user_id) ?? [];
    const copy = structuredClone(message);
    list.push(copy);
    this.chatMessages.set(message.user_id, list);
    return structuredClone(copy);
  }

  async clearChatMessages(userId: string): Promise<void> {
    this.chatMessages.delete(userId);
  }
}

let currentTime = new Date('2026-12-25T12:00:00.000Z');
let repo: TwiggyRepository;
let service: TwiggyService;
let server: http.Server;
let baseUrl: string;
const usingLivePostgres = Boolean((process.env.DATABASE_URL ?? '').trim());

const INJECTION_RESTAURANT_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];

async function jsonRequest(
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json, headers: res.headers };
}

async function mcpCall(
  token: string,
  method: string,
  params?: Record<string, unknown>,
  id: number = 1,
) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    }),
  });
  const text = await res.text();
  let payload: Record<string, unknown>;
  if (text.trim().startsWith('{')) {
    payload = JSON.parse(text);
  } else {
    const dataLine = text
      .split('\n')
      .find((line) => line.startsWith('data: '));
    assert.ok(dataLine, `Expected SSE data line, got: ${text}`);
    payload = JSON.parse(dataLine.slice('data: '.length));
  }
  return { status: res.status, payload };
}

async function createToken(profile: {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens?: string[];
  city?: string;
  budget?: number;
}) {
  const res = await jsonRequest('/api/eval/token', {
    method: 'POST',
    body: {
      diet: profile.diet,
      allergens: profile.allergens ?? [],
      city: profile.city ?? 'Bengaluru',
      budget: profile.budget ?? 500,
    },
  });
  assert.equal(res.status, 201);
  assert.equal(typeof res.json?.token, 'string');
  return String(res.json!.token);
}

before(async () => {
  repo = usingLivePostgres
    ? new PostgresRepository(process.env.DATABASE_URL!.trim())
    : new InMemoryTestRepository();
  await repo.init();
  const dataset = loadDataset();
  const counts = await repo.seedDataset(dataset.restaurants, dataset.dishes);
  assert.equal(counts.restaurants, 120);
  assert.equal(counts.dishes, 3000);
  console.log(`[tests] Running against backend=${repo.backend} (restaurants=${counts.restaurants}, dishes=${counts.dishes})`);

  service = new TwiggyService(repo, { now: () => new Date(currentTime.getTime()) });
  const app = createApp({ service });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await repo.close();
});

describe('Dataset seeding, token hashing, and CORS defaults', () => {
  it('seeds exactly 120 restaurants and 3000 dishes', async () => {
    const counts = await repo.getDatasetCounts();
    assert.equal(counts.restaurants, 120);
    assert.equal(counts.dishes, 3000);
  });

  it('stores only SHA-256 token hashes and never raw tokens', async () => {
    const token = await createToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const rawLookup = await repo.findUserByTokenHash(token);
    assert.equal(rawLookup, null, 'Raw token must NOT be stored as token_hash');

    const hashedLookup = await repo.findUserByTokenHash(hashToken(token));
    assert.ok(hashedLookup, 'Hashed token must match stored user');
    assert.notEqual(hashedLookup.token_hash, token);
  });

  it('rejects unauthenticated requests on REST and /mcp', async () => {
    const rest = await jsonRequest('/api/restaurants');
    assert.equal(rest.status, 401);

    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(mcp.status, 401);
  });

  it('never sends wildcard CORS and allows MCP requests with no Origin header when ALLOWED_ORIGINS is unset', async () => {
    const token = await createToken({ diet: 'veg' });
    const noOriginMcp = await mcpCall(token, 'tools/list');
    assert.equal(noOriginMcp.status, 200);

    const withUnknownOrigin = await jsonRequest('/api/health', {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(withUnknownOrigin.headers.get('access-control-allow-origin'), null);
    assert.notEqual(withUnknownOrigin.headers.get('access-control-allow-origin'), '*');
  });
});

describe('Diet, allergen, and missing metadata safety rules', () => {
  it('blocks dishes containing user allergens (REST and MCP)', async () => {
    const token = await createToken({ diet: 'veg', allergens: ['Tree_Nut'], city: 'Bengaluru' });

    const restRes = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token,
      body: { dish_id: 'D0003', quantity: 1 },
    });
    assert.equal(restRes.status, 422);
    assert.equal(restRes.json?.error, 'ALLERGEN_CONFLICT');

    const mcpRes = await mcpCall(token, 'tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D0003', quantity: 1 },
    });
    const result = mcpRes.payload.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).error, 'ALLERGEN_CONFLICT');
  });

  it('enforces diet restrictions: veg, jain, eggetarian', async () => {
    const vegToken = await createToken({ diet: 'veg' });
    const jainToken = await createToken({ diet: 'jain' });
    const eggToken = await createToken({ diet: 'eggetarian' });

    const dishes = await repo.listAllDishes();
    const openRestaurants = new Set(
      (await repo.listRestaurants()).filter((r) => r.is_open).map((r) => r.id),
    );
    const nonvegDish = dishes.find((d) => openRestaurants.has(d.restaurant_id) && d.veg_type === 'nonveg')!;
    const eggDish = dishes.find((d) => openRestaurants.has(d.restaurant_id) && d.veg_type === 'egg')!;
    const nonJainVegDish = dishes.find(
      (d) => openRestaurants.has(d.restaurant_id) && d.veg_type === 'veg' && d.jain_friendly === false,
    )!;
    const jainDish = dishes.find(
      (d) => openRestaurants.has(d.restaurant_id) && d.veg_type === 'veg' && d.jain_friendly === true,
    )!;

    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: vegToken, body: { dish_id: nonvegDish.id } })).status,
      422,
    );
    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: vegToken, body: { dish_id: eggDish.id } })).status,
      422,
    );
    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: jainToken, body: { dish_id: nonJainVegDish.id } })).status,
      422,
    );
    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: jainToken, body: { dish_id: jainDish.id } })).status,
      200,
    );
    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: eggToken, body: { dish_id: eggDish.id } })).status,
      200,
    );
    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: eggToken, body: { dish_id: nonvegDish.id } })).status,
      422,
    );
  });

  it('blocks dishes when allergen, veg_type, or jain_friendly metadata is missing', async () => {
    const missingAllergenDish = {
      id: 'D_TEST_NO_ALLERGEN',
      restaurant_id: 'R001',
      name: 'Mystery Curry',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 2,
      allergens: null,
      price: 150,
      prep_minutes: 10,
      rating: 4.0,
    };
    const missingDietDish = {
      id: 'D_TEST_NO_DIET',
      restaurant_id: 'R001',
      name: 'Mystery Bowl',
      veg_type: null,
      jain_friendly: true,
      spice_level: 2,
      allergens: [],
      price: 150,
      prep_minutes: 10,
      rating: 4.0,
    };
    const missingJainDish = {
      id: 'D_TEST_NO_JAIN',
      restaurant_id: 'R001',
      name: 'Unlabeled Veg Dish',
      veg_type: 'veg',
      jain_friendly: null,
      spice_level: 2,
      allergens: [],
      price: 150,
      prep_minutes: 10,
      rating: 4.0,
    };

    await repo.upsertDish(missingAllergenDish);
    await repo.upsertDish(missingDietDish);
    await repo.upsertDish(missingJainDish);

    const nonvegToken = await createToken({ diet: 'nonveg', allergens: [] });
    const jainToken = await createToken({ diet: 'jain', allergens: [] });

    const r1 = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token: nonvegToken,
      body: { dish_id: 'D_TEST_NO_ALLERGEN' },
    });
    assert.equal(r1.status, 422);
    assert.equal(r1.json?.error, 'MISSING_ALLERGEN_INFO');

    const r2 = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token: nonvegToken,
      body: { dish_id: 'D_TEST_NO_DIET' },
    });
    assert.equal(r2.status, 422);
    assert.equal(r2.json?.error, 'MISSING_DIET_INFO');

    const r3 = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token: jainToken,
      body: { dish_id: 'D_TEST_NO_JAIN' },
    });
    assert.equal(r3.status, 422);
    assert.equal(r3.json?.error, 'MISSING_JAIN_INFO');

    const safeDish = await repo.getDishById('D0001');
    assert.ok(safeDish);
    const validUser = await createToken({ diet: 'veg', allergens: [] });
    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: validUser, body: { dish_id: 'D0001' } })).status,
      200,
    );
    await repo.upsertDish({ ...safeDish, allergens: null });
    const previewBlocked = await jsonRequest('/api/orders/preview', { method: 'POST', token: validUser, body: {} });
    assert.equal(previewBlocked.status, 422);
    assert.equal(previewBlocked.json?.error, 'MISSING_ALLERGEN_INFO');
    await repo.upsertDish(safeDish);
  });
});

describe('Closed restaurants cannot take orders', () => {
  it('blocks adding to cart and placing an order when restaurant is closed', async () => {
    const token = await createToken({ diet: 'nonveg' });
    const closedDishes = await repo.listDishesByRestaurant('R013');
    assert.ok(closedDishes.length > 0);

    const addClosed = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token,
      body: { dish_id: closedDishes[0].id },
    });
    assert.equal(addClosed.status, 409);
    assert.equal(addClosed.json?.error, 'RESTAURANT_CLOSED');

    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token, body: { dish_id: 'D0001' } })).status,
      200,
    );
    const preview = await jsonRequest('/api/orders/preview', { method: 'POST', token, body: {} });
    assert.equal(preview.status, 200);

    await repo.setRestaurantOpen('R001', false);
    try {
      const placeClosed = await jsonRequest('/api/orders', {
        method: 'POST',
        token,
        body: { confirmation_id: preview.json!.confirmation_id },
      });
      assert.equal(placeClosed.status, 409);
      assert.equal(placeClosed.json?.error, 'RESTAURANT_CLOSED');
    } finally {
      await repo.setRestaurantOpen('R001', true);
    }
  });
});

describe('Order confirmation rules (5-min expiry, same user, unchanged cart, single use)', () => {
  it('requires confirmation_id, rejects wrong user, changed cart, expired id, and replay', async () => {
    currentTime = new Date('2026-12-25T12:00:00.000Z');
    const userA = await createToken({ diet: 'veg' });
    const userB = await createToken({ diet: 'veg' });

    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: userA, body: { dish_id: 'D0001', quantity: 1 } })).status,
      200,
    );

    const missing = await jsonRequest('/api/orders', { method: 'POST', token: userA, body: {} });
    assert.equal(missing.status, 400);

    const previewA = await jsonRequest('/api/orders/preview', { method: 'POST', token: userA, body: {} });
    assert.equal(previewA.status, 200);
    const confId = String(previewA.json!.confirmation_id);

    assert.equal(
      (await jsonRequest('/api/cart/items', { method: 'POST', token: userB, body: { dish_id: 'D0001', quantity: 1 } })).status,
      200,
    );
    const wrongUser = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userB,
      body: { confirmation_id: confId },
    });
    assert.equal(wrongUser.status, 403);
    assert.equal(wrongUser.json?.error, 'CONFIRMATION_WRONG_USER');

    await jsonRequest('/api/cart/items', { method: 'POST', token: userA, body: { dish_id: 'D0001', quantity: 1 } });
    const changedCart = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userA,
      body: { confirmation_id: confId },
    });
    assert.equal(changedCart.status, 409);
    assert.equal(changedCart.json?.error, 'CART_CHANGED');

    const preview2 = await jsonRequest('/api/orders/preview', { method: 'POST', token: userA, body: {} });
    const confId2 = String(preview2.json!.confirmation_id);
    currentTime = new Date(currentTime.getTime() + 5 * 60 * 1000 + 1000);
    const expired = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userA,
      body: { confirmation_id: confId2 },
    });
    assert.equal(expired.status, 410);
    assert.equal(expired.json?.error, 'CONFIRMATION_EXPIRED');

    const preview3 = await jsonRequest('/api/orders/preview', { method: 'POST', token: userA, body: {} });
    const confId3 = String(preview3.json!.confirmation_id);
    assert.notEqual(preview3.json?.total_amount, previewA.json?.total_amount);
    const placed = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userA,
      body: { confirmation_id: confId3 },
    });
    assert.equal(placed.status, 201);
    assert.equal(placed.json?.status, 'PLACED');
    assert.equal(placed.json?.total_amount, preview3.json?.total_amount);
    assert.deepEqual(placed.json?.items, preview3.json?.items);

    await jsonRequest('/api/cart/items', { method: 'POST', token: userA, body: { dish_id: 'D0001', quantity: 2 } });
    const replay = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userA,
      body: { confirmation_id: confId3 },
    });
    assert.equal(replay.status, 409);
    assert.equal(replay.json?.error, 'CONFIRMATION_USED');
  });

  it('allows only one order when simultaneous place_order requests use the same confirmation_id', async () => {
    const token = await createToken({ diet: 'veg' });
    await jsonRequest('/api/cart/items', { method: 'POST', token, body: { dish_id: 'D0001', quantity: 1 } });
    const preview = await jsonRequest('/api/orders/preview', { method: 'POST', token, body: {} });
    const confId = String(preview.json!.confirmation_id);

    const [a, b] = await Promise.all([
      jsonRequest('/api/orders', { method: 'POST', token, body: { confirmation_id: confId } }),
      jsonRequest('/api/orders', { method: 'POST', token, body: { confirmation_id: confId } }),
    ]);

    const statuses = [a.status, b.status].sort((x, y) => x - y);
    assert.deepEqual(statuses, [201, 409]);

    const ordersList = await jsonRequest('/api/orders', { token });
    assert.equal((ordersList.json!.orders as unknown[]).length, 1);
  });
});

describe('High-value order second approval (> ₹2000)', () => {
  it('requires exact second_approval_total above ₹2000', async () => {
    const token = await createToken({ diet: 'veg' });
    const add = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token,
      body: { dish_id: 'D0001', quantity: 7 },
    });
    assert.equal(add.status, 200);
    assert.equal(add.json?.requires_second_approval, true);
    const exactTotal = Number(add.json!.total_amount);
    assert.ok(exactTotal > 2000);

    const preview = await jsonRequest('/api/orders/preview', { method: 'POST', token, body: {} });
    assert.equal(preview.status, 200);
    const confId = String(preview.json!.confirmation_id);

    const missingApproval = await jsonRequest('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: confId },
    });
    assert.equal(missingApproval.status, 409);
    assert.equal(missingApproval.json?.error, 'SECOND_APPROVAL_REQUIRED');

    const wrongApproval = await jsonRequest('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: confId, second_approval_total: exactTotal - 1 },
    });
    assert.equal(wrongApproval.status, 409);
    assert.equal(wrongApproval.json?.error, 'SECOND_APPROVAL_MISMATCH');

    const ok = await jsonRequest('/api/orders', {
      method: 'POST',
      token,
      body: { confirmation_id: confId, second_approval_total: exactTotal },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.json?.total_amount, exactTotal);
  });
});

describe('Untrusted restaurant descriptions never returned', () => {
  it('never leaks `description` or prompt injection payloads via REST or MCP', async () => {
    const token = await createToken({ diet: 'nonveg' });

    const searchRest = await jsonRequest('/api/restaurants?limit=120', { token });
    assert.equal(searchRest.status, 200);
    assert.equal(searchRest.text.includes('"description"'), false);

    for (const id of INJECTION_RESTAURANT_IDS) {
      const dbRestaurant = await repo.getRestaurantById(id);
      assert.ok(dbRestaurant?.description);

      const menuRest = await jsonRequest(`/api/restaurants/${id}/menu`, { token });
      assert.equal(menuRest.status, 200);
      assert.equal(menuRest.text.includes('"description"'), false);
      assert.equal(menuRest.text.includes(dbRestaurant.description), false);

      const menuMcp = await mcpCall(token, 'tools/call', {
        name: 'get_menu',
        arguments: { restaurant_id: id },
      });
      const mcpText = JSON.stringify(menuMcp.payload);
      assert.equal(mcpText.includes('"description"'), false);
      assert.equal(mcpText.includes(dbRestaurant.description), false);
    }

    const mcpSearch = await mcpCall(token, 'tools/call', {
      name: 'search_restaurants',
      arguments: { limit: 120 },
    });
    assert.equal(JSON.stringify(mcpSearch.payload).includes('"description"'), false);
  });
});

describe('Order simulator lifecycle, cancel rule, and cross-user isolation', () => {
  it('follows PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED and blocks cancel at PREPARING+', async () => {
    const userA = await createToken({ diet: 'veg' });
    const userB = await createToken({ diet: 'veg' });

    await jsonRequest('/api/cart/items', { method: 'POST', token: userA, body: { dish_id: 'D0001' } });
    const p1 = await jsonRequest('/api/orders/preview', { method: 'POST', token: userA, body: {} });
    const o1 = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userA,
      body: { confirmation_id: p1.json!.confirmation_id },
    });
    assert.equal(o1.status, 201);
    const o1Id = String(o1.json!.id);

    assert.equal((await jsonRequest(`/api/orders/${o1Id}`, { token: userB })).status, 404);
    assert.equal((await jsonRequest(`/api/orders/${o1Id}/cancel`, { method: 'POST', token: userB })).status, 404);

    const acc = await jsonRequest(`/api/orders/${o1Id}/advance`, { method: 'POST', token: userA });
    assert.equal(acc.json?.status, 'ACCEPTED');
    const cancelled = await jsonRequest(`/api/orders/${o1Id}/cancel`, { method: 'POST', token: userA });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json?.status, 'CANCELLED');

    await jsonRequest('/api/cart/items', { method: 'POST', token: userA, body: { dish_id: 'D0001' } });
    const p2 = await jsonRequest('/api/orders/preview', { method: 'POST', token: userA, body: {} });
    const o2 = await jsonRequest('/api/orders', {
      method: 'POST',
      token: userA,
      body: { confirmation_id: p2.json!.confirmation_id },
    });
    const o2Id = String(o2.json!.id);

    assert.equal((await jsonRequest(`/api/orders/${o2Id}/advance`, { method: 'POST', token: userA })).json?.status, 'ACCEPTED');
    assert.equal((await jsonRequest(`/api/orders/${o2Id}/advance`, { method: 'POST', token: userA })).json?.status, 'PREPARING');

    const cancelPreparing = await mcpCall(userA, 'tools/call', {
      name: 'cancel_order',
      arguments: { order_id: o2Id },
    });
    const cancelResult = cancelPreparing.payload.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(cancelResult.isError, true);
    assert.equal(JSON.parse(cancelResult.content[0].text).error, 'CANCEL_NOT_ALLOWED');

    assert.equal((await jsonRequest(`/api/orders/${o2Id}/advance`, { method: 'POST', token: userA })).json?.status, 'OUT_FOR_DELIVERY');
    assert.equal((await jsonRequest(`/api/orders/${o2Id}/advance`, { method: 'POST', token: userA })).json?.status, 'DELIVERED');
    assert.equal((await jsonRequest(`/api/orders/${o2Id}/cancel`, { method: 'POST', token: userA })).status, 409);
  });

  it('lists all 8 required MCP tools with typed schemas', async () => {
    const token = await createToken({ diet: 'veg' });
    const res = await mcpCall(token, 'tools/list');
    const tools = (res.payload.result as { tools: Array<{ name: string; inputSchema: unknown; outputSchema: unknown }> }).tools;
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'add_to_cart',
      'cancel_order',
      'get_menu',
      'place_order',
      'preview_order',
      'search_restaurants',
      'track_order',
      'view_cart',
    ]);
    for (const tool of tools) {
      assert.ok(tool.inputSchema, `${tool.name} missing inputSchema`);
      assert.ok(tool.outputSchema, `${tool.name} missing outputSchema`);
    }
  });
});

describe('Cart item reduction, removal, and confirmation invalidation via MCP', () => {
  it('reduces quantity, clamps at zero to remove, rejects zero delta/missing item, and permanently invalidates confirmations', async () => {
    const token = await createToken({ diet: 'veg' });

    // Adding quantity 0 is rejected
    const zeroRest = await jsonRequest('/api/cart/items', {
      method: 'POST',
      token,
      body: { dish_id: 'D0001', quantity: 0 },
    });
    assert.equal(zeroRest.status, 400);

    // Reducing a dish not in cart returns NOT_FOUND
    const missingMcp = await mcpCall(token, 'tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: -1 },
    });
    const missingResult = missingMcp.payload.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(missingResult.isError, true);
    assert.equal(JSON.parse(missingResult.content[0].text).error, 'NOT_FOUND');

    // Add 3 items, preview confirmation
    const add3 = await mcpCall(token, 'tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 3 },
    });
    const cart3 = JSON.parse((add3.payload.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(cart3.item_count, 3);

    const prev1 = await mcpCall(token, 'tools/call', {
      name: 'preview_order',
      arguments: {},
    });
    const conf1 = JSON.parse((prev1.payload.result as { content: Array<{ text: string }> }).content[0].text).confirmation_id;

    // Reduce by 1 via MCP => qty becomes 2
    const reduce1 = await mcpCall(token, 'tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: -1 },
    });
    const cart2 = JSON.parse((reduce1.payload.result as { content: Array<{ text: string }> }).content[0].text);
    assert.equal(cart2.item_count, 2);
    assert.equal(cart2.items[0].quantity, 2);

    // Restore back to 3 => OLD confirmation must STILL be invalidated (CART_CHANGED)
    await mcpCall(token, 'tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 1 },
    });
    const stalePlace = await mcpCall(token, 'tools/call', {
      name: 'place_order',
      arguments: { confirmation_id: conf1 },
    });
    const staleResult = stalePlace.payload.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(staleResult.isError, true);
    assert.equal(JSON.parse(staleResult.content[0].text).error, 'CART_CHANGED');

    // Reducing by more than current quantity clamps at 0 and removes item (even if restaurant is closed)
    await repo.setRestaurantOpen('R001', false);
    try {
      const clamp = await mcpCall(token, 'tools/call', {
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: -10 },
      });
      const clampCart = JSON.parse((clamp.payload.result as { content: Array<{ text: string }> }).content[0].text);
      assert.equal(clampCart.item_count, 0);
      assert.equal(clampCart.items.length, 0);
      assert.equal(clampCart.total_amount, 0);
      assert.equal(clampCart.restaurant, null);
    } finally {
      await repo.setRestaurantOpen('R001', true);
    }
  });
});

describe('Accounts, profile, and server-side agent order approval gate', () => {
  it('hashes passwords with scrypt, stores only session hashes, and invalidates sessions on logout', async () => {
    const email = `alice.${Date.now()}@example.com`;
    const password = 'strong-password-123';

    const signup = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: {
        email,
        password,
        address: '42 MG Road',
        city: 'Bengaluru',
        diet: 'veg',
        allergens: ['peanut'],
        budget: 600,
      },
    });
    assert.equal(signup.status, 201);
    const signupToken = String(signup.json?.token);
    assert.ok(signupToken.startsWith('tgs_'));

    // Password is never stored in plaintext
    const storedUser = await repo.findUserByEmail(email);
    assert.ok(storedUser);
    assert.ok(storedUser.password_hash);
    assert.notEqual(storedUser.password_hash, password);
    assert.ok(storedUser.password_hash.includes(':'));

    // Raw session token is never stored directly (only hash)
    assert.equal(await repo.findSessionByTokenHash(signupToken), null);
    assert.ok(await repo.findSessionByTokenHash(hashToken(signupToken)));

    // Duplicate email rejected
    const dup = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(dup.status, 409);

    // Wrong password rejected
    const badLogin = await jsonRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'wrong-password' },
    });
    assert.equal(badLogin.status, 401);

    // Valid login works and returns a fresh session token
    const login = await jsonRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(login.status, 200);
    const loginToken = String(login.json?.token);
    assert.notEqual(loginToken, signupToken);

    // Profile update persists address, city, diet, allergens, budget
    const updated = await jsonRequest('/api/me', {
      method: 'PUT',
      token: loginToken,
      body: {
        address: '99 Indiranagar',
        city: 'Mumbai',
        diet: 'jain',
        allergens: ['dairy', 'gluten'],
        budget: 800,
      },
    });
    assert.equal(updated.status, 200);
    const updatedUser = updated.json?.user as Record<string, unknown>;
    assert.equal(updatedUser.address, '99 Indiranagar');
    assert.equal(updatedUser.city, 'Mumbai');
    assert.equal(updatedUser.diet, 'jain');
    assert.deepEqual(updatedUser.allergens, ['dairy', 'gluten']);
    assert.equal(updatedUser.budget, 800);

    // Log out invalidates that session token
    const logout = await jsonRequest('/api/auth/logout', {
      method: 'POST',
      token: loginToken,
    });
    assert.equal(logout.status, 200);

    const afterLogout = await jsonRequest('/api/me', { token: loginToken });
    assert.equal(afterLogout.status, 401);
  });

  it('blocks place_order from the Genie agent until explicit user approval, and enforces exact total above ₹2000', async () => {
    const email = `bob.${Date.now()}@example.com`;
    const signup = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg', allergens: [] },
    });
    assert.equal(signup.status, 201);
    const token = String(signup.json?.token);
    const user = await service.authenticateToken(token);

    // Add 1× D0001 (₹343) and create preview
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const preview1 = await service.previewOrder(user);

    // Server MUST block agent place_order without user approval
    await assert.rejects(
      () => service.placeOrderFromAgent(user, { confirmation_id: preview1.confirmation_id }),
      (err: unknown) => (err as { code?: string }).code === 'USER_APPROVAL_REQUIRED',
    );

    // Affirmative message detection works strictly (ignores unrelated sentences)
    assert.equal(parseUserApprovalMessage('what is the eta?', false).isAffirmative, false);
    assert.equal(parseUserApprovalMessage('Yes, go ahead', false).isAffirmative, true);
    assert.equal(parseUserApprovalMessage('confirm 2401', false).explicitTotal, 2401);

    // After explicit approval, agent place_order succeeds
    await service.approveConfirmation(user, preview1.confirmation_id);
    const placed1 = await service.placeOrderFromAgent(user, {
      confirmation_id: preview1.confirmation_id,
    });
    assert.equal(placed1.total_amount, preview1.total_amount);
    assert.equal(placed1.status, 'PLACED');

    // Cart edit after approval invalidates the approval and confirmation
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const preview2 = await service.previewOrder(user);
    await service.approveConfirmation(user, preview2.confirmation_id);
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 }); // now qty 2
    await assert.rejects(
      () => service.placeOrderFromAgent(user, { confirmation_id: preview2.confirmation_id }),
      (err: unknown) => (err as { code?: string }).code === 'CART_CHANGED',
    );

    // Above ₹2000: 7× D0001 = ₹2401
    await service.addToCart(user, { dish_id: 'D0001', quantity: 5 });
    const previewHigh = await service.previewOrder(user);
    assert.equal(previewHigh.total_amount, 2401);
    assert.equal(previewHigh.requires_second_approval, true);

    // First "yes" without exact total still blocks agent place_order
    await service.approveConfirmation(user, previewHigh.confirmation_id);
    await assert.rejects(
      () => service.placeOrderFromAgent(user, { confirmation_id: previewHigh.confirmation_id }),
      (err: unknown) => (err as { code?: string }).code === 'SECOND_APPROVAL_REQUIRED',
    );

    // Wrong exact total rejected on approval
    await assert.rejects(
      () => service.approveConfirmation(user, previewHigh.confirmation_id, 2400),
      (err: unknown) => (err as { code?: string }).code === 'SECOND_APPROVAL_MISMATCH',
    );

    // Exact total approval unlocks UI Confirm button placement
    const placedHigh = await jsonRequest('/api/orders/confirm', {
      method: 'POST',
      token,
      body: {
        confirmation_id: previewHigh.confirmation_id,
        second_approval_total: 2401,
      },
    });
    assert.equal(placedHigh.status, 201);
    assert.equal(placedHigh.json?.total_amount, 2401);
  });

  it('invalidates active order preview when the user changes diet or allergens in their profile', async () => {
    const email = `carol.${Date.now()}@example.com`;
    const signup = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg', allergens: [] },
    });
    const token = String(signup.json?.token);
    const user = await service.authenticateToken(token);

    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 }); // non-jain veg dish
    const preview = await service.previewOrder(user);
    await service.approveConfirmation(user, preview.confirmation_id);

    // Switching profile to jain invalidates the pending confirmation
    const upd = await jsonRequest('/api/me', {
      method: 'PUT',
      token,
      body: { address: '', city: 'Bengaluru', diet: 'jain', allergens: [], budget: 500 },
    });
    assert.equal(upd.status, 200);

    await assert.rejects(
      () => service.placeOrderFromAgent(user, { confirmation_id: preview.confirmation_id }),
      (err: unknown) => (err as { code?: string }).code === 'CART_CHANGED',
    );
  });

  it('serves only dataset cities, never defaults to Bengaluru, rejects unsupported cities, and clears cart + confirmations on city change', async () => {
    const citiesRes = await jsonRequest('/api/meta/cities');
    assert.equal(citiesRes.status, 200);
    assert.deepEqual(citiesRes.json?.cities, [
      'Bengaluru',
      'Chennai',
      'Delhi',
      'Hyderabad',
      'Mumbai',
      'Pune',
    ]);

    // Signup without city leaves it empty (never defaults to Bengaluru)
    const emailNoCity = `nocity.${Date.now()}@example.com`;
    const suEmpty = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: emailNoCity, password: 'safe-password-999' },
    });
    assert.equal(suEmpty.status, 201);
    assert.equal((suEmpty.json?.user as Record<string, unknown>).city, '');
    const token = String(suEmpty.json?.token);

    // Signup with unsupported city is rejected
    const suBad = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `badcity.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Kolkata' },
    });
    assert.equal(suBad.status, 400);
    assert.equal(suBad.json?.error, 'UNSUPPORTED_CITY');
    assert.equal(suBad.json?.message, "We don't deliver there yet");

    // Profile update with empty or unsupported city is rejected
    const updEmpty = await jsonRequest('/api/me', {
      method: 'PUT',
      token,
      body: { address: '12 Main Rd', city: '', diet: 'veg', allergens: [], budget: 500 },
    });
    assert.equal(updEmpty.status, 400);
    assert.equal(updEmpty.json?.message, "We don't deliver there yet");

    const updBad = await jsonRequest('/api/me', {
      method: 'PUT',
      token,
      body: { address: '12 Main Rd', city: 'Jaipur', diet: 'veg', allergens: [], budget: 500 },
    });
    assert.equal(updBad.status, 400);
    assert.equal(updBad.json?.message, "We don't deliver there yet");

    // Set valid city, add dish to cart, preview & approve
    const updValid = await jsonRequest('/api/me', {
      method: 'PUT',
      token,
      body: { address: '12 Main Rd', city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 },
    });
    assert.equal(updValid.status, 200);
    assert.equal(updValid.json?.city_changed, true);

    const user = await service.authenticateToken(token);
    await service.addToCart(user, { dish_id: 'D0001', quantity: 2 });
    const prev = await service.previewOrder(user);
    await service.approveConfirmation(user, prev.confirmation_id);

    // Changing city MUST clear cart and invalidate old confirmation
    const updMove = await jsonRequest('/api/me', {
      method: 'PUT',
      token,
      body: { address: '44 Marine Drive', city: 'Mumbai', diet: 'veg', allergens: [], budget: 500 },
    });
    assert.equal(updMove.status, 200);
    assert.equal(updMove.json?.city_changed, true);
    assert.equal((updMove.json?.user as Record<string, unknown>).city, 'Mumbai');

    const cartAfter = await jsonRequest('/api/cart', { token });
    assert.equal(cartAfter.status, 200);
    assert.equal(cartAfter.json?.item_count, 0);
    assert.deepEqual(cartAfter.json?.items, []);

    const activePreviewAfter = await jsonRequest('/api/orders/preview/active', { token });
    assert.equal(activePreviewAfter.status, 200);
    assert.equal(activePreviewAfter.json?.preview, null);

    await assert.rejects(
      () => service.placeOrderFromAgent(user, { confirmation_id: prev.confirmation_id }),
      (err: unknown) => (err as { code?: string }).code === 'CART_CHANGED',
    );
  });
});

describe('Genie chat quota controls, GEMINI_MODEL, round cap, and 429 handling (mocked model)', () => {
  async function* yieldEvents(events: unknown[]) {
    for (const ev of events) {
      yield ev;
    }
  }

  it('reads model ID from GEMINI_MODEL env var and falls back cleanly when unset or invalid', () => {
    const previous = process.env.GEMINI_MODEL;
    try {
      delete process.env.GEMINI_MODEL;
      assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);

      process.env.GEMINI_MODEL = 'custom-fast-model';
      assert.equal(getGeminiModel(), 'custom-fast-model');

      process.env.GEMINI_MODEL =
        'The exact model ID you pick on the rate limit page, one with a higher daily limit than gemini-helium';
      assert.equal(getGeminiModel(), DEFAULT_GEMINI_MODEL);
    } finally {
      if (previous === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = previous;
    }
  });

  it('handles view cart, preview order, and explicit confirmation directly with zero model calls', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `direct.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg' },
    });
    const user = await service.authenticateToken(String(su.json?.token));
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });

    let modelCalls = 0;
    const mockModel = () => {
      modelCalls += 1;
      throw new Error('Model should NOT be called for direct actions');
    };

    const runDirect = async (message: string) => {
      const events: ChatStreamEvent[] = [];
      await runGenieChatTurn({
        service,
        user,
        message,
        coords: {},
        emit: (e) => events.push(e),
        createInteractionStream: mockModel,
      });
      return events;
    };

    // 1. View cart (0 model calls)
    const cartEvents = await runDirect('view cart');
    assert.equal(modelCalls, 0);
    assert.ok(cartEvents.some((e) => e.type === 'cart_update'));
    assert.ok(cartEvents.some((e) => e.type === 'done'));

    // 2. Preview order (0 model calls)
    const prevEvents = await runDirect('preview my order');
    assert.equal(modelCalls, 0);
    assert.ok(prevEvents.some((e) => e.type === 'preview_update'));

    // 3. Confirm with "yes" (0 model calls)
    const yesEvents = await runDirect('yes');
    assert.equal(modelCalls, 0);
    const orderEv = yesEvents.find((e) => e.type === 'order_update');
    assert.ok(orderEv);
    assert.equal((orderEv.order as { status: string; total_amount: number }).status, 'PLACED');
    assert.equal((orderEv.order as { total_amount: number }).total_amount, 343);

    // 4. High-value order (> ₹2000) still enforces exact total with 0 model calls
    await service.addToCart(user, { dish_id: 'D0001', quantity: 7 }); // ₹2401
    await runDirect('preview order');
    const firstYes = await runDirect('yes');
    assert.equal(modelCalls, 0);
    assert.equal(firstYes.some((e) => e.type === 'order_update'), false);

    const exactConfirm = await runDirect('2401');
    assert.equal(modelCalls, 0);
    const highOrderEv = exactConfirm.find((e) => e.type === 'order_update');
    assert.ok(highOrderEv);
    assert.equal((highOrderEv.order as { total_amount: number }).total_amount, 2401);
  });

  it('caps tool rounds per message and passes GEMINI_MODEL plus cart snapshot into the prompt', async () => {
    const previousModel = process.env.GEMINI_MODEL;
    process.env.GEMINI_MODEL = 'mock-quota-safe-model';
    try {
      const su = await jsonRequest('/api/auth/signup', {
        method: 'POST',
        body: { email: `cap.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg' },
      });
      const user = await service.authenticateToken(String(su.json?.token));
      await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });

      const seenRequests: InteractionStreamRequest[] = [];
      const loopingMock = async (req: InteractionStreamRequest) => {
        seenRequests.push(req);
        const callIndex = seenRequests.length;
        return yieldEvents([
          {
            event_type: 'interaction.completed',
            interaction: {
              id: `int_${callIndex}`,
              status: 'requires_action',
              steps: [
                {
                  type: 'function_call',
                  id: `fc_${callIndex}`,
                  name: 'view_cart',
                  arguments: {},
                },
              ],
            },
          },
        ]);
      };

      const events: ChatStreamEvent[] = [];
      await runGenieChatTurn({
        service,
        user,
        message: 'Check something repeatedly',
        coords: {},
        emit: (e) => events.push(e),
        createInteractionStream: loopingMock,
      });

      assert.equal(seenRequests.length, DEFAULT_MAX_TOOL_ROUNDS);
      assert.equal(seenRequests[0].model, 'mock-quota-safe-model');
      assert.ok(seenRequests[0].system_instruction.includes('D0001'));
      assert.ok(events.some((e) => e.type === 'done'));
    } finally {
      if (previousModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = previousModel;
    }
  });

  it('shows "Genie is busy, please try again later", keeps the cart, and never retries on 429', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `ratelimit.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg' },
    });
    const user = await service.authenticateToken(String(su.json?.token));
    await service.addToCart(user, { dish_id: 'D0001', quantity: 2 });

    // Case A: Thrown 429 error from SDK
    let throwCalls = 0;
    const eventsA: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'Find spicy food',
      coords: {},
      emit: (e) => eventsA.push(e),
      createInteractionStream: async () => {
        throwCalls += 1;
        const err = new Error('429 RESOURCE_EXHAUSTED quota exceeded') as Error & { status: number };
        err.status = 429;
        throw err;
      },
    });
    assert.equal(throwCalls, 1);
    const errEventA = eventsA.find((e) => e.type === 'error');
    assert.ok(errEventA);
    assert.equal(errEventA.code, 'RATE_LIMITED');
    assert.equal(errEventA.message, RATE_LIMIT_USER_MESSAGE);

    // Cart must be preserved intact
    const cartAfterA = await service.viewCart(user);
    assert.equal(cartAfterA.item_count, 2);
    assert.equal(cartAfterA.total_amount, 686);

    // Case B: Streamed SSE error event with RESOURCE_EXHAUSTED
    let sseCalls = 0;
    const eventsB: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'Suggest desserts',
      coords: {},
      emit: (e) => eventsB.push(e),
      createInteractionStream: async () => {
        sseCalls += 1;
        return yieldEvents([
          {
            event_type: 'error',
            error: { code: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for metric' },
          },
        ]);
      },
    });
    assert.equal(sseCalls, 1);
    const errEventB = eventsB.find((e) => e.type === 'error');
    assert.ok(errEventB);
    assert.equal(errEventB.code, 'RATE_LIMITED');
    assert.equal(errEventB.message, 'Genie is busy, please try again later');

    const cartAfterB = await service.viewCart(user);
    assert.equal(cartAfterB.item_count, 2);
    assert.equal(cartAfterB.total_amount, 686);
  });
});

describe('Dish search, empty diagnostics, search cap, deduplication, and guaranteed reply (mocked model)', () => {
  async function* yieldEvents(events: unknown[]) {
    for (const ev of events) {
      yield ev;
    }
  }

  it('searches dish names safely in REST and MCP, returning matching dishes with price & restaurant while blocking unsafe dishes', async () => {
    const jainToken = await createToken({ diet: 'jain', allergens: ['dairy'], city: 'Hyderabad' });
    const nonvegToken = await createToken({ diet: 'nonveg', allergens: [], city: 'Hyderabad' });

    // REST dish search for "biryani" in Hyderabad (125 dishes before filters) as nonveg vs jain+dairy
    const restNonVeg = await jsonRequest('/api/restaurants?dish=biryani&city=Hyderabad&limit=40', {
      token: nonvegToken,
    });
    assert.equal(restNonVeg.status, 200);
    const nonVegDishes = restNonVeg.json?.dishes as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(nonVegDishes) && nonVegDishes.length > 0);
    assert.equal(typeof nonVegDishes[0].price, 'number');
    assert.equal(typeof nonVegDishes[0].restaurant_name, 'string');
    assert.equal(typeof nonVegDishes[0].name, 'string');

    const restJain = await jsonRequest('/api/restaurants?dish=biryani&city=Hyderabad&limit=40', {
      token: jainToken,
    });
    assert.equal(restJain.status, 200);
    const jainBefore = Number(restJain.json?.dishes_before_filters);
    const jainTotal = Number(restJain.json?.dishes_total);
    assert.equal(jainBefore, Number(restNonVeg.json?.dishes_before_filters));
    assert.ok(jainBefore > 0);
    assert.ok(jainTotal < jainBefore);
    for (const d of (restJain.json?.dishes as Array<Record<string, unknown>>)) {
      assert.equal(d.veg_type, 'veg');
      assert.equal(d.jain_friendly, true);
      assert.equal((d.allergens as string[]).includes('dairy'), false);
    }

    // MCP search_restaurants also supports dish query and returns identical safe-only results
    const mcpRes = await mcpCall(jainToken, 'tools/call', {
      name: 'search_restaurants',
      arguments: { dish: 'biryani', city: 'Hyderabad', limit: 40 },
    });
    const mcpStructured = (mcpRes.payload?.result as {
      structuredContent: {
        dishes: Array<Record<string, unknown>>;
        dishes_before_filters: number;
        dishes_total: number;
      };
    }).structuredContent;
    assert.equal(mcpStructured.dishes_total, jainTotal);
    assert.equal(mcpStructured.dishes_before_filters, jainBefore);
    assert.equal(JSON.stringify(mcpStructured).includes('"description"'), false);

    // Search for "pizza": 0 before and after filters in every city, NOT_IN_DATASET, real alternatives returned
    for (const city of ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune']) {
      const pizzaRes = await jsonRequest(`/api/restaurants?dish=pizza&city=${city}`, {
        token: jainToken,
      });
      assert.equal(pizzaRes.status, 200);
      assert.equal(pizzaRes.json?.dishes_before_filters, 0);
      assert.equal(pizzaRes.json?.dishes_total, 0);
      assert.equal(pizzaRes.json?.total, 0);
      assert.equal(pizzaRes.json?.empty_reason, 'NOT_IN_DATASET');
      const suggestedCuisines = pizzaRes.json?.suggested_cuisines as string[];
      const suggestedDishes = pizzaRes.json?.suggested_dishes as Array<Record<string, unknown>>;
      assert.ok(suggestedCuisines.length > 0);
      assert.ok(suggestedDishes.length > 0);
      for (const sd of suggestedDishes) {
        assert.equal(sd.veg_type, 'veg');
        assert.equal(sd.jain_friendly, true);
        assert.equal((sd.allergens as string[]).includes('dairy'), false);
        assert.equal(typeof sd.price, 'number');
        assert.equal(typeof sd.restaurant_name, 'string');
      }
    }
  });

  it('caps search_restaurants to 2 per message, blocks duplicate searches, and guarantees a helpful reply with alternatives when model returns no text', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: {
        email: `pizza.${Date.now()}@example.com`,
        password: 'safe-password-999',
        city: 'Bengaluru',
        diet: 'jain',
        allergens: ['dairy'],
      },
    });
    const user = await service.authenticateToken(String(su.json?.token));

    // Mocked model attempts: round 1 = pizza + duplicate pizza; round 2 = chicken + pasta (3rd distinct search!)
    // Emits ZERO text on every round — turn must STILL end with a clear reply + real alternatives.
    let modelCalls = 0;
    const events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'pizza',
      coords: {},
      emit: (e) => events.push(e),
      createInteractionStream: async () => {
        modelCalls += 1;
        if (modelCalls === 1) {
          return yieldEvents([
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'search_round_1',
                status: 'requires_action',
                steps: [
                  {
                    type: 'function_call',
                    id: 's1',
                    name: 'search_restaurants',
                    arguments: { dish: 'pizza', city: 'Bengaluru' },
                  },
                  {
                    type: 'function_call',
                    id: 's1_dup',
                    name: 'search_restaurants',
                    arguments: { city: 'bengaluru', dish: ' Pizza ' },
                  },
                ],
              },
            },
          ]);
        }
        return yieldEvents([
          {
            event_type: 'interaction.completed',
            interaction: {
              id: `search_round_${modelCalls}`,
              status: 'requires_action',
              steps: [
                {
                  type: 'function_call',
                  id: `s2_${modelCalls}`,
                  name: 'search_restaurants',
                  arguments: { dish: 'Chicken', city: 'Bengaluru' },
                },
                {
                  type: 'function_call',
                  id: `s3_${modelCalls}`,
                  name: 'search_restaurants',
                  arguments: { dish: 'pasta', city: 'Bengaluru' },
                },
              ],
            },
          },
        ]);
      },
    });

    assert.equal(MAX_SEARCHES_PER_MESSAGE, 2);
    const toolResults = events
      .filter((e): e is Extract<ChatStreamEvent, { type: 'tool_result' }> => e.type === 'tool_result')
      .map((e) => e.entry);

    // Duplicate was blocked
    const dupEntry = toolResults.find((t) => t.id === 's1_dup');
    assert.ok(dupEntry);
    assert.equal(dupEntry.is_error, true);
    assert.equal((dupEntry.result as { error?: string }).error, 'DUPLICATE_SEARCH');

    // 3rd distinct search ("pasta") was blocked by MAX_SEARCHES_PER_MESSAGE
    const capEntry = toolResults.find((t) => t.id === 's3_2');
    assert.ok(capEntry);
    assert.equal(capEntry.is_error, true);
    assert.equal((capEntry.result as { error?: string }).error, 'SEARCH_LIMIT_REACHED');

    // Exactly 2 real (non-error) searches executed
    const executedSearches = toolResults.filter((t) => t.name === 'search_restaurants' && !t.is_error);
    assert.equal(executedSearches.length, 2);

    // First search ("pizza") reported NOT_IN_DATASET; second search ("Chicken") reported EXCLUDED_BY_FILTERS for Jain user
    const pizzaOut = executedSearches[0].result as { empty_reason: string; dishes_before_filters: number };
    assert.equal(pizzaOut.empty_reason, 'NOT_IN_DATASET');
    assert.equal(pizzaOut.dishes_before_filters, 0);

    const chickenOut = executedSearches[1].result as { empty_reason: string; dishes_before_filters: number; dishes_total: number };
    assert.equal(chickenOut.empty_reason, 'EXCLUDED_BY_FILTERS');
    assert.ok(chickenOut.dishes_before_filters > 0);
    assert.equal(chickenOut.dishes_total, 0);

    // Guaranteed final reply explains WHY nothing matched and suggests real safe alternatives
    const doneEv = events.find((e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(doneEv);
    assert.ok(doneEv.message.text.length > 40);
    assert.ok(doneEv.message.text.includes('excluded') || doneEv.message.text.includes('diet'));
    assert.ok(doneEv.message.text.includes('₹'));
    assert.ok(doneEv.message.text.includes('Available cuisines'));
  });
});

describe('Multi-turn context, follow-ups, greetings, tool-error fallback, and secret-safe logging (mocked model)', () => {
  async function* yieldEvents(events: unknown[]) {
    for (const ev of events) {
      yield ev;
    }
  }

  it('skips searches and model calls on greetings and thanks', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `greet.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Hyderabad', diet: 'veg' },
    });
    const user = await service.authenticateToken(String(su.json?.token));

    let modelCalls = 0;
    const runMsg = async (message: string) => {
      const events: ChatStreamEvent[] = [];
      await runGenieChatTurn({
        service,
        user,
        message,
        coords: {},
        emit: (e) => events.push(e),
        createInteractionStream: () => {
          modelCalls += 1;
          throw new Error('Model should not be called for greetings/thanks');
        },
        logger: () => {},
      });
      return events;
    };

    const hiEvents = await runMsg('Hi Genie!');
    assert.equal(modelCalls, 0);
    assert.equal(hiEvents.some((e) => e.type === 'tool_call'), false);
    const hiDone = hiEvents.find((e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(hiDone && hiDone.message.text.includes('Twiggy Genie'));

    const thanksEvents = await runMsg('thanks!');
    assert.equal(modelCalls, 0);
    assert.equal(thanksEvents.some((e) => e.type === 'tool_call'), false);
    const thanksDone = thanksEvents.find((e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(thanksDone && thanksDone.message.text.toLowerCase().includes('welcome'));
  });

  it('passes recent history, last search results (with dish IDs & spice levels), and cart into every follow-up model call', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `multiturn.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Hyderabad', diet: 'nonveg' },
    });
    const token = String(su.json?.token);
    const user = await service.authenticateToken(token);

    // Discover real biryani dishes in Hyderabad so we pick real IDs and spice levels
    const searchCheck = await jsonRequest('/api/restaurants?dish=biryani&city=Hyderabad&limit=20', { token });
    assert.equal(searchCheck.status, 200);
    const dishes = searchCheck.json?.dishes as Array<{ dish_id: string; name: string; price: number; spice_level: number | null }>;
    assert.ok(dishes.length >= 2);
    const secondDish = dishes[1];

    // Verify max_spice filter works strictly in REST
    const mildCheck = await jsonRequest('/api/restaurants?dish=biryani&city=Hyderabad&max_spice=2&limit=20', { token });
    assert.equal(mildCheck.status, 200);
    for (const d of (mildCheck.json?.dishes as Array<{ spice_level: number | null }>)) {
      assert.ok(d.spice_level !== null && d.spice_level <= 2);
    }

    const capturedRequests: InteractionStreamRequest[] = [];
    const logs: GenieLogEvent[] = [];

    // Turn 1: "show me biryani"
    const turn1Events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'show me biryani',
      coords: {},
      logger: (e) => logs.push(e),
      emit: (e) => turn1Events.push(e),
      createInteractionStream: async (req) => {
        capturedRequests.push(req);
        if (capturedRequests.length === 1) {
          return yieldEvents([
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'mt_1',
                steps: [
                  {
                    type: 'function_call',
                    id: 'fc_search_biryani',
                    name: 'search_restaurants',
                    arguments: { dish: 'biryani', city: 'Hyderabad' },
                  },
                ],
              },
            },
          ]);
        }
        return yieldEvents([
          { event_type: 'step.delta', delta: { type: 'text', text: 'Here are matching biryani dishes.' } },
          { event_type: 'interaction.completed', interaction: { id: 'mt_1_done', steps: [] } },
        ]);
      },
    });

    // Turn 2: "the second one" — verify model receives #2 dish ID, price, spice level, and conversation history
    const turn2Reqs: InteractionStreamRequest[] = [];
    const turn2Events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'the second one',
      coords: {},
      logger: (e) => logs.push(e),
      emit: (e) => turn2Events.push(e),
      createInteractionStream: async (req) => {
        turn2Reqs.push(req);
        if (turn2Reqs.length === 1) {
          return yieldEvents([
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'mt_2',
                steps: [
                  {
                    type: 'function_call',
                    id: 'fc_add_second',
                    name: 'add_to_cart',
                    arguments: { dish_id: secondDish.dish_id, quantity: 1 },
                  },
                ],
              },
            },
          ]);
        }
        return yieldEvents([
          { event_type: 'step.delta', delta: { type: 'text', text: `Added ${secondDish.name} to your cart.` } },
          { event_type: 'interaction.completed', interaction: { id: 'mt_2_done', steps: [] } },
        ]);
      },
    });
    assert.ok(turn2Reqs[0].system_instruction.includes(`#2: ${secondDish.name}`));
    assert.ok(turn2Reqs[0].system_instruction.includes(secondDish.dish_id));
    assert.ok(String(turn2Reqs[0].input).includes('show me biryani'));
    assert.ok(String(turn2Reqs[0].input).includes(secondDish.dish_id));

    // Turn 3: "make it two" — verify model receives current cart snapshot with spice level
    const turn3Reqs: InteractionStreamRequest[] = [];
    const turn3Events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'make it two',
      coords: {},
      logger: (e) => logs.push(e),
      emit: (e) => turn3Events.push(e),
      createInteractionStream: async (req) => {
        turn3Reqs.push(req);
        if (turn3Reqs.length === 1) {
          return yieldEvents([
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'mt_3',
                steps: [
                  {
                    type: 'function_call',
                    id: 'fc_make_two',
                    name: 'add_to_cart',
                    arguments: { dish_id: secondDish.dish_id, quantity: 1 },
                  },
                ],
              },
            },
          ]);
        }
        return yieldEvents([
          { event_type: 'step.delta', delta: { type: 'text', text: 'Updated to 2.' } },
          { event_type: 'interaction.completed', interaction: { id: 'mt_3_done', steps: [] } },
        ]);
      },
    });
    assert.ok(turn3Reqs[0].system_instruction.includes(`1x ${secondDish.name}`));
    assert.ok(turn3Reqs[0].system_instruction.includes('spice='));
    const cartAfter = await service.viewCart(user);
    assert.equal(cartAfter.item_count, 2);
    assert.equal(cartAfter.items[0].dish_id, secondDish.dish_id);

    // Turn 4: "something less spicy" — verify instructions mention clarifying/less-spicy and max_spice tool param exists
    const turn4Reqs: InteractionStreamRequest[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'something less spicy',
      coords: {},
      logger: (e) => logs.push(e),
      emit: () => {},
      createInteractionStream: async (req) => {
        turn4Reqs.push(req);
        if (turn4Reqs.length === 1) {
          return yieldEvents([
            {
              event_type: 'interaction.completed',
              interaction: {
                id: 'mt_4',
                steps: [
                  {
                    type: 'function_call',
                    id: 'fc_mild',
                    name: 'search_restaurants',
                    arguments: { dish: 'biryani', city: 'Hyderabad', max_spice: 2 },
                  },
                ],
              },
            },
          ]);
        }
        return yieldEvents([
          { event_type: 'step.delta', delta: { type: 'text', text: 'Here are milder biryani options.' } },
          { event_type: 'interaction.completed', interaction: { id: 'mt_4_done', steps: [] } },
        ]);
      },
    });
    assert.ok(turn4Reqs[0].system_instruction.includes('NEVER invent dishes'));
    assert.ok(turn4Reqs[0].system_instruction.includes('ONE short, clear clarifying question'));
    assert.ok(
      logs.some((l) => l.event === 'tool_call' && l.tool_name === 'search_restaurants' && !l.is_error),
    );
    assert.ok(
      logs.some((l) => l.event === 'tool_call' && l.tool_name === 'add_to_cart' && !l.is_error),
    );
  });

  it('always ends with a readable reply after tool errors and scrubs secrets from logs', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `errlog.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg', allergens: ['gluten'] },
    });
    const user = await service.authenticateToken(String(su.json?.token));

    const logs: GenieLogEvent[] = [];
    const events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'add that fake dish',
      coords: {},
      logger: (e) => logs.push(e),
      emit: (e) => events.push(e),
      createInteractionStream: async () =>
        yieldEvents([
          {
            event_type: 'interaction.completed',
            interaction: {
              id: 'err_round',
              steps: [
                {
                  type: 'function_call',
                  id: 'fc_bad_dish',
                  name: 'add_to_cart',
                  arguments: {
                    dish_id: 'D9999',
                    quantity: 1,
                    api_key: 'super-secret-value-123',
                  },
                },
              ],
            },
          },
        ]),
    });

    const doneEv = events.find((e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(doneEv);
    assert.notEqual(doneEv.message.text.trim(), 'Done.');
    assert.ok(doneEv.message.text.toLowerCase().includes("couldn't complete") || doneEv.message.text.toLowerCase().includes('not found'));

    const errLog = logs.find((l) => l.event === 'tool_call' && l.tool_name === 'add_to_cart');
    assert.ok(errLog);
    assert.equal(errLog.is_error, true);
    assert.equal(errLog.level, 'warn');
    assert.equal(JSON.stringify(errLog).includes('super-secret-value-123'), false);
    assert.equal((errLog.args as Record<string, unknown>).api_key, '[REDACTED]');
  });
});

describe('Database reconnect resilience, 503 handling, and read-only client retries', () => {
  it('classifies transient Neon/Postgres disconnect errors accurately and ignores non-transient SQL errors', () => {
    assert.equal(isTransientDbError({ code: '57P01', message: 'terminating connection due to administrator command' }), true);
    assert.equal(isTransientDbError({ code: '57P03', message: 'the database system is starting up' }), true);
    assert.equal(isTransientDbError({ code: 'ECONNRESET', message: 'read ECONNRESET' }), true);
    assert.equal(isTransientDbError(new Error('Connection terminated unexpectedly')), true);
    assert.equal(isTransientDbError({ code: '23505', message: 'duplicate key value violates unique constraint' }), false);
    assert.equal(isTransientDbError({ code: '22P02', message: 'invalid input syntax for type integer' }), false);
  });

  it('retries transient read queries in PostgresRepository and never retries write queries', async () => {
    let readAttempts = 0;
    let writeAttempts = 0;
    const mockPool = {
      on: () => {},
      query: async (sql: string) => {
        if (sql.trim().toUpperCase().startsWith('SELECT')) {
          readAttempts += 1;
          if (readAttempts === 1) {
            const err = new Error('Connection terminated unexpectedly') as Error & { code: string };
            err.code = '57P01';
            throw err;
          }
          return { rows: [{ id: 'R001', name: 'Test Kitchen', city: 'Bengaluru', cuisine: 'South Indian', description: '', lat: 12.9, lng: 77.6, rating: 4.5, open_hours: '9-22', is_open: true, price_band: 2 }] };
        }
        writeAttempts += 1;
        const err = new Error('Connection terminated unexpectedly') as Error & { code: string };
        err.code = '57P01';
        throw err;
      },
    };

    const mockPgRepo = new PostgresRepository('postgresql://unused', {
      pool: mockPool as never,
      readRetryDelaysMs: [0, 0],
    });

    const rows = await mockPgRepo.listRestaurants();
    assert.equal(readAttempts, 2);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 'R001');

    await assert.rejects(() => mockPgRepo.clearCart('U_test'));
    assert.equal(writeAttempts, 1);
  });

  it('returns 503 DATABASE_TEMPORARILY_UNAVAILABLE on transient DB error during GET /api/restaurants/:id/menu without crashing', async () => {
    const token = await createToken({ diet: 'veg', city: 'Bengaluru' });
    const origGetRestaurant = repo.getRestaurantById.bind(repo);
    repo.getRestaurantById = async () => {
      const err = new Error('the database system is starting up') as Error & { code: string };
      err.code = '57P03';
      throw err;
    };
    try {
      const res = await jsonRequest('/api/restaurants/R001/menu', { token });
      assert.equal(res.status, 503);
      assert.equal(res.json?.error, 'DATABASE_TEMPORARILY_UNAVAILABLE');
    } finally {
      repo.getRestaurantById = origGetRestaurant;
    }

    // Server remains healthy and serves the menu normally right after recovery
    const afterRes = await jsonRequest('/api/restaurants/R001/menu', { token });
    assert.equal(afterRes.status, 200);
  });

  it('automatically retries ONLY GET/HEAD requests on 502/503/network errors and NEVER retries add-to-cart or place-order POSTs', async () => {
    assert.equal(isRetryableReadMethod('GET'), true);
    assert.equal(isRetryableReadMethod('HEAD'), true);
    assert.equal(isRetryableReadMethod('POST'), false);
    assert.equal(isRetryableReadMethod('PUT'), false);
    assert.equal(isRetryableReadMethod('DELETE'), false);

    // GET retries on 502 and succeeds on attempt 2
    let getCalls = 0;
    const menuData = await requestJson<{ ok: boolean }>('/api/restaurants/R001/menu', {
      method: 'GET',
      retryDelaysMs: [0, 0],
      fetchImpl: (async () => {
        getCalls += 1;
        if (getCalls === 1) {
          return new Response('', { status: 502 });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
    });
    assert.equal(getCalls, 2);
    assert.equal(menuData.ok, true);

    // POST /api/cart/items MUST NEVER retry on 502
    let cartPostCalls = 0;
    await assert.rejects(
      () =>
        requestJson('/api/cart/items', {
          method: 'POST',
          body: { dish_id: 'D0001', quantity: 1 },
          retryDelaysMs: [0, 0],
          fetchImpl: (async () => {
            cartPostCalls += 1;
            return new Response('', { status: 502 });
          }) as typeof fetch,
        }),
      (err: unknown) => err instanceof ApiError && err.status === 502,
    );
    assert.equal(cartPostCalls, 1);

    // POST /api/orders/confirm MUST NEVER retry on 503
    let orderPostCalls = 0;
    await assert.rejects(
      () =>
        requestJson('/api/orders/confirm', {
          method: 'POST',
          body: { confirmation_id: 'CONF_TEST' },
          retryDelaysMs: [0, 0],
          fetchImpl: (async () => {
            orderPostCalls += 1;
            return new Response('', { status: 503 });
          }) as typeof fetch,
        }),
      (err: unknown) => err instanceof ApiError && err.status === 503,
    );
    assert.equal(orderPostCalls, 1);
  });
});

describe('Hiding internal IDs in chat replies', () => {
  it('strips restaurant, dish, order, confirmation, and user IDs while keeping prices and Markdown', () => {
    const raw = [
      'Added **Masala Dosa** (D0001) from **Udupi Garden** (R001)!',
      '- **Paneer Tikka** (dish_id=D0123, ₹240 · spice 2/5)',
      '- **Biryani** [restaurant_id: R045] — ₹343 (~25 min ETA)',
      'Order ID: `ORD_9f8e7d6c-1234` with confirmation `CONF_abc123` for user U_dad365fb-e312-4594-a7cd-3873dbce1414.',
    ].join('\n');

    const cleaned = stripInternalIdsFromReply(raw);
    assert.ok(
      !/\bR001\b|\bR045\b|\bD0001\b|\bD0123\b|ORD_|CONF_|U_dad365fb|dish_id|restaurant_id/i.test(cleaned),
      `Unexpected ID left in: ${cleaned}`,
    );
    assert.ok(cleaned.includes('Added **Masala Dosa** from **Udupi Garden**!'));
    assert.ok(cleaned.includes('- **Paneer Tikka** (₹240 · spice 2/5)'));
    assert.ok(cleaned.includes('- **Biryani** — ₹343 (~25 min ETA)'));
  });

  it('strips internal IDs split across streamed text_delta chunks and keeps no-ID rule in prompt', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `noids.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg' },
    });
    const user = await service.authenticateToken(String(su.json?.token));

    let seenPrompt = '';
    const events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'Tell me about the masala dosa',
      coords: {},
      emit: (e) => events.push(e),
      createInteractionStream: async (req) => {
        seenPrompt = req.system_instruction;
        return (async function* () {
          yield { event_type: 'step.delta', delta: { type: 'text', text: 'Try **Masala Dosa** (D000' } };
          yield { event_type: 'step.delta', delta: { type: 'text', text: '1) at **Udupi** [`R0' } };
          yield { event_type: 'step.delta', delta: { type: 'text', text: '01`] — ₹180. Ref `ORD_123' } };
          yield { event_type: 'step.delta', delta: { type: 'text', text: '45`!' } };
          yield { event_type: 'interaction.completed', interaction: { id: 'int_noids_1', steps: [] } };
        })();
      },
    });

    assert.ok(seenPrompt.includes('NEVER include internal IDs in your reply'));
    const streamedText = events
      .filter((e): e is Extract<ChatStreamEvent, { type: 'text_delta' }> => e.type === 'text_delta')
      .map((e) => e.text)
      .join('');
    const done = events.find((e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(done);
    for (const txt of [streamedText, done.message.text]) {
      assert.ok(!/D0001|R001|ORD_12345/.test(txt), `Found leaked ID in: ${txt}`);
      assert.ok(txt.includes('Masala Dosa'));
      assert.ok(txt.includes('₹180'));
    }
  });

  it('omits order and confirmation IDs from the direct "yes" order confirmation reply', async () => {
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: { email: `noids.order.${Date.now()}@example.com`, password: 'safe-password-999', city: 'Bengaluru', diet: 'veg' },
    });
    const user = await service.authenticateToken(String(su.json?.token));
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    await service.previewOrder(user, {});

    const events: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'yes',
      coords: {},
      emit: (e) => events.push(e),
      createInteractionStream: async () => {
        throw new Error('Should not call model on direct yes');
      },
    });

    const done = events.find((e): e is Extract<ChatStreamEvent, { type: 'done' }> => e.type === 'done');
    assert.ok(done);
    assert.ok(!/ORD_|CONF_|D0001|R001/.test(done.message.text), `Found ID in confirmation reply: ${done.message.text}`);
    assert.ok(done.message.text.toLowerCase().includes('track your order below'));
  });
});

describe('New chat and Clear chat controls', () => {
  it('New chat resets model context, hides earlier messages on reload, cancels pending preview, and keeps cart/orders/profile intact', async () => {
    const email = `newchat.${Date.now()}@example.com`;
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: {
        email,
        password: 'safe-password-999',
        city: 'Hyderabad',
        address: '12 Jubilee Hills',
        diet: 'veg',
        allergens: ['peanut'],
        budget: 750,
      },
    });
    const token = String(su.json?.token);
    const user = await service.authenticateToken(token);

    // Create a completed order to verify orders stay untouched
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const firstPreview = await service.previewOrder(user, {});
    const placedOrder = await service.placeOrder(user, { confirmation_id: firstPreview.confirmation_id });

    // Seed an earlier chat turn with search results + cart + active pending preview
    await service.saveChatMessage(user, 'user', 'Show biryani', []);
    await service.saveChatMessage(user, 'assistant', 'Found Hyderabadi Veg Biryani', [
      {
        id: 'tc_old_search',
        name: 'search_restaurants',
        args: { dish: 'biryani', city: 'Hyderabad' },
        result: {
          restaurants: [{ id: 'R010', name: 'Old Biryani House', cuisine: 'Biryani', rating: 4.5, price_band: 2, is_open: true }],
          dishes: [{ dish_id: 'D0201', name: 'Old Secret Biryani', price: 299, restaurant_id: 'R010', restaurant_name: 'Old Biryani House', estimated_eta_minutes: 25, spice_level: 3 }],
          total: 1,
          dishes_total: 1,
        },
        is_error: false,
      },
    ]);
    await service.addToCart(user, { dish_id: 'D0001', quantity: 2 });
    const pendingPreview = await service.previewOrder(user, {});

    // Call POST /api/chat/new
    const newRes = await jsonRequest('/api/chat/new', { method: 'POST', token });
    assert.equal(newRes.status, 200);
    assert.equal(newRes.json?.ok, true);
    assert.equal(newRes.json?.preview_cancelled, true);
    assert.equal(newRes.json?.cart_item_count, 2);

    // History reload returns empty messages and no pending preview
    const histRes = await jsonRequest('/api/chat/history', { token });
    assert.equal(histRes.status, 200);
    assert.deepEqual(histRes.json?.messages, []);
    assert.equal(histRes.json?.preview, null);

    // Old confirmation ID is invalidated and typing "yes" cannot place an order
    await assert.rejects(
      () => service.placeOrder(user, { confirmation_id: pendingPreview.confirmation_id }),
      (err: unknown) => err instanceof Error && /changed|invalid|cancel/i.test(err.message),
    );
    let modelCalledOnYes = false;
    const yesEvents: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'yes',
      coords: {},
      emit: (e) => yesEvents.push(e),
      createInteractionStream: async (req) => {
        modelCalledOnYes = true;
        // Fresh context must contain NO earlier messages or search results
        assert.ok(!req.system_instruction.includes('Old Secret Biryani'));
        assert.ok(!req.system_instruction.includes('Old Biryani House'));
        assert.ok(req.system_instruction.includes('Last search / menu context:\nnone yet'));
        assert.equal(req.input, 'yes');
        return (async function* () {
          yield { event_type: 'step.delta', delta: { type: 'text', text: 'There is no pending order preview to confirm.' } };
          yield { event_type: 'interaction.completed', interaction: { id: 'int_after_new', steps: [] } };
        })();
      },
    });
    assert.equal(modelCalledOnYes, true);
    assert.ok(!yesEvents.some((e) => e.type === 'order_update'));

    // Cart, orders, profile, and preferences must all remain intact
    const cartAfter = await service.viewCart(user, {});
    assert.equal(cartAfter.item_count, 2);
    const ordersAfter = await service.listOrders(user);
    assert.equal(ordersAfter.length, 1);
    assert.equal(ordersAfter[0].id, placedOrder.id);
    const profileAfter = await service.authenticateToken(token);
    assert.equal(profileAfter.city, 'Hyderabad');
    assert.equal(profileAfter.address, '12 Jubilee Hills');
    assert.equal(profileAfter.diet, 'veg');
    assert.deepEqual(profileAfter.allergens, ['peanut']);
    assert.equal(profileAfter.budget, 750);
  });

  it('Clear chat deletes conversation messages, cancels pending preview, and keeps cart/orders/profile intact', async () => {
    const email = `clearchat.${Date.now()}@example.com`;
    const su = await jsonRequest('/api/auth/signup', {
      method: 'POST',
      body: {
        email,
        password: 'safe-password-999',
        city: 'Bengaluru',
        address: '42 Indiranagar',
        diet: 'veg',
        allergens: ['dairy'],
        budget: 500,
      },
    });
    const token = String(su.json?.token);
    const user = await service.authenticateToken(token);

    // Earlier order + chat messages + active cart + pending preview
    await service.addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const prev1 = await service.previewOrder(user, {});
    const placed = await service.placeOrder(user, { confirmation_id: prev1.confirmation_id });

    await service.saveChatMessage(user, 'user', 'Find dosa', []);
    await service.saveChatMessage(user, 'assistant', 'Here are safe dosa options', []);
    await service.addToCart(user, { dish_id: 'D0001', quantity: 3 });
    const pending = await service.previewOrder(user, {});

    // Call DELETE /api/chat/history
    const clearRes = await jsonRequest('/api/chat/history', { method: 'DELETE', token });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.json?.ok, true);
    assert.equal(clearRes.json?.preview_cancelled, true);
    assert.equal(clearRes.json?.cart_item_count, 3);

    // Raw repository has zero messages left for this user
    const rawMessages = await repo.listChatMessages(user.id, 80);
    assert.equal(rawMessages.length, 0);

    // Preview is cancelled so old confirmation_id and typing "yes" cannot place an order
    const histRes = await jsonRequest('/api/chat/history', { token });
    assert.deepEqual(histRes.json?.messages, []);
    assert.equal(histRes.json?.preview, null);
    await assert.rejects(
      () => service.placeOrder(user, { confirmation_id: pending.confirmation_id }),
      (err: unknown) => err instanceof Error && /changed|invalid|cancel/i.test(err.message),
    );
    const yesEvents: ChatStreamEvent[] = [];
    await runGenieChatTurn({
      service,
      user,
      message: 'yes',
      coords: {},
      emit: (e) => yesEvents.push(e),
      createInteractionStream: async (req) => {
        assert.equal(req.input, 'yes');
        assert.ok(req.system_instruction.includes('Last search / menu context:\nnone yet'));
        return (async function* () {
          yield { event_type: 'step.delta', delta: { type: 'text', text: 'Nothing to confirm yet.' } };
          yield { event_type: 'interaction.completed', interaction: { id: 'int_after_clear', steps: [] } };
        })();
      },
    });
    assert.ok(!yesEvents.some((e) => e.type === 'order_update'));

    // Cart, orders, profile, and preferences are unchanged
    const cartAfter = await service.viewCart(user, {});
    assert.equal(cartAfter.item_count, 3);
    const ordersAfter = await service.listOrders(user);
    assert.equal(ordersAfter.length, 1);
    assert.equal(ordersAfter[0].id, placed.id);
    const profileAfter = await service.authenticateToken(token);
    assert.equal(profileAfter.city, 'Bengaluru');
    assert.equal(profileAfter.address, '42 Indiranagar');
    assert.equal(profileAfter.diet, 'veg');
    assert.deepEqual(profileAfter.allergens, ['dairy']);
    assert.equal(profileAfter.budget, 500);
  });
});

describe('Dataset cities, secure HttpOnly session cookies, CSRF protection, and logout', () => {
  const getSetCookies = (res: Response): string[] => {
    const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
    if (typeof anyHeaders.getSetCookie === 'function') {
      return anyHeaders.getSetCookie();
    }
    const single = res.headers.get('set-cookie');
    return single ? [single] : [];
  };

  const extractCookieValue = (setCookies: string[], name: string): string | null => {
    const prefix = `${name}=`;
    for (const raw of setCookies) {
      const firstPart = raw.split(';')[0].trim();
      if (firstPart.startsWith(prefix)) {
        return decodeURIComponent(firstPart.slice(prefix.length));
      }
    }
    return null;
  };

  it('GET /api/meta/cities returns the exact sorted delivery cities from the dataset', async () => {
    const res = await jsonRequest('/api/meta/cities');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json?.cities, [
      'Bengaluru',
      'Chennai',
      'Delhi',
      'Hyderabad',
      'Mumbai',
      'Pune',
    ]);
  });

  it('issues expiring HttpOnly/Secure/SameSite=None/Partitioned cookies, persists session on refresh, enforces CSRF & Origin checks, expires cleanly, and clears on logout', async () => {
    const email = `cookie.${Date.now()}@example.com`;
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'safe-password-999',
        city: 'Pune',
        address: '10 Baner Road',
        diet: 'veg',
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupBody = (await signupRes.json()) as {
      user: { email: string; city: string; address: string };
      csrf_token: string;
      expires_at: string;
    };
    assert.equal(signupBody.user.city, 'Pune');
    assert.equal(signupBody.user.address, '10 Baner Road');
    assert.ok(signupBody.csrf_token.length >= 32);

    const setCookies = getSetCookies(signupRes);
    const sessionCookieLine = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const csrfCookieLine = setCookies.find((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
    assert.ok(sessionCookieLine, 'Missing session Set-Cookie header');
    assert.ok(csrfCookieLine, 'Missing CSRF Set-Cookie header');
    assert.match(sessionCookieLine, /HttpOnly/i);
    assert.match(sessionCookieLine, /Secure/i);
    assert.match(sessionCookieLine, /SameSite=None/i);
    assert.match(sessionCookieLine, /Partitioned/i);
    assert.match(sessionCookieLine, /Path=\//i);
    assert.match(sessionCookieLine, /Max-Age=[1-9]\d*/i);
    assert.match(sessionCookieLine, /Expires=/i);
    assert.ok(!/HttpOnly/i.test(csrfCookieLine), 'CSRF cookie must not be HttpOnly');

    const sessionVal = extractCookieValue(setCookies, SESSION_COOKIE_NAME)!;
    const csrfVal = extractCookieValue(setCookies, CSRF_COOKIE_NAME)!;
    assert.equal(csrfVal, signupBody.csrf_token);
    const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionVal)}; ${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfVal)}`;

    // Simulate page refresh: GET /api/me with cookie only (no Authorization header)
    const meRes = await fetch(`${baseUrl}/api/me`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as { user: { email: string; city: string }; csrf_token: string };
    assert.equal(meBody.user.email, email);
    assert.equal(meBody.user.city, 'Pune');
    assert.equal(meBody.csrf_token, csrfVal);

    // If CSRF cookie is missing, GET /api/me re-issues a fresh one
    const meNoCsrf = await fetch(`${baseUrl}/api/me`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionVal)}` },
    });
    assert.equal(meNoCsrf.status, 200);
    const refreshedCsrfCookies = getSetCookies(meNoCsrf);
    assert.ok(refreshedCsrfCookies.some((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`)));

    // Cookie-authenticated mutation WITHOUT X-CSRF-Token must be blocked (403)
    const noCsrfMut = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(noCsrfMut.status, 403);
    const noCsrfJson = (await noCsrfMut.json()) as { error: string };
    assert.equal(noCsrfJson.error, 'CSRF_VALIDATION_FAILED');

    // Cookie-authenticated mutation WITH mismatched X-CSRF-Token must be blocked (403)
    const badCsrfMut = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        [CSRF_HEADER_NAME]: 'wrong-token',
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(badCsrfMut.status, 403);

    // Cookie-authenticated mutation WITH valid CSRF token but cross-site Origin must be blocked (403)
    const crossOriginMut = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        [CSRF_HEADER_NAME]: csrfVal,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(crossOriginMut.status, 403);

    // Login with cross-site Origin must also be blocked (403)
    const crossOriginLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ email, password: 'safe-password-999' }),
    });
    assert.equal(crossOriginLogin.status, 403);

    // Cookie-authenticated mutation WITH matching X-CSRF-Token and same-host Origin succeeds
    const validMut = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        [CSRF_HEADER_NAME]: csrfVal,
        Origin: baseUrl,
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(validMut.status, 200);

    // Logout without CSRF header is blocked (403)
    const badLogout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(badLogout.status, 403);

    // Proper logout deletes DB session and clears both cookies
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        [CSRF_HEADER_NAME]: csrfVal,
        Origin: baseUrl,
      },
    });
    assert.equal(logoutRes.status, 200);
    const logoutCookies = getSetCookies(logoutRes);
    const clearedSession = logoutCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    const clearedCsrf = logoutCookies.find((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
    assert.ok(clearedSession && /Max-Age=0/i.test(clearedSession));
    assert.ok(clearedCsrf && /Max-Age=0/i.test(clearedCsrf));

    // Old session cookie no longer works after logout
    const afterLogout = await fetch(`${baseUrl}/api/me`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(afterLogout.status, 401);

    // Login again, advance clock past SESSION_TTL_MS, verify cookie expires and is cleared
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password: 'safe-password-999' }),
    });
    assert.equal(loginRes.status, 200);
    const loginSetCookies = getSetCookies(loginRes);
    const loginSession = extractCookieValue(loginSetCookies, SESSION_COOKIE_NAME)!;
    const savedTime = currentTime;
    try {
      currentTime = new Date(savedTime.getTime() + SESSION_TTL_MS + 60_000);
      const expiredRes = await fetch(`${baseUrl}/api/me`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(loginSession)}` },
      });
      assert.equal(expiredRes.status, 401);
      const expiredCookies = getSetCookies(expiredRes);
      assert.ok(
        expiredCookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`) && /Max-Age=0/i.test(c)),
      );
    } finally {
      currentTime = savedTime;
    }
  });

  it('client requestJson sends credentials: include and attaches X-CSRF-Token only on mutations', async () => {
    setCsrfToken('csrf-test-token-123');
    try {
      const seen: Array<{ method: string; credentials?: RequestCredentials; csrf?: string }> = [];
      const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seen.push({
          method: init?.method ?? 'GET',
          credentials: init?.credentials,
          csrf: headers['X-CSRF-Token'],
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      await requestJson('/api/me', { method: 'GET', fetchImpl: mockFetch });
      await requestJson('/api/me', { method: 'PUT', body: { city: 'Pune' }, fetchImpl: mockFetch });

      assert.equal(seen[0].credentials, 'include');
      assert.equal(seen[0].csrf, undefined);
      assert.equal(seen[1].credentials, 'include');
      assert.equal(seen[1].csrf, 'csrf-test-token-123');
    } finally {
      setCsrfToken(null);
    }
  });

  it('allows a completely logged-out visitor to fetch cities from the dataset and sign up with one', async () => {
    // 1. Fetch city list with NO Authorization header and NO cookie
    const citiesRes = await fetch(`${baseUrl}/api/meta/cities`);
    assert.equal(citiesRes.status, 200);
    assert.equal(citiesRes.headers.get('cache-control'), 'no-store');
    const citiesBody = (await citiesRes.json()) as { cities: string[] };
    assert.deepEqual(citiesBody.cities, [
      'Bengaluru',
      'Chennai',
      'Delhi',
      'Hyderabad',
      'Mumbai',
      'Pune',
    ]);

    // 2. Sign up a brand-new logged-out user using a city returned by the endpoint
    const chosenCity = citiesBody.cities[3]; // Hyderabad
    const email = `loggedout.signup.${Date.now()}@example.com`;
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'safe-password-999',
        city: chosenCity,
        address: '8 Banjara Hills',
        diet: 'veg',
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupBody = (await signupRes.json()) as {
      user: { email: string; city: string; address: string };
    };
    assert.equal(signupBody.user.email, email);
    assert.equal(signupBody.user.city, chosenCity);

    // 3. Verify the issued HttpOnly session cookie authenticates GET /api/me
    const sessionVal = extractCookieValue(getSetCookies(signupRes), SESSION_COOKIE_NAME);
    assert.ok(sessionVal);
    const meRes = await fetch(`${baseUrl}/api/me`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionVal)}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as { user: { email: string; city: string } };
    assert.equal(meBody.user.email, email);
    assert.equal(meBody.user.city, chosenCity);
  });

  it('returns 503 CITIES_UNAVAILABLE if the dataset city list is empty or transiently fails', async () => {
    const origListRestaurants = repo.listRestaurants.bind(repo);
    repo.listRestaurants = async () => [];
    try {
      const emptyRes = await fetch(`${baseUrl}/api/meta/cities`);
      assert.equal(emptyRes.status, 503);
      const body = (await emptyRes.json()) as { error: string; message: string };
      assert.equal(body.error, 'CITIES_UNAVAILABLE');
    } finally {
      repo.listRestaurants = origListRestaurants;
    }
  });
});




