import {
  Axe,
  Cherry,
  Clock,
  Cog,
  Hammer,
  History,
  Move,
  Pickaxe,
  Scissors,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { ActivityHistoryEntry, HistoryIconKind } from '../game/types';
import { formatDurationReadable } from './ActionMenu';

interface TaskQueueBarProps {
  history: ActivityHistoryEntry[];
  onClearHistory: () => void;
}

function HistoryActionIcon({ kind }: { kind: HistoryIconKind }) {
  switch (kind) {
    case 'axe':
      return <Axe className="h-3.5 w-3.5 text-[#e5be69]" />;
    case 'pickaxe':
      return <Pickaxe className="h-3.5 w-3.5 text-[#e5be69]" />;
    case 'basket':
      return <Cherry className="h-3.5 w-3.5 text-[#e5be69]" />;
    case 'scythe':
      return <Scissors className="h-3.5 w-3.5 text-[#e5be69]" />;
    case 'workbench':
      return <Cog className="h-3.5 w-3.5 text-[#8ef5d4]" />;
    case 'construct':
      return <Hammer className="h-3.5 w-3.5 text-[#8ef5d4]" />;
    case 'interact':
    default:
      return <Move className="h-3.5 w-3.5 text-[#8ef5d4]" />;
  }
}

function formatCompletionTimestamp(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function TaskQueueBar({ history, onClearHistory }: TaskQueueBarProps) {
  const [expanded, setExpanded] = useState(false);

  const stopEvent = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-20 flex flex-col items-center px-3">
      {expanded && (
        <div
          data-testid="activity-history-panel"
          onPointerDown={stopEvent}
          onPointerUp={stopEvent}
          onMouseDown={stopEvent}
          onTouchStart={stopEvent}
          onWheel={stopEvent}
          className="pointer-events-auto mb-2 w-full max-w-md rounded-2xl border border-[#52998a]/40 bg-[#1a2224]/95 p-3 text-[#f5f2e6] shadow-xl backdrop-blur-md"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-['Outfit'] text-xs font-semibold text-[#e5be69]">
              <History className="h-3.5 w-3.5 shrink-0" />
              <span className="tabular-nums">History ({history.length})</span>
            </div>

            <div className="flex items-center gap-1.5">
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium whitespace-nowrap text-[#f28482] hover:bg-white/10"
                >
                  Clear history
                </button>
              )}
              <button
                type="button"
                onClick={() => setExpanded(false)}
                aria-label="Close history"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#a3b5af] hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {history.length === 0 ? (
            <div className="rounded-xl bg-white/5 px-3 py-3 text-center text-xs text-[#a3b5af]">
              No recorded activity yet. Completed resource gathering, crafting, and building tasks appear here.
            </div>
          ) : (
            <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
              {history.map((entry) => (
                <div
                  key={entry.id}
                  data-testid="history-entry"
                  className="flex items-start gap-2.5 rounded-xl bg-white/8 px-2.5 py-2 text-xs"
                >
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/25">
                    <HistoryActionIcon kind={entry.iconKind} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-1.5 text-[#f5f2e6]">
                      <span className="font-medium">{entry.summary}</span>
                      {entry.status === 'cancelled' && (
                        <span
                          data-testid="history-cancelled-indicator"
                          className="text-[11px] font-medium text-[#f28482]/85"
                        >
                          Cancelled
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] tabular-nums text-[#a3b5af]">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3 text-[#e5be69]" />
                        <span>{formatDurationReadable(entry.workingDurationSeconds)}</span>
                      </span>
                      <span>·</span>
                      <span>{formatCompletionTimestamp(entry.completedAt)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Compact History toggle */}
      <div
        onPointerDown={stopEvent}
        onPointerUp={stopEvent}
        onMouseDown={stopEvent}
        onTouchStart={stopEvent}
        onWheel={stopEvent}
        className="pointer-events-auto"
      >
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className={`flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium whitespace-nowrap shadow-lg backdrop-blur-md transition-colors ${
            expanded
              ? 'border-[#e5be69]/60 bg-[#2c433e]/95 text-[#e5be69]'
              : history.length > 0
              ? 'border-[#52998a]/45 bg-[#1a2224]/90 text-[#f5f2e6] hover:bg-[#243033]'
              : 'border-[#52998a]/35 bg-[#1a2224]/90 text-[#a3b5af] hover:bg-[#243033] hover:text-[#f5f2e6]'
          }`}
        >
          <History className="h-3.5 w-3.5 text-[#e5be69]" />
          <span className="tabular-nums">History ({history.length})</span>
        </button>
      </div>
    </div>
  );
}
