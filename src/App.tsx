import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  LogOut,
  MapPin,
  MessageSquare,
  MessageSquarePlus,
  Package,
  Send,
  Trash2,
  User as UserIcon,
  Utensils,
  X,
} from 'lucide-react';
import {
  ApiError,
  advanceOrderStatus,
  cancelOrder,
  clearCart,
  clearChatHistory,
  confirmAndPlaceOrder,
  fetchCart,
  fetchChatHistory,
  fetchMe,
  fetchOrder,
  fetchOrders,
  logOut,
  previewOrder,
  removeCartItem,
  startNewChat,
  streamGenieChat,
  updateCartItemDelta,
} from './api.ts';
import { AuthView } from './components/AuthView.tsx';
import { CartPanel } from './components/CartPanel.tsx';
import { DishResultList } from './components/DishResultList.tsx';
import { MarkdownText } from './components/MarkdownText.tsx';
import { MenuDrawer } from './components/MenuDrawer.tsx';
import { OrderPreviewCard } from './components/OrderPreviewCard.tsx';
import { OrdersView } from './components/OrdersView.tsx';
import { OrderTrackerCard } from './components/OrderTrackerCard.tsx';
import { ProfileView } from './components/ProfileView.tsx';
import { RestaurantResultsPanel } from './components/RestaurantResultsPanel.tsx';
import { ToolCallRow } from './components/ToolCallRow.tsx';
import type {
  CartView,
  ChatMessageView,
  MatchedDishView,
  OrderPreviewView,
  OrderView,
  PublicRestaurant,
  PublicUser,
  ToolCallLogEntry,
} from './frontendTypes.ts';

function extractSearchResultsFromToolCalls(toolCalls: ToolCallLogEntry[]): {
  restaurants: PublicRestaurant[];
  dishes: MatchedDishView[];
  suggestedDishes: MatchedDishView[];
} {
  const seenRestaurants = new Set<string>();
  const seenDishes = new Set<string>();
  const seenSuggested = new Set<string>();
  const restaurants: PublicRestaurant[] = [];
  const dishes: MatchedDishView[] = [];
  const suggestedDishes: MatchedDishView[] = [];

  for (const tc of toolCalls) {
    if (tc.name !== 'search_restaurants' || tc.is_error || tc.pending) continue;
    if (!tc.result || typeof tc.result !== 'object') continue;
    const payload = tc.result as {
      restaurants?: unknown;
      dishes?: unknown;
      suggested_dishes?: unknown;
    };

    if (Array.isArray(payload.restaurants)) {
      for (const item of payload.restaurants) {
        if (!item || typeof item !== 'object') continue;
        const r = item as PublicRestaurant;
        if (typeof r.id !== 'string' || typeof r.name !== 'string' || seenRestaurants.has(r.id)) {
          continue;
        }
        seenRestaurants.add(r.id);
        restaurants.push(r);
      }
    }

    if (Array.isArray(payload.dishes)) {
      for (const item of payload.dishes) {
        if (!item || typeof item !== 'object') continue;
        const d = item as MatchedDishView;
        if (
          typeof d.dish_id !== 'string' ||
          typeof d.name !== 'string' ||
          seenDishes.has(d.dish_id)
        ) {
          continue;
        }
        seenDishes.add(d.dish_id);
        dishes.push(d);
      }
    }

    if (Array.isArray(payload.suggested_dishes)) {
      for (const item of payload.suggested_dishes) {
        if (!item || typeof item !== 'object') continue;
        const d = item as MatchedDishView;
        if (
          typeof d.dish_id !== 'string' ||
          typeof d.name !== 'string' ||
          seenSuggested.has(d.dish_id)
        ) {
          continue;
        }
        seenSuggested.add(d.dish_id);
        suggestedDishes.push(d);
      }
    }
  }

  return {
    restaurants,
    dishes,
    suggestedDishes: dishes.length === 0 && restaurants.length === 0 ? suggestedDishes : [],
  };
}

type ActiveTab = 'chat' | 'profile' | 'orders';

const STARTER_PROMPTS = [
  'Find top-rated open restaurants in my city',
  'Show safe dishes within my budget',
  'Preview my order',
];

export function App() {
  // Authentication is maintained via a server-managed HttpOnly cookie (never localStorage/sessionStorage)
  const [authChecking, setAuthChecking] = useState(true);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('chat');

  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [cart, setCart] = useState<CartView | null>(null);
  const [preview, setPreview] = useState<OrderPreviewView | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [trackedOrderId, setTrackedOrderId] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [streamTools, setStreamTools] = useState<ToolCallLogEntry[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [chatActionBusy, setChatActionBusy] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);

  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [menuRestaurantId, setMenuRestaurantId] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);

  const upsertOrder = useCallback((nextOrder: OrderView) => {
    setOrders((prev) => {
      const idx = prev.findIndex((o) => o.id === nextOrder.id);
      if (idx === -1) return [nextOrder, ...prev];
      const copy = [...prev];
      copy[idx] = nextOrder;
      return copy;
    });
    setTrackedOrderId(nextOrder.id);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const [chatRes, cartRes, ordersRes] = await Promise.all([
      fetchChatHistory(),
      fetchCart(),
      fetchOrders(),
    ]);
    setMessages(chatRes.messages);
    setPreview(chatRes.preview);
    setCart(cartRes);
    setOrders(ordersRes.orders);
    if (ordersRes.orders.length > 0) {
      setTrackedOrderId(ordersRes.orders[0].id);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchMe()
      .then(async (res) => {
        if (!active) return;
        setUser(res.user);
        try {
          await loadWorkspace();
        } catch (err) {
          if (active) {
            setChatError(err instanceof Error ? err.message : 'Failed to load workspace.');
          }
        }
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, [loadWorkspace]);

  const handleAuthenticated = useCallback(
    async (newUser: PublicUser) => {
      setUser(newUser);
      setActiveTab('chat');
      setChatError(null);
      setConfirmError(null);
      try {
        await loadWorkspace();
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'Failed to load workspace.');
      }
    },
    [loadWorkspace],
  );

  const handleLogout = async () => {
    abortRef.current?.abort();
    if (user) {
      try {
        await logOut();
      } catch {
        // Always clear client memory on logout
      }
    }
    setUser(null);
    setMessages([]);
    setCart(null);
    setPreview(null);
    setOrders([]);
    setTrackedOrderId(null);
    setDraft('');
    setStreamText('');
    setStreamTools([]);
    setChatError(null);
    setChatNotice(null);
    setConfirmingClear(false);
    setConfirmError(null);
  };

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamText, streamTools.length, preview?.confirmation_id, trackedOrderId]);

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!user || !text || streaming || sendingRef.current) return;

    sendingRef.current = true;
    setDraft('');
    setChatError(null);
    setChatNotice(null);
    setConfirmingClear(false);
    setConfirmError(null);
    setStreaming(true);
    setStreamText('');
    setStreamTools([]);

    const optimisticUser: ChatMessageView = {
      id: `local_${Date.now()}`,
      role: 'user',
      text,
      tool_calls: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamGenieChat(
        text,
        (event) => {
          if (event.type === 'text_delta') {
            setStreamText((prev) => prev + event.text);
          } else if (event.type === 'tool_call') {
            setStreamTools((prev) => [
              ...prev,
              { id: event.entry.id, name: event.entry.name, args: event.entry.args, pending: true },
            ]);
          } else if (event.type === 'tool_result') {
            setStreamTools((prev) => {
              const idx = prev.findIndex((t) => t.id === event.entry.id);
              if (idx === -1) return [...prev, { ...event.entry, pending: false }];
              const copy = [...prev];
              copy[idx] = { ...event.entry, pending: false };
              return copy;
            });
          } else if (event.type === 'cart_update') {
            setCart(event.cart);
          } else if (event.type === 'preview_update') {
            setPreview(event.preview);
            setConfirmError(null);
          } else if (event.type === 'order_update') {
            upsertOrder(event.order);
          } else if (event.type === 'done') {
            setMessages((prev) => [...prev, event.message]);
            setStreamText('');
            setStreamTools([]);
          } else if (event.type === 'error') {
            setChatError(event.message);
          }
        },
        controller.signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setChatError(err instanceof Error ? err.message : 'Chat stream failed.');
      }
    } finally {
      sendingRef.current = false;
      setStreaming(false);
      abortRef.current = null;
      // Keep cart/preview in sync after every turn
      if (user) {
        fetchCart().then(setCart).catch(() => {});
      }
    }
  };

  const handleCartDelta = async (dishId: string, delta: number) => {
    if (!user) return;
    setBusyDishId(dishId);
    setChatError(null);
    setConfirmError(null);
    try {
      const nextCart = await updateCartItemDelta(dishId, delta);
      setCart(nextCart);
      // Any cart change invalidates unused confirmations server-side
      setPreview(null);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not update cart.');
    } finally {
      setBusyDishId(null);
    }
  };

  const handleRemoveItem = async (dishId: string) => {
    if (!user) return;
    setBusyDishId(dishId);
    setChatError(null);
    setConfirmError(null);
    try {
      const nextCart = await removeCartItem(dishId);
      setCart(nextCart);
      setPreview(null);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not remove item.');
    } finally {
      setBusyDishId(null);
    }
  };

  const handleClearCart = async () => {
    if (!user) return;
    setBusyDishId('__all__');
    setChatError(null);
    setConfirmError(null);
    try {
      const nextCart = await clearCart();
      setCart(nextCart);
      setPreview(null);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not clear cart.');
    } finally {
      setBusyDishId(null);
    }
  };

  const handlePreviewOrder = async () => {
    if (!user) return;
    setPreviewBusy(true);
    setChatError(null);
    setConfirmError(null);
    try {
      const nextPreview = await previewOrder();
      setPreview(nextPreview);
      setActiveTab('chat');
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not create order preview.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleConfirmOrder = async (confirmationId: string, secondApprovalTotal?: number) => {
    if (!user) return;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      const placed = await confirmAndPlaceOrder({
        confirmation_id: confirmationId,
        second_approval_total: secondApprovalTotal,
      });
      setPreview(null);
      upsertOrder(placed);
      const nextCart = await fetchCart();
      setCart(nextCart);
      setMessages((prev) => [
        ...prev,
        {
          id: `order_${placed.id}`,
          role: 'assistant',
          text: `Order confirmed at ${placed.restaurant_name} for ₹${placed.total_amount}. You can track your order below (ETA ~${placed.delivery_eta_minutes} min).`,
          tool_calls: [],
          created_at: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setConfirmError(err instanceof ApiError ? err.message : 'Could not place order.');
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleAdvanceOrder = async (orderId: string) => {
    if (!user) return;
    setBusyOrderId(orderId);
    setChatError(null);
    try {
      const updated = await advanceOrderStatus(orderId);
      upsertOrder(updated);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not advance order status.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!user) return;
    setBusyOrderId(orderId);
    setChatError(null);
    try {
      const updated = await cancelOrder(orderId);
      upsertOrder(updated);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Could not cancel order.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleRefreshOrder = async (orderId: string) => {
    if (!user) return;
    setBusyOrderId(orderId);
    try {
      const updated = await fetchOrder(orderId);
      upsertOrder(updated);
    } catch {
      // keep existing order state
    } finally {
      setBusyOrderId(null);
    }
  };

  const buildChatResetNotice = (
    prefix: string,
    result: { preview_cancelled: boolean; cart_item_count: number },
  ) => {
    const parts = [prefix];
    if (result.preview_cancelled) {
      parts.push('Your pending order preview was cancelled.');
    }
    if (result.cart_item_count > 0) {
      parts.push(
        `${result.cart_item_count} item${result.cart_item_count === 1 ? ' is' : 's are'} still in your cart.`,
      );
    }
    return parts.join(' ');
  };

  const handleNewChat = async () => {
    if (!user || streaming || sendingRef.current || chatActionBusy) return;
    setChatActionBusy(true);
    setChatError(null);
    setConfirmingClear(false);
    try {
      const result = await startNewChat();
      setMessages([]);
      setStreamText('');
      setStreamTools([]);
      setPreview(null);
      setConfirmError(null);
      setChatNotice(buildChatResetNotice('Started a new chat.', result));
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Could not start a new chat.');
    } finally {
      setChatActionBusy(false);
    }
  };

  const handleConfirmClearChat = async () => {
    if (!user || streaming || sendingRef.current || chatActionBusy) return;
    setChatActionBusy(true);
    setChatError(null);
    try {
      const result = await clearChatHistory();
      setMessages([]);
      setStreamText('');
      setStreamTools([]);
      setPreview(null);
      setConfirmError(null);
      setConfirmingClear(false);
      setChatNotice(buildChatResetNotice('Chat cleared.', result));
    } catch (err) {
      setConfirmingClear(false);
      setChatError(err instanceof Error ? err.message : 'Could not clear chat history.');
    } finally {
      setChatActionBusy(false);
    }
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#FAF8F5] flex items-center justify-center px-4">
        <p className="text-sm text-[#78716C]">Loading Twiggy Genie...</p>
      </div>
    );
  }

  if (!user) {
    return <AuthView onAuthenticated={handleAuthenticated} />;
  }

  const trackedOrder = orders.find((o) => o.id === trackedOrderId) ?? null;
  const allergenSummary = user.allergens.length > 0 ? user.allergens.join(', ') : 'no allergens';

  return (
    <div className="min-h-screen bg-[#FAF8F5] flex flex-col">
      {/* Clean 3-zone top navigation bar */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-7xl mx-auto h-full px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#C2410C] text-white flex items-center justify-center shrink-0">
              <Utensils className="w-4 h-4" />
            </div>
            <span className="text-sm sm:text-base font-semibold tracking-tight text-[#1C1917] truncate">
              Twiggy Genie
            </span>
          </div>

          <nav aria-label="Main navigation" className="flex items-center gap-1">
            {(
              [
                { id: 'chat', label: 'Chat', icon: MessageSquare },
                { id: 'profile', label: 'Profile', icon: UserIcon },
                { id: 'orders', label: 'Orders', icon: Package },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`min-h-[40px] px-2.5 sm:px-3.5 rounded-xl flex items-center gap-1.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#FFF7ED] text-[#9A3412]'
                      : 'text-[#57534E] hover:bg-[#FAF8F5] hover:text-[#1C1917]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleLogout}
            className="min-h-[40px] px-2.5 sm:px-3 rounded-xl flex items-center gap-1.5 text-sm font-medium text-[#57534E] hover:bg-[#FAF8F5] hover:text-[#1C1917] transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">Log out</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-4 sm:py-6">
        {activeTab === 'profile' && (
          <ProfileView
            user={user}
            onUserUpdated={(updated, cityChanged) => {
              setUser(updated);
              setPreview(null);
              if (cityChanged) {
                setCart(null);
                fetchCart().then(setCart).catch(() => {});
              }
            }}
          />
        )}

        {activeTab === 'orders' && (
          <OrdersView
            orders={orders}
            busyOrderId={busyOrderId}
            onAdvance={handleAdvanceOrder}
            onCancel={handleCancelOrder}
            onRefresh={handleRefreshOrder}
            onGoToChat={() => setActiveTab('chat')}
          />
        )}

        {activeTab === 'chat' && (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-4 sm:gap-6 items-start">
            {/* Genie chat column */}
            <section
              aria-label="Genie chat"
              className="bg-white border border-[#E8E2D9] rounded-2xl flex flex-col min-h-[62vh] lg:min-h-[calc(100vh-112px)]"
            >
              <div className="px-4 py-3 border-b border-[#E8E2D9] flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <p className="text-sm font-semibold text-[#1C1917]">Genie Assistant</p>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#9A3412]">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span>{user.city || 'No city selected'}</span>
                    </span>
                  </div>
                  <p className="text-xs text-[#78716C] truncate">
                    {user.diet} · {allergenSummary}
                    {user.budget !== null ? ` · ₹${user.budget} budget` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleNewChat}
                    disabled={streaming || chatActionBusy}
                    className="min-h-[36px] px-2.5 rounded-lg border border-[#E8E2D9] bg-white inline-flex items-center gap-1.5 text-xs font-medium text-[#44403C] hover:text-[#1C1917] hover:bg-[#FAF8F5] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>New chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(true)}
                    disabled={streaming || chatActionBusy || messages.length === 0}
                    className="min-h-[36px] px-2.5 rounded-lg border border-[#E8E2D9] bg-white inline-flex items-center gap-1.5 text-xs font-medium text-[#78716C] hover:text-red-700 hover:border-red-200 hover:bg-red-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear chat</span>
                  </button>
                </div>
              </div>

              {chatNotice && (
                <div
                  role="status"
                  className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl border border-[#E8E2D9] bg-[#FAF8F5] flex items-center justify-between gap-3 text-xs text-[#44403C]"
                >
                  <span>{chatNotice}</span>
                  <button
                    type="button"
                    aria-label="Dismiss notice"
                    onClick={() => setChatNotice(null)}
                    className="p-1 rounded-md text-[#78716C] hover:text-[#1C1917] hover:bg-[#E8E2D9]/50 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Scrollable chat feed */}
              <div className="flex-1 overflow-y-auto px-4 py-5 space-y-4">
                {messages.length === 0 && !streaming && (
                  <div className="py-6 sm:py-10 max-w-md mx-auto text-center space-y-5">
                    <div className="space-y-1.5">
                      <h1 className="text-lg font-semibold text-[#1C1917]">
                        What would you like to eat?
                      </h1>
                      <p className="text-sm text-[#78716C]">
                        Every dish is checked against your {user.diet} diet and allergy list. I will always show a preview before placing an order.
                      </p>
                    </div>
                    <div className="flex flex-col gap-2">
                      {STARTER_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          disabled={streaming}
                          onClick={() => sendMessage(prompt)}
                          className="min-h-[44px] w-full rounded-xl border border-[#E8E2D9] bg-[#FAF8F5] px-4 text-sm font-medium text-[#44403C] hover:border-[#C2410C]/40 hover:bg-[#FFF7ED] hover:text-[#9A3412] transition-colors text-left disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((msg) => {
                  const searchRes =
                    msg.role === 'assistant'
                      ? extractSearchResultsFromToolCalls(msg.tool_calls ?? [])
                      : { restaurants: [], dishes: [], suggestedDishes: [] };
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col gap-2 ${
                        msg.role === 'user' ? 'items-end' : 'items-start'
                      }`}
                    >
                      {msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0 && (
                        <div className="w-full max-w-[92%] space-y-1.5">
                          {msg.tool_calls.map((tc) => (
                            <ToolCallRow key={tc.id} entry={tc} />
                          ))}
                        </div>
                      )}
                      <div
                        className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed break-words ${
                          msg.role === 'user'
                            ? 'bg-[#C2410C] text-white whitespace-pre-wrap'
                            : 'bg-[#FAF8F5] border border-[#E8E2D9] text-[#1C1917]'
                        }`}
                      >
                        {msg.role === 'assistant' ? (
                          <MarkdownText content={msg.text} />
                        ) : (
                          msg.text
                        )}
                      </div>
                      {searchRes.dishes.length > 0 && (
                        <DishResultList
                          label={`Matching safe dishes (${searchRes.dishes.length})`}
                          dishes={searchRes.dishes.slice(0, 8)}
                          busyDishId={busyDishId}
                          onAddDish={(dishId) => handleCartDelta(dishId, 1)}
                          onViewMenu={(id) => setMenuRestaurantId(id)}
                        />
                      )}
                      {searchRes.suggestedDishes.length > 0 && (
                        <DishResultList
                          label="Safe alternatives near you"
                          dishes={searchRes.suggestedDishes}
                          busyDishId={busyDishId}
                          onAddDish={(dishId) => handleCartDelta(dishId, 1)}
                          onViewMenu={(id) => setMenuRestaurantId(id)}
                        />
                      )}
                      {searchRes.restaurants.length > 0 && (
                        <RestaurantResultsPanel
                          restaurants={searchRes.restaurants}
                          onViewMenu={(id) => setMenuRestaurantId(id)}
                        />
                      )}
                    </div>
                  );
                })}

                {streaming && (() => {
                  const streamRes = extractSearchResultsFromToolCalls(streamTools);
                  return (
                    <div className="flex flex-col items-start gap-2">
                      {streamTools.length > 0 && (
                        <div className="w-full max-w-[92%] space-y-1.5">
                          {streamTools.map((tc) => (
                            <ToolCallRow key={tc.id} entry={tc} />
                          ))}
                        </div>
                      )}
                      <div className="max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed bg-[#FAF8F5] border border-[#E8E2D9] text-[#1C1917] break-words">
                        {streamText ? <MarkdownText content={streamText} /> : 'Thinking...'}
                      </div>
                      {streamRes.dishes.length > 0 && (
                        <DishResultList
                          label={`Matching safe dishes (${streamRes.dishes.length})`}
                          dishes={streamRes.dishes.slice(0, 8)}
                          busyDishId={busyDishId}
                          onAddDish={(dishId) => handleCartDelta(dishId, 1)}
                          onViewMenu={(id) => setMenuRestaurantId(id)}
                        />
                      )}
                      {streamRes.suggestedDishes.length > 0 && (
                        <DishResultList
                          label="Safe alternatives near you"
                          dishes={streamRes.suggestedDishes}
                          busyDishId={busyDishId}
                          onAddDish={(dishId) => handleCartDelta(dishId, 1)}
                          onViewMenu={(id) => setMenuRestaurantId(id)}
                        />
                      )}
                      {streamRes.restaurants.length > 0 && (
                        <RestaurantResultsPanel
                          restaurants={streamRes.restaurants}
                          onViewMenu={(id) => setMenuRestaurantId(id)}
                        />
                      )}
                    </div>
                  );
                })()}

                {preview && (
                  <div className="pt-1">
                    <OrderPreviewCard
                      preview={preview}
                      busy={confirmBusy}
                      error={confirmError}
                      onConfirm={handleConfirmOrder}
                      onDismiss={() => setPreview(null)}
                    />
                  </div>
                )}

                {trackedOrder && (
                  <div className="pt-1 space-y-2">
                    <p className="text-xs font-medium text-[#78716C]">Latest order status</p>
                    <OrderTrackerCard
                      order={trackedOrder}
                      busy={busyOrderId === trackedOrder.id}
                      onAdvance={handleAdvanceOrder}
                      onCancel={handleCancelOrder}
                      onRefresh={handleRefreshOrder}
                    />
                  </div>
                )}

                {chatError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
                  >
                    {chatError}
                  </div>
                )}

                <div ref={scrollEndRef} />
              </div>

              {/* Composer */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMessage(draft);
                }}
                className="p-3 border-t border-[#E8E2D9] bg-white rounded-b-2xl flex items-end gap-2"
              >
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={streaming}
                  placeholder={
                    streaming
                      ? 'Genie is replying...'
                      : "Ask Genie, e.g. 'make it two' or 'find veg biryani'"
                  }
                  aria-label="Message Twiggy Genie"
                  className="flex-1 min-h-[48px] rounded-xl border border-[#D6CFC4] bg-[#FAF8F5] px-4 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:bg-white focus:border-[#C2410C] focus:ring-2 focus:ring-[#C2410C]/15 disabled:opacity-60 disabled:cursor-not-allowed"
                />
                <button
                  type="submit"
                  disabled={streaming || !draft.trim()}
                  aria-busy={streaming}
                  aria-label={streaming ? 'Reply in progress' : 'Send message'}
                  className="min-h-[48px] min-w-[48px] rounded-xl bg-[#C2410C] text-white flex items-center justify-center hover:bg-[#9A3412] active:scale-[0.98] transition disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </section>

            {/* Live cart panel — beside chat on desktop, directly below it on mobile */}
            <CartPanel
              cart={cart}
              busyDishId={busyDishId}
              previewBusy={previewBusy}
              onChangeDelta={handleCartDelta}
              onRemoveItem={handleRemoveItem}
              onClearCart={handleClearCart}
              onPreviewOrder={handlePreviewOrder}
            />
          </div>
        )}
      </main>

      {menuRestaurantId && (
        <MenuDrawer
          restaurantId={menuRestaurantId}
          busyDishId={busyDishId}
          onAddDish={(dishId) => handleCartDelta(dishId, 1)}
          onClose={() => setMenuRestaurantId(null)}
        />
      )}
      {confirmingClear && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="clear-chat-title"
          aria-describedby="clear-chat-desc"
        >
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E8E2D9] p-5 shadow-xl space-y-4">
            <div className="space-y-1.5">
              <h2 id="clear-chat-title" className="text-base font-semibold text-[#1C1917]">
                Clear chat messages?
              </h2>
              <p id="clear-chat-desc" className="text-sm text-[#57534E] leading-relaxed">
                This removes the current conversation&apos;s messages and cancels any pending order preview. Your cart, orders, profile, and preferences will stay untouched.
              </p>
              {(cart?.item_count ?? 0) > 0 && (
                <p className="text-xs font-medium text-[#9A3412] bg-[#FFF7ED] border border-[#FED7AA] rounded-lg px-3 py-2 mt-2">
                  Your cart still has {cart!.item_count}{' '}
                  {cart!.item_count === 1 ? 'item' : 'items'} saved.
                </p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmingClear(false)}
                disabled={chatActionBusy}
                className="min-h-[40px] px-4 rounded-xl border border-[#D6CFC4] bg-white text-sm font-medium text-[#44403C] hover:bg-[#FAF8F5] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmClearChat}
                disabled={chatActionBusy || streaming}
                className="min-h-[40px] px-4 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                {chatActionBusy ? 'Clearing...' : 'Clear chat'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
