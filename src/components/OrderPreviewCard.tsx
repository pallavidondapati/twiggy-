import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { OrderPreviewView } from '../frontendTypes.ts';

interface OrderPreviewCardProps {
  preview: OrderPreviewView;
  busy: boolean;
  error: string | null;
  onConfirm: (confirmationId: string, secondApprovalTotal?: number) => void;
  onDismiss: () => void;
}

export function OrderPreviewCard({
  preview,
  busy,
  error,
  onConfirm,
  onDismiss,
}: OrderPreviewCardProps) {
  const [typedTotal, setTypedTotal] = useState('');
  const expiryTime = new Date(preview.expires_at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (preview.requires_second_approval) {
      const parsed = Number(typedTotal.trim());
      onConfirm(preview.confirmation_id, Number.isFinite(parsed) ? parsed : NaN);
    } else {
      onConfirm(preview.confirmation_id);
    }
  };

  return (
    <form
      onSubmit={handleConfirm}
      className="bg-white border border-[#C2410C]/40 rounded-2xl p-4 sm:p-5 shadow-sm space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-[#C2410C] shrink-0" />
          <div>
            <h3 className="text-sm font-semibold text-[#1C1917]">Order preview</h3>
            <p className="text-xs text-[#78716C] tabular-nums">
              {preview.restaurant.name} · ~{preview.delivery_eta_minutes} min ETA · Expires {expiryTime}
            </p>
          </div>
        </div>
        <span className="font-mono text-[11px] text-[#78716C] truncate max-w-[120px]">
          {preview.confirmation_id.slice(0, 12)}
        </span>
      </div>

      <ul className="divide-y divide-[#F0ECE6] border-t border-b border-[#E8E2D9]">
        {preview.items.map((item) => (
          <li key={item.dish_id} className="py-2.5 flex items-center justify-between text-sm">
            <span className="text-[#1C1917] pr-3">
              <span className="font-mono tabular-nums font-medium">{item.quantity}×</span> {item.name}
            </span>
            <span className="font-mono tabular-nums font-medium text-[#1C1917] shrink-0">
              ₹{item.line_total}
            </span>
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-[#44403C]">Exact total</span>
        <span className="text-lg font-bold font-mono tabular-nums text-[#1C1917]">
          ₹{preview.total_amount}
        </span>
      </div>

      {preview.requires_second_approval && (
        <div className="rounded-xl border border-[#FED7AA] bg-[#FFF7ED] p-3 space-y-2">
          <p className="text-xs font-medium text-[#9A3412]">
            Second approval required above ₹{preview.second_approval_threshold}. Type the exact total ({preview.total_amount}) to confirm:
          </p>
          <input
            type="number"
            required
            inputMode="numeric"
            value={typedTotal}
            onChange={(e) => setTypedTotal(e.target.value)}
            placeholder={String(preview.total_amount)}
            aria-label="Exact order total confirmation"
            className="w-full min-h-[44px] rounded-lg border border-[#FDBA74] bg-white px-3 text-sm font-mono tabular-nums text-[#1C1917] focus:outline-none focus:border-[#C2410C]"
          />
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <div className="flex flex-col sm:flex-row gap-2.5">
        <button
          type="submit"
          disabled={busy}
          className="flex-1 min-h-[48px] rounded-xl bg-[#C2410C] text-white text-sm font-semibold hover:bg-[#9A3412] active:scale-[0.99] transition disabled:opacity-60"
        >
          {busy ? 'Placing order...' : `Confirm order · ₹${preview.total_amount}`}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={busy}
          className="min-h-[48px] px-4 rounded-xl border border-[#D6CFC4] bg-white text-sm font-medium text-[#44403C] hover:bg-[#FAF8F5] disabled:opacity-60"
        >
          Keep editing
        </button>
      </div>
      <p className="text-xs text-[#78716C]">
        Waiting for your explicit confirmation. Reply &ldquo;yes&rdquo; in chat or tap Confirm.
      </p>
    </form>
  );
}
