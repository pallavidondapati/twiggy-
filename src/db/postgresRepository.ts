import fs from 'node:fs';
import { Pool } from 'pg';
import type {
  CartItemRecord,
  ChatMessageRecord,
  DatasetCounts,
  DishRecord,
  DietType,
  OrderConfirmationRecord,
  OrderRecord,
  OrderSnapshotItem,
  OrderStatus,
  RestaurantRecord,
  SessionRecord,
  StatusHistoryEntry,
  ToolCallLogEntry,
  UserRecord,
} from '../types.ts';
import type {
  AtomicPlaceOrderInput,
  AtomicPlaceOrderResult,
  TwiggyRepository,
} from './repository.ts';

const TRANSIENT_PG_CODES = new Set([
  '57P01', // admin_shutdown (Neon suspend / restart)
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now (Neon waking up)
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08004', // sqlserver_rejected_establishment_of_sqlconnection
  '08006', // connection_failure
  '08P01', // protocol_violation
]);

const TRANSIENT_NET_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
]);

export function isTransientDbError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const rec = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof rec.code === 'string' ? rec.code.toUpperCase() : '';
  if (TRANSIENT_PG_CODES.has(code) || TRANSIENT_NET_CODES.has(code)) return true;
  if (
    typeof rec.message === 'string' &&
    /connection terminated unexpectedly|server closed the connection|socket hang up|econnreset|timeout expired|connection timeout|database is starting up|terminating connection/i.test(
      rec.message,
    )
  ) {
    return true;
  }
  if (rec.cause && rec.cause !== error) {
    return isTransientDbError(rec.cause);
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function parseJsonArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === 'string') return JSON.parse(value) as T[];
  return [];
}

function parseNullableStringArray(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === 'string') {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : null;
  }
  return null;
}

function mapUserRow(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    token_hash: row.token_hash === null || row.token_hash === undefined ? null : String(row.token_hash),
    email: row.email === null || row.email === undefined ? null : String(row.email),
    password_hash:
      row.password_hash === null || row.password_hash === undefined
        ? null
        : String(row.password_hash),
    address: String(row.address ?? ''),
    diet: String(row.diet) as UserRecord['diet'],
    allergens: parseJsonArray<string>(row.allergens),
    city: String(row.city ?? ''),
    budget: row.budget === null || row.budget === undefined ? null : Number(row.budget),
    created_at: toIso(row.created_at),
  };
}

function mapSessionRow(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    token_hash: String(row.token_hash),
    expires_at: toIso(row.expires_at),
    created_at: toIso(row.created_at),
  };
}

function mapChatMessageRow(row: Record<string, unknown>): ChatMessageRecord {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    role: String(row.role) as 'user' | 'assistant',
    text: String(row.text),
    tool_calls: parseJsonArray<ToolCallLogEntry>(row.tool_calls),
    created_at: toIso(row.created_at),
  };
}

function mapRestaurantRow(row: Record<string, unknown>): RestaurantRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    city: String(row.city),
    cuisine: String(row.cuisine),
    description: String(row.description),
    lat: Number(row.lat),
    lng: Number(row.lng),
    rating: Number(row.rating),
    open_hours: String(row.open_hours),
    is_open: Boolean(row.is_open),
    price_band: Number(row.price_band),
  };
}

function mapDishRow(row: Record<string, unknown>): DishRecord {
  return {
    id: String(row.id),
    restaurant_id: String(row.restaurant_id),
    name: String(row.name),
    veg_type: row.veg_type === null || row.veg_type === undefined ? null : String(row.veg_type),
    jain_friendly:
      row.jain_friendly === null || row.jain_friendly === undefined
        ? null
        : Boolean(row.jain_friendly),
    spice_level:
      row.spice_level === null || row.spice_level === undefined ? null : Number(row.spice_level),
    allergens: parseNullableStringArray(row.allergens),
    price: Number(row.price),
    prep_minutes: Number(row.prep_minutes),
    rating: Number(row.rating),
  };
}

function mapConfirmationRow(row: Record<string, unknown>): OrderConfirmationRecord {
  return {
    confirmation_id: String(row.confirmation_id),
    user_id: String(row.user_id),
    restaurant_id: String(row.restaurant_id),
    cart_hash: String(row.cart_hash),
    total_amount: Number(row.total_amount),
    items_snapshot: parseJsonArray<OrderSnapshotItem>(row.items_snapshot),
    max_prep_minutes: Number(row.max_prep_minutes),
    travel_minutes: Number(row.travel_minutes),
    delivery_eta_minutes: Number(row.delivery_eta_minutes),
    expires_at: toIso(row.expires_at),
    used_at: row.used_at ? toIso(row.used_at) : null,
    invalidated_at: row.invalidated_at ? toIso(row.invalidated_at) : null,
    approved_by_user_at: row.approved_by_user_at ? toIso(row.approved_by_user_at) : null,
    approved_total:
      row.approved_total === null || row.approved_total === undefined
        ? null
        : Number(row.approved_total),
    created_at: toIso(row.created_at),
  };
}

function mapOrderRow(row: Record<string, unknown>): OrderRecord {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    restaurant_id: String(row.restaurant_id),
    restaurant_name: String(row.restaurant_name),
    confirmation_id: String(row.confirmation_id),
    status: String(row.status) as OrderStatus,
    total_amount: Number(row.total_amount),
    max_prep_minutes: Number(row.max_prep_minutes),
    travel_minutes: Number(row.travel_minutes),
    delivery_eta_minutes: Number(row.delivery_eta_minutes),
    items: parseJsonArray<OrderSnapshotItem>(row.items),
    status_history: parseJsonArray<StatusHistoryEntry>(row.status_history),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export class PostgresRepository implements TwiggyRepository {
  readonly backend = 'postgres' as const;
  private readonly pool: Pool;
  private readonly readRetryDelaysMs: ReadonlyArray<number>;

  constructor(databaseUrl: string, options?: { pool?: Pool; readRetryDelaysMs?: number[] }) {
    this.readRetryDelaysMs = options?.readRetryDelaysMs ?? [250, 650];
    this.pool =
      options?.pool ??
      new Pool({
        connectionString: databaseUrl,
        max: 10,
        idleTimeoutMillis: 20000,
        connectionTimeoutMillis: 20000,
        keepAlive: true,
        keepAliveInitialDelayMillis: 10000,
      });
    this.pool.on('error', (err) => {
      console.warn(
        JSON.stringify({
          ts: new Date().toISOString(),
          scope: 'postgres',
          level: 'warn',
          event: 'idle_client_error',
          transient: isTransientDbError(err),
          code: (err as { code?: string }).code ?? 'UNKNOWN',
          message: err.message,
        }),
      );
    });
  }

  /**
   * Executes a read-only SELECT query with safe bounded retries on transient
   * connection drops (e.g., Neon auto-suspend/wake-up). Never used for writes.
   */
  async queryRead(text: string, values?: unknown[]) {
    let attempt = 0;
    while (true) {
      try {
        return await this.pool.query(text, values);
      } catch (error) {
        const shouldRetry =
          isTransientDbError(error) && attempt < this.readRetryDelaysMs.length;
        if (!shouldRetry) {
          throw error;
        }
        const delayMs = this.readRetryDelaysMs[attempt];
        attempt += 1;
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            scope: 'postgres',
            level: 'warn',
            event: 'read_query_retry',
            attempt,
            delay_ms: delayMs,
            code: (error as { code?: string }).code ?? 'UNKNOWN',
          }),
        );
        await sleep(delayMs);
      }
    }
  }

  async init(): Promise<void> {
    const schemaPath = new URL('./schema.sql', import.meta.url);
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    await this.pool.query(schemaSql);
    await this.pool.query('ALTER TABLE users ALTER COLUMN token_hash DROP NOT NULL');
    await this.pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT');
    await this.pool.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (email) WHERE email IS NOT NULL',
    );
    await this.pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT');
    await this.pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT ''");
    await this.pool.query(
      'ALTER TABLE order_confirmations ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ',
    );
    await this.pool.query(
      'ALTER TABLE order_confirmations ADD COLUMN IF NOT EXISTS approved_by_user_at TIMESTAMPTZ',
    );
    await this.pool.query(
      'ALTER TABLE order_confirmations ADD COLUMN IF NOT EXISTS approved_total INTEGER',
    );
  }

  async seedDataset(
    restaurants: RestaurantRecord[],
    dishes: DishRecord[],
  ): Promise<DatasetCounts> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const restaurantBatchSize = 60;
      for (let i = 0; i < restaurants.length; i += restaurantBatchSize) {
        const batch = restaurants.slice(i, i + restaurantBatchSize);
        const values: unknown[] = [];
        const placeholders = batch.map((r, idx) => {
          const base = idx * 11;
          values.push(
            r.id,
            r.name,
            r.city,
            r.cuisine,
            r.description,
            r.lat,
            r.lng,
            r.rating,
            r.open_hours,
            r.is_open,
            r.price_band,
          );
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`;
        });
        await client.query(
          `INSERT INTO restaurants
             (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
           VALUES ${placeholders.join(', ')}
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             city = EXCLUDED.city,
             cuisine = EXCLUDED.cuisine,
             description = EXCLUDED.description,
             lat = EXCLUDED.lat,
             lng = EXCLUDED.lng,
             rating = EXCLUDED.rating,
             open_hours = EXCLUDED.open_hours,
             is_open = EXCLUDED.is_open,
             price_band = EXCLUDED.price_band`,
          values,
        );
      }

      const dishBatchSize = 200;
      for (let i = 0; i < dishes.length; i += dishBatchSize) {
        const batch = dishes.slice(i, i + dishBatchSize);
        const values: unknown[] = [];
        const placeholders = batch.map((d, idx) => {
          const base = idx * 10;
          values.push(
            d.id,
            d.restaurant_id,
            d.name,
            d.veg_type,
            d.jain_friendly,
            d.spice_level,
            d.allergens === null ? null : JSON.stringify(d.allergens),
            d.price,
            d.prep_minutes,
            d.rating,
          );
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::jsonb, $${base + 8}, $${base + 9}, $${base + 10})`;
        });
        await client.query(
          `INSERT INTO dishes
             (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
           VALUES ${placeholders.join(', ')}
           ON CONFLICT (id) DO UPDATE SET
             restaurant_id = EXCLUDED.restaurant_id,
             name = EXCLUDED.name,
             veg_type = EXCLUDED.veg_type,
             jain_friendly = EXCLUDED.jain_friendly,
             spice_level = EXCLUDED.spice_level,
             allergens = EXCLUDED.allergens,
             price = EXCLUDED.price,
             prep_minutes = EXCLUDED.prep_minutes,
             rating = EXCLUDED.rating`,
          values,
        );
      }

      await client.query('COMMIT');
    } catch (error) {
      const destroyClient = isTransientDbError(error);
      try {
        await client.query('ROLLBACK');
      } catch {
        // Socket may already be closed during Neon suspend/restart
      }
      client.release(destroyClient);
      throw error;
    }
    client.release();

    return this.getDatasetCounts();
  }

  async getDatasetCounts(): Promise<DatasetCounts> {
    const [rRes, dRes] = await Promise.all([
      this.queryRead('SELECT COUNT(*)::int AS count FROM restaurants'),
      this.queryRead('SELECT COUNT(*)::int AS count FROM dishes'),
    ]);
    return {
      restaurants: Number(rRes.rows[0].count),
      dishes: Number(dRes.rows[0].count),
    };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async createUser(user: UserRecord): Promise<UserRecord> {
    const res = await this.pool.query(
      `INSERT INTO users (id, token_hash, email, password_hash, address, diet, allergens, city, budget, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
       RETURNING *`,
      [
        user.id,
        user.token_hash,
        user.email,
        user.password_hash,
        user.address,
        user.diet,
        JSON.stringify(user.allergens),
        user.city,
        user.budget,
        user.created_at,
      ],
    );
    return mapUserRow(res.rows[0]);
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const res = await this.queryRead('SELECT * FROM users WHERE id = $1', [userId]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async findUserByTokenHash(tokenHash: string): Promise<UserRecord | null> {
    const res = await this.queryRead('SELECT * FROM users WHERE token_hash = $1', [tokenHash]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.queryRead('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [
      email,
    ]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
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
    const res = await this.pool.query(
      `UPDATE users
       SET address = $1, city = $2, diet = $3, allergens = $4::jsonb, budget = $5
       WHERE id = $6
       RETURNING *`,
      [
        profile.address,
        profile.city,
        profile.diet,
        JSON.stringify(profile.allergens),
        profile.budget,
        userId,
      ],
    );
    return mapUserRow(res.rows[0]);
  }

  async createSession(session: SessionRecord): Promise<SessionRecord> {
    const res = await this.pool.query(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [session.id, session.user_id, session.token_hash, session.expires_at, session.created_at],
    );
    return mapSessionRow(res.rows[0]);
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const res = await this.queryRead('SELECT * FROM sessions WHERE token_hash = $1', [tokenHash]);
    return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async listRestaurants(): Promise<RestaurantRecord[]> {
    const res = await this.queryRead('SELECT * FROM restaurants ORDER BY id ASC');
    return res.rows.map(mapRestaurantRow);
  }

  async getRestaurantById(id: string): Promise<RestaurantRecord | null> {
    const res = await this.queryRead('SELECT * FROM restaurants WHERE id = $1', [id]);
    return res.rows[0] ? mapRestaurantRow(res.rows[0]) : null;
  }

  async listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]> {
    const res = await this.queryRead(
      'SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id ASC',
      [restaurantId],
    );
    return res.rows.map(mapDishRow);
  }

  async listAllDishes(): Promise<DishRecord[]> {
    const res = await this.queryRead('SELECT * FROM dishes ORDER BY id ASC');
    return res.rows.map(mapDishRow);
  }

  async getDishById(id: string): Promise<DishRecord | null> {
    const res = await this.queryRead('SELECT * FROM dishes WHERE id = $1', [id]);
    return res.rows[0] ? mapDishRow(res.rows[0]) : null;
  }

  async upsertDish(dish: DishRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO dishes
         (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET
         restaurant_id = EXCLUDED.restaurant_id,
         name = EXCLUDED.name,
         veg_type = EXCLUDED.veg_type,
         jain_friendly = EXCLUDED.jain_friendly,
         spice_level = EXCLUDED.spice_level,
         allergens = EXCLUDED.allergens,
         price = EXCLUDED.price,
         prep_minutes = EXCLUDED.prep_minutes,
         rating = EXCLUDED.rating`,
      [
        dish.id,
        dish.restaurant_id,
        dish.name,
        dish.veg_type,
        dish.jain_friendly,
        dish.spice_level,
        dish.allergens === null ? null : JSON.stringify(dish.allergens),
        dish.price,
        dish.prep_minutes,
        dish.rating,
      ],
    );
  }

  async setRestaurantOpen(restaurantId: string, isOpen: boolean): Promise<void> {
    await this.pool.query('UPDATE restaurants SET is_open = $1 WHERE id = $2', [
      isOpen,
      restaurantId,
    ]);
  }

  async getCartItems(userId: string): Promise<CartItemRecord[]> {
    const res = await this.queryRead(
      'SELECT * FROM cart_items WHERE user_id = $1 ORDER BY dish_id ASC',
      [userId],
    );
    return res.rows.map((row) => ({
      user_id: String(row.user_id),
      restaurant_id: String(row.restaurant_id),
      dish_id: String(row.dish_id),
      quantity: Number(row.quantity),
      updated_at: toIso(row.updated_at),
    }));
  }

  async upsertCartItem(item: CartItemRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity, updated_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET
         quantity = EXCLUDED.quantity,
         updated_at = EXCLUDED.updated_at`,
      [item.user_id, item.restaurant_id, item.dish_id, item.quantity, item.updated_at],
    );
  }

  async deleteCartItem(userId: string, dishId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2',
      [userId, dishId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async clearCart(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  }

  async createConfirmation(
    confirmation: OrderConfirmationRecord,
  ): Promise<OrderConfirmationRecord> {
    const res = await this.pool.query(
      `INSERT INTO order_confirmations
         (confirmation_id, user_id, restaurant_id, cart_hash, total_amount, items_snapshot,
          max_prep_minutes, travel_minutes, delivery_eta_minutes, expires_at, used_at, invalidated_at,
          approved_by_user_at, approved_total, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        confirmation.confirmation_id,
        confirmation.user_id,
        confirmation.restaurant_id,
        confirmation.cart_hash,
        confirmation.total_amount,
        JSON.stringify(confirmation.items_snapshot),
        confirmation.max_prep_minutes,
        confirmation.travel_minutes,
        confirmation.delivery_eta_minutes,
        confirmation.expires_at,
        confirmation.used_at,
        confirmation.invalidated_at,
        confirmation.approved_by_user_at,
        confirmation.approved_total,
        confirmation.created_at,
      ],
    );
    return mapConfirmationRow(res.rows[0]);
  }

  async getConfirmationById(confirmationId: string): Promise<OrderConfirmationRecord | null> {
    const res = await this.queryRead(
      'SELECT * FROM order_confirmations WHERE confirmation_id = $1',
      [confirmationId],
    );
    return res.rows[0] ? mapConfirmationRow(res.rows[0]) : null;
  }

  async getLatestActiveConfirmation(
    userId: string,
    nowIso: string,
  ): Promise<OrderConfirmationRecord | null> {
    const res = await this.queryRead(
      `SELECT * FROM order_confirmations
       WHERE user_id = $1
         AND used_at IS NULL
         AND invalidated_at IS NULL
         AND expires_at > $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId, nowIso],
    );
    return res.rows[0] ? mapConfirmationRow(res.rows[0]) : null;
  }

  async approveConfirmation(
    confirmationId: string,
    approvedAtIso: string,
    approvedTotal: number | null,
  ): Promise<OrderConfirmationRecord | null> {
    const res = await this.pool.query(
      `UPDATE order_confirmations
       SET approved_by_user_at = $1,
           approved_total = COALESCE($2, approved_total)
       WHERE confirmation_id = $3
         AND used_at IS NULL
         AND invalidated_at IS NULL
       RETURNING *`,
      [approvedAtIso, approvedTotal, confirmationId],
    );
    return res.rows[0] ? mapConfirmationRow(res.rows[0]) : null;
  }

  async invalidateUnusedConfirmations(userId: string, nowIso: string): Promise<void> {
    await this.pool.query(
      `UPDATE order_confirmations
       SET invalidated_at = $1
       WHERE user_id = $2 AND used_at IS NULL AND invalidated_at IS NULL`,
      [nowIso, userId],
    );
  }

  async placeOrderAtomic(input: AtomicPlaceOrderInput): Promise<AtomicPlaceOrderResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const confRes = await client.query(
        'SELECT * FROM order_confirmations WHERE confirmation_id = $1 FOR UPDATE',
        [input.confirmationId],
      );
      if (!confRes.rows[0]) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'CONFIRMATION_NOT_FOUND' };
      }

      const conf = mapConfirmationRow(confRes.rows[0]);
      if (conf.user_id !== input.userId) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'CONFIRMATION_WRONG_USER' };
      }
      if (conf.used_at !== null) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'CONFIRMATION_USED' };
      }
      if (conf.invalidated_at !== null) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'CART_CHANGED' };
      }
      if (new Date(conf.expires_at).getTime() <= new Date(input.nowIso).getTime()) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'CONFIRMATION_EXPIRED' };
      }
      if (conf.cart_hash !== input.expectedCartHash) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'CART_CHANGED' };
      }

      await client.query(
        'UPDATE order_confirmations SET used_at = $1 WHERE confirmation_id = $2',
        [input.nowIso, input.confirmationId],
      );

      const orderRes = await client.query(
        `INSERT INTO orders
           (id, user_id, restaurant_id, restaurant_name, confirmation_id, status,
            total_amount, max_prep_minutes, travel_minutes, delivery_eta_minutes,
            items, status_history, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'PLACED', $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $12)
         RETURNING *`,
        [
          input.orderId,
          input.userId,
          conf.restaurant_id,
          input.restaurantName,
          input.confirmationId,
          input.totalAmount,
          input.maxPrepMinutes,
          input.travelMinutes,
          input.deliveryEtaMinutes,
          JSON.stringify(input.items),
          JSON.stringify(input.statusHistory),
          input.nowIso,
        ],
      );

      await client.query('DELETE FROM cart_items WHERE user_id = $1', [input.userId]);

      await client.query('COMMIT');
      client.release();
      return { ok: true, order: mapOrderRow(orderRes.rows[0]) };
    } catch (error) {
      const destroyClient = isTransientDbError(error);
      try {
        await client.query('ROLLBACK');
      } catch {
        // Socket may already be closed during Neon suspend/restart
      }
      client.release(destroyClient);
      const pgCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code: unknown }).code)
          : '';
      if (pgCode === '23505') {
        return { ok: false, reason: 'CONFIRMATION_USED' };
      }
      throw error;
    }
  }

  async listOrdersByUser(userId: string): Promise<OrderRecord[]> {
    const res = await this.queryRead(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC',
      [userId],
    );
    return res.rows.map(mapOrderRow);
  }

  async getOrderById(orderId: string): Promise<OrderRecord | null> {
    const res = await this.queryRead('SELECT * FROM orders WHERE id = $1', [orderId]);
    return res.rows[0] ? mapOrderRow(res.rows[0]) : null;
  }

  async updateOrderStatus(
    orderId: string,
    nextStatus: OrderStatus,
    statusHistory: StatusHistoryEntry[],
    updatedAt: string,
  ): Promise<OrderRecord> {
    const res = await this.pool.query(
      `UPDATE orders
       SET status = $1, status_history = $2::jsonb, updated_at = $3
       WHERE id = $4
       RETURNING *`,
      [nextStatus, JSON.stringify(statusHistory), updatedAt, orderId],
    );
    return mapOrderRow(res.rows[0]);
  }

  async listChatMessages(userId: string, limit = 80): Promise<ChatMessageRecord[]> {
    const res = await this.queryRead(
      `SELECT * FROM (
         SELECT * FROM chat_messages
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2
       ) sub
       ORDER BY created_at ASC`,
      [userId, limit],
    );
    return res.rows.map(mapChatMessageRow);
  }

  async saveChatMessage(message: ChatMessageRecord): Promise<ChatMessageRecord> {
    const res = await this.pool.query(
      `INSERT INTO chat_messages (id, user_id, role, text, tool_calls, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING *`,
      [
        message.id,
        message.user_id,
        message.role,
        message.text,
        JSON.stringify(message.tool_calls),
        message.created_at,
      ],
    );
    return mapChatMessageRow(res.rows[0]);
  }

  async clearChatMessages(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM chat_messages WHERE user_id = $1', [userId]);
  }
}
