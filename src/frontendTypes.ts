export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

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

export interface OrderPreviewView {
  confirmation_id: string;
  restaurant: PublicRestaurant;
  items: OrderSnapshotItem[];
  total_amount: number;
  max_prep_minutes: number;
  travel_minutes: number;
  delivery_eta_minutes: number;
  requires_second_approval: boolean;
  second_approval_threshold: number;
  expires_at: string;
  cart_hash: string;
  approved_by_user: boolean;
  approved_total: number | null;
}

export interface StatusHistoryEntry {
  status: OrderStatus;
  at: string;
}

export interface OrderView {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  total_amount: number;
  max_prep_minutes: number;
  travel_minutes: number;
  delivery_eta_minutes: number;
  items: OrderSnapshotItem[];
  status_history: StatusHistoryEntry[];
  cancellable: boolean;
  created_at: string;
  updated_at: string;
}

export interface ToolCallLogEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  is_error?: boolean;
  pending?: boolean;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tool_calls: ToolCallLogEntry[];
  created_at: string;
}

export type ChatStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_call'; entry: Pick<ToolCallLogEntry, 'id' | 'name' | 'args'> }
  | { type: 'tool_result'; entry: ToolCallLogEntry }
  | { type: 'cart_update'; cart: CartView }
  | { type: 'preview_update'; preview: OrderPreviewView | null }
  | { type: 'order_update'; order: OrderView }
  | { type: 'done'; message: ChatMessageView }
  | { type: 'error'; code: string; message: string };

export interface DishMenuItem {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string | null;
  jain_friendly: boolean | null;
  spice_level: number | null;
  allergens: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number;
  safe_for_user: boolean;
  blocked_reason: string | null;
}

export const KNOWN_ALLERGENS = ['gluten', 'tree_nut', 'peanut', 'soy', 'dairy', 'egg', 'shellfish'] as const;
export const DIET_OPTIONS: ReadonlyArray<{ value: DietType; label: string }> = [
  { value: 'veg', label: 'Veg' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-veg' },
];
