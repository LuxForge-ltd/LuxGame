import {
  ArrowUpRight,
  Axe,
  Cherry,
  Clock,
  Cog,
  Crosshair,
  CupSoda,
  Eye,
  Footprints,
  Hammer,
  Heart,
  Move,
  Pickaxe,
  Radio,
  RotateCcw,
  Scissors,
  Sprout,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { GhostPlacementSpec } from '../game/scenes/MeadowScene';
import type {
  EntitySnapshot,
  QueueCapacity,
  SelectionContext,
  TaskItem,
  TaskType,
  WorldCatalog,
  WorldObjectData,
} from '../game/types';

interface ActionMenuProps {
  selection: SelectionContext;
  catalog: WorldCatalog;
  materials: Record<string, number>;
  chunkSize: number;
  tasks: TaskItem[];
  queueCapacity: QueueCapacity;
  onEnqueueTask: (taskType: TaskType, tx: number, ty: number, payload?: Record<string, unknown>) => void;
  onAdjustDuration: (taskId: string, options: { deltaSeconds?: number; setRemainingSeconds?: number }) => void;
  onManualMove: (tx: number, ty: number) => void;
  onStartRelocate: (obj: WorldObjectData) => void;
  onStartBuildPlacement: (spec: GhostPlacementSpec) => void;
  onPreviewGhost: (spec: GhostPlacementSpec | null, tile?: { tx: number; ty: number }) => void;
  onCallAnimal: (animal: EntitySnapshot) => void;
  onInteractAnimal: (animal: EntitySnapshot, tx: number, ty: number) => void;
  onClose: () => void;
}

type SubView = 'root' | 'build' | 'plant' | 'process' | 'place' | 'inspect';

const MATERIAL_LABELS: Record<string, string> = {
  logs: 'Logs',
  stone: 'Stone',
  berries: 'Berries',
  fibers: 'Fibers',
  planks: 'Planks',
  cut_stone: 'Cut Stone',
  berry_press: 'Berry Jam',
};

const MATERIAL_SINGULAR: Record<string, string> = {
  logs: 'log',
  stone: 'stone',
  berries: 'berry',
  fibers: 'fiber',
};

const GROUND_LABELS: Record<string, string> = {
  grass: 'Meadow Grass',
  flower_grass: 'Clover Grass',
  tall_grass: 'Tall Grass',
  path: 'Dirt Path',
  water: 'Pond Water',
  mud: 'Soft Mud',
  sand: 'Warm Sand',
};

const LAYER_LABELS: Record<string, string> = {
  biome: 'Biome',
  ground: 'Ground',
  farm_flowers: 'Farm & Flowers',
  manufactured: 'Manufactured',
  edge: 'Tile Edge',
  item_host: 'Item Host',
  item_actual: 'Hosted Item',
};

const ANIMAL_DESCRIPTIONS: Record<string, string> = {
  maine_coon: 'A fluffy Maine Coon cat keeping quiet company around the clearing and workbench.',
  rabbit: 'A curious meadow rabbit foraging softly among clover patches and berry bushes.',
  bear: 'A gentle woodland bear roaming calmly along the pond and southern trees.',
};

const MAX_INSTRUCTION_SEC = 86400;

function hasMaterials(materials: Record<string, number>, cost: Record<string, number>): boolean {
  return Object.entries(cost).every(([k, v]) => (materials[k] ?? 0) >= v);
}

function formatCost(cost: Record<string, number>): string {
  const entries = Object.entries(cost);
  if (entries.length === 0) return 'Free';
  return entries.map(([k, v]) => `${v} ${MATERIAL_LABELS[k] ?? k}`).join(' · ');
}

export function formatDurationReadable(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  if (s === 0) return '0s';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const remS = s % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (remS > 0 || parts.length === 0) parts.push(`${remS}s`);
  return parts.join(' ');
}

export function ActionMenu({
  selection,
  catalog,
  materials,
  chunkSize,
  tasks,
  queueCapacity,
  onEnqueueTask,
  onAdjustDuration,
  onManualMove,
  onStartRelocate,
  onStartBuildPlacement,
  onPreviewGhost,
  onCallAnimal,
  onInteractAnimal,
  onClose,
}: ActionMenuProps) {
  const [subView, setSubView] = useState<SubView>('root');
  const [edgeSide, setEdgeSide] = useState<'n' | 'e' | 's' | 'w'>('s');
  const [durationSec, setDurationSec] = useState<number>(0);
  const [capNotice, setCapNotice] = useState<string | null>(null);

  const animal = selection.animal ?? null;
  const topObj = animal ? null : selection.topObject;
  const isWater = selection.ground === 'water';
  const hasBridge = selection.objects.some((o) => o.kind === 'wood_bridge');
  const hostObj = selection.objects.find((o) => o.layer === 'item_host');
  const harvestKind = animal ? null : selection.harvestableKind ?? null;
  const hasActiveOrQueued = tasks.length > 0;

  const matchingGatherTasks = useMemo(() => {
    if (!harvestKind) return [];
    return tasks.filter(
      (t) =>
        t.type === 'gather' &&
        (topObj ? t.objectId === topObj.id : t.tx === selection.tx && t.ty === selection.ty)
    );
  }, [tasks, harvestKind, topObj, selection.tx, selection.ty]);

  const harvestRate = harvestKind ? catalog.harvestRates?.[harvestKind] : undefined;
  const harvestRateText = harvestRate
    ? `1 ${MATERIAL_SINGULAR[harvestRate.material] ?? harvestRate.material} / ${harvestRate.interval}s`
    : null;

  const remainingCap = Math.max(0, Math.floor(queueCapacity.remainingSeconds));
  const maxAssignable = Math.min(MAX_INSTRUCTION_SEC, remainingCap);

  const adjustDraftDuration = (delta: number) => {
    setCapNotice(null);
    setDurationSec((prev) => {
      const nextRaw = prev + delta;
      if (nextRaw <= 0) return 0;
      if (nextRaw > maxAssignable) {
        setCapNotice(
          maxAssignable === 0
            ? '24h queue capacity is full'
            : `Capped at ${formatDurationReadable(maxAssignable)} remaining capacity`
        );
        return maxAssignable;
      }
      return nextRaw;
    });
  };

  const cx = Math.floor(selection.tx / chunkSize);
  const cy = Math.floor(selection.ty / chunkSize);

  const title = animal
    ? animal.name
    : topObj
    ? topObj.label
    : GROUND_LABELS[selection.ground] ?? 'Meadow';
  const subtitle = animal
    ? `Wildlife · (${selection.tx}, ${selection.ty})`
    : topObj
    ? `${LAYER_LABELS[topObj.layer] ?? topObj.layer} · (${selection.tx}, ${selection.ty})`
    : `Ground · (${selection.tx}, ${selection.ty})`;

  const enqueueAndClose = (taskType: TaskType, payload?: Record<string, unknown>) => {
    onPreviewGhost(null);
    onEnqueueTask(taskType, selection.tx, selection.ty, payload);
    onClose();
  };

  // Keep menu well inside viewport on both mobile and desktop
  const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
  const isCompactMobile = vw < 640;

  const menuStyle: React.CSSProperties | undefined = isCompactMobile
    ? undefined
    : {
        left: Math.max(12, Math.min(vw - 296, selection.screenX + 12)),
        top: Math.max(52, Math.min(vh - 380, selection.screenY - 24)),
      };

  const buildOptions = catalog.build.filter((item) => {
    if (isWater && !hasBridge) return item.kind === 'wood_bridge';
    return item.kind !== 'wood_bridge';
  });

  const stopEvent = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const renderHarvestIcon = () => {
    if (harvestKind === 'tree') return <Axe className="h-4 w-4 shrink-0 text-[#e5be69]" />;
    if (harvestKind === 'rock') return <Pickaxe className="h-4 w-4 shrink-0 text-[#e5be69]" />;
    if (harvestKind === 'tall_grass') return <Scissors className="h-4 w-4 shrink-0 text-[#8ad662]" />;
    return <Cherry className="h-4 w-4 shrink-0 text-[#f28482]" />;
  };

  return (
    <div
      data-action-menu="true"
      style={menuStyle}
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onMouseDown={stopEvent}
      onTouchStart={stopEvent}
      onWheel={stopEvent}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className={
        isCompactMobile
          ? 'fixed inset-x-3 bottom-20 z-30 mx-auto max-w-sm rounded-2xl border border-[#52998a]/40 bg-[#1a2224]/96 p-3 text-[#f5f2e6] shadow-xl backdrop-blur-md'
          : 'fixed z-30 w-72 rounded-2xl border border-[#52998a]/40 bg-[#1a2224]/96 p-3 text-[#f5f2e6] shadow-xl backdrop-blur-md'
      }
      role="dialog"
      aria-label={`${title} actions`}
    >
      {/* Header */}
      <div className="mb-2.5 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-['Outfit'] text-sm font-semibold text-[#f5f2e6]">{title}</h2>
          <p className="truncate text-xs text-[#a3b5af]">
            {harvestRateText ? `${harvestRateText} · (${selection.tx}, ${selection.ty})` : subtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onPreviewGhost(null);
            onClose();
          }}
          aria-label="Close menu"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#a3b5af] hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {subView === 'root' && harvestKind && (
        <div className="space-y-2.5">
          {/* Selected duration header & controls */}
          <div className="rounded-xl border border-[#52998a]/35 bg-black/25 p-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs text-[#a3b5af]">
                {renderHarvestIcon()}
                <span>Harvest duration</span>
              </div>
              <div className="flex items-center gap-1.5 font-semibold tabular-nums text-sm text-[#ffe58f]">
                <Clock className="h-3.5 w-3.5 text-[#e5be69]" />
                <span data-testid="harvest-duration-display">{formatDurationReadable(durationSec)}</span>
              </div>
            </div>

            {/* +10s, +1m, +10m, +1h buttons */}
            <div className="mt-2 grid grid-cols-4 gap-1">
              {[
                { label: '+10s', delta: 10 },
                { label: '+1m', delta: 60 },
                { label: '+10m', delta: 600 },
                { label: '+1h', delta: 3600 },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  disabled={remainingCap <= 0 && durationSec === 0}
                  onClick={() => adjustDraftDuration(btn.delta)}
                  className="flex min-h-[40px] items-center justify-center rounded-lg bg-[#2c433e] px-1 text-xs font-medium tabular-nums whitespace-nowrap text-[#f5f2e6] transition-colors hover:bg-[#37554f] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {btn.label}
                </button>
              ))}
            </div>

            {/* Reduce / Reset controls */}
            <div className="mt-1.5 grid grid-cols-3 gap-1">
              <button
                type="button"
                disabled={durationSec <= 0}
                onClick={() => adjustDraftDuration(-10)}
                className="flex min-h-[36px] items-center justify-center rounded-lg bg-white/8 px-1 text-[11px] font-medium tabular-nums whitespace-nowrap text-[#dbe3df] hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35"
              >
                -10s
              </button>
              <button
                type="button"
                disabled={durationSec <= 0}
                onClick={() => adjustDraftDuration(-60)}
                className="flex min-h-[36px] items-center justify-center rounded-lg bg-white/8 px-1 text-[11px] font-medium tabular-nums whitespace-nowrap text-[#dbe3df] hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35"
              >
                -1m
              </button>
              <button
                type="button"
                disabled={durationSec <= 0}
                onClick={() => {
                  setDurationSec(0);
                  setCapNotice(null);
                }}
                className="flex min-h-[36px] items-center justify-center gap-1 rounded-lg bg-white/8 px-1 text-[11px] font-medium whitespace-nowrap text-[#a3b5af] hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            </div>

            {capNotice && (
              <p className="mt-1.5 text-[11px] text-[#e5be69]" role="status">
                {capNotice}
              </p>
            )}

            <button
              type="button"
              disabled={durationSec <= 0 || remainingCap <= 0}
              onClick={() =>
                enqueueAndClose('gather', {
                  objectId: topObj?.id ?? null,
                  duration: durationSec,
                })
              }
              className="mt-2 flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-xl bg-[#52998a] px-3 text-xs font-semibold whitespace-nowrap text-[#101819] transition-colors hover:bg-[#66b3a2] disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-white/35"
            >
              <span>Queue harvest ({formatDurationReadable(durationSec)})</span>
            </button>
          </div>

          {/* Existing queued/active instructions on this resource */}
          {matchingGatherTasks.length > 0 && (
            <div className="space-y-1 rounded-xl border border-white/10 bg-white/5 p-2">
              <div className="text-[11px] font-medium text-[#a3b5af]">
                Assigned here ({matchingGatherTasks.length})
              </div>
              {matchingGatherTasks.slice(0, 2).map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-1 text-[11px] tabular-nums">
                  <span className="truncate text-[#dbe3df]">
                    {t.status === 'working' ? 'Working' : t.status === 'travelling' ? 'Travelling' : 'Queued'} ·{' '}
                    {formatDurationReadable(t.status === 'working' ? t.remainingDuration : t.duration)}
                  </span>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      onClick={() => onAdjustDuration(t.id, { deltaSeconds: 60 })}
                      className="rounded bg-[#2c433e] px-1.5 py-1 text-[11px] text-[#8ef5d4] hover:bg-[#37554f]"
                    >
                      +1m
                    </button>
                    <button
                      type="button"
                      onClick={() => onAdjustDuration(t.id, { deltaSeconds: -10 })}
                      className="rounded bg-white/10 px-1.5 py-1 text-[11px] text-[#dbe3df] hover:bg-white/20"
                    >
                      -10s
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Secondary actions on resource */}
          <div className="grid grid-cols-2 gap-1.5">
            {topObj && (
              <button
                type="button"
                onClick={() => onStartRelocate(topObj)}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/8 px-2.5 py-1.5 text-left text-xs font-medium whitespace-nowrap text-[#f5f2e6] hover:bg-white/15"
              >
                <Move className="h-3.5 w-3.5 shrink-0 text-[#8ef5d4]" />
                <span>Relocate</span>
              </button>
            )}
            {topObj?.kind === 'sun_crop' && (
              <button
                type="button"
                onClick={() => enqueueAndClose('remove', { objectId: topObj.id })}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/8 px-2.5 py-1.5 text-left text-xs font-medium whitespace-nowrap text-[#f5f2e6] hover:bg-[#5c2c2c]"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0 text-[#f28482]" />
                <span>Remove</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSubView('inspect')}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/8 px-2.5 py-1.5 text-left text-xs font-medium whitespace-nowrap text-[#f5f2e6] hover:bg-white/15"
            >
              <Eye className="h-3.5 w-3.5 shrink-0 text-[#a3b5af]" />
              <span>Inspect</span>
            </button>
            {harvestKind === 'tall_grass' && !hasActiveOrQueued && (
              <button
                type="button"
                onClick={() => {
                  onManualMove(selection.tx, selection.ty);
                  onClose();
                }}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/8 px-2.5 py-1.5 text-left text-xs font-medium whitespace-nowrap text-[#f5f2e6] hover:bg-white/15"
              >
                <Footprints className="h-3.5 w-3.5 shrink-0 text-[#8ef5d4]" />
                <span>Move here</span>
              </button>
            )}
          </div>
        </div>
      )}

      {subView === 'root' && !harvestKind && (
        <div className="grid grid-cols-2 gap-1.5">
          {/* Animal Contextual Actions */}
          {animal && (
            <>
              <button
                type="button"
                onClick={() => {
                  onInteractAnimal(animal, selection.tx, selection.ty);
                  onClose();
                }}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#2c433e] px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#37554f]"
              >
                <Heart className="h-4 w-4 shrink-0 text-[#f28482]" />
                <span>Interact</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onCallAnimal(animal);
                  onClose();
                }}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Radio className="h-4 w-4 shrink-0 text-[#8ef5d4]" />
                <span>Call</span>
              </button>
              <button
                type="button"
                onClick={() => setSubView('inspect')}
                className="col-span-2 flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Eye className="h-4 w-4 shrink-0 text-[#a3b5af]" />
                <span>Inspect</span>
              </button>
            </>
          )}

          {/* Workbench actions */}
          {topObj?.kind === 'workbench' && (
            <>
              <button
                type="button"
                onClick={() => setSubView('process')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#2c433e] px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#37554f]"
              >
                <Cog className="h-4 w-4 shrink-0 text-[#e5be69]" />
                <span>Operate</span>
              </button>
              <button
                type="button"
                onClick={() => onStartRelocate(topObj)}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Move className="h-4 w-4 shrink-0 text-[#8ef5d4]" />
                <span>Relocate</span>
              </button>
              <button
                type="button"
                onClick={() => enqueueAndClose('remove', { objectId: topObj.id })}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#5c2c2c]"
              >
                <Trash2 className="h-4 w-4 shrink-0 text-[#f28482]" />
                <span>Remove</span>
              </button>
              <button
                type="button"
                onClick={() => setSubView('inspect')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Eye className="h-4 w-4 shrink-0 text-[#a3b5af]" />
                <span>Inspect</span>
              </button>
            </>
          )}

          {/* Item host (Table) or hosted item on a host */}
          {hostObj && topObj && (topObj.layer === 'item_host' || topObj.layer === 'item_actual') && (
            <>
              <button
                type="button"
                onClick={() => setSubView('place')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#2c433e] px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#37554f]"
              >
                <CupSoda className="h-4 w-4 shrink-0 text-[#e5be69]" />
                <span>Place item</span>
              </button>
              <button
                type="button"
                onClick={() => onStartRelocate(topObj)}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Move className="h-4 w-4 shrink-0 text-[#8ef5d4]" />
                <span>Relocate</span>
              </button>
              <button
                type="button"
                onClick={() => enqueueAndClose('remove', { objectId: topObj.id })}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#5c2c2c]"
              >
                <Trash2 className="h-4 w-4 shrink-0 text-[#f28482]" />
                <span>Remove</span>
              </button>
              <button
                type="button"
                onClick={() => setSubView('inspect')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Eye className="h-4 w-4 shrink-0 text-[#a3b5af]" />
                <span>Inspect</span>
              </button>
            </>
          )}

          {/* Other upper-layer objects (paving, bridge, lantern, fence, gate, wildflowers) */}
          {topObj &&
            topObj.kind !== 'workbench' &&
            !(hostObj && (topObj.layer === 'item_host' || topObj.layer === 'item_actual')) && (
              <>
                <button
                  type="button"
                  disabled={hasActiveOrQueued}
                  title={hasActiveOrQueued ? 'Clear tasks to move manually' : undefined}
                  onClick={() => {
                    onManualMove(selection.tx, selection.ty);
                    onClose();
                  }}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#2c433e] px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#37554f] disabled:cursor-not-allowed disabled:bg-white/5 disabled:text-white/35"
                >
                  <Footprints className="h-4 w-4 shrink-0 text-[#8ef5d4]" />
                  <span>Move here</span>
                </button>
                <button
                  type="button"
                  onClick={() => onStartRelocate(topObj)}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
                >
                  <Move className="h-4 w-4 shrink-0 text-[#8ef5d4]" />
                  <span>Relocate</span>
                </button>
                <button
                  type="button"
                  onClick={() => enqueueAndClose('remove', { objectId: topObj.id })}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#5c2c2c]"
                >
                  <Trash2 className="h-4 w-4 shrink-0 text-[#f28482]" />
                  <span>Remove</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSubView('inspect')}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
                >
                  <Eye className="h-4 w-4 shrink-0 text-[#a3b5af]" />
                  <span>Inspect</span>
                </button>
              </>
            )}

          {/* Ground / Water actions when no upper object or animal dominates */}
          {!animal && !topObj && (
            <>
              <button
                type="button"
                disabled={hasActiveOrQueued || (isWater && !hasBridge)}
                title={hasActiveOrQueued ? 'Clear tasks to move manually' : undefined}
                onClick={() => {
                  onManualMove(selection.tx, selection.ty);
                  onClose();
                }}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-[#2c433e] px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-[#37554f] disabled:cursor-not-allowed disabled:bg-white/5 disabled:text-white/35"
              >
                <Footprints className="h-4 w-4 shrink-0 text-[#8ef5d4]" />
                <span>Move here</span>
              </button>
              <button
                type="button"
                onClick={() => setSubView('build')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Hammer className="h-4 w-4 shrink-0 text-[#e5be69]" />
                <span>Build</span>
              </button>
              {!isWater && (
                <button
                  type="button"
                  onClick={() => setSubView('plant')}
                  className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
                >
                  <Sprout className="h-4 w-4 shrink-0 text-[#8ad662]" />
                  <span>Plant</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSubView('inspect')}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/8 px-2.5 py-2 text-left text-xs font-medium text-[#f5f2e6] transition-colors hover:bg-white/15"
              >
                <Eye className="h-4 w-4 shrink-0 text-[#a3b5af]" />
                <span>Inspect</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Build Submenu */}
      {subView === 'build' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#a3b5af]">
            <span>Select structure</span>
            <button
              type="button"
              onClick={() => {
                onPreviewGhost(null);
                setSubView('root');
              }}
              className="text-[#8ef5d4] hover:underline"
            >
              Back
            </button>
          </div>
          <div className="flex items-center justify-between gap-1 rounded-lg bg-white/5 px-2 py-1 text-[11px] text-[#a3b5af]">
            <span>Edge side (fences/gates):</span>
            <div className="flex gap-1">
              {(['n', 'e', 's', 'w'] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => setEdgeSide(side)}
                  className={`h-6 w-6 rounded text-[11px] font-semibold uppercase ${
                    edgeSide === side ? 'bg-[#52998a] text-white' : 'bg-white/10 text-[#cbd5d1]'
                  }`}
                >
                  {side}
                </button>
              ))}
            </div>
          </div>
          <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
            {buildOptions.map((item) => {
              const affordable = hasMaterials(materials, item.cost);
              const spec: GhostPlacementSpec = {
                mode: 'build',
                kind: item.kind,
                layer: item.layer,
                label: item.label,
                edgeSide: item.layer === 'edge' ? edgeSide : undefined,
              };
              return (
                <div key={item.kind} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!affordable}
                    onMouseEnter={() =>
                      onPreviewGhost(spec, { tx: selection.tx, ty: selection.ty })
                    }
                    onMouseLeave={() => onPreviewGhost(null)}
                    onClick={() =>
                      enqueueAndClose('construct', {
                        kind: item.kind,
                        edgeSide: item.layer === 'edge' ? edgeSide : undefined,
                      })
                    }
                    className={`flex min-h-[42px] flex-1 items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                      affordable
                        ? 'bg-white/8 text-[#f5f2e6] hover:bg-[#2c433e]'
                        : 'cursor-not-allowed bg-white/4 text-[#71827c]'
                    }`}
                  >
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="ml-1 shrink-0 text-[11px] tabular-nums opacity-85">
                      {formatCost(item.cost)}
                    </span>
                  </button>
                  {affordable && (
                    <button
                      type="button"
                      title={`Place ${item.label} on map`}
                      aria-label={`Place ${item.label} with ghost preview`}
                      onClick={() => {
                        onPreviewGhost(null);
                        onStartBuildPlacement(spec);
                      }}
                      className="flex h-[42px] w-9 shrink-0 items-center justify-center rounded-xl bg-white/8 text-[#8ef5d4] transition-colors hover:bg-[#2c433e]"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Plant Submenu */}
      {subView === 'plant' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#a3b5af]">
            <span>Select botanical</span>
            <button
              type="button"
              onClick={() => {
                onPreviewGhost(null);
                setSubView('root');
              }}
              className="text-[#8ef5d4] hover:underline"
            >
              Back
            </button>
          </div>
          <div className="space-y-1">
            {catalog.plant.map((item) => {
              const affordable = hasMaterials(materials, item.cost);
              const spec: GhostPlacementSpec = {
                mode: 'build',
                kind: item.kind,
                layer: item.layer,
                label: item.label,
              };
              return (
                <div key={item.kind} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!affordable}
                    onMouseEnter={() =>
                      onPreviewGhost(spec, { tx: selection.tx, ty: selection.ty })
                    }
                    onMouseLeave={() => onPreviewGhost(null)}
                    onClick={() => enqueueAndClose('construct', { kind: item.kind })}
                    className={`flex min-h-[42px] flex-1 items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                      affordable
                        ? 'bg-white/8 text-[#f5f2e6] hover:bg-[#2c433e]'
                        : 'cursor-not-allowed bg-white/4 text-[#71827c]'
                    }`}
                  >
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="ml-1 shrink-0 text-[11px] tabular-nums opacity-85">
                      {formatCost(item.cost)}
                    </span>
                  </button>
                  {affordable && (
                    <button
                      type="button"
                      title={`Place ${item.label} on map`}
                      aria-label={`Plant ${item.label} with ghost preview`}
                      onClick={() => {
                        onPreviewGhost(null);
                        onStartBuildPlacement(spec);
                      }}
                      className="flex h-[42px] w-9 shrink-0 items-center justify-center rounded-xl bg-white/8 text-[#8ef5d4] transition-colors hover:bg-[#2c433e]"
                    >
                      <Crosshair className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Process Submenu (Workbench) */}
      {subView === 'process' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#a3b5af]">
            <span>Operate workbench</span>
            <button
              type="button"
              onClick={() => setSubView('root')}
              className="text-[#8ef5d4] hover:underline"
            >
              Back
            </button>
          </div>
          <div className="space-y-1">
            {catalog.process.map((rec) => {
              const affordable = hasMaterials(materials, rec.input);
              return (
                <button
                  key={rec.recipe}
                  type="button"
                  disabled={!affordable}
                  onClick={() => enqueueAndClose('process', { recipe: rec.recipe })}
                  className={`flex w-full min-h-[44px] items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                    affordable
                      ? 'bg-white/8 text-[#f5f2e6] hover:bg-[#2c433e]'
                      : 'cursor-not-allowed bg-white/4 text-[#71827c]'
                  }`}
                >
                  <div>
                    <div className="font-medium">{rec.label}</div>
                    <div className="text-[11px] tabular-nums text-[#a3b5af]">
                      {formatCost(rec.input)} → {formatCost(rec.output)}
                    </div>
                  </div>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-[#e5be69]" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Place Item Submenu (on Item Host) */}
      {subView === 'place' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#a3b5af]">
            <span>Place on host surface</span>
            <button
              type="button"
              onClick={() => setSubView('root')}
              className="text-[#8ef5d4] hover:underline"
            >
              Back
            </button>
          </div>
          <div className="space-y-1">
            {catalog.hosted.map((item) => {
              const affordable = hasMaterials(materials, item.cost);
              return (
                <button
                  key={item.kind}
                  type="button"
                  disabled={!affordable}
                  onClick={() => enqueueAndClose('place', { kind: item.kind })}
                  className={`flex w-full min-h-[42px] items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                    affordable
                      ? 'bg-white/8 text-[#f5f2e6] hover:bg-[#2c433e]'
                      : 'cursor-not-allowed bg-white/4 text-[#71827c]'
                  }`}
                >
                  <span className="font-medium">{item.label}</span>
                  <span className="text-[11px] tabular-nums opacity-85">{formatCost(item.cost)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Inspect Subview */}
      {subView === 'inspect' && (
        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between text-[#a3b5af]">
            <span>{animal ? 'Wildlife details' : 'Object details'}</span>
            <button
              type="button"
              onClick={() => setSubView('root')}
              className="text-[#8ef5d4] hover:underline"
            >
              Back
            </button>
          </div>
          <p className="leading-relaxed text-[#dbe3df]">
            {animal
              ? ANIMAL_DESCRIPTIONS[animal.kind] ?? 'Autonomous meadow wildlife.'
              : topObj
              ? topObj.description
              : `Natural ${GROUND_LABELS[selection.ground] ?? selection.ground} terrain tile.`}
          </p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-white/10 pt-2 text-[11px] tabular-nums text-[#a3b5af]">
            <span>
              Tile ({selection.tx}, {selection.ty})
            </span>
            <span>·</span>
            <span>
              Chunk ({cx}, {cy})
            </span>
            <span>·</span>
            <span>
              {animal
                ? `State: ${animal.state}`
                : `Layer: ${topObj ? LAYER_LABELS[topObj.layer] : 'Ground'}`}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
