import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { ApiError, fetchSupportedCities, updateProfile } from '../api.ts';
import {
  DIET_OPTIONS,
  KNOWN_ALLERGENS,
  type DietType,
  type PublicUser,
} from '../frontendTypes.ts';

interface ProfileViewProps {
  user: PublicUser;
  onUserUpdated: (user: PublicUser, cityChanged: boolean) => void;
}

export function ProfileView({ user, onUserUpdated }: ProfileViewProps) {
  const [supportedCities, setSupportedCities] = useState<string[]>([]);
  const [citiesLoading, setCitiesLoading] = useState(true);
  const [citiesError, setCitiesError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const [address, setAddress] = useState(user.address);
  const [city, setCity] = useState(user.city || '');
  const [diet, setDiet] = useState<DietType>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.budget === null ? '' : String(user.budget));
  const [saving, setSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadCities = useCallback(async () => {
    setCitiesLoading(true);
    setCitiesError(null);
    try {
      const res = await fetchSupportedCities();
      if (!mountedRef.current) return;
      if (!res || !Array.isArray(res.cities) || res.cities.length === 0) {
        setSupportedCities([]);
        setCitiesError('Could not load delivery cities. Please try again.');
        return;
      }
      setSupportedCities(res.cities);
    } catch (err) {
      if (!mountedRef.current) return;
      setSupportedCities([]);
      setCitiesError(
        err instanceof ApiError
          ? err.message
          : 'Could not load delivery cities. Please try again.',
      );
    } finally {
      if (mountedRef.current) {
        setCitiesLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadCities();
    return () => {
      mountedRef.current = false;
    };
  }, [loadCities]);

  const citiesLoaded = !citiesLoading && !citiesError && supportedCities.length > 0;

  const isSupportedCity = (value: string) => {
    const clean = value.trim().toLowerCase();
    return Boolean(clean) && supportedCities.some((c) => c.toLowerCase() === clean);
  };

  const citySelectValue = citiesLoaded && isSupportedCity(city)
    ? supportedCities.find((c) => c.toLowerCase() === city.trim().toLowerCase()) ?? ''
    : '';

  const cityEmpty = !city.trim();
  const cityUnsupported = citiesLoaded && !cityEmpty && !isSupportedCity(city);
  const willChangeCity =
    Boolean(user.city) &&
    isSupportedCity(city) &&
    user.city.trim().toLowerCase() !== city.trim().toLowerCase();

  const toggleAllergen = (name: string) => {
    setAllergens((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
    setSavedMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMessage(null);

    if (cityEmpty) {
      return;
    }
    if (!isSupportedCity(city)) {
      setError("We don't deliver there yet");
      return;
    }

    setSaving(true);
    try {
      const parsedBudget =
        budget.trim() === '' ? null : Math.max(0, Math.round(Number(budget)));
      const res = await updateProfile({
        address,
        city: citySelectValue,
        diet,
        allergens,
        budget: parsedBudget !== null && Number.isFinite(parsedBudget) ? parsedBudget : null,
      });
      setCity(res.user.city);
      onUserUpdated(res.user, res.city_changed);
      setSavedMessage(
        res.city_changed ? 'Saved. Cart and previous previews were cleared.' : 'Saved',
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not save profile changes.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto">
      <div className="bg-white border border-[#E8E2D9] rounded-2xl p-5 sm:p-7">
        <div className="mb-6">
          <h1 className="text-lg font-semibold text-[#1C1917]">Profile & Safety Preferences</h1>
          <p className="text-sm text-[#78716C] mt-1">
            {user.email ?? 'Account'} · Every dish check and Genie search uses these rules.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <div className="space-y-1.5">
            {citiesLoading && (
              <p className="text-xs text-[#78716C]" role="status">
                Loading cities...
              </p>
            )}
            {!citiesLoading && !citiesError && supportedCities.length > 0 && (
              <p className="text-xs text-[#57534E]">
                We deliver in: {supportedCities.join(', ')}
              </p>
            )}
            <label htmlFor="prof-city" className="block text-sm font-medium text-[#1C1917]">
              City <span className="text-[#C2410C]" aria-hidden="true">*</span>
            </label>
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                id="prof-city"
                required
                aria-required="true"
                disabled={citiesLoading || Boolean(citiesError) || supportedCities.length === 0}
                aria-invalid={citiesLoaded && (cityEmpty || cityUnsupported)}
                value={citySelectValue}
                onChange={(e) => {
                  setCity(e.target.value);
                  setSavedMessage(null);
                  setError(null);
                }}
                className="w-full sm:w-64 min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3 text-sm text-[#1C1917] focus:outline-none focus:border-[#C2410C] disabled:bg-[#FAF8F5] disabled:text-[#78716C]"
              >
                <option value="">
                  {citiesLoading
                    ? 'Loading cities...'
                    : citiesError
                      ? 'Cities unavailable'
                      : 'Select your city'}
                </option>
                {supportedCities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {citiesLoaded && cityEmpty && (
                <span role="alert" className="text-xs font-medium text-[#9A3412]">
                  Please select a city
                </span>
              )}
              {cityUnsupported && (
                <span role="alert" className="text-xs font-medium text-[#9A3412]">
                  We don&apos;t deliver there yet
                </span>
              )}
            </div>
            {citiesError && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 flex flex-wrap items-center justify-between gap-2"
              >
                <span>{citiesError}</span>
                <button
                  type="button"
                  onClick={loadCities}
                  className="min-h-[36px] px-3 rounded-lg bg-white border border-red-200 text-xs font-semibold text-red-800 inline-flex items-center gap-1.5 hover:bg-red-100/60 transition-colors shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Try again</span>
                </button>
              </div>
            )}
            {willChangeCity && (
              <p className="text-xs text-[#78716C] pt-0.5">
                Changing your city clears your cart and cancels any active order preview.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_200px] gap-4">
            <div>
              <label htmlFor="prof-address" className="block text-sm font-medium text-[#1C1917] mb-1.5">
                House, street and area
              </label>
              <input
                id="prof-address"
                type="text"
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setSavedMessage(null);
                }}
                placeholder="House/Flat, street, area"
                className="w-full min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3.5 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#C2410C]"
              />
            </div>

            <div>
              <label htmlFor="prof-budget" className="block text-sm font-medium text-[#1C1917] mb-1.5">
                Default budget (₹)
              </label>
              <input
                id="prof-budget"
                type="number"
                min={0}
                max={100000}
                value={budget}
                onChange={(e) => {
                  setBudget(e.target.value);
                  setSavedMessage(null);
                }}
                placeholder="No limit"
                className="w-full min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3.5 text-sm font-mono tabular-nums text-[#1C1917] focus:outline-none focus:border-[#C2410C]"
              />
            </div>
          </div>

          <div>
            <span className="block text-sm font-medium text-[#1C1917] mb-2">Diet</span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {DIET_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setDiet(opt.value);
                    setSavedMessage(null);
                  }}
                  className={`min-h-[44px] rounded-xl border px-3 text-sm font-medium transition-colors ${
                    diet === opt.value
                      ? 'border-[#C2410C] bg-[#FFF7ED] text-[#9A3412]'
                      : 'border-[#E8E2D9] bg-white text-[#44403C] hover:border-[#D6CFC4]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="block text-sm font-medium text-[#1C1917] mb-2">
              Allergens to strictly block
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {KNOWN_ALLERGENS.map((item) => (
                <label
                  key={item}
                  className={`min-h-[44px] flex items-center gap-2.5 rounded-xl border px-3 text-sm cursor-pointer transition-colors ${
                    allergens.includes(item)
                      ? 'border-[#C2410C]/40 bg-[#FFF7ED] text-[#9A3412] font-medium'
                      : 'border-[#E8E2D9] bg-white text-[#44403C] hover:bg-[#FAF8F5]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={allergens.includes(item)}
                    onChange={() => toggleAllergen(item)}
                    className="w-4 h-4 accent-[#C2410C] rounded"
                  />
                  <span>{item.replace('_', ' ')}</span>
                </label>
              ))}
            </div>
          </div>

          {error && (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saving || !citiesLoaded}
              className="min-h-[48px] px-6 rounded-xl bg-[#C2410C] text-white text-sm font-semibold hover:bg-[#9A3412] transition-colors disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save profile'}
            </button>
            {savedMessage && (
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#15803D]">
                <Check className="w-4 h-4" /> {savedMessage}
              </span>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
