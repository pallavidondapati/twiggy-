import React from 'react';
import { Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import type { CartView } from '../frontendTypes.ts';

interface CartPanelProps {
  cart: CartView | null;
  busyDishId: string | null;
  previewBusy: boolean;
  onChangeDelta: (dishId: string, delta: number) => void;
  onRemoveItem: (dishId: string) => void;
  onClearCart: () => void;
  onPreviewOrder: () => void;
}

export function CartPanel({
  cart,
  busyDishId,
  previewBusy,
  onChangeDelta,
  onRemoveItem,
  onClearCart,
  onPreviewOrder,
}: CartPanelProps) {
  const hasItems = cart && cart.items.length > 0;

  return (
    <aside
      aria-label="Live cart"
      className="bg-white border border-[#E8E2D9] rounded-2xl flex flex-col lg:sticky lg:top-20"
    >
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-[#E8E2D9]">
        <div className="flex items-center gap-2 min-w-0">
          <ShoppingBag className="w-4 h-4 text-[#C2410C] shrink-0" />
          <h2 className="text-sm font-semibold text-[#1C1917] truncate">Your Cart</h2>
          {hasItems && (
            <span className="text-xs text-[#78716C] font-mono tabular-nums">
              · {cart.item_count} {cart.item_count === 1 ? 'item' : 'items'}
            </span>
          )}
        </div>
        {hasItems && (
          <button
            type="button"
            onClick={onClearCart}
            disabled={busyDishId !== null}
            className="min-h-[36px] px-2 text-xs font-medium text-[#78716C] hover:text-red-700 transition-colors disabled:opacity-50"
          >
            Clear
          </button>
        )}
      </div>

      {!hasItems ? (
        <div className="px-4 py-10 text-center">
          <p className="text-sm font-medium text-[#44403C]">Cart is empty</p>
          <p className="text-xs text-[#78716C] mt-1">
            Ask Genie to find dishes and add them here.
          </p>
        </div>
      ) : (
        <>
          {cart.restaurant && (
            <div className="px-4 py-3 bg-[#FAF8F5] border-b border-[#E8E2D9]">
              <p className="text-sm font-semibold text-[#1C1917] truncate">{cart.restaurant.name}</p>
              <p className="text-xs text-[#78716C] mt-0.5 tabular-nums">
                {cart.restaurant.city} · {cart.restaurant.cuisine} · ~{cart.estimated_eta_minutes} min ETA
              </p>
            </div>
          )}

          <ul className="divide-y divide-[#F0ECE6] px-4">
            {cart.items.map((item) => {
              const isBusy = busyDishId === item.dish_id;
              return (
                <li key={item.dish_id} className="py-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#1C1917] leading-snug">{item.name}</p>
                      <p className="text-xs text-[#78716C] mt-0.5 tabular-nums">
                        <span className="font-mono">₹{item.unit_price}</span> each · {item.prep_minutes} min
                      </p>
                    </div>
                    <p className="text-sm font-semibold font-mono tabular-nums text-[#1C1917] shrink-0">
                      ₹{item.line_total}
                    </p>
                  </div>

                  <div className="flex items-center justify-between mt-2.5">
                    <div className="inline-flex items-center border border-[#D6CFC4] rounded-xl overflow-hidden bg-white">
                      <button
                        type="button"
                        aria-label={`Decrease quantity of ${item.name}`}
                        disabled={isBusy}
                        onClick={() => onChangeDelta(item.dish_id, -1)}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#44403C] hover:bg-[#FAF8F5] active:bg-[#F0ECE6] disabled:opacity-50"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-8 text-center text-sm font-mono font-semibold tabular-nums text-[#1C1917]">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase quantity of ${item.name}`}
                        disabled={isBusy}
                        onClick={() => onChangeDelta(item.dish_id, 1)}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center text-[#44403C] hover:bg-[#FAF8F5] active:bg-[#F0ECE6] disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      disabled={isBusy}
                      onClick={() => onRemoveItem(item.dish_id)}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#78716C] hover:text-red-700 hover:bg-red-50 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="px-4 py-4 border-t border-[#E8E2D9] space-y-3 bg-[#FAF8F5]/60 rounded-b-2xl">
            <div className="flex items-center justify-between text-xs text-[#78716C]">
              <span>Prep + travel</span>
              <span className="font-mono tabular-nums">
                {cart.max_prep_minutes}m + {cart.travel_minutes}m = {cart.estimated_eta_minutes}m
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-[#1C1917]">Total</span>
              <span className="text-base font-bold font-mono tabular-nums text-[#1C1917]">
                ₹{cart.total_amount}
              </span>
            </div>
            {cart.requires_second_approval && (
              <p className="text-xs text-[#9A3412] bg-[#FFF7ED] border border-[#FED7AA] rounded-lg px-2.5 py-1.5">
                Above ₹2000 — exact total confirmation required before placing.
              </p>
            )}
            <button
              type="button"
              disabled={previewBusy || busyDishId !== null}
              onClick={onPreviewOrder}
              className="w-full min-h-[48px] rounded-xl bg-[#C2410C] text-white text-sm font-semibold hover:bg-[#9A3412] active:scale-[0.99] transition disabled:opacity-60"
            >
              {previewBusy ? 'Creating preview...' : 'Preview order'}
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
