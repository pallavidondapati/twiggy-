import React from 'react';

interface CuisineIllustrationProps {
  cuisine: string;
  className?: string;
}

/**
 * Lightweight local vector illustrations — one per dataset cuisine plus a generic fallback.
 * Zero hotlinked or external images.
 */
export function CuisineIllustration({ cuisine, className = 'w-full h-24' }: CuisineIllustrationProps) {
  const key = cuisine.trim().toLowerCase();

  if (key === 'south indian') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="South Indian cuisine">
        <rect width="240" height="120" fill="#FEF3C7" />
        <ellipse cx="120" cy="86" rx="76" ry="20" fill="#15803D" opacity="0.2" />
        <path d="M48 80 Q120 100 192 80 L184 62 Q120 76 56 62 Z" fill="#166534" />
        <path d="M62 66 L176 46 Q186 58 176 70 L66 78 Q54 74 62 66 Z" fill="#D97706" />
        <path d="M62 66 Q68 58 78 64 Q80 74 66 78 Z" fill="#92400E" />
        <circle cx="88" cy="36" r="14" fill="#FFFFFF" stroke="#E7E5E4" strokeWidth="2" />
        <circle cx="88" cy="36" r="10" fill="#FDE68A" />
        <circle cx="124" cy="32" r="14" fill="#FFFFFF" stroke="#E7E5E4" strokeWidth="2" />
        <circle cx="124" cy="32" r="10" fill="#C2410C" opacity="0.85" />
        <circle cx="160" cy="36" r="12" fill="#FFFFFF" stroke="#E7E5E4" strokeWidth="2" />
        <circle cx="160" cy="36" r="8" fill="#65A30D" />
      </svg>
    );
  }

  if (key === 'north indian') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="North Indian cuisine">
        <rect width="240" height="120" fill="#FFEDD5" />
        <ellipse cx="106" cy="90" rx="54" ry="12" fill="#9A3412" opacity="0.16" />
        <path d="M62 56 H150 L144 82 Q106 96 68 82 Z" fill="#B45309" />
        <ellipse cx="106" cy="56" rx="44" ry="11" fill="#7C2D12" />
        <ellipse cx="106" cy="56" rx="38" ry="8" fill="#EA580C" />
        <circle cx="94" cy="55" r="4" fill="#FEF3C7" />
        <circle cx="114" cy="57" r="3.5" fill="#FEF3C7" />
        <path d="M98 40 Q94 31 100 24" stroke="#9A3412" strokeWidth="2.5" fill="none" strokeLinecap="round" opacity="0.45" />
        <path d="M114 40 Q110 30 116 22" stroke="#9A3412" strokeWidth="2.5" fill="none" strokeLinecap="round" opacity="0.45" />
        <path d="M156 80 Q176 34 196 74 Q182 90 156 80 Z" fill="#FDE68A" stroke="#D97706" strokeWidth="2" />
        <circle cx="174" cy="64" r="2.2" fill="#92400E" />
        <circle cx="182" cy="72" r="2" fill="#92400E" />
        <circle cx="168" cy="72" r="1.8" fill="#92400E" />
      </svg>
    );
  }

  if (key === 'biryani') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Biryani cuisine">
        <rect width="240" height="120" fill="#FEF3C7" />
        <ellipse cx="120" cy="96" rx="52" ry="10" fill="#78350F" opacity="0.18" />
        <path d="M74 62 Q68 90 120 94 Q172 90 166 62 Z" fill="#92400E" />
        <path d="M74 62 Q120 50 166 62 Q120 74 74 62 Z" fill="#B45309" />
        <path d="M84 58 Q106 38 120 42 Q140 38 156 58 Q120 68 84 58 Z" fill="#FBBF24" />
        <path d="M98 52 Q112 46 124 54" stroke="#D97706" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        <path d="M126 50 Q138 45 146 53" stroke="#FFFFFF" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        <circle cx="116" cy="48" r="2.5" fill="#15803D" />
        <circle cx="132" cy="54" r="2" fill="#15803D" />
        <path d="M104 34 Q100 24 106 16" stroke="#92400E" strokeWidth="2.2" fill="none" strokeLinecap="round" opacity="0.45" />
        <path d="M122 30 Q118 20 124 12" stroke="#92400E" strokeWidth="2.2" fill="none" strokeLinecap="round" opacity="0.45" />
        <path d="M138 34 Q134 24 140 16" stroke="#92400E" strokeWidth="2.2" fill="none" strokeLinecap="round" opacity="0.45" />
      </svg>
    );
  }

  if (key === 'chinese') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Chinese cuisine">
        <rect width="240" height="120" fill="#FEE2E2" />
        <ellipse cx="112" cy="94" rx="44" ry="8" fill="#7F1D1D" opacity="0.16" />
        <path d="M62 56 H162 C160 86 140 94 112 94 C84 94 64 86 62 56 Z" fill="#B91C1C" />
        <ellipse cx="112" cy="56" rx="50" ry="11" fill="#FEF3C7" stroke="#991B1B" strokeWidth="2.5" />
        <path d="M78 55 Q92 44 106 55 Q120 44 134 55 Q142 50 148 55" stroke="#D97706" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M84 58 Q100 48 118 58 Q130 50 142 58" stroke="#F59E0B" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        <circle cx="96" cy="52" r="3" fill="#15803D" />
        <circle cx="128" cy="52" r="3" fill="#15803D" />
        <line x1="128" y1="52" x2="188" y2="20" stroke="#78350F" strokeWidth="4" strokeLinecap="round" />
        <line x1="138" y1="56" x2="196" y2="30" stroke="#92400E" strokeWidth="3.5" strokeLinecap="round" />
      </svg>
    );
  }

  if (key === 'street food') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Street Food cuisine">
        <rect width="240" height="120" fill="#FEF9C3" />
        <ellipse cx="120" cy="84" rx="72" ry="16" fill="#CA8A04" opacity="0.2" />
        <ellipse cx="120" cy="78" rx="68" ry="14" fill="#FFFFFF" stroke="#E5E7EB" strokeWidth="2" />
        <circle cx="92" cy="66" r="16" fill="#D97706" />
        <circle cx="92" cy="61" r="10" fill="#FEF3C7" />
        <circle cx="92" cy="59" r="3" fill="#15803D" />
        <circle cx="120" cy="56" r="18" fill="#F59E0B" />
        <circle cx="120" cy="50" r="11" fill="#FEF3C7" />
        <circle cx="117" cy="49" r="2.8" fill="#B91C1C" />
        <circle cx="125" cy="52" r="2.5" fill="#15803D" />
        <circle cx="148" cy="66" r="16" fill="#D97706" />
        <circle cx="148" cy="61" r="10" fill="#FEF3C7" />
        <circle cx="148" cy="59" r="3" fill="#B91C1C" />
      </svg>
    );
  }

  if (key === 'healthy') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Healthy cuisine">
        <rect width="240" height="120" fill="#DCFCE7" />
        <ellipse cx="120" cy="92" rx="48" ry="9" fill="#14532D" opacity="0.16" />
        <path d="M66 56 H174 C170 86 148 92 120 92 C92 92 70 86 66 56 Z" fill="#FFFFFF" stroke="#86EFAC" strokeWidth="2" />
        <circle cx="96" cy="48" r="14" fill="#15803D" />
        <circle cx="120" cy="44" r="16" fill="#22C55E" />
        <circle cx="144" cy="48" r="14" fill="#65A30D" />
        <ellipse cx="120" cy="52" rx="18" ry="9" fill="#84CC16" />
        <ellipse cx="120" cy="52" rx="11" ry="5" fill="#FEF08A" />
        <circle cx="94" cy="50" r="4" fill="#EF4444" />
        <circle cx="148" cy="52" r="4" fill="#F97316" />
      </svg>
    );
  }

  if (key === 'desserts') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Desserts cuisine">
        <rect width="240" height="120" fill="#FCE7F3" />
        <ellipse cx="120" cy="92" rx="56" ry="10" fill="#9D174D" opacity="0.14" />
        <ellipse cx="120" cy="86" rx="52" ry="10" fill="#FFFFFF" stroke="#FBCFE8" strokeWidth="2" />
        <path d="M84 82 L84 54 L156 54 L156 82 Z" fill="#FDE68A" />
        <rect x="84" y="64" width="72" height="7" fill="#92400E" />
        <path d="M80 54 Q96 64 112 54 Q128 64 144 54 Q152 60 160 54 L156 44 H84 Z" fill="#FFFFFF" />
        <circle cx="120" cy="36" r="10" fill="#BE123C" />
        <path d="M120 26 Q128 18 134 22" stroke="#15803D" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      </svg>
    );
  }

  if (key === 'seafood') {
    return (
      <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Seafood cuisine">
        <rect width="240" height="120" fill="#E0F2FE" />
        <ellipse cx="120" cy="86" rx="68" ry="14" fill="#0369A1" opacity="0.16" />
        <ellipse cx="120" cy="78" rx="64" ry="14" fill="#FFFFFF" stroke="#BAE6FD" strokeWidth="2" />
        <path d="M74 62 Q108 34 152 56 Q162 46 172 48 Q166 62 172 74 Q162 76 152 66 Q108 88 74 62 Z" fill="#EA580C" />
        <circle cx="90" cy="59" r="3" fill="#FFFFFF" />
        <path d="M112 54 Q118 62 112 70" stroke="#9A3412" strokeWidth="2" fill="none" strokeLinecap="round" />
        <path d="M126 52 Q132 62 126 70" stroke="#9A3412" strokeWidth="2" fill="none" strokeLinecap="round" />
        <path d="M140 54 Q146 61 140 68" stroke="#9A3412" strokeWidth="2" fill="none" strokeLinecap="round" />
        <circle cx="80" cy="40" r="8" fill="#84CC16" />
        <circle cx="80" cy="40" r="5.5" fill="#FEF08A" />
      </svg>
    );
  }

  // Fallback illustration for any unknown cuisine
  return (
    <svg viewBox="0 0 240 120" className={className} role="img" aria-label="Restaurant cuisine">
      <rect width="240" height="120" fill="#F5F0E8" />
      <ellipse cx="120" cy="90" rx="58" ry="10" fill="#57534E" opacity="0.14" />
      <rect x="64" y="78" width="112" height="8" rx="4" fill="#D6CFC4" />
      <path d="M72 78 A48 44 0 0 1 168 78 Z" fill="#A8A29E" />
      <circle cx="120" cy="30" r="6" fill="#C2410C" />
      <path d="M84 68 A38 34 0 0 1 114 42" stroke="#FFFFFF" strokeWidth="3" fill="none" strokeLinecap="round" opacity="0.55" />
    </svg>
  );
}
