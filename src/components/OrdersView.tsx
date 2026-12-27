import React from 'react';
import { OrderTrackerCard } from './OrderTrackerCard.tsx';
import type { OrderView } from '../frontendTypes.ts';

interface OrdersViewProps {
  orders: OrderView[];
  busyOrderId: string | null;
  onAdvance: (orderId: string) => void;
  onCancel: (orderId: string) => void;
  onRefresh: (orderId: string) => void;
  onGoToChat: () => void;
}

export function OrdersView({
  orders,
  busyOrderId,
  onAdvance,
  onCancel,
  onRefresh,
  onGoToChat,
}: OrdersViewProps) {
  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-[#1C1917]">Your Orders</h1>
          <p className="text-sm text-[#78716C] tabular-nums">
            {orders.length} {orders.length === 1 ? 'order' : 'orders'}
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToChat}
          className="min-h-[44px] px-4 rounded-xl border border-[#D6CFC4] bg-white text-sm font-medium text-[#1C1917] hover:bg-[#FAF8F5]"
        >
          Back to chat
        </button>
      </div>

      {orders.length === 0 ? (
        <div className="bg-white border border-[#E8E2D9] rounded-2xl p-10 text-center">
          <p className="text-sm font-medium text-[#44403C]">No orders yet</p>
          <p className="text-xs text-[#78716C] mt-1">
            Order through Genie chat and track every step here.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => (
            <OrderTrackerCard
              key={order.id}
              order={order}
              busy={busyOrderId === order.id}
              onAdvance={onAdvance}
              onCancel={onCancel}
              onRefresh={onRefresh}
            />
          ))}
        </div>
      )}
    </div>
  );
}
