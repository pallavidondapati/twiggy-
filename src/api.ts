import type {
  CartView,
  ChatMessageView,
  ChatStreamEvent,
  DietType,
  DishMenuItem,
  OrderPreviewView,
  OrderView,
  PublicRestaurant,
  PublicUser,
} from './frontendTypes.ts';

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);
const DEFAULT_READ_RETRY_DELAYS_MS = [350, 800];

export function isRetryableReadMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD';
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let inMemoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token && token.trim() ? token.trim() : null;
}

export function getCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export async function requestJson<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    csrfToken?: string | null;
    fetchImpl?: typeof fetch;
    retryDelaysMs?: ReadonlyArray<number>;
  } = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const canRetry = isRetryableReadMethod(method);
  const retryDelays = options.retryDelaysMs ?? DEFAULT_READ_RETRY_DELAYS_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (!canRetry) {
    const csrf = options.csrfToken !== undefined ? options.csrfToken : inMemoryCsrfToken;
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let attempt = 0;
  while (true) {
    let res: Response;
    try {
      res = await fetchFn(path, {
        method,
        headers,
        credentials: 'include',
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      if (canRetry && attempt < retryDelays.length) {
        const delay = retryDelays[attempt];
        attempt += 1;
        await waitMs(delay);
        continue;
      }
      throw new ApiError(
        'NETWORK_ERROR',
        'Could not reach the server. Please try again.',
        0,
      );
    }

    if (canRetry && TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < retryDelays.length) {
      const delay = retryDelays[attempt];
      attempt += 1;
      await waitMs(delay);
      continue;
    }

    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const code = typeof parsed?.error === 'string' ? parsed.error : `HTTP_${res.status}`;
      const message =
        typeof parsed?.message === 'string'
          ? parsed.message
          : `Request failed with status ${res.status}.`;
      throw new ApiError(code, message, res.status);
    }
    return parsed as T;
  }
}

export async function signUp(payload: {
  email: string;
  password: string;
  address?: string;
  city?: string;
  diet?: DietType;
  allergens?: string[];
  budget?: number | null;
}) {
  const res = await requestJson<{ user: PublicUser; csrf_token?: string; expires_at?: string }>(
    '/api/auth/signup',
    {
      method: 'POST',
      body: payload,
    },
  );
  setCsrfToken(res.csrf_token ?? null);
  return res;
}

export async function logIn(payload: { email: string; password: string }) {
  const res = await requestJson<{ user: PublicUser; csrf_token?: string; expires_at?: string }>(
    '/api/auth/login',
    {
      method: 'POST',
      body: payload,
    },
  );
  setCsrfToken(res.csrf_token ?? null);
  return res;
}

export async function fetchMe() {
  const res = await requestJson<{ user: PublicUser; csrf_token?: string }>('/api/me');
  if (res.csrf_token) {
    setCsrfToken(res.csrf_token);
  }
  return res;
}

export async function logOut() {
  try {
    return await requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    });
  } finally {
    setCsrfToken(null);
  }
}

export function fetchSupportedCities() {
  return requestJson<{ cities: string[] }>('/api/meta/cities');
}

export function fetchRestaurantMenu(restaurantId: string) {
  return requestJson<{ restaurant: PublicRestaurant; dishes: DishMenuItem[] }>(
    `/api/restaurants/${encodeURIComponent(restaurantId)}/menu`,
  );
}

export function updateProfile(payload: {
  address: string;
  city: string;
  diet: DietType;
  allergens: string[];
  budget: number | null;
}) {
  return requestJson<{ user: PublicUser; city_changed: boolean }>('/api/me', {
    method: 'PUT',
    body: payload,
  });
}

export function fetchCart() {
  return requestJson<CartView>('/api/cart');
}

export function updateCartItemDelta(dishId: string, quantityDelta: number) {
  return requestJson<CartView>('/api/cart/items', {
    method: 'POST',
    body: { dish_id: dishId, quantity: quantityDelta },
  });
}

export function removeCartItem(dishId: string) {
  return requestJson<CartView>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
    method: 'DELETE',
  });
}

export function clearCart() {
  return requestJson<CartView>('/api/cart', {
    method: 'DELETE',
  });
}

export function previewOrder() {
  return requestJson<OrderPreviewView>('/api/orders/preview', {
    method: 'POST',
    body: {},
  });
}

export function confirmAndPlaceOrder(payload: {
  confirmation_id: string;
  second_approval_total?: number;
}) {
  return requestJson<OrderView>('/api/orders/confirm', {
    method: 'POST',
    body: payload,
  });
}

export function fetchOrders() {
  return requestJson<{ orders: OrderView[] }>('/api/orders');
}

export function fetchOrder(orderId: string) {
  return requestJson<OrderView>(`/api/orders/${encodeURIComponent(orderId)}`);
}

export function advanceOrderStatus(orderId: string) {
  return requestJson<OrderView>(`/api/orders/${encodeURIComponent(orderId)}/advance`, {
    method: 'POST',
  });
}

export function cancelOrder(orderId: string) {
  return requestJson<OrderView>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
  });
}

export function fetchChatHistory() {
  return requestJson<{ messages: ChatMessageView[]; preview: OrderPreviewView | null }>(
    '/api/chat/history',
  );
}

export interface ChatResetResponse {
  ok: boolean;
  preview_cancelled: boolean;
  cart_item_count: number;
}

export function startNewChat() {
  return requestJson<ChatResetResponse>('/api/chat/new', {
    method: 'POST',
  });
}

export function clearChatHistory() {
  return requestJson<ChatResetResponse>('/api/chat/history', {
    method: 'DELETE',
  });
}

export async function streamGenieChat(
  message: string,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify({ message }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    let code = `HTTP_${res.status}`;
    let msg = `Chat request failed (${res.status}).`;
    try {
      const parsed = JSON.parse(errText) as { error?: string; message?: string };
      if (parsed.error) code = parsed.error;
      if (parsed.message) msg = parsed.message;
    } catch {
      // keep default message
    }
    throw new ApiError(code, msg, res.status);
  }

  if (!res.body) {
    throw new ApiError('EMPTY_STREAM', 'Server returned an empty chat stream.', 500);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundaryIndex = buffer.indexOf('\n\n');
    while (boundaryIndex !== -1) {
      const rawChunk = buffer.slice(0, boundaryIndex);
      buffer = buffer.slice(boundaryIndex + 2);

      for (const line of rawChunk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice('data:'.length).trim();
        if (!payload) continue;
        try {
          const event = JSON.parse(payload) as ChatStreamEvent;
          onEvent(event);
        } catch {
          // ignore malformed heartbeat line
        }
      }

      boundaryIndex = buffer.indexOf('\n\n');
    }
  }
}
