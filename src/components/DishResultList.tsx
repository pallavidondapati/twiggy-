import React from 'react';
import { Clock, Plus } from 'lucide-react';
import type { MatchedDishView } from '../frontendTypes.ts';

interface DishResultListProps {
  label: string;
  dishes: MatchedDishView[];
  busyDishId: string | null;
  onAddDish: (dishId: string) => void;
  onViewMenu: (restaurantId: string) => void;
}

function vegDotColor(vegType: string | null): string {
  if (vegType === 'veg') return 'bg-emerald-600 border-emerald-700';
  if (vegType === 'egg') return 'bg-amber-500 border-amber-600';
  return 'bg-red-600 border-red-700';
}

export function DishResultList({
  label,
  dishes,
  busyDishId,
  onAddDish,
  onViewMenu,
}: DishResultListProps) {
  if (dishes.length === 0) return null;

  return (
    <div className="w-full space-y-2 pt-1">
      <p className="text-xs font-medium text-[#78716C]">{label}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {dishes.map((dish) => {
          const busy = busyDishId === dish.dish_id;
          return (
            <div
              key={`${dish.dish_id}_${dish.restaurant_id}`}
              className="rounded-xl border border-[#E8E2D9] bg-white p-3 flex flex-col justify-between gap-2.5"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full border shrink-0 ${vegDotColor(dish.veg_type)}`}
                      aria-hidden="true"
                    />
                    <p className="text-sm font-semibold text-[#1C1917] truncate">{dish.name}</p>
                  </div>
                  <span className="text-sm font-semibold text-[#1C1917] shrink-0">
                    ₹{dish.price}
                  </span>
                </div>
                <p className="text-xs text-[#57534E] truncate">
                  {dish.restaurant_name} · {dish.restaurant_cuisine}
                </p>
                <div className="flex items-center gap-2 text-[11px] text-[#78716C]">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    {dish.estimated_eta_minutes} min
                  </span>
                  {dish.spice_level !== null && dish.spice_level !== undefined && (
                    <span>Spice {dish.spice_level}/5</span>
                  )}
                  {!dish.restaurant_is_open && (
                    <span className="text-red-700 font-medium">Closed</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !dish.restaurant_is_open}
                  onClick={() => onAddDish(dish.dish_id)}
                  className="flex-1 min-h-[36px] rounded-lg bg-[#C2410C] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 hover:bg-[#9A3412] active:scale-[0.98] transition disabled:opacity-45"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{busy ? 'Adding...' : 'Add'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onViewMenu(dish.restaurant_id)}
                  className="min-h-[36px] px-3 rounded-lg border border-[#D6CFC4] bg-[#FAF8F5] text-xs font-medium text-[#44403C] hover:border-[#C2410C]/40 hover:bg-[#FFF7ED] hover:text-[#9A3412] transition"
                >
                  View menu
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
