import React, { useState } from 'react';
import { ChevronDown, ChevronRight, AlertCircle, CheckCircle2, Wrench } from 'lucide-react';
import type { ToolCallLogEntry } from '../frontendTypes.ts';

interface ToolCallRowProps {
  entry: ToolCallLogEntry;
}

function summarizeResult(entry: ToolCallLogEntry): string {
  if (entry.pending) return 'Running...';
  if (entry.is_error && entry.result && typeof entry.result === 'object') {
    const r = entry.result as { error?: string; message?: string };
    return r.error ?? 'Blocked';
  }
  if (!entry.result || typeof entry.result !== 'object') return 'Done';
  const r = entry.result as Record<string, unknown>;
  if (entry.name === 'search_restaurants' && typeof r.total === 'number') {
    return `${r.total} matches`;
  }
  if (entry.name === 'get_menu' && Array.isArray(r.dishes)) {
    return `${r.dishes.length} dishes`;
  }
  if ((entry.name === 'add_to_cart' || entry.name === 'view_cart') && typeof r.total_amount === 'number') {
    return `${r.item_count ?? 0} items · ₹${r.total_amount}`;
  }
  if (entry.name === 'preview_order' && typeof r.total_amount === 'number') {
    return `Preview ₹${r.total_amount}`;
  }
  if ((entry.name === 'place_order' || entry.name === 'track_order' || entry.name === 'cancel_order') && typeof r.status === 'string') {
    return r.status;
  }
  return 'Done';
}

export function ToolCallRow({ entry }: ToolCallRowProps) {
  const [open, setOpen] = useState(Boolean(entry.is_error));

  return (
    <div
      className={`rounded-xl border text-xs overflow-hidden ${
        entry.is_error
          ? 'border-red-200 bg-red-50/70'
          : 'border-[#E8E2D9] bg-[#FAF8F5]'
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full min-h-[40px] px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-black/[0.02] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {entry.pending ? (
            <Wrench className="w-3.5 h-3.5 text-[#78716C] shrink-0" />
          ) : entry.is_error ? (
            <AlertCircle className="w-3.5 h-3.5 text-red-700 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
          )}
          <span className="font-mono font-medium text-[#1C1917] truncate">{entry.name}</span>
          <span className={`truncate ${entry.is_error ? 'text-red-700 font-medium' : 'text-[#78716C]'}`}>
            · {summarizeResult(entry)}
          </span>
        </div>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-[#78716C] shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[#78716C] shrink-0" />
        )}
      </button>

      {open && (
        <div className="px-3 pb-3 pt-1 border-t border-[#E8E2D9]/70 space-y-2">
          <div>
            <p className="text-[11px] font-medium text-[#78716C] mb-1">Arguments</p>
            <pre className="font-mono text-[11px] text-[#44403C] bg-white border border-[#E8E2D9] rounded-lg p-2 overflow-x-auto max-h-40 whitespace-pre-wrap break-words">
              {JSON.stringify(entry.args ?? {}, null, 2)}
            </pre>
          </div>
          {entry.result !== undefined && (
            <div>
              <p className="text-[11px] font-medium text-[#78716C] mb-1">Result</p>
              <pre className="font-mono text-[11px] text-[#44403C] bg-white border border-[#E8E2D9] rounded-lg p-2 overflow-x-auto max-h-56 whitespace-pre-wrap break-words">
                {JSON.stringify(entry.result, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
