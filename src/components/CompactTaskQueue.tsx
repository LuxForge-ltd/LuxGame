import { ArrowDown, ArrowUp, Clock, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  PixelIconKey,
  PixelIconMap,
  QueueCapacity,
  QueueHudLayout,
  TaskItem,
} from '../game/types';

export const DEFAULT_QUEUE_HUD_LAYOUT: QueueHudLayout = {
  anchor: 'left',
  align: 'center',
  scale: 1,
};

interface CompactTaskQueueProps {
  tasks: TaskItem[];
  queueCapacity: QueueCapacity;
  pixelIcons: PixelIconMap;
  layout?: QueueHudLayout;
  onAdjustDuration: (taskId: string, options: { deltaSeconds?: number }) => void;
  onReorder: (taskId: string, direction: 'up' | 'down') => void;
  onCancel: (taskId: string) => void;
}

export function formatCompactQueueDuration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function getActionIconKey(task: TaskItem): PixelIconKey {
  if (task.type === 'gather') {
    const res = task.targetResource ?? '';
    if (res === 'tree') return 'axe';
    if (res === 'rock') return 'pickaxe';
    if (res === 'berry_bush' || res === 'sun_crop') return 'basket';
    if (res === 'tall_grass') return 'scythe';
    return 'interact';
  }
  if (task.type === 'process') return 'workbench';
  if (task.type === 'construct' || task.type === 'place') return 'construct';
  return 'interact';
}

function getHudContainerStyle(layout: QueueHudLayout): React.CSSProperties {
  const scale = Math.max(0.75, Math.min(1.5, layout.scale || 1));
  const style: React.CSSProperties = {
    position: 'fixed',
    zIndex: 25,
  };

  if (layout.anchor === 'left' || layout.anchor === 'right') {
    if (layout.anchor === 'left') style.left = '8px';
    else style.right = '8px';

    if (layout.align === 'start') {
      style.top = '56px';
      style.transform = `scale(${scale})`;
      style.transformOrigin = `${layout.anchor} top`;
    } else if (layout.align === 'end') {
      style.bottom = '56px';
      style.transform = `scale(${scale})`;
      style.transformOrigin = `${layout.anchor} bottom`;
    } else {
      style.top = '50%';
      style.transform = `translateY(-50%) scale(${scale})`;
      style.transformOrigin = `${layout.anchor} center`;
    }
  } else {
    if (layout.anchor === 'top') style.top = '56px';
    else style.bottom = '56px';

    if (layout.align === 'start') {
      style.left = '8px';
      style.transform = `scale(${scale})`;
      style.transformOrigin = `left ${layout.anchor}`;
    } else if (layout.align === 'end') {
      style.right = '8px';
      style.transform = `scale(${scale})`;
      style.transformOrigin = `right ${layout.anchor}`;
    } else {
      style.left = '50%';
      style.transform = `translateX(-50%) scale(${scale})`;
      style.transformOrigin = `center ${layout.anchor}`;
    }
  }

  return style;
}

export function CompactTaskQueue({
  tasks,
  queueCapacity,
  pixelIcons,
  layout = DEFAULT_QUEUE_HUD_LAYOUT,
  onAdjustDuration,
  onReorder,
  onCancel,
}: CompactTaskQueueProps) {
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const [controlsPos, setControlsPos] = useState<{ left: number; top: number } | null>(null);
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);

  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const listRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>('mouse');

  const capFull = Math.max(0, Math.round(queueCapacity.remainingSeconds)) <= 0;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setInspectedTaskId(null);
    }, 140);
  }, [clearCloseTimer]);

  const updateControlsPosition = useCallback(() => {
    if (!inspectedTaskId) {
      setControlsPos(null);
      return;
    }
    const rowEl = rowRefs.current.get(inspectedTaskId);
    if (!rowEl) {
      setControlsPos(null);
      return;
    }
    const rect = rowEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const ctrlW = controlsRef.current?.offsetWidth ?? 164;
    const ctrlH = controlsRef.current?.offsetHeight ?? 24;

    const rawLeft = rect.right + 4;
    const left = Math.max(8, Math.min(vw - ctrlW - 8, rawLeft));
    const top = Math.max(8, Math.min(vh - ctrlH - 8, rect.top));
    setControlsPos({ left: Math.round(left), top: Math.round(top) });
  }, [inspectedTaskId]);

  // Clear inspected task if it leaves queue
  useEffect(() => {
    if (inspectedTaskId && !tasks.some((t) => t.id === inspectedTaskId)) {
      setInspectedTaskId(null);
    }
  }, [tasks, inspectedTaskId]);

  useLayoutEffect(() => {
    updateControlsPosition();
  }, [inspectedTaskId, tasks, updateControlsPosition]);

  // Dismiss touch-opened controls when tapping outside queue/controls
  useEffect(() => {
    if (!inspectedTaskId) return;
    const onDocPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (listRef.current?.contains(target) || controlsRef.current?.contains(target)) {
        return;
      }
      setInspectedTaskId(null);
    };
    window.addEventListener('pointerdown', onDocPointerDown);
    return () => window.removeEventListener('pointerdown', onDocPointerDown);
  }, [inspectedTaskId]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  if (tasks.length === 0) {
    return null;
  }

  const stopEvent = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const inspectedTask = inspectedTaskId
    ? tasks.find((t) => t.id === inspectedTaskId) ?? null
    : null;
  const inspectedIndex = inspectedTask ? tasks.findIndex((t) => t.id === inspectedTask.id) : -1;
  const pendingTasks = tasks.filter((t) => t.status === 'queued');
  const inspectedPendingIdx =
    inspectedTask && inspectedTask.status === 'queued'
      ? pendingTasks.findIndex((t) => t.id === inspectedTask.id)
      : -1;

  return (
    <>
      <div
        data-testid="compact-task-queue"
        style={getHudContainerStyle(layout)}
        onPointerDown={stopEvent}
        onPointerUp={stopEvent}
        onMouseDown={stopEvent}
        onTouchStart={stopEvent}
        onWheel={stopEvent}
        className="pointer-events-auto select-none"
      >
        <div
          ref={listRef}
          onScroll={updateControlsPosition}
          className="flex max-h-[calc(100dvh-132px)] flex-col gap-[3px] overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tasks.map((task, idx) => {
            const isActive =
              idx === 0 && (task.status === 'working' || task.status === 'travelling');
            const isPending = task.status === 'queued';
            const durationSec = isActive ? task.remainingDuration : task.duration;
            const iconKey = getActionIconKey(task);
            const iconUrl = pixelIcons[iconKey];
            const isInspected = inspectedTaskId === task.id;

            return (
              <div
                key={task.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(task.id, el);
                  else rowRefs.current.delete(task.id);
                }}
                data-testid="queue-entry"
                data-task-id={task.id}
                data-active={isActive ? 'true' : 'false'}
                draggable={isPending}
                onDragStart={(e) => {
                  if (!isPending) return;
                  setDraggedTaskId(task.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  if (isPending && draggedTaskId && draggedTaskId !== task.id) {
                    e.preventDefault();
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!isPending || !draggedTaskId || draggedTaskId === task.id) return;
                  const fromIdx = pendingTasks.findIndex((t) => t.id === draggedTaskId);
                  const toIdx = pendingTasks.findIndex((t) => t.id === task.id);
                  if (fromIdx !== -1 && toIdx !== -1) {
                    onReorder(draggedTaskId, toIdx < fromIdx ? 'up' : 'down');
                  }
                  setDraggedTaskId(null);
                }}
                onDragEnd={() => setDraggedTaskId(null)}
                onPointerDown={(e) => {
                  lastPointerTypeRef.current = e.pointerType || 'mouse';
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'touch') return;
                  clearCloseTimer();
                  setInspectedTaskId(task.id);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType === 'touch') return;
                  scheduleClose();
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  clearCloseTimer();
                  if (lastPointerTypeRef.current === 'touch') {
                    setInspectedTaskId((prev) => (prev === task.id ? null : task.id));
                  } else {
                    setInspectedTaskId(task.id);
                  }
                }}
                className={`flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[3px] border bg-[#161e20]/88 px-1.5 font-mono text-[11px] leading-none tabular-nums transition-colors ${
                  isActive
                    ? 'border-[#8ef5d4] text-[#8ef5d4]'
                    : isInspected
                    ? 'border-[#e5be69] text-[#f5f2e6]'
                    : 'border-[#52998a]/90 text-[#f5f2e6] hover:border-[#8ef5d4]/75'
                }`}
              >
                {iconUrl ? (
                  <img
                    src={iconUrl}
                    alt=""
                    aria-hidden="true"
                    className="h-[13px] w-[13px] shrink-0 [image-rendering:pixelated]"
                  />
                ) : (
                  <Clock className="h-3 w-3 shrink-0 text-[#e5be69]" />
                )}
                <span data-testid="queue-entry-duration" className="whitespace-nowrap">
                  {formatCompactQueueDuration(durationSec)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {inspectedTask && controlsPos && (
        <div
          ref={controlsRef}
          data-testid="queue-hover-controls"
          data-controls-for={inspectedTask.id}
          style={{ left: `${controlsPos.left}px`, top: `${controlsPos.top}px` }}
          onPointerDown={stopEvent}
          onPointerUp={stopEvent}
          onMouseDown={stopEvent}
          onTouchStart={stopEvent}
          onWheel={stopEvent}
          onPointerEnter={(e) => {
            if (e.pointerType !== 'touch') clearCloseTimer();
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'touch') scheduleClose();
          }}
          className="pointer-events-auto fixed z-30 flex h-[22px] items-center gap-1 rounded-[3px] border border-[#52998a]/90 bg-[#161e20]/95 px-1 font-mono text-[11px] leading-none text-[#f5f2e6] shadow-md select-none"
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onAdjustDuration(inspectedTask.id, { deltaSeconds: -10 });
            }}
            aria-label="Decrease remaining duration by 10 seconds"
            data-testid="queue-ctrl-minus10"
            className="flex h-[18px] items-center gap-0.5 rounded-[2px] px-1 tabular-nums text-[#dbe3df] hover:bg-white/15"
          >
            {pixelIcons.clock ? (
              <img
                src={pixelIcons.clock}
                alt=""
                aria-hidden="true"
                className="h-[9px] w-[9px] shrink-0 [image-rendering:pixelated]"
              />
            ) : (
              <Clock className="h-2.5 w-2.5 text-[#e5be69]" />
            )}
            <span>-10s</span>
          </button>

          <button
            type="button"
            disabled={capFull}
            onClick={(e) => {
              e.stopPropagation();
              onAdjustDuration(inspectedTask.id, { deltaSeconds: 10 });
            }}
            aria-label="Increase remaining duration by 10 seconds"
            data-testid="queue-ctrl-plus10"
            className="flex h-[18px] items-center gap-0.5 rounded-[2px] px-1 tabular-nums text-[#8ef5d4] hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {pixelIcons.clock ? (
              <img
                src={pixelIcons.clock}
                alt=""
                aria-hidden="true"
                className="h-[9px] w-[9px] shrink-0 [image-rendering:pixelated]"
              />
            ) : (
              <Clock className="h-2.5 w-2.5 text-[#e5be69]" />
            )}
            <span>+10s</span>
          </button>

          {inspectedIndex > 0 && pendingTasks.length > 1 && (
            <>
              <button
                type="button"
                disabled={inspectedPendingIdx <= 0}
                onClick={(e) => {
                  e.stopPropagation();
                  onReorder(inspectedTask.id, 'up');
                }}
                aria-label="Move instruction up"
                data-testid="queue-ctrl-up"
                className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] text-[#a3b5af] hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
              <button
                type="button"
                disabled={inspectedPendingIdx < 0 || inspectedPendingIdx >= pendingTasks.length - 1}
                onClick={(e) => {
                  e.stopPropagation();
                  onReorder(inspectedTask.id, 'down');
                }}
                aria-label="Move instruction down"
                data-testid="queue-ctrl-down"
                className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] text-[#a3b5af] hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
              >
                <ArrowDown className="h-3 w-3" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onCancel(inspectedTask.id);
            }}
            aria-label="Cancel instruction"
            data-testid="queue-ctrl-cancel"
            className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] text-[#f28482] hover:bg-white/15"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </>
  );
}
