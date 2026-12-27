import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Utensils } from 'lucide-react';
import { ApiError, fetchSupportedCities, logIn, signUp } from '../api.ts';
import {
  DIET_OPTIONS,
  KNOWN_ALLERGENS,
  type DietType,
  type PublicUser,
} from '../frontendTypes.ts';

interface AuthViewProps {
  onAuthenticated: (user: PublicUser) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState<string>('');
  const [cityTouched, setCityTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [supportedCities, setSupportedCities] = useState<string[]>([]);
  const [citiesLoading, setCitiesLoading] = useState(true);
  const [citiesError, setCitiesError] = useState<string | null>(null);
  const [diet, setDiet] = useState<DietType>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState('500');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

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
  const trimmedCity = city.trim();
  const cityEmpty = !trimmedCity;
  const cityUnsupported =
    citiesLoaded && !cityEmpty && !supportedCities.some((c) => c.toLowerCase() === trimmedCity.toLowerCase());

  const toggleAllergen = (name: string) => {
    setAllergens((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitted(true);
    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (mode === 'login' && !password) {
      setError('Please enter your password.');
      return;
    }
    if (mode === 'signup') {
      if (citiesLoading) {
        setError('Loading cities... please wait a moment.');
        return;
      }
      if (citiesError || supportedCities.length === 0) {
        setError('Could not load delivery cities. Please tap Try again.');
        return;
      }
      if (cityEmpty) {
        setCityTouched(true);
        return;
      }
      const validCity = supportedCities.some(
        (c) => c.toLowerCase() === trimmedCity.toLowerCase(),
      );
      if (!validCity) {
        setError("We don't deliver there yet");
        return;
      }
    }
    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await logIn({ email, password });
        onAuthenticated(res.user);
      } else {
        const parsedBudget = budget.trim() === '' ? null : Math.max(0, Math.round(Number(budget)));
        const res = await signUp({
          email,
          password,
          address,
          city,
          diet,
          allergens,
          budget: parsedBudget !== null && Number.isFinite(parsedBudget) ? parsedBudget : 500,
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not complete the request. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF8F5] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-white border border-[#E8E2D9] rounded-2xl p-6 sm:p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-[#C2410C] text-white flex items-center justify-center shrink-0">
            <Utensils className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[#1C1917]">Twiggy Genie</h1>
            <p className="text-sm text-[#78716C]">Safety-checked ordering with live chat</p>
          </div>
        </div>

        <div className="grid grid-cols-2 border-b border-[#E8E2D9] mb-6">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
              setSubmitted(false);
            }}
            className={`min-h-[44px] text-sm font-medium transition-colors border-b-2 -mb-px ${
              mode === 'login'
                ? 'border-[#C2410C] text-[#1C1917]'
                : 'border-transparent text-[#78716C] hover:text-[#1C1917]'
            }`}
          >
            Log in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
              setSubmitted(false);
              if (supportedCities.length === 0 && !citiesLoading) {
                loadCities();
              }
            }}
            className={`min-h-[44px] text-sm font-medium transition-colors border-b-2 -mb-px ${
              mode === 'signup'
                ? 'border-[#C2410C] text-[#1C1917]'
                : 'border-transparent text-[#78716C] hover:text-[#1C1917]'
            }`}
          >
            Sign up
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="auth-email" className="block text-sm font-medium text-[#1C1917] mb-1.5">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3.5 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#C2410C] focus:ring-2 focus:ring-[#C2410C]/15"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="block text-sm font-medium text-[#1C1917] mb-1.5"
            >
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === 'signup' ? 8 : 1}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
              className="w-full min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3.5 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#C2410C] focus:ring-2 focus:ring-[#C2410C]/15"
            />
          </div>

          {mode === 'signup' && (
            <>
              <div className="pt-1 space-y-1.5">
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
                <label
                  htmlFor="signup-city"
                  className="block text-sm font-medium text-[#1C1917]"
                >
                  City <span className="text-[#C2410C]" aria-hidden="true">*</span>
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    id="signup-city"
                    required
                    aria-required="true"
                    disabled={citiesLoading || Boolean(citiesError) || supportedCities.length === 0}
                    aria-invalid={
                      citiesLoaded &&
                      ((cityEmpty && (cityTouched || submitted)) || cityUnsupported)
                    }
                    value={citiesLoaded ? city : ''}
                    onChange={(e) => {
                      setCity(e.target.value);
                      setCityTouched(true);
                      setError(null);
                    }}
                    onBlur={() => setCityTouched(true)}
                    className="w-full sm:w-52 min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3 text-sm text-[#1C1917] focus:outline-none focus:border-[#C2410C] disabled:bg-[#FAF8F5] disabled:text-[#78716C]"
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
                  {citiesLoaded && cityEmpty && (cityTouched || submitted) && (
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
              </div>

              <div>
                <label
                  htmlFor="signup-address"
                  className="block text-sm font-medium text-[#1C1917] mb-1.5"
                >
                  House, street and area
                </label>
                <input
                  id="signup-address"
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="House/Flat, street, area"
                  className="w-full min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3.5 text-sm text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#C2410C]"
                />
              </div>

              <div>
                <label
                  htmlFor="signup-budget"
                  className="block text-sm font-medium text-[#1C1917] mb-1.5"
                >
                  Default budget (₹)
                </label>
                <input
                  id="signup-budget"
                  type="number"
                  min={0}
                  max={100000}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-[#D6CFC4] bg-white px-3.5 text-sm font-mono tabular-nums text-[#1C1917] focus:outline-none focus:border-[#C2410C]"
                />
              </div>

              <div>
                <span className="block text-sm font-medium text-[#1C1917] mb-1.5">Diet</span>
                <div className="grid grid-cols-2 gap-2">
                  {DIET_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setDiet(opt.value)}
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
                <span className="block text-sm font-medium text-[#1C1917] mb-1.5">
                  Allergens to block
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {KNOWN_ALLERGENS.map((item) => (
                    <label
                      key={item}
                      className="min-h-[40px] flex items-center gap-2 rounded-lg px-2 text-sm text-[#44403C] cursor-pointer hover:bg-[#FAF8F5]"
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
            </>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[48px] rounded-xl bg-[#C2410C] text-white text-sm font-semibold hover:bg-[#9A3412] active:scale-[0.99] transition disabled:opacity-60"
          >
            {submitting
              ? mode === 'login'
                ? 'Logging in...'
                : 'Creating account...'
              : mode === 'login'
                ? 'Log in'
                : 'Create account'}
          </button>
        </form>

        <p className="mt-5 text-xs text-[#78716C] text-center">
          Passwords are hashed and you stay signed in with a secure, expiring HttpOnly cookie.
        </p>
      </div>
    </div>
  );
}
