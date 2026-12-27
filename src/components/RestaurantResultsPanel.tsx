import React, { useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { RestaurantCard } from './RestaurantCard.tsx';
import type { PublicRestaurant } from '../frontendTypes.ts';

interface RestaurantResultsPanelProps {
  restaurants: PublicRestaurant[];
  onViewMenu: (restaurantId: string) => void;
}

type SortOption = 'rating' | 'eta' | 'price';

export function RestaurantResultsPanel({
  restaurants,
  onViewMenu,
}: RestaurantResultsPanelProps) {
  const [selectedCuisine, setSelectedCuisine] = useState<string>('All');
  const [openOnly, setOpenOnly] = useState(false);
  const [minRating4, setMinRating4] = useState(false);
  const [maxPriceBand, setMaxPriceBand] = useState<number>(4);
  const [sortBy, setSortBy] = useState<SortOption>('rating');

  const cuisines = useMemo(() => {
    const unique = [...new Set(restaurants.map((r) => r.cuisine).filter(Boolean))].sort();
    return ['All', ...unique];
  }, [restaurants]);

  const filteredAndSorted = useMemo(() => {
    const list = restaurants.filter((r) => {
      if (selectedCuisine !== 'All' && r.cuisine !== selectedCuisine) return false;
      if (openOnly && !r.is_open) return false;
      if (minRating4 && r.rating < 4.0) return false;
      if (r.price_band > maxPriceBand) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'eta') {
        return (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999) || b.rating - a.rating;
      }
      if (sortBy === 'price') {
        return a.price_band - b.price_band || b.rating - a.rating;
      }
      return b.rating - a.rating || (a.estimated_eta_minutes ?? 999) - (b.estimated_eta_minutes ?? 999);
    });
  }, [restaurants, selectedCuisine, openOnly, minRating4, maxPriceBand, sortBy]);

  const hasActiveFilter =
    selectedCuisine !== 'All' || openOnly || minRating4 || maxPriceBand < 4 || sortBy !== 'rating';

  const resetFilters = () => {
    setSelectedCuisine('All');
    setOpenOnly(false);
    setMinRating4(false);
    setMaxPriceBand(4);
    setSortBy('rating');
  };

  if (restaurants.length === 0) return null;

  const showControls = restaurants.length > 1 || cuisines.length > 2;

  return (
    <div className="w-full space-y-3 pt-1">
      {showControls && (
        <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF8F5] p-2.5 space-y-2.5">
          {/* Cuisine chips */}
          {cuisines.length > 2 && (
            <div
              className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
              role="group"
              aria-label="Filter restaurants by cuisine"
            >
              {cuisines.map((cuisine) => {
                const active = selectedCuisine === cuisine;
                return (
                  <button
                    key={cuisine}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedCuisine(cuisine)}
                    className={`min-h-[34px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 border transition-colors ${
                      active
                        ? 'bg-[#C2410C] text-white border-[#C2410C]'
                        : 'bg-white text-[#44403C] border-[#D6CFC4] hover:border-[#C2410C]/40 hover:bg-[#FFF7ED] hover:text-[#9A3412]'
                    }`}
                  >
                    {cuisine}
                  </button>
                );
              })}
            </div>
          )}

          {/* Filter toggles + sort */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={openOnly}
                onClick={() => setOpenOnly((v) => !v)}
                className={`min-h-[32px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                  openOnly
                    ? 'bg-[#FFF7ED] text-[#9A3412] border-[#C2410C]/40'
                    : 'bg-white text-[#57534E] border-[#E8E2D9] hover:border-[#D6CFC4]'
                }`}
              >
                Open now
              </button>
              <button
                type="button"
                aria-pressed={minRating4}
                onClick={() => setMinRating4((v) => !v)}
                className={`min-h-[32px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                  minRating4
                    ? 'bg-[#FFF7ED] text-[#9A3412] border-[#C2410C]/40'
                    : 'bg-white text-[#57534E] border-[#E8E2D9] hover:border-[#D6CFC4]'
                }`}
              >
                4.0+ rating
              </button>
              <select
                aria-label="Maximum price level"
                value={maxPriceBand}
                onChange={(e) => setMaxPriceBand(Number(e.target.value))}
                className="min-h-[32px] px-2 rounded-lg text-xs font-medium bg-white text-[#44403C] border border-[#E8E2D9] focus:outline-none focus:border-[#C2410C]"
              >
                <option value={4}>All prices</option>
                <option value={1}>₹ only</option>
                <option value={2}>Up to ₹₹</option>
                <option value={3}>Up to ₹₹₹</option>
              </select>
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <label className="inline-flex items-center gap-1.5 text-xs text-[#78716C]">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="sr-only">Sort restaurants</span>
                <select
                  aria-label="Sort restaurants"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  className="min-h-[32px] px-2 rounded-lg text-xs font-medium bg-white text-[#44403C] border border-[#E8E2D9] focus:outline-none focus:border-[#C2410C]"
                >
                  <option value="rating">Top rated</option>
                  <option value="eta">Fastest ETA</option>
                  <option value="price">Price: low to high</option>
                </select>
              </label>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="min-h-[32px] px-2 text-xs font-medium text-[#9A3412] hover:underline"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {filteredAndSorted.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#D6CFC4] bg-[#FAF8F5] px-4 py-5 text-center space-y-2">
          <p className="text-sm text-[#57534E]">No restaurants match these filters.</p>
          <button
            type="button"
            onClick={resetFilters}
            className="min-h-[36px] px-3 rounded-lg border border-[#D6CFC4] bg-white text-xs font-semibold text-[#1C1917] hover:bg-[#FFF7ED] hover:border-[#C2410C]/40 hover:text-[#9A3412]"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {filteredAndSorted.map((r) => (
            <RestaurantCard key={r.id} restaurant={r} onViewMenu={onViewMenu} />
          ))}
        </div>
      )}
    </div>
  );
}
