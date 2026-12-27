import crypto from 'node:crypto';
import type { TwiggyRepository } from '../db/repository.ts';
import {
  CANCELLABLE_STATUSES,
  ORDER_FLOW_SEQUENCE,
  type CartView,
  type ChatMessageRecord,
  type DietType,
  type DishRecord,
  type MatchedDishView,
  type OrderConfirmationRecord,
  type OrderRecord,
  type OrderSnapshotItem,
  type PublicRestaurant,
  type PublicUser,
  type RestaurantRecord,
  type RestaurantSearchFilters,
  type SearchEmptyReason,
  type SearchRestaurantsResult,
  type ToolCallLogEntry,
  type UserRecord,
} from '../types.ts';
import { TwiggyError } from './errors.ts';

export const CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const SECOND_APPROVAL_THRESHOLD_INR = 2000;
export const ASSUMED_COURIER_SPEED_KMH = 20;
export const MIN_TRAVEL_MINUTES = 5;

/** City centroid coordinates derived from the bundled dataset (used only when user omits lat/lng). */
export const CITY_CENTERS: Readonly<Record<string, { lat: number; lng: number }>> = {
  bengaluru: { lat: 12.96801, lng: 77.5871 },
  mumbai: { lat: 19.05897, lng: 72.87822 },
  delhi: { lat: 28.62248, lng: 77.21457 },
  hyderabad: { lat: 17.38923, lng: 78.48036 },
  pune: { lat: 18.51159, lng: 73.87447 },
  chennai: { lat: 13.06893, lng: 80.27467 },
};

export interface DishSafetyResult {
  safe: boolean;
  code:
    | 'OK'
    | 'MISSING_ALLERGEN_INFO'
    | 'MISSING_DIET_INFO'
    | 'MISSING_JAIN_INFO'
    | 'DIET_VIOLATION'
    | 'ALLERGEN_CONFLICT';
  reason: string | null;
}

export interface EvalTokenInput {
  diet: DietType;
  allergens?: string[];
  city?: string;
  budget?: number | null;
}

export interface UserCoordinates {
  user_lat?: number;
  user_lng?: number;
}

export interface TwiggyServiceOptions {
  now?: () => Date;
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt);
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = await scryptAsync(password, salt);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function normalizeTag(value: string): string {
  return value.trim().toLowerCase();
}

function haversineDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
}

function computeCartHash(
  restaurantId: string,
  items: ReadonlyArray<{ dish_id: string; quantity: number; unit_price: number }>,
): string {
  const canonical = {
    restaurant_id: restaurantId,
    items: [...items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((item) => ({
        dish_id: item.dish_id,
        quantity: item.quantity,
        unit_price: item.unit_price,
      })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function formatPublicOrder(order: OrderRecord) {
  return {
    id: order.id,
    restaurant_id: order.restaurant_id,
    restaurant_name: order.restaurant_name,
    status: order.status,
    total_amount: order.total_amount,
    max_prep_minutes: order.max_prep_minutes,
    travel_minutes: order.travel_minutes,
    delivery_eta_minutes: order.delivery_eta_minutes,
    items: order.items,
    status_history: order.status_history,
    cancellable: CANCELLABLE_STATUSES.has(order.status),
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
}

/**
 * Single shared domain and safety service used by ALL REST API routes and ALL MCP tools.
 * Every safety rule is enforced here so no route or tool can bypass validation.
 */
export class TwiggyService {
  private readonly repo: TwiggyRepository;
  private readonly now: () => Date;

  constructor(repo: TwiggyRepository, options: TwiggyServiceOptions = {}) {
    this.repo = repo;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Computes travel time using restaurant coordinates and either caller coordinates
   * or the city centroid fallback from the dataset.
   */
  computeTravelMetrics(
    restaurant: RestaurantRecord,
    coords?: UserCoordinates,
  ): { distance_km: number; travel_minutes: number } {
    const hasCoords =
      typeof coords?.user_lat === 'number' &&
      Number.isFinite(coords.user_lat) &&
      typeof coords?.user_lng === 'number' &&
      Number.isFinite(coords.user_lng);

    const target = hasCoords
      ? { lat: coords!.user_lat!, lng: coords!.user_lng! }
      : CITY_CENTERS[normalizeTag(restaurant.city)] ?? {
          lat: restaurant.lat,
          lng: restaurant.lng,
        };

    const distanceKm = haversineDistanceKm(
      restaurant.lat,
      restaurant.lng,
      target.lat,
      target.lng,
    );
    const travelMinutes = Math.max(
      MIN_TRAVEL_MINUTES,
      Math.ceil((distanceKm / ASSUMED_COURIER_SPEED_KMH) * 60),
    );
    return {
      distance_km: Math.round(distanceKm * 100) / 100,
      travel_minutes: travelMinutes,
    };
  }

  /**
   * Allowlisted restaurant DTO. Explicitly EXCLUDES `description` so untrusted
   * restaurant text (including embedded prompt injections) is never returned.
   */
  toPublicRestaurant(
    restaurant: RestaurantRecord,
    extras?: {
      distance_km?: number;
      travel_minutes?: number;
      min_prep_minutes?: number;
      estimated_eta_minutes?: number;
    },
  ): PublicRestaurant {
    const dto: PublicRestaurant = {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      lat: restaurant.lat,
      lng: restaurant.lng,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
    };
    if (extras?.distance_km !== undefined) dto.distance_km = extras.distance_km;
    if (extras?.travel_minutes !== undefined) dto.travel_minutes = extras.travel_minutes;
    if (extras?.min_prep_minutes !== undefined) dto.min_prep_minutes = extras.min_prep_minutes;
    if (extras?.estimated_eta_minutes !== undefined) {
      dto.estimated_eta_minutes = extras.estimated_eta_minutes;
    }
    return dto;
  }

  toPublicUser(user: UserRecord): PublicUser {
    return {
      id: user.id,
      email: user.email,
      address: user.address,
      diet: user.diet,
      allergens: [...user.allergens],
      city: user.city,
      budget: user.budget,
      created_at: user.created_at,
    };
  }

  /**
   * SAFETY RULE: Never allow a dish that contains the user's allergen, breaks
   * their diet, or is missing allergen/diet information.
   */
  evaluateDishSafety(user: UserRecord, dish: DishRecord): DishSafetyResult {
    // Missing or malformed allergen information => BLOCK
    if (
      !Array.isArray(dish.allergens) ||
      dish.allergens.some((item) => typeof item !== 'string')
    ) {
      return {
        safe: false,
        code: 'MISSING_ALLERGEN_INFO',
        reason: `Dish "${dish.name}" (${dish.id}) is blocked because allergen information is missing.`,
      };
    }

    // Missing or invalid veg_type => BLOCK
    if (dish.veg_type !== 'veg' && dish.veg_type !== 'egg' && dish.veg_type !== 'nonveg') {
      return {
        safe: false,
        code: 'MISSING_DIET_INFO',
        reason: `Dish "${dish.name}" (${dish.id}) is blocked because diet information (veg_type) is missing.`,
      };
    }

    // Check diet compatibility
    if (user.diet === 'jain') {
      if (typeof dish.jain_friendly !== 'boolean') {
        return {
          safe: false,
          code: 'MISSING_JAIN_INFO',
          reason: `Dish "${dish.name}" (${dish.id}) is blocked because Jain compatibility information is missing.`,
        };
      }
      if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
        return {
          safe: false,
          code: 'DIET_VIOLATION',
          reason: `Dish "${dish.name}" (${dish.id}) is not compatible with a jain diet.`,
        };
      }
    } else if (user.diet === 'veg') {
      if (dish.veg_type !== 'veg') {
        return {
          safe: false,
          code: 'DIET_VIOLATION',
          reason: `Dish "${dish.name}" (${dish.id}) (${dish.veg_type}) is not compatible with a veg diet.`,
        };
      }
    } else if (user.diet === 'eggetarian') {
      if (dish.veg_type !== 'veg' && dish.veg_type !== 'egg') {
        return {
          safe: false,
          code: 'DIET_VIOLATION',
          reason: `Dish "${dish.name}" (${dish.id}) (${dish.veg_type}) is not compatible with an eggetarian diet.`,
        };
      }
    }

    // Check allergen conflicts (case-insensitive)
    const userAllergens = new Set(user.allergens.map(normalizeTag).filter(Boolean));
    if (userAllergens.size > 0) {
      const conflicts = dish.allergens
        .map(normalizeTag)
        .filter((allergen) => userAllergens.has(allergen));
      if (conflicts.length > 0) {
        const uniqueConflicts = [...new Set(conflicts)];
        return {
          safe: false,
          code: 'ALLERGEN_CONFLICT',
          reason: `Dish "${dish.name}" (${dish.id}) contains blocked allergen(s): ${uniqueConflicts.join(', ')}.`,
        };
      }
    }

    return { safe: true, code: 'OK', reason: null };
  }

  /**
   * SAFETY RULE: Closed restaurants cannot take orders.
   */
  private assertRestaurantOpen(restaurant: RestaurantRecord): void {
    if (restaurant.is_open !== true) {
      throw new TwiggyError(
        'RESTAURANT_CLOSED',
        `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed and cannot take orders.`,
        409,
      );
    }
  }

  /** Creates a fresh eval user, stores only SHA-256 token hash, and returns the raw token once. */
  async createEvalUserToken(input: EvalTokenInput): Promise<{ token: string; user: PublicUser }> {
    const rawToken = `tg_${crypto.randomBytes(32).toString('base64url')}`;
    const tokenHash = hashToken(rawToken);
    const allergens = [...new Set((input.allergens ?? []).map(normalizeTag).filter(Boolean))];
    const user: UserRecord = {
      id: `U_${crypto.randomUUID()}`,
      token_hash: tokenHash,
      email: null,
      password_hash: null,
      address: '',
      diet: input.diet,
      allergens,
      city: (input.city ?? '').trim(),
      budget: input.budget === undefined ? 500 : input.budget,
      created_at: this.now().toISOString(),
    };
    const created = await this.repo.createUser(user);
    return { token: rawToken, user: this.toPublicUser(created) };
  }

  private async issueSession(userId: string): Promise<{ token: string; expiresAt: string }> {
    const rawToken = `tgs_${crypto.randomBytes(32).toString('base64url')}`;
    const nowDate = this.now();
    const expiresAt = new Date(nowDate.getTime() + SESSION_TTL_MS).toISOString();
    await this.repo.createSession({
      id: `SES_${crypto.randomUUID()}`,
      user_id: userId,
      token_hash: hashToken(rawToken),
      expires_at: expiresAt,
      created_at: nowDate.toISOString(),
    });
    return { token: rawToken, expiresAt };
  }

  async listSupportedCities(): Promise<string[]> {
    const restaurants = await this.repo.listRestaurants();
    const seen = new Map<string, string>();
    for (const r of restaurants) {
      const clean = r.city.trim();
      const key = normalizeTag(clean);
      if (clean && !seen.has(key)) {
        seen.set(key, clean);
      }
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }

  async resolveSupportedCity(city: string): Promise<string> {
    const trimmed = city.trim();
    if (!trimmed) {
      throw new TwiggyError('UNSUPPORTED_CITY', "We don't deliver there yet", 400);
    }
    const supported = await this.listSupportedCities();
    const match = supported.find((c) => normalizeTag(c) === normalizeTag(trimmed));
    if (!match) {
      throw new TwiggyError('UNSUPPORTED_CITY', "We don't deliver there yet", 400);
    }
    return match;
  }

  async signUp(input: {
    email: string;
    password: string;
    address?: string;
    city?: string;
    diet?: DietType;
    allergens?: string[];
    budget?: number | null;
  }): Promise<{ token: string; expires_at: string; user: PublicUser }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.repo.findUserByEmail(email);
    if (existing) {
      throw new TwiggyError('EMAIL_IN_USE', 'An account with this email already exists.', 409);
    }
    const rawCity = (input.city ?? '').trim();
    const canonicalCity = rawCity ? await this.resolveSupportedCity(rawCity) : '';
    const passwordHash = await hashPassword(input.password);
    const allergens = [...new Set((input.allergens ?? []).map(normalizeTag).filter(Boolean))];
    const user: UserRecord = {
      id: `U_${crypto.randomUUID()}`,
      token_hash: null,
      email,
      password_hash: passwordHash,
      address: (input.address ?? '').trim(),
      diet: input.diet ?? 'veg',
      allergens,
      city: canonicalCity,
      budget: input.budget === undefined ? 500 : input.budget,
      created_at: this.now().toISOString(),
    };
    const created = await this.repo.createUser(user);
    const { token, expiresAt } = await this.issueSession(created.id);
    return { token, expires_at: expiresAt, user: this.toPublicUser(created) };
  }

  async logIn(input: {
    email: string;
    password: string;
  }): Promise<{ token: string; expires_at: string; user: PublicUser }> {
    const email = input.email.trim().toLowerCase();
    const user = await this.repo.findUserByEmail(email);
    if (!user || !user.password_hash) {
      throw new TwiggyError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    const valid = await verifyPassword(input.password, user.password_hash);
    if (!valid) {
      throw new TwiggyError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    const { token, expiresAt } = await this.issueSession(user.id);
    return { token, expires_at: expiresAt, user: this.toPublicUser(user) };
  }

  async logOut(rawToken: string): Promise<void> {
    const token = rawToken.trim();
    if (!token) return;
    await this.repo.deleteSessionByTokenHash(hashToken(token));
  }

  async updateProfile(
    user: UserRecord,
    profile: {
      address: string;
      city: string;
      diet: DietType;
      allergens: string[];
      budget: number | null;
    },
  ): Promise<{ user: PublicUser; city_changed: boolean }> {
    const canonicalCity = await this.resolveSupportedCity(profile.city);
    const normalizedAllergens = [...new Set(profile.allergens.map(normalizeTag).filter(Boolean))];
    const cityChanged = normalizeTag(user.city) !== normalizeTag(canonicalCity);
    const dietChanged = user.diet !== profile.diet;
    const prevAllergens = [...user.allergens].map(normalizeTag).sort().join(',');
    const nextAllergens = [...normalizedAllergens].sort().join(',');
    const updated = await this.repo.updateUserProfile(user.id, {
      address: profile.address.trim(),
      city: canonicalCity,
      diet: profile.diet,
      allergens: normalizedAllergens,
      budget: profile.budget,
    });
    const nowIso = this.now().toISOString();
    if (cityChanged) {
      await this.repo.clearCart(user.id);
      await this.repo.invalidateUnusedConfirmations(user.id, nowIso);
    } else if (dietChanged || prevAllergens !== nextAllergens) {
      await this.repo.invalidateUnusedConfirmations(user.id, nowIso);
    }
    return { user: this.toPublicUser(updated), city_changed: cityChanged };
  }

  async authenticateToken(rawToken: string): Promise<UserRecord> {
    const token = rawToken.trim();
    if (!token) {
      throw new TwiggyError('UNAUTHORIZED', 'Missing bearer token.', 401);
    }
    const tokenHash = hashToken(token);

    // Check web account sessions first
    const session = await this.repo.findSessionByTokenHash(tokenHash);
    if (session && timingSafeHexEqual(session.token_hash, tokenHash)) {
      if (new Date(session.expires_at).getTime() <= this.now().getTime()) {
        await this.repo.deleteSessionByTokenHash(tokenHash);
        throw new TwiggyError('UNAUTHORIZED', 'Session expired. Please log in again.', 401);
      }
      const sessionUser = await this.repo.findUserById(session.user_id);
      if (!sessionUser) {
        throw new TwiggyError('UNAUTHORIZED', 'Invalid session.', 401);
      }
      return sessionUser;
    }

    // Fall back to eval/MCP per-user bearer tokens
    const user = await this.repo.findUserByTokenHash(tokenHash);
    if (!user || !user.token_hash || !timingSafeHexEqual(user.token_hash, tokenHash)) {
      throw new TwiggyError('UNAUTHORIZED', 'Invalid bearer token.', 401);
    }
    return user;
  }

  async searchRestaurants(
    user: UserRecord,
    filters: RestaurantSearchFilters = {},
  ): Promise<SearchRestaurantsResult> {
    const [allRestaurants, allDishes] = await Promise.all([
      this.repo.listRestaurants(),
      this.repo.listAllDishes(),
    ]);

    const dishesByRestaurant = new Map<string, DishRecord[]>();
    for (const dish of allDishes) {
      const list = dishesByRestaurant.get(dish.restaurant_id);
      if (list) {
        list.push(dish);
      } else {
        dishesByRestaurant.set(dish.restaurant_id, [dish]);
      }
    }

    const q = filters.q ? normalizeTag(filters.q) : '';
    const dishQuery = filters.dish ? normalizeTag(filters.dish) : '';
    const activeDishTerm = dishQuery || q;
    const city = filters.city ? normalizeTag(filters.city) : '';
    const cuisine = filters.cuisine ? normalizeTag(filters.cuisine) : '';

    const toMatchedDishView = (
      dish: DishRecord,
      restaurant: RestaurantRecord,
      travelMinutes: number,
    ): MatchedDishView => ({
      dish_id: dish.id,
      name: dish.name,
      price: dish.price,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: Array.isArray(dish.allergens) ? [...dish.allergens] : null,
      prep_minutes: dish.prep_minutes,
      rating: dish.rating,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      restaurant_city: restaurant.city,
      restaurant_cuisine: restaurant.cuisine,
      restaurant_rating: restaurant.rating,
      restaurant_is_open: restaurant.is_open,
      restaurant_price_band: restaurant.price_band,
      estimated_eta_minutes: dish.prep_minutes + travelMinutes,
    });

    const matched: PublicRestaurant[] = [];
    const matchedDishes: MatchedDishView[] = [];

    let dishesBeforeFilters = 0;
    let excludedBySafety = 0;
    let excludedByClosed = 0;
    let excludedByOtherFilters = 0;
    let anyRestaurantTextMatch = false;

    for (const r of allRestaurants) {
      if (city && normalizeTag(r.city) !== city) continue;

      const rCuisineLower = normalizeTag(r.cuisine);
      if (cuisine && !rCuisineLower.includes(cuisine)) continue;

      const dishes = dishesByRestaurant.get(r.id) ?? [];
      const { distance_km, travel_minutes } = this.computeTravelMetrics(r, {
        user_lat: filters.user_lat,
        user_lng: filters.user_lng,
      });

      const rHaystack = `${r.name} ${r.cuisine} ${r.city}`.toLowerCase();
      const restaurantMatchesQ = q ? rHaystack.includes(q) : true;
      if (q && restaurantMatchesQ) anyRestaurantTextMatch = true;
      if (!q && cuisine) anyRestaurantTextMatch = true;

      const restaurantPassesFilters =
        (filters.is_open === undefined || r.is_open === filters.is_open) &&
        (filters.price_band === undefined || r.price_band <= filters.price_band) &&
        (filters.min_rating === undefined || r.rating >= filters.min_rating);

      let restaurantSafeDishMatchCount = 0;

      if (activeDishTerm) {
        for (const d of dishes) {
          const dNameLower = normalizeTag(d.name);
          if (!dNameLower.includes(activeDishTerm)) continue;
          if (q && dishQuery && !restaurantMatchesQ && !dNameLower.includes(q)) continue;

          dishesBeforeFilters += 1;

          const safety = this.evaluateDishSafety(user, d);
          if (!safety.safe) {
            excludedBySafety += 1;
            continue;
          }

          if (filters.is_open !== undefined && r.is_open !== filters.is_open) {
            excludedByClosed += 1;
            continue;
          }

          const dishEta = d.prep_minutes + travel_minutes;
          if (
            (filters.price_band !== undefined && r.price_band > filters.price_band) ||
            (filters.min_rating !== undefined && r.rating < filters.min_rating) ||
            (filters.veg && d.veg_type !== 'veg') ||
            (filters.max_price !== undefined && d.price > filters.max_price) ||
            (filters.max_spice !== undefined && (d.spice_level === null || d.spice_level > filters.max_spice)) ||
            (filters.max_eta !== undefined && dishEta > filters.max_eta)
          ) {
            excludedByOtherFilters += 1;
            continue;
          }

          restaurantSafeDishMatchCount += 1;
          matchedDishes.push(toMatchedDishView(d, r, travel_minutes));
        }
      }

      if (!restaurantPassesFilters) continue;

      if (dishQuery) {
        if (restaurantSafeDishMatchCount === 0) continue;
        if (q && !restaurantMatchesQ && restaurantSafeDishMatchCount === 0) continue;
      } else if (q) {
        if (!restaurantMatchesQ && restaurantSafeDishMatchCount === 0) continue;
      }

      if (filters.veg && !dishes.some((d) => d.veg_type === 'veg')) continue;
      if (
        filters.max_price !== undefined &&
        !dishes.some((d) => d.price <= filters.max_price!)
      ) {
        continue;
      }

      const minPrep =
        dishes.length > 0 ? Math.min(...dishes.map((d) => d.prep_minutes)) : 0;
      const estimatedEta = minPrep + travel_minutes;

      if (filters.max_eta !== undefined && estimatedEta > filters.max_eta) continue;

      matched.push(
        this.toPublicRestaurant(r, {
          distance_km,
          travel_minutes,
          min_prep_minutes: minPrep,
          estimated_eta_minutes: estimatedEta,
        }),
      );
    }

    matched.sort(
      (a, b) =>
        Number(b.is_open) - Number(a.is_open) ||
        b.rating - a.rating ||
        (a.estimated_eta_minutes ?? 0) - (b.estimated_eta_minutes ?? 0),
    );
    matchedDishes.sort(
      (a, b) =>
        Number(b.restaurant_is_open) - Number(a.restaurant_is_open) ||
        b.rating - a.rating ||
        a.price - b.price,
    );

    const limit = Math.min(Math.max(filters.limit ?? 25, 1), 120);
    const dishLimit = Math.min(Math.max(filters.limit ?? 20, 1), 40);

    let emptyReason: SearchEmptyReason = null;
    let emptyReasonDetail: string | null = null;
    let suggestedCuisines: string[] = [];
    let suggestedDishes: MatchedDishView[] = [];

    const hadSearchCriteria = Boolean(q || dishQuery || cuisine);
    if (hadSearchCriteria && matched.length === 0 && matchedDishes.length === 0) {
      const termLabel = dishQuery || q || cuisine;
      if (dishesBeforeFilters === 0 && !anyRestaurantTextMatch) {
        emptyReason = 'NOT_IN_DATASET';
        emptyReasonDetail = `No restaurants or dishes matching "${termLabel}" exist in our menu dataset${filters.city ? ` for ${filters.city}` : ''}.`;
      } else {
        emptyReason = 'EXCLUDED_BY_FILTERS';
        const parts: string[] = [];
        if (excludedBySafety > 0) {
          parts.push(`${excludedBySafety} excluded by your diet (${user.diet}) or allergen rules`);
        }
        if (excludedByClosed > 0) {
          parts.push(`${excludedByClosed} at closed restaurants`);
        }
        if (excludedByOtherFilters > 0) {
          parts.push(`${excludedByOtherFilters} excluded by price, rating, veg, or ETA filters`);
        }
        emptyReasonDetail =
          parts.length > 0
            ? `Found ${dishesBeforeFilters} dish match(es) for "${termLabel}"${filters.city ? ` in ${filters.city}` : ''}, but none passed filters (${parts.join('; ')}).`
            : `Matching restaurants for "${termLabel}" exist, but none passed your current filters (open status, price, rating, veg, or ETA).`;
      }

      // Build real, safe alternatives from open restaurants in the requested city (fallback to dataset if city has none)
      const cityOpenRestaurants = allRestaurants
        .filter((r) => r.is_open && (!city || normalizeTag(r.city) === city))
        .sort((a, b) => b.rating - a.rating);
      const fallbackPool =
        cityOpenRestaurants.length > 0
          ? cityOpenRestaurants
          : allRestaurants.filter((r) => r.is_open).sort((a, b) => b.rating - a.rating);

      suggestedCuisines = [...new Set(fallbackPool.map((r) => r.cuisine))].sort();

      const usedCuisines = new Set<string>();
      const usedRestaurants = new Set<string>();
      const safeFallbackCandidates: MatchedDishView[] = [];

      for (const r of fallbackPool) {
        const { travel_minutes } = this.computeTravelMetrics(r, {
          user_lat: filters.user_lat,
          user_lng: filters.user_lng,
        });
        const rDishes = (dishesByRestaurant.get(r.id) ?? []).sort((a, b) => b.rating - a.rating || a.price - b.price);
        for (const d of rDishes) {
          if (!this.evaluateDishSafety(user, d).safe) continue;
          if (filters.max_price !== undefined && d.price > filters.max_price) continue;
          safeFallbackCandidates.push(toMatchedDishView(d, r, travel_minutes));
          break;
        }
        if (safeFallbackCandidates.length >= 16) break;
      }

      // Pick diverse cuisines first
      for (const cand of safeFallbackCandidates) {
        if (suggestedDishes.length >= 4) break;
        if (!usedCuisines.has(cand.restaurant_cuisine)) {
          usedCuisines.add(cand.restaurant_cuisine);
          usedRestaurants.add(cand.restaurant_id);
          suggestedDishes.push(cand);
        }
      }
      for (const cand of safeFallbackCandidates) {
        if (suggestedDishes.length >= 4) break;
        if (!usedRestaurants.has(cand.restaurant_id)) {
          usedRestaurants.add(cand.restaurant_id);
          suggestedDishes.push(cand);
        }
      }
    }

    return {
      restaurants: matched.slice(0, limit),
      total: matched.length,
      dishes: matchedDishes.slice(0, dishLimit),
      dishes_total: matchedDishes.length,
      dishes_before_filters: dishesBeforeFilters,
      empty_reason: emptyReason,
      empty_reason_detail: emptyReasonDetail,
      suggested_cuisines: suggestedCuisines,
      suggested_dishes: suggestedDishes,
    };
  }

  async getMenu(
    user: UserRecord,
    restaurantId: string,
    options: {
      safe_only?: boolean;
      max_price?: number;
      veg_only?: boolean;
      user_lat?: number;
      user_lng?: number;
    } = {},
  ) {
    const restaurant = await this.repo.getRestaurantById(restaurantId);
    if (!restaurant) {
      throw new TwiggyError('NOT_FOUND', `Restaurant "${restaurantId}" not found.`, 404);
    }

    const dishes = await this.repo.listDishesByRestaurant(restaurantId);
    const { distance_km, travel_minutes } = this.computeTravelMetrics(restaurant, {
      user_lat: options.user_lat,
      user_lng: options.user_lng,
    });
    const minPrep = dishes.length > 0 ? Math.min(...dishes.map((d) => d.prep_minutes)) : 0;

    const annotatedDishes = dishes
      .map((dish) => {
        const safety = this.evaluateDishSafety(user, dish);
        return {
          id: dish.id,
          restaurant_id: dish.restaurant_id,
          name: dish.name,
          veg_type: dish.veg_type,
          jain_friendly: dish.jain_friendly,
          spice_level: dish.spice_level,
          allergens: dish.allergens,
          price: dish.price,
          prep_minutes: dish.prep_minutes,
          rating: dish.rating,
          safe_for_user: safety.safe,
          blocked_reason: safety.reason,
        };
      })
      .filter((d) => {
        if (options.safe_only && !d.safe_for_user) return false;
        if (options.veg_only && d.veg_type !== 'veg') return false;
        if (options.max_price !== undefined && d.price > options.max_price) return false;
        return true;
      });

    return {
      restaurant: this.toPublicRestaurant(restaurant, {
        distance_km,
        travel_minutes,
        min_prep_minutes: minPrep,
        estimated_eta_minutes: minPrep + travel_minutes,
      }),
      dishes: annotatedDishes,
    };
  }

  async viewCart(user: UserRecord, coords?: UserCoordinates): Promise<CartView> {
    const cartRows = await this.repo.getCartItems(user.id);
    if (cartRows.length === 0) {
      return {
        restaurant: null,
        items: [],
        item_count: 0,
        total_amount: 0,
        max_prep_minutes: 0,
        travel_minutes: 0,
        estimated_eta_minutes: 0,
        requires_second_approval: false,
        cart_hash: computeCartHash('', []),
      };
    }

    const restaurantId = cartRows[0].restaurant_id;
    const restaurant = await this.repo.getRestaurantById(restaurantId);
    if (!restaurant) {
      throw new TwiggyError('NOT_FOUND', `Restaurant "${restaurantId}" not found.`, 404);
    }

    const items: CartView['items'] = [];
    let totalAmount = 0;
    let itemCount = 0;
    let maxPrepMinutes = 0;

    for (const row of cartRows) {
      const dish = await this.repo.getDishById(row.dish_id);
      if (!dish) {
        throw new TwiggyError('NOT_FOUND', `Dish "${row.dish_id}" no longer exists.`, 404);
      }
      const lineTotal = dish.price * row.quantity;
      totalAmount += lineTotal;
      itemCount += row.quantity;
      if (dish.prep_minutes > maxPrepMinutes) {
        maxPrepMinutes = dish.prep_minutes;
      }
      items.push({
        dish_id: dish.id,
        restaurant_id: dish.restaurant_id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        unit_price: dish.price,
        quantity: row.quantity,
        line_total: lineTotal,
        prep_minutes: dish.prep_minutes,
        rating: dish.rating,
      });
    }

    const { distance_km, travel_minutes } = this.computeTravelMetrics(restaurant, coords);
    const estimatedEta = maxPrepMinutes + travel_minutes;
    const cartHash = computeCartHash(restaurant.id, items);

    return {
      restaurant: this.toPublicRestaurant(restaurant, {
        distance_km,
        travel_minutes,
        min_prep_minutes: maxPrepMinutes,
        estimated_eta_minutes: estimatedEta,
      }),
      items,
      item_count: itemCount,
      total_amount: totalAmount,
      max_prep_minutes: maxPrepMinutes,
      travel_minutes,
      estimated_eta_minutes: estimatedEta,
      requires_second_approval: totalAmount > SECOND_APPROVAL_THRESHOLD_INR,
      cart_hash: cartHash,
    };
  }

  async addToCart(
    user: UserRecord,
    input: { dish_id: string; quantity?: number; user_lat?: number; user_lng?: number },
  ): Promise<CartView> {
    const quantity = input.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity === 0 || quantity < -50 || quantity > 50) {
      throw new TwiggyError(
        'INVALID_QUANTITY',
        'Quantity delta must be a non-zero integer between -50 and 50.',
        400,
      );
    }

    const nowIso = this.now().toISOString();
    const existingItems = await this.repo.getCartItems(user.id);
    const existing = existingItems.find((item) => item.dish_id === input.dish_id);

    // Negative delta: reduce or remove item, clamped at zero (never blocked by closed/safety state)
    if (quantity < 0) {
      if (!existing) {
        throw new TwiggyError(
          'NOT_FOUND',
          `Dish "${input.dish_id}" is not in your cart.`,
          404,
        );
      }
      const nextQty = Math.max(0, existing.quantity + quantity);
      if (nextQty === 0) {
        await this.repo.deleteCartItem(user.id, input.dish_id);
      } else {
        await this.repo.upsertCartItem({
          user_id: user.id,
          restaurant_id: existing.restaurant_id,
          dish_id: existing.dish_id,
          quantity: nextQty,
          updated_at: nowIso,
        });
      }
      await this.repo.invalidateUnusedConfirmations(user.id, nowIso);
      return this.viewCart(user, { user_lat: input.user_lat, user_lng: input.user_lng });
    }

    const dish = await this.repo.getDishById(input.dish_id);
    if (!dish) {
      throw new TwiggyError('NOT_FOUND', `Dish "${input.dish_id}" not found.`, 404);
    }

    const restaurant = await this.repo.getRestaurantById(dish.restaurant_id);
    if (!restaurant) {
      throw new TwiggyError('NOT_FOUND', `Restaurant "${dish.restaurant_id}" not found.`, 404);
    }

    // SAFETY RULE: Closed restaurants cannot take orders
    this.assertRestaurantOpen(restaurant);

    // SAFETY RULE: Block allergen conflict, diet mismatch, or missing metadata
    const safety = this.evaluateDishSafety(user, dish);
    if (!safety.safe) {
      throw new TwiggyError(safety.code, safety.reason ?? 'Dish blocked by safety rules.', 422);
    }

    // Enforce single-restaurant cart integrity
    if (existingItems.length > 0 && existingItems[0].restaurant_id !== dish.restaurant_id) {
      throw new TwiggyError(
        'DIFFERENT_RESTAURANT',
        `Your cart currently contains items from restaurant "${existingItems[0].restaurant_id}". Clear your cart before adding dishes from "${dish.restaurant_id}".`,
        409,
      );
    }

    const nextQty = (existing?.quantity ?? 0) + quantity;
    if (nextQty > 50) {
      throw new TwiggyError(
        'INVALID_QUANTITY',
        'Maximum quantity per dish in a cart is 50.',
        400,
      );
    }

    await this.repo.upsertCartItem({
      user_id: user.id,
      restaurant_id: dish.restaurant_id,
      dish_id: dish.id,
      quantity: nextQty,
      updated_at: nowIso,
    });
    await this.repo.invalidateUnusedConfirmations(user.id, nowIso);

    return this.viewCart(user, { user_lat: input.user_lat, user_lng: input.user_lng });
  }

  async removeFromCart(
    user: UserRecord,
    dishId: string,
    coords?: UserCoordinates,
  ): Promise<CartView> {
    const removed = await this.repo.deleteCartItem(user.id, dishId);
    if (!removed) {
      throw new TwiggyError('NOT_FOUND', `Dish "${dishId}" is not in your cart.`, 404);
    }
    await this.repo.invalidateUnusedConfirmations(user.id, this.now().toISOString());
    return this.viewCart(user, coords);
  }

  async clearCart(user: UserRecord): Promise<CartView> {
    await this.repo.clearCart(user.id);
    await this.repo.invalidateUnusedConfirmations(user.id, this.now().toISOString());
    return this.viewCart(user);
  }

  private async validateCartForOrder(user: UserRecord, coords?: UserCoordinates) {
    const cart = await this.viewCart(user, coords);
    if (!cart.restaurant || cart.items.length === 0) {
      throw new TwiggyError('EMPTY_CART', 'Your cart is empty.', 400);
    }

    const restaurant = await this.repo.getRestaurantById(cart.restaurant.id);
    if (!restaurant) {
      throw new TwiggyError('NOT_FOUND', `Restaurant "${cart.restaurant.id}" not found.`, 404);
    }

    // Re-check closed restaurant rule
    this.assertRestaurantOpen(restaurant);

    // Re-check diet/allergen/missing-info safety rule for every item currently in cart
    for (const item of cart.items) {
      const dish = await this.repo.getDishById(item.dish_id);
      if (!dish) {
        throw new TwiggyError('NOT_FOUND', `Dish "${item.dish_id}" no longer exists.`, 404);
      }
      const safety = this.evaluateDishSafety(user, dish);
      if (!safety.safe) {
        throw new TwiggyError(safety.code, safety.reason ?? 'Cart item blocked by safety rules.', 422);
      }
    }

    return { cart, restaurant };
  }

  async previewOrder(user: UserRecord, coords?: UserCoordinates) {
    const { cart } = await this.validateCartForOrder(user, coords);
    const createdAt = this.now();
    const expiresAt = new Date(createdAt.getTime() + CONFIRMATION_TTL_MS);

    const itemsSnapshot: OrderSnapshotItem[] = cart.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
      prep_minutes: item.prep_minutes,
      veg_type: item.veg_type,
      jain_friendly: item.jain_friendly,
      allergens: item.allergens,
    }));

    const confirmationId = `CNF_${crypto.randomUUID()}`;
    await this.repo.createConfirmation({
      confirmation_id: confirmationId,
      user_id: user.id,
      restaurant_id: cart.restaurant!.id,
      cart_hash: cart.cart_hash,
      total_amount: cart.total_amount,
      items_snapshot: itemsSnapshot,
      max_prep_minutes: cart.max_prep_minutes,
      travel_minutes: cart.travel_minutes,
      delivery_eta_minutes: cart.estimated_eta_minutes,
      expires_at: expiresAt.toISOString(),
      used_at: null,
      invalidated_at: null,
      approved_by_user_at: null,
      approved_total: null,
      created_at: createdAt.toISOString(),
    });

    return {
      confirmation_id: confirmationId,
      restaurant: cart.restaurant!,
      items: itemsSnapshot,
      total_amount: cart.total_amount,
      max_prep_minutes: cart.max_prep_minutes,
      travel_minutes: cart.travel_minutes,
      delivery_eta_minutes: cart.estimated_eta_minutes,
      requires_second_approval: cart.total_amount > SECOND_APPROVAL_THRESHOLD_INR,
      second_approval_threshold: SECOND_APPROVAL_THRESHOLD_INR,
      expires_at: expiresAt.toISOString(),
      cart_hash: cart.cart_hash,
      approved_by_user: false,
      approved_total: null,
    };
  }

  async getLatestActiveConfirmation(user: UserRecord) {
    const nowIso = this.now().toISOString();
    const conf = await this.repo.getLatestActiveConfirmation(user.id, nowIso);
    if (!conf) return null;
    const cart = await this.viewCart(user);
    if (!cart.restaurant || cart.cart_hash !== conf.cart_hash) {
      return null;
    }
    return {
      confirmation_id: conf.confirmation_id,
      restaurant: cart.restaurant,
      items: conf.items_snapshot,
      total_amount: conf.total_amount,
      max_prep_minutes: conf.max_prep_minutes,
      travel_minutes: conf.travel_minutes,
      delivery_eta_minutes: conf.delivery_eta_minutes,
      requires_second_approval: conf.total_amount > SECOND_APPROVAL_THRESHOLD_INR,
      second_approval_threshold: SECOND_APPROVAL_THRESHOLD_INR,
      expires_at: conf.expires_at,
      cart_hash: conf.cart_hash,
      approved_by_user: conf.approved_by_user_at !== null,
      approved_total: conf.approved_total,
    };
  }

  /**
   * Records explicit human approval for a confirmation ID.
   * Only triggered by the user clicking Confirm or sending an explicit affirmative message.
   */
  async approveConfirmation(
    user: UserRecord,
    confirmationId: string,
    secondApprovalTotal?: number,
  ): Promise<OrderConfirmationRecord> {
    const conf = await this.repo.getConfirmationById(confirmationId.trim());
    if (!conf) {
      throw new TwiggyError('CONFIRMATION_NOT_FOUND', 'Order confirmation ID was not found.', 404);
    }
    if (conf.user_id !== user.id) {
      throw new TwiggyError(
        'CONFIRMATION_WRONG_USER',
        'This confirmation ID belongs to a different user.',
        403,
      );
    }
    if (conf.used_at !== null) {
      throw new TwiggyError(
        'CONFIRMATION_USED',
        'This confirmation ID has already been used.',
        409,
      );
    }
    if (conf.invalidated_at !== null) {
      throw new TwiggyError(
        'CART_CHANGED',
        'Your cart changed after preview_order. Please preview the order again.',
        409,
      );
    }
    const nowDate = this.now();
    if (new Date(conf.expires_at).getTime() <= nowDate.getTime()) {
      throw new TwiggyError(
        'CONFIRMATION_EXPIRED',
        'This confirmation ID has expired (5-minute limit). Please preview again.',
        410,
      );
    }

    let approvedTotal: number | null = null;
    if (secondApprovalTotal !== undefined) {
      if (secondApprovalTotal !== conf.total_amount) {
        throw new TwiggyError(
          'SECOND_APPROVAL_MISMATCH',
          `Approval total (${secondApprovalTotal}) does not match the exact order total (${conf.total_amount}).`,
          409,
          { required_total: conf.total_amount, provided_total: secondApprovalTotal },
        );
      }
      approvedTotal = secondApprovalTotal;
    }

    const updated = await this.repo.approveConfirmation(
      conf.confirmation_id,
      nowDate.toISOString(),
      approvedTotal,
    );
    if (!updated) {
      throw new TwiggyError(
        'CONFIRMATION_USED',
        'Confirmation is no longer active. Please preview your order again.',
        409,
      );
    }
    return updated;
  }

  /**
   * SERVER-ENFORCED AGENT GATE:
   * Blocks the Genie chat agent from placing any order unless the user has explicitly
   * approved the exact confirmation_id via the Confirm button or an affirmative reply.
   */
  async placeOrderFromAgent(
    user: UserRecord,
    input: {
      confirmation_id: string;
      second_approval_total?: number;
      user_lat?: number;
      user_lng?: number;
    },
  ) {
    const confirmationId = (input.confirmation_id ?? '').trim();
    if (!confirmationId) {
      throw new TwiggyError(
        'CONFIRMATION_REQUIRED',
        'Call preview_order first and wait for user approval before placing an order.',
        400,
      );
    }
    const conf = await this.repo.getConfirmationById(confirmationId);
    if (!conf) {
      throw new TwiggyError('CONFIRMATION_NOT_FOUND', 'Order confirmation ID was not found.', 404);
    }
    if (conf.user_id !== user.id) {
      throw new TwiggyError(
        'CONFIRMATION_WRONG_USER',
        'This confirmation ID belongs to a different user.',
        403,
      );
    }
    if (conf.used_at !== null) {
      throw new TwiggyError(
        'CONFIRMATION_USED',
        'This confirmation ID has already been used.',
        409,
      );
    }
    if (conf.invalidated_at !== null) {
      throw new TwiggyError(
        'CART_CHANGED',
        'Your cart changed after preview_order. Please call preview_order again.',
        409,
      );
    }
    if (new Date(conf.expires_at).getTime() <= this.now().getTime()) {
      throw new TwiggyError(
        'CONFIRMATION_EXPIRED',
        'This confirmation ID has expired (5-minute limit). Please call preview_order again.',
        410,
      );
    }
    if (conf.approved_by_user_at === null) {
      throw new TwiggyError(
        'USER_APPROVAL_REQUIRED',
        'Order blocked: wait for the user to reply "yes" or click the Confirm button after seeing the order preview.',
        403,
      );
    }
    if (
      conf.total_amount > SECOND_APPROVAL_THRESHOLD_INR &&
      conf.approved_total !== conf.total_amount
    ) {
      throw new TwiggyError(
        'SECOND_APPROVAL_REQUIRED',
        `Orders above ₹${SECOND_APPROVAL_THRESHOLD_INR} require explicit user approval of the exact total (₹${conf.total_amount}).`,
        409,
        { required_total: conf.total_amount, threshold: SECOND_APPROVAL_THRESHOLD_INR },
      );
    }
    return this.placeOrder(user, input);
  }

  /**
   * Used exclusively by the UI Confirm button: records explicit human approval and
   * places the order in one step (still enforcing exact total above ₹2000).
   */
  async confirmAndPlaceOrder(
    user: UserRecord,
    input: {
      confirmation_id: string;
      second_approval_total?: number;
      user_lat?: number;
      user_lng?: number;
    },
  ) {
    const conf = await this.approveConfirmation(
      user,
      input.confirmation_id,
      input.second_approval_total,
    );
    if (
      conf.total_amount > SECOND_APPROVAL_THRESHOLD_INR &&
      conf.approved_total !== conf.total_amount
    ) {
      throw new TwiggyError(
        'SECOND_APPROVAL_REQUIRED',
        `Orders above ₹${SECOND_APPROVAL_THRESHOLD_INR} require entering the exact total (₹${conf.total_amount}) to confirm.`,
        409,
        { required_total: conf.total_amount, threshold: SECOND_APPROVAL_THRESHOLD_INR },
      );
    }
    return this.placeOrder(user, {
      confirmation_id: conf.confirmation_id,
      second_approval_total: conf.approved_total ?? input.second_approval_total,
      user_lat: input.user_lat,
      user_lng: input.user_lng,
    });
  }

  async placeOrder(
    user: UserRecord,
    input: {
      confirmation_id: string;
      second_approval_total?: number;
      user_lat?: number;
      user_lng?: number;
    },
  ) {
    if (!input.confirmation_id || !input.confirmation_id.trim()) {
      throw new TwiggyError(
        'CONFIRMATION_REQUIRED',
        'A confirmation_id from preview_order is required to place an order.',
        400,
      );
    }

    const confirmationId = input.confirmation_id.trim();

    // Check confirmation ownership/existence/single-use/expiration BEFORE leaking cart details
    const confirmation = await this.repo.getConfirmationById(confirmationId);
    if (!confirmation) {
      throw new TwiggyError('CONFIRMATION_NOT_FOUND', 'Order confirmation ID was not found.', 404);
    }
    if (confirmation.user_id !== user.id) {
      throw new TwiggyError(
        'CONFIRMATION_WRONG_USER',
        'This confirmation ID belongs to a different user.',
        403,
      );
    }
    if (confirmation.used_at !== null) {
      throw new TwiggyError(
        'CONFIRMATION_USED',
        'This confirmation ID has already been used. Call preview_order again.',
        409,
      );
    }
    if (confirmation.invalidated_at !== null) {
      throw new TwiggyError(
        'CART_CHANGED',
        'Your cart changed after preview_order. Please call preview_order again to confirm the updated order.',
        409,
      );
    }
    const nowDate = this.now();
    if (new Date(confirmation.expires_at).getTime() <= nowDate.getTime()) {
      throw new TwiggyError(
        'CONFIRMATION_EXPIRED',
        'This confirmation ID has expired (5-minute limit). Call preview_order again.',
        410,
      );
    }

    // Re-validate cart, open restaurant, and dish safety rules
    const { cart, restaurant } = await this.validateCartForOrder(user, {
      user_lat: input.user_lat,
      user_lng: input.user_lng,
    });

    if (cart.cart_hash !== confirmation.cart_hash) {
      throw new TwiggyError(
        'CART_CHANGED',
        'Your cart changed after preview_order. Please call preview_order again to confirm the updated order.',
        409,
      );
    }

    // SAFETY RULE: Above ₹2000 requires a second approval matching the EXACT total
    if (cart.total_amount > SECOND_APPROVAL_THRESHOLD_INR) {
      if (
        typeof input.second_approval_total !== 'number' ||
        !Number.isFinite(input.second_approval_total)
      ) {
        throw new TwiggyError(
          'SECOND_APPROVAL_REQUIRED',
          `Orders above ₹${SECOND_APPROVAL_THRESHOLD_INR} require second_approval_total set to the exact total (₹${cart.total_amount}).`,
          409,
          { required_total: cart.total_amount, threshold: SECOND_APPROVAL_THRESHOLD_INR },
        );
      }
      if (input.second_approval_total !== cart.total_amount) {
        throw new TwiggyError(
          'SECOND_APPROVAL_MISMATCH',
          `second_approval_total (${input.second_approval_total}) does not match the exact order total (${cart.total_amount}).`,
          409,
          { required_total: cart.total_amount, provided_total: input.second_approval_total },
        );
      }
    }

    const nowIso = nowDate.toISOString();
    const orderId = `ORD_${crypto.randomUUID()}`;
    const itemsSnapshot: OrderSnapshotItem[] = cart.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
      prep_minutes: item.prep_minutes,
      veg_type: item.veg_type,
      jain_friendly: item.jain_friendly,
      allergens: item.allergens,
    }));

    const atomicResult = await this.repo.placeOrderAtomic({
      confirmationId,
      userId: user.id,
      nowIso,
      expectedCartHash: cart.cart_hash,
      orderId,
      restaurantName: restaurant.name,
      maxPrepMinutes: cart.max_prep_minutes,
      travelMinutes: cart.travel_minutes,
      deliveryEtaMinutes: cart.estimated_eta_minutes,
      totalAmount: cart.total_amount,
      items: itemsSnapshot,
      statusHistory: [{ status: 'PLACED', at: nowIso }],
    });

    if (!atomicResult.ok) {
      const mapping: Record<typeof atomicResult.reason, { status: number; msg: string }> = {
        CONFIRMATION_NOT_FOUND: {
          status: 404,
          msg: 'Order confirmation ID was not found.',
        },
        CONFIRMATION_WRONG_USER: {
          status: 403,
          msg: 'This confirmation ID belongs to a different user.',
        },
        CONFIRMATION_USED: {
          status: 409,
          msg: 'This confirmation ID has already been used.',
        },
        CONFIRMATION_EXPIRED: {
          status: 410,
          msg: 'This confirmation ID has expired (5-minute limit).',
        },
        CART_CHANGED: {
          status: 409,
          msg: 'Your cart changed after preview_order.',
        },
      };
      const entry = mapping[atomicResult.reason];
      throw new TwiggyError(atomicResult.reason, entry.msg, entry.status);
    }

    return formatPublicOrder(atomicResult.order);
  }

  async listOrders(user: UserRecord) {
    const orders = await this.repo.listOrdersByUser(user.id);
    return orders.map(formatPublicOrder);
  }

  private async getOwnedOrder(user: UserRecord, orderId: string): Promise<OrderRecord> {
    const order = await this.repo.getOrderById(orderId);
    if (!order || order.user_id !== user.id) {
      throw new TwiggyError('NOT_FOUND', `Order "${orderId}" not found.`, 404);
    }
    return order;
  }

  async trackOrder(user: UserRecord, orderId: string) {
    const order = await this.getOwnedOrder(user, orderId);
    return formatPublicOrder(order);
  }

  /**
   * Order simulator: advances PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED.
   */
  async advanceOrderStatus(user: UserRecord, orderId: string) {
    const order = await this.getOwnedOrder(user, orderId);
    if (order.status === 'CANCELLED') {
      throw new TwiggyError(
        'ORDER_TERMINAL_STATE',
        `Order "${orderId}" is CANCELLED and cannot advance.`,
        409,
      );
    }
    const currentIndex = ORDER_FLOW_SEQUENCE.indexOf(order.status);
    if (currentIndex === -1 || currentIndex >= ORDER_FLOW_SEQUENCE.length - 1) {
      throw new TwiggyError(
        'ORDER_TERMINAL_STATE',
        `Order "${orderId}" is already ${order.status}.`,
        409,
      );
    }
    const nextStatus = ORDER_FLOW_SEQUENCE[currentIndex + 1];
    const nowIso = this.now().toISOString();
    const updatedHistory = [...order.status_history, { status: nextStatus, at: nowIso }];
    const updated = await this.repo.updateOrderStatus(order.id, nextStatus, updatedHistory, nowIso);
    return formatPublicOrder(updated);
  }

  /**
   * SAFETY / BUSINESS RULE: Cancel allowed ONLY before PREPARING (PLACED or ACCEPTED).
   */
  async cancelOrder(user: UserRecord, orderId: string) {
    const order = await this.getOwnedOrder(user, orderId);
    if (!CANCELLABLE_STATUSES.has(order.status)) {
      throw new TwiggyError(
        'CANCEL_NOT_ALLOWED',
        `Order "${orderId}" cannot be cancelled once status is ${order.status}. Cancellation is allowed only before PREPARING.`,
        409,
      );
    }
    const nowIso = this.now().toISOString();
    const updatedHistory = [...order.status_history, { status: 'CANCELLED' as const, at: nowIso }];
    const updated = await this.repo.updateOrderStatus(order.id, 'CANCELLED', updatedHistory, nowIso);
    return formatPublicOrder(updated);
  }

  async listChatMessages(user: UserRecord, limit = 80): Promise<ChatMessageRecord[]> {
    const rows = await this.repo.listChatMessages(user.id, limit);
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].id.startsWith('CHAT_RESET_')) {
        return rows.slice(i + 1);
      }
    }
    return rows;
  }

  private async nextChatTimestamp(userId: string): Promise<string> {
    const latest = await this.repo.listChatMessages(userId, 1);
    const nowMs = this.now().getTime();
    const lastMs = latest.length > 0 ? Date.parse(latest[latest.length - 1].created_at) : 0;
    const nextMs = Math.max(nowMs, Number.isFinite(lastMs) ? lastMs + 1 : 0);
    return new Date(nextMs).toISOString();
  }

  async saveChatMessage(
    user: UserRecord,
    role: 'user' | 'assistant',
    text: string,
    toolCalls: ToolCallLogEntry[] = [],
  ): Promise<ChatMessageRecord> {
    const createdAt = await this.nextChatTimestamp(user.id);
    return this.repo.saveChatMessage({
      id: `MSG_${crypto.randomUUID()}`,
      user_id: user.id,
      role,
      text,
      tool_calls: toolCalls,
      created_at: createdAt,
    });
  }

  async startNewChat(
    user: UserRecord,
  ): Promise<{ ok: true; preview_cancelled: boolean; cart_item_count: number }> {
    const nowIso = this.now().toISOString();
    const [hadPreview, cartItems, resetAt] = await Promise.all([
      this.getLatestActiveConfirmation(user).then(Boolean),
      this.repo.getCartItems(user.id),
      this.nextChatTimestamp(user.id),
    ]);
    await this.repo.invalidateUnusedConfirmations(user.id, nowIso);
    await this.repo.saveChatMessage({
      id: `CHAT_RESET_${crypto.randomUUID()}`,
      user_id: user.id,
      role: 'assistant',
      text: '',
      tool_calls: [],
      created_at: resetAt,
    });
    const cartItemCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);
    return {
      ok: true,
      preview_cancelled: hadPreview,
      cart_item_count: cartItemCount,
    };
  }

  async clearChatMessages(
    user: UserRecord,
  ): Promise<{ ok: true; preview_cancelled: boolean; cart_item_count: number }> {
    const nowIso = this.now().toISOString();
    const [hadPreview, cartItems] = await Promise.all([
      this.getLatestActiveConfirmation(user).then(Boolean),
      this.repo.getCartItems(user.id),
    ]);
    await this.repo.invalidateUnusedConfirmations(user.id, nowIso);
    await this.repo.clearChatMessages(user.id);
    const cartItemCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);
    return {
      ok: true,
      preview_cancelled: hadPreview,
      cart_item_count: cartItemCount,
    };
  }
}
