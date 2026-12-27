import React from 'react';
import { Clock, Star } from 'lucide-react';
import { CuisineIllustration } from './CuisineIllustration.tsx';
import type { PublicRestaurant } from '../frontendTypes.ts';

interface RestaurantCardProps {
  restaurant: PublicRestaurant;
  onViewMenu: (restaurantId: string) => void;
}

function formatPriceBand(priceBand: number): string {
  const level = Math.min(4, Math.max(1, Math.round(priceBand || 1)));
  return '₹'.repeat(level);
}

export function RestaurantCard({ restaurant, onViewMenu }: RestaurantCardProps) {
  const eta = restaurant.estimated_eta_minutes;

  return (
    <article className="bg-white border border-[#E8E2D9] rounded-2xl overflow-hidden flex flex-col hover:border-[#D6CFC4] transition-colors">
      <div className="relative overflow-hidden border-b border-[#F0ECE6]">
        <CuisineIllustration cuisine={restaurant.cuisine} className="w-full h-24 object-cover" />
      </div>

      <div className="p-3.5 flex-1 flex flex-col gap-2.5">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#1C1917] leading-snug line-clamp-1">
              {restaurant.name}
            </h3>
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1C1917] tabular-nums shrink-0">
              <Star className="w-3.5 h-3.5 fill-[#D97706] text-[#D97706]" />
              {restaurant.rating.toFixed(1)}
            </span>
          </div>

          <p className="text-xs text-[#78716C] truncate">
            {restaurant.cuisine} · {formatPriceBand(restaurant.price_band)}
            {!restaurant.is_open ? ' · Closed' : ''}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 mt-auto pt-1">
          <span className="inline-flex items-center gap-1 text-xs text-[#57534E] font-mono tabular-nums">
            <Clock className="w-3.5 h-3.5 text-[#78716C]" />
            {eta !== undefined ? `${eta} min` : restaurant.open_hours}
          </span>

          <button
            type="button"
            onClick={() => onViewMenu(restaurant.id)}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#FAF8F5] border border-[#D6CFC4] text-xs font-semibold text-[#1C1917] hover:bg-[#FFF7ED] hover:border-[#C2410C]/40 hover:text-[#9A3412] transition-colors shrink-0"
          >
            View menu
          </button>
        </div>
      </div>
    </article>
  );
}
