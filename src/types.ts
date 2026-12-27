export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type VegType = 'veg' | 'egg' | 'nonveg';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export const ORDER_FLOW_SEQUENCE: ReadonlyArray<Exclude<OrderStatus, 'CANCELLED'>> = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
]);

/** Exact schema from dataset README (restaurants.json) */
export interface RestaurantRecord {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

/**
 * Public/model-safe restaurant representation.
 * Explicitly omits `description` so untrusted restaurant text never reaches a model.
 */
export interface PublicRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km?: number;
  travel_minutes?: number;
  min_prep_minutes?: number;
  estimated_eta_minutes?: number;
}

/** Exact schema from dataset README (dishes.json). Nullable fields support missing-info safety blocking. */
export interface DishRecord {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType | string | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface UserRecord {
  id: string;
  token_hash: string | null;
  email: string | null;
  password_hash: string | null;
  address: string;
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number | null;
  created_at: string;
}

export interface PublicUser {
  id: string;
  email: string | null;
  address: string;
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number | null;
  created_at: string;
}

export interface SessionRecord {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  created_at: string;
}

export interface ToolCallLogEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  is_error: boolean;
}

export interface ChatMessageRecord {
  id: string;
  user_id: string;
  role: 'user' | 'assistant';
  text: string;
  tool_calls: ToolCallLogEntry[];
  created_at: string;
}

export interface CartItemRecord {
  user_id: string;
  restaurant_id: string;
  dish_id: string;
  quantity: number;
  updated_at: string;
}

export interface CartItemView {
  dish_id: string;
  restaurant_id: string;
  name: string;
  veg_type: string | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  rating: number;
}

export interface CartView {
  restaurant: PublicRestaurant | null;
  items: CartItemView[];
  item_count: number;
  total_amount: number;
  max_prep_minutes: number;
  travel_minutes: number;
  estimated_eta_minutes: number;
  requires_second_approval: boolean;
  cart_hash: string;
}

export interface OrderSnapshotItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
  veg_type: string | null;
  jain_friendly: boolean | null;
  allergens: string[] | null;
}

export interface OrderConfirmationRecord {
  confirmation_id: string;
  user_id: string;
  restaurant_id: string;
  cart_hash: string;
  total_amount: number;
  items_snapshot: OrderSnapshotItem[];
  max_prep_minutes: number;
  travel_minutes: number;
  delivery_eta_minutes: number;
  expires_at: string;
  used_at: string | null;
  invalidated_at: string | null;
  approved_by_user_at: string | null;
  approved_total: number | null;
  created_at: string;
}

export interface StatusHistoryEntry {
  status: OrderStatus;
  at: string;
}

export interface OrderRecord {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  confirmation_id: string;
  status: OrderStatus;
  total_amount: number;
  max_prep_minutes: number;
  travel_minutes: number;
  delivery_eta_minutes: number;
  items: OrderSnapshotItem[];
  status_history: StatusHistoryEntry[];
  created_at: string;
  updated_at: string;
}

export interface RestaurantSearchFilters {
  q?: string;
  dish?: string;
  city?: string;
  cuisine?: string;
  veg?: boolean;
  price_band?: number;
  max_price?: number;
  max_spice?: number;
  min_rating?: number;
  max_eta?: number;
  is_open?: boolean;
  user_lat?: number;
  user_lng?: number;
  limit?: number;
}

export interface MatchedDishView {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  prep_minutes: number;
  rating: number;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: string;
  restaurant_cuisine: string;
  restaurant_rating: number;
  restaurant_is_open: boolean;
  restaurant_price_band: number;
  estimated_eta_minutes: number;
}

export type SearchEmptyReason = 'NOT_IN_DATASET' | 'EXCLUDED_BY_FILTERS' | null;

export interface SearchRestaurantsResult {
  restaurants: PublicRestaurant[];
  total: number;
  dishes: MatchedDishView[];
  dishes_total: number;
  dishes_before_filters: number;
  empty_reason: SearchEmptyReason;
  empty_reason_detail: string | null;
  suggested_cuisines: string[];
  suggested_dishes: MatchedDishView[];
}

export interface DatasetCounts {
  restaurants: number;
  dishes: number;
}
