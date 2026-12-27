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
} from '../types.ts';

export interface AtomicPlaceOrderInput {
  confirmationId: string;
  userId: string;
  nowIso: string;
  expectedCartHash: string;
  orderId: string;
  restaurantName: string;
  maxPrepMinutes: number;
  travelMinutes: number;
  deliveryEtaMinutes: number;
  totalAmount: number;
  items: OrderConfirmationRecord['items_snapshot'];
  statusHistory: StatusHistoryEntry[];
}

export type AtomicPlaceOrderResult =
  | { ok: true; order: OrderRecord }
  | {
      ok: false;
      reason:
        | 'CONFIRMATION_NOT_FOUND'
        | 'CONFIRMATION_WRONG_USER'
        | 'CONFIRMATION_USED'
        | 'CONFIRMATION_EXPIRED'
        | 'CART_CHANGED';
    };

export interface TwiggyRepository {
  readonly backend: string;
  init(): Promise<void>;
  seedDataset(restaurants: RestaurantRecord[], dishes: DishRecord[]): Promise<DatasetCounts>;
  getDatasetCounts(): Promise<DatasetCounts>;
  close(): Promise<void>;

  // Users (only token hashes and scrypt password hashes are ever persisted)
  createUser(user: UserRecord): Promise<UserRecord>;
  findUserById(userId: string): Promise<UserRecord | null>;
  findUserByTokenHash(tokenHash: string): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  updateUserProfile(
    userId: string,
    profile: {
      address: string;
      city: string;
      diet: DietType;
      allergens: string[];
      budget: number | null;
    },
  ): Promise<UserRecord>;

  // Sessions (only SHA-256 session token hashes are persisted)
  createSession(session: SessionRecord): Promise<SessionRecord>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;

  // Restaurants & Dishes
  listRestaurants(): Promise<RestaurantRecord[]>;
  getRestaurantById(id: string): Promise<RestaurantRecord | null>;
  listDishesByRestaurant(restaurantId: string): Promise<DishRecord[]>;
  listAllDishes(): Promise<DishRecord[]>;
  getDishById(id: string): Promise<DishRecord | null>;
  upsertDish(dish: DishRecord): Promise<void>;
  setRestaurantOpen(restaurantId: string, isOpen: boolean): Promise<void>;

  // Cart
  getCartItems(userId: string): Promise<CartItemRecord[]>;
  upsertCartItem(item: CartItemRecord): Promise<void>;
  deleteCartItem(userId: string, dishId: string): Promise<boolean>;
  clearCart(userId: string): Promise<void>;

  // Order Confirmations
  createConfirmation(confirmation: OrderConfirmationRecord): Promise<OrderConfirmationRecord>;
  getConfirmationById(confirmationId: string): Promise<OrderConfirmationRecord | null>;
  getLatestActiveConfirmation(userId: string, nowIso: string): Promise<OrderConfirmationRecord | null>;
  approveConfirmation(
    confirmationId: string,
    approvedAtIso: string,
    approvedTotal: number | null,
  ): Promise<OrderConfirmationRecord | null>;
  invalidateUnusedConfirmations(userId: string, nowIso: string): Promise<void>;

  // Orders
  placeOrderAtomic(input: AtomicPlaceOrderInput): Promise<AtomicPlaceOrderResult>;
  listOrdersByUser(userId: string): Promise<OrderRecord[]>;
  getOrderById(orderId: string): Promise<OrderRecord | null>;
  updateOrderStatus(
    orderId: string,
    nextStatus: OrderStatus,
    statusHistory: StatusHistoryEntry[],
    updatedAt: string,
  ): Promise<OrderRecord>;

  // Chat history
  listChatMessages(userId: string, limit?: number): Promise<ChatMessageRecord[]>;
  saveChatMessage(message: ChatMessageRecord): Promise<ChatMessageRecord>;
  clearChatMessages(userId: string): Promise<void>;
}
