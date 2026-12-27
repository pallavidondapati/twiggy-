import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { OrderStatus, OrderView } from '../frontendTypes.ts';

const STATUS_STEPS: ReadonlyArray<{ key: Exclude<OrderStatus, 'CANCELLED'>; label: string }> = [
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
];

interface OrderTrackerCardProps {
  order: OrderView;
  busy: boolean;
  onAdvance: (orderId: string) => void;
  onCancel: (orderId: string) => void;
  onRefresh: (orderId: string) => void;
}

export function OrderTrackerCard({
  order,
  busy,
  onAdvance,
  onCancel,
  onRefresh,
}: OrderTrackerCardProps) {
  const isCancelled = order.status === 'CANCELLED';
  const isDelivered = order.status === 'DELIVERED';
  const currentIndex = isCancelled
    ? -1
    : STATUS_STEPS.findIndex((s) => s.key === order.status);

  return (
    <div className="bg-white border border-[#E8E2D9] rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#1C1917] truncate">
            {order.restaurant_name}
          </p>
          <p className="text-xs text-[#78716C] mt-0.5 tabular-nums">
            <span className="font-mono">{order.id.slice(0, 14)}</span> · ₹{order.total_amount} · ~{order.delivery_eta_minutes} min
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRefresh(order.id)}
          disabled={busy}
          aria-label="Refresh order status"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-[#E8E2D9] text-[#44403C] hover:bg-[#FAF8F5] disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isCancelled ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
          Order cancelled
        </div>
      ) : (
        <ol className="grid grid-cols-5 gap-1.5" aria-label="Order progress">
          {STATUS_STEPS.map((step, idx) => {
            const reached = idx <= currentIndex;
            const active = idx === currentIndex;
            return (
              <li key={step.key} className="space-y-1.5">
                <div
                  className={`h-1.5 rounded-full transition-colors ${
                    reached
                      ? isDelivered
                        ? 'bg-[#15803D]'
                        : 'bg-[#C2410C]'
                      : 'bg-[#E8E2D9]'
                  }`}
                />
                <p
                  className={`text-[11px] leading-tight ${
                    active
                      ? 'font-semibold text-[#1C1917]'
                      : reached
                        ? 'font-medium text-[#44403C]'
                        : 'text-[#A8A29E]'
                  }`}
                >
                  {step.label}
                </p>
              </li>
            );
          })}
        </ol>
      )}

      <div className="text-xs text-[#44403C] space-y-1 border-t border-[#F0ECE6] pt-3">
        {order.items.map((item) => (
          <div key={item.dish_id} className="flex items-center justify-between gap-2">
            <span className="truncate">
              <span className="font-mono tabular-nums">{item.quantity}×</span> {item.name}
            </span>
            <span className="font-mono tabular-nums text-[#78716C] shrink-0">₹{item.line_total}</span>
          </div>
        ))}
      </div>

      {!isCancelled && !isDelivered && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => onAdvance(order.id)}
            className="min-h-[44px] px-4 rounded-xl bg-[#1C1917] text-white text-sm font-medium hover:bg-[#44403C] transition-colors disabled:opacity-50"
          >
            Advance status
          </button>
          <button
            type="button"
            disabled={busy || !order.cancellable}
            onClick={() => onCancel(order.id)}
            className="min-h-[44px] px-4 rounded-xl border border-[#D6CFC4] bg-white text-sm font-medium text-[#44403C] hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition-colors disabled:opacity-45 disabled:hover:bg-white disabled:hover:text-[#44403C] disabled:hover:border-[#D6CFC4]"
          >
            Cancel order
          </button>
          {!order.cancellable && (
            <span className="text-xs text-[#78716C]">
              Cancellation closes at PREPARING.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
