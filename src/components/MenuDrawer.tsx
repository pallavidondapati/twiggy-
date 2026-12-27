import React, { useEffect, useState } from 'react';
import { Plus, RefreshCw, ShieldAlert, Star, X } from 'lucide-react';
import { ApiError, fetchRestaurantMenu } from '../api.ts';
import { CuisineIllustration } from './CuisineIllustration.tsx';
import type { DishMenuItem, PublicRestaurant } from '../frontendTypes.ts';

interface MenuDrawerProps {
  token: string;
  restaurantId: string;
  busyDishId: string | null;
  onAddDish: (dishId: string) => void;
  onClose: () => void;
}

export function MenuDrawer({
  token,
  restaurantId,
  busyDishId,
  onAddDish,
  onClose,
}: MenuDrawerProps) {
  const [restaurant, setRestaurant] = useState<PublicRestaurant | null>(null);
  const [dishes, setDishes] = useState<DishMenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [safeOnly, setSafeOnly] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetchRestaurantMenu(token, restaurantId)
      .then((res) => {
        if (!active) return;
        setRestaurant(res.restaurant);
        setDishes(res.dishes);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Could not load menu.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, restaurantId, reloadNonce]);

  const visibleDishes = safeOnly ? dishes.filter((d) => d.safe_for_user) : dishes;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/45 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={restaurant ? `${restaurant.name} menu` : 'Restaurant menu'}
    >
      <div className="w-full sm:max-w-xl bg-white rounded-t-3xl sm:rounded-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
        {restaurant ? (
          <>
            <div className="relative shrink-0 h-24 overflow-hidden border-b border-[#E8E2D9]">
              <CuisineIllustration cuisine={restaurant.cuisine} className="w-full h-24 object-cover" />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close menu"
                className="absolute top-3 right-3 min-h-[40px] min-w-[40px] rounded-full bg-white/95 border border-[#E8E2D9] flex items-center justify-center text-[#1C1917] hover:bg-white shadow-xs"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="shrink-0 px-5 py-4 border-b border-[#E8E2D9] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-[#1C1917] truncate">
                  {restaurant.name}
                </h2>
                <p className="text-xs text-[#78716C] mt-0.5 tabular-nums">
                  {restaurant.cuisine} · {restaurant.city} ·{' '}
                  <Star className="w-3 h-3 inline fill-[#D97706] text-[#D97706] -mt-0.5" />{' '}
                  {restaurant.rating.toFixed(1)} · ~{restaurant.estimated_eta_minutes ?? 25} min
                  {!restaurant.is_open ? ' · Closed' : ''}
                </p>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#44403C] cursor-pointer shrink-0 min-h-[36px]">
                <input
                  type="checkbox"
                  checked={safeOnly}
                  onChange={(e) => setSafeOnly(e.target.checked)}
                  className="w-4 h-4 accent-[#C2410C] rounded"
                />
                <span>Safe only</span>
              </label>
            </div>
          </>
        ) : (
          <div className="shrink-0 px-5 py-3.5 border-b border-[#E8E2D9] flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-[#1C1917] truncate">Menu</h2>
            <div className="flex items-center gap-3 shrink-0">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[#44403C] cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={safeOnly}
                  onChange={(e) => setSafeOnly(e.target.checked)}
                  className="w-4 h-4 accent-[#C2410C] rounded"
                />
                <span>Safe only</span>
              </label>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close menu"
                className="min-h-[40px] min-w-[40px] rounded-full bg-white border border-[#E8E2D9] flex items-center justify-center text-[#1C1917] hover:bg-[#FAF8F5] shadow-xs"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {loading && <p className="py-10 text-center text-sm text-[#78716C]">Loading menu...</p>}
          {error && (
            <div
              role="alert"
              className="my-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-800 space-y-3"
            >
              <p>{error}</p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="min-h-[40px] px-3.5 rounded-xl bg-white border border-red-200 text-xs font-semibold text-red-800 inline-flex items-center gap-1.5 hover:bg-red-100/60 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Try again</span>
              </button>
            </div>
          )}
          {!loading && !error && visibleDishes.length === 0 && (
            <p className="py-10 text-center text-sm text-[#78716C]">
              No dishes match your filter.
            </p>
          )}
          {!loading && !error && visibleDishes.length > 0 && (
            <ul className="divide-y divide-[#F0ECE6]">
              {visibleDishes.map((dish) => {
                const blocked = !dish.safe_for_user;
                const closed = restaurant ? !restaurant.is_open : false;
                const disabled = blocked || closed || busyDishId === dish.id;
                return (
                  <li key={dish.id} className="py-3.5 flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium text-[#1C1917] leading-snug">{dish.name}</p>
                      <p className="text-xs text-[#78716C] tabular-nums">
                        <span className="font-mono font-semibold text-[#1C1917]">₹{dish.price}</span>
                        {' · '}
                        {dish.veg_type ?? 'unknown'}
                        {dish.jain_friendly ? ' · jain' : ''}
                        {' · '}
                        {dish.prep_minutes} min
                      </p>
                      {dish.allergens && dish.allergens.length > 0 && (
                        <p className="text-[11px] text-[#78716C]">
                          Allergens: {dish.allergens.join(', ')}
                        </p>
                      )}
                      {blocked && dish.blocked_reason && (
                        <p className="text-xs text-red-700 flex items-start gap-1 pt-0.5">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{dish.blocked_reason}</span>
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onAddDish(dish.id)}
                      className="min-h-[40px] px-3 rounded-xl border border-[#D6CFC4] bg-white text-xs font-semibold text-[#1C1917] inline-flex items-center gap-1 hover:bg-[#FFF7ED] hover:border-[#C2410C]/40 hover:text-[#9A3412] transition-colors disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-[#1C1917] shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{closed ? 'Closed' : blocked ? 'Blocked' : 'Add'}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
