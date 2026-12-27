import { z } from 'zod';

export const DietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);

export const EvalTokenRequestSchema = z.object({
  diet: DietSchema.default('nonveg'),
  allergens: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  city: z.string().trim().max(64).default(''),
  budget: z.number().int().min(0).max(100000).nullable().optional().default(500),
});

export const SignUpSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  address: z.string().trim().max(240).optional().default(''),
  city: z.string().trim().max(64).optional().default(''),
  diet: DietSchema.optional().default('veg'),
  allergens: z.array(z.string().trim().min(1).max(64)).max(32).optional().default([]),
  budget: z.number().int().min(0).max(100000).nullable().optional().default(500),
});

export const LoginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

export const UpdateProfileSchema = z.object({
  address: z.string().trim().max(240),
  city: z.string().trim().max(64),
  diet: DietSchema,
  allergens: z.array(z.string().trim().min(1).max(64)).max(32),
  budget: z.number().int().min(0).max(100000).nullable(),
});

export const ApproveOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1).max(128),
  second_approval_total: z.number().int().min(0).max(1000000).optional(),
});

export const ChatMessageRequestSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  user_lat: z.number().min(-90).max(90).optional(),
  user_lng: z.number().min(-180).max(180).optional(),
});

export const OrderStatusSchema = z.enum([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);

/** Explicitly omits `description` so untrusted restaurant text is never serialized to models. */
export const PublicRestaurantSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    lat: z.number(),
    lng: z.number(),
    rating: z.number(),
    open_hours: z.string(),
    is_open: z.boolean(),
    price_band: z.number().int(),
    distance_km: z.number().optional(),
    travel_minutes: z.number().int().optional(),
    min_prep_minutes: z.number().int().optional(),
    estimated_eta_minutes: z.number().int().optional(),
  })
  .strict();

export const DishOutputSchema = z
  .object({
    id: z.string(),
    restaurant_id: z.string(),
    name: z.string(),
    veg_type: z.string().nullable(),
    jain_friendly: z.boolean().nullable(),
    spice_level: z.number().int().nullable(),
    allergens: z.array(z.string()).nullable(),
    price: z.number().int(),
    prep_minutes: z.number().int(),
    rating: z.number(),
    safe_for_user: z.boolean(),
    blocked_reason: z.string().nullable(),
  })
  .strict();

export const CartItemViewSchema = z
  .object({
    dish_id: z.string(),
    restaurant_id: z.string(),
    name: z.string(),
    veg_type: z.string().nullable(),
    jain_friendly: z.boolean().nullable(),
    spice_level: z.number().int().nullable(),
    allergens: z.array(z.string()).nullable(),
    unit_price: z.number().int(),
    quantity: z.number().int(),
    line_total: z.number().int(),
    prep_minutes: z.number().int(),
    rating: z.number(),
  })
  .strict();

export const CartViewSchema = z
  .object({
    restaurant: PublicRestaurantSchema.nullable(),
    items: z.array(CartItemViewSchema),
    item_count: z.number().int(),
    total_amount: z.number().int(),
    max_prep_minutes: z.number().int(),
    travel_minutes: z.number().int(),
    estimated_eta_minutes: z.number().int(),
    requires_second_approval: z.boolean(),
    cart_hash: z.string(),
  })
  .strict();

export const OrderSnapshotItemSchema = z
  .object({
    dish_id: z.string(),
    name: z.string(),
    quantity: z.number().int(),
    unit_price: z.number().int(),
    line_total: z.number().int(),
    prep_minutes: z.number().int(),
    veg_type: z.string().nullable(),
    jain_friendly: z.boolean().nullable(),
    allergens: z.array(z.string()).nullable(),
  })
  .strict();

export const StatusHistoryEntrySchema = z
  .object({
    status: OrderStatusSchema,
    at: z.string(),
  })
  .strict();

export const OrderOutputSchema = z
  .object({
    id: z.string(),
    restaurant_id: z.string(),
    restaurant_name: z.string(),
    status: OrderStatusSchema,
    total_amount: z.number().int(),
    max_prep_minutes: z.number().int(),
    travel_minutes: z.number().int(),
    delivery_eta_minutes: z.number().int(),
    items: z.array(OrderSnapshotItemSchema),
    status_history: z.array(StatusHistoryEntrySchema),
    cancellable: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const MatchedDishViewSchema = z
  .object({
    dish_id: z.string(),
    name: z.string(),
    price: z.number().int(),
    veg_type: z.string().nullable(),
    jain_friendly: z.boolean().nullable(),
    spice_level: z.number().int().nullable(),
    allergens: z.array(z.string()).nullable(),
    prep_minutes: z.number().int(),
    rating: z.number(),
    restaurant_id: z.string(),
    restaurant_name: z.string(),
    restaurant_city: z.string(),
    restaurant_cuisine: z.string(),
    restaurant_rating: z.number(),
    restaurant_is_open: z.boolean(),
    restaurant_price_band: z.number().int(),
    estimated_eta_minutes: z.number().int(),
  })
  .strict();

export const SearchEmptyReasonSchema = z.enum(['NOT_IN_DATASET', 'EXCLUDED_BY_FILTERS']).nullable();

export const SearchRestaurantsInputShape = {
  q: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe('Search keyword matching restaurant name, cuisine, city, or safe dish name.'),
  dish: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe('Dish-name keyword. Matches only dishes safe for the user diet and allergen profile.'),
  city: z.string().trim().max(64).optional().describe('Filter by city (defaults to user profile city when omitted? No, explicit filter).'),
  cuisine: z.string().trim().max(64).optional().describe('Filter by cuisine (case-insensitive substring match).'),
  veg: z.boolean().optional().describe('When true, only include restaurants/dishes that are veg.'),
  price_band: z.number().int().min(1).max(4).optional().describe('Maximum price band (1 to 4).'),
  max_price: z.number().int().min(0).optional().describe('Only include dishes (or restaurants having a dish) at or below this price (INR).'),
  max_spice: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe('Maximum spice level (0 = none/mildest, 5 = spiciest). Useful for follow-ups like "something less spicy".'),
  min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating.'),
  max_eta: z.number().int().min(1).max(240).optional().describe('Maximum estimated delivery ETA in minutes.'),
  is_open: z.boolean().optional().describe('Filter by open status.'),
  user_lat: z.number().min(-90).max(90).optional().describe('Optional delivery latitude for ETA calculation.'),
  user_lng: z.number().min(-180).max(180).optional().describe('Optional delivery longitude for ETA calculation.'),
  limit: z.number().int().min(1).max(120).optional().describe('Maximum number of restaurants to return (default 25).'),
};

export const SearchRestaurantsOutputShape = {
  restaurants: z.array(PublicRestaurantSchema),
  total: z.number().int(),
  dishes: z.array(MatchedDishViewSchema),
  dishes_total: z.number().int(),
  dishes_before_filters: z.number().int(),
  empty_reason: SearchEmptyReasonSchema,
  empty_reason_detail: z.string().nullable(),
  suggested_cuisines: z.array(z.string()),
  suggested_dishes: z.array(MatchedDishViewSchema),
};

export const GetMenuInputShape = {
  restaurant_id: z.string().trim().min(1).max(32).describe('Restaurant ID (e.g., R001).'),
  safe_only: z.boolean().optional().describe('When true, hide dishes blocked by user diet or allergen rules.'),
  max_price: z.number().int().min(0).optional().describe('Filter dishes at or below this price (INR).'),
  veg_only: z.boolean().optional().describe('When true, return only veg dishes.'),
  user_lat: z.number().min(-90).max(90).optional(),
  user_lng: z.number().min(-180).max(180).optional(),
};

export const GetMenuOutputShape = {
  restaurant: PublicRestaurantSchema,
  dishes: z.array(DishOutputSchema),
};

export const AddToCartInputShape = {
  dish_id: z.string().trim().min(1).max(32).describe('Dish ID to add, reduce, or remove (e.g., D0001).'),
  quantity: z
    .number()
    .int()
    .min(-50)
    .max(50)
    .refine((value) => value !== 0, 'Quantity delta cannot be zero.')
    .default(1)
    .describe(
      'Quantity delta (-50 to 50, excluding 0). Positive values add items; negative values reduce quantity and never go below zero (item is removed when it reaches 0). Any cart change invalidates unused order confirmations.',
    ),
  user_lat: z.number().min(-90).max(90).optional(),
  user_lng: z.number().min(-180).max(180).optional(),
};

export const ViewCartInputShape = {
  user_lat: z.number().min(-90).max(90).optional(),
  user_lng: z.number().min(-180).max(180).optional(),
};

export const PreviewOrderInputShape = {
  user_lat: z.number().min(-90).max(90).optional(),
  user_lng: z.number().min(-180).max(180).optional(),
};

export const PreviewOrderOutputShape = {
  confirmation_id: z.string(),
  restaurant: PublicRestaurantSchema,
  items: z.array(OrderSnapshotItemSchema),
  total_amount: z.number().int(),
  max_prep_minutes: z.number().int(),
  travel_minutes: z.number().int(),
  delivery_eta_minutes: z.number().int(),
  requires_second_approval: z.boolean(),
  second_approval_threshold: z.number().int(),
  expires_at: z.string(),
  cart_hash: z.string(),
};

export const PlaceOrderInputShape = {
  confirmation_id: z.string().trim().min(1).max(128).describe('Single-use confirmation ID returned by preview_order.'),
  second_approval_total: z
    .number()
    .int()
    .optional()
    .describe('Required when order total is strictly above ₹2000; must equal the exact total amount.'),
  user_lat: z.number().min(-90).max(90).optional(),
  user_lng: z.number().min(-180).max(180).optional(),
};

export const TrackOrderInputShape = {
  order_id: z.string().trim().min(1).max(128).describe('Order ID to track.'),
};

export const CancelOrderInputShape = {
  order_id: z.string().trim().min(1).max(128).describe('Order ID to cancel (only allowed before PREPARING).'),
};
