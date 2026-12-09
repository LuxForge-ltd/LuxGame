import {
  Cpu,
  Droplets,
  Flame,
  Globe,
  Layers,
  LocateFixed,
  Route,
  X,
  Zap,
} from 'lucide-react';
import Phaser from 'phaser';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActionMenu } from './components/ActionMenu';
import { MainNav } from './components/MainNav';
import {
  type InventoryPanel,
  InventoryWindows,
  inventoryTargetAt,
} from './components/inventory/InventoryWindows';
import { CompactTaskQueue, DEFAULT_QUEUE_HUD_LAYOUT } from './components/CompactTaskQueue';
import { TaskQueueBar } from './components/TaskQueueBar';
import { WorldSocket } from './game/net/WorldSocket';
import { type GhostPlacementSpec, MeadowScene } from './game/scenes/MeadowScene';
import type {
  ActivityHistoryEntry,
  ConnectionStatus,
  ContainerData,
  InventoryData,
  InventoryPayload,
  PileData,
  EntitySnapshot,
  InfrastructureLayer,
  PixelIconMap,
  QueueCapacity,
  SelectionContext,
  TaskItem,
  TaskType,
  WorldCatalog,
  WorldObjectData,
} from './game/types';

const INFRA_META: {
  id: InfrastructureLayer;
  label: string;
  Icon: typeof Globe;
}[] = [
  { id: 'world', label: 'World', Icon: Globe },
  { id: 'energy', label: 'Energy', Icon: Zap },
  { id: 'water', label: 'Water', Icon: Droplets },
  { id: 'gas', label: 'Gas', Icon: Flame },
  { id: 'data', label: 'Data', Icon: Cpu },
  { id: 'transportation', label: 'Transport', Icon: Route },
];

const EMPTY_CATALOG: WorldCatalog = {
  build: [],
  plant: [],
  hosted: [],
  process: [],
};

const DEFAULT_CAPACITY: QueueCapacity = {
  maxSeconds: 86400,
  usedSeconds: 0,
  remainingSeconds: 86400,
};

function taskQueueSignature(queue: TaskItem[], cap?: QueueCapacity): string {
  const capSig = cap ? `${Math.round(cap.usedSeconds)}:${Math.round(cap.remainingSeconds)}` : '';
  if (queue.length === 0) return capSig === '0:86400' ? '' : capSig;
  return (
    capSig +
    '|' +
    queue
      .map(
        (t) =>
          `${t.id}:${t.status}:${t.phase}:${Math.round(t.duration)}:${Math.ceil(
            t.remainingDuration
          )}:${Math.round(t.progress * 20)}`
      )
      .join('|')
  );
}

export default function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<MeadowScene | null>(null);
  const socketRef = useRef<WorldSocket | null>(null);
  const tileSizeRef = useRef<number>(16);
  const lastTaskSigRef = useRef<string>('');
  const hintTimerRef = useRef<number | null>(null);

  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [materials, setMaterials] = useState<Record<string, number>>({});
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [activityHistory, setActivityHistory] = useState<ActivityHistoryEntry[]>([]);
  const [queueCapacity, setQueueCapacity] = useState<QueueCapacity>(DEFAULT_CAPACITY);
  const [catalog, setCatalog] = useState<WorldCatalog>(EMPTY_CATALOG);
  const [chunkSize, setChunkSize] = useState(32);
  const [pixelIcons, setPixelIcons] = useState<PixelIconMap>({});

  const [menuSelection, setMenuSelection] = useState<SelectionContext | null>(null);
  const [activeGhost, setActiveGhost] = useState<GhostPlacementSpec | null>(null);
  const [relocateSource, setRelocateSource] = useState<WorldObjectData | null>(null);
  const [infraLayer, setInfraLayer] = useState<InfrastructureLayer>('world');
  const [layerMenuOpen, setLayerMenuOpen] = useState(false);
  const [cameraFollowing, setCameraFollowing] = useState(true);
  const [statusHint, setStatusHint] = useState<string | null>(null);

  // Physical inventory: LuxBot's slots, storage boxes and piles, all owned by the server
  const [robotInventory, setRobotInventory] = useState<InventoryData | null>(null);
  const [containers, setContainers] = useState<ContainerData[]>([]);
  const [piles, setPiles] = useState<PileData[]>([]);
  const [panel, setPanel] = useState<InventoryPanel | null>(null);
  const [pileDrag, setPileDrag] = useState<{ pileId: string; x: number; y: number } | null>(null);
  const robotTileRef = useRef<{ tx: number; ty: number } | null>(null);
  const containersRef = useRef<ContainerData[]>([]);
  containersRef.current = containers;
  const pilesRef = useRef<PileData[]>([]);
  pilesRef.current = piles;
  const panelRef = useRef<InventoryPanel | null>(null);
  panelRef.current = panel;
  const pendingOpenRef = useRef<string | null>(null);
  const tasksRef = useRef<TaskItem[]>([]);
  tasksRef.current = tasks;

  const relocateRef = useRef<WorldObjectData | null>(null);
  relocateRef.current = relocateSource;
  const activeGhostRef = useRef<GhostPlacementSpec | null>(null);
  activeGhostRef.current = activeGhost;
  const menuOpenRef = useRef<boolean>(false);
  menuOpenRef.current = Boolean(menuSelection);
  const layerMenuOpenRef = useRef<boolean>(false);
  layerMenuOpenRef.current = layerMenuOpen;

  // Track React render count strictly on invisible window object for performance verification
  if (typeof window !== 'undefined') {
    const w = window as unknown as Record<string, number>;
    w.__LUX_REACT_RENDERS__ = (w.__LUX_REACT_RENDERS__ ?? 0) + 1;
  }

  const showHint = (text: string, durationMs = 2200) => {
    setStatusHint(text);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      setStatusHint(null);
      hintTimerRef.current = null;
    }, durationMs);
  };

  useEffect(() => {
    sceneRef.current?.setMenuOpen(Boolean(menuSelection));
  }, [menuSelection]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (layerMenuOpenRef.current) {
        setLayerMenuOpen(false);
        return;
      }
      if (menuOpenRef.current) {
        setMenuSelection(null);
        sceneRef.current?.setGhostPlacement(null);
        sceneRef.current?.clearSelection();
        return;
      }
      if (panelRef.current) {
        setPanel(null);
        return;
      }
      if (activeGhostRef.current) {
        setActiveGhost(null);
        setRelocateSource(null);
        sceneRef.current?.setGhostPlacement(null);
        return;
      }
      sceneRef.current?.clearSelection();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const applyTasksIfChanged = (nextTasks: TaskItem[], nextCapacity?: QueueCapacity) => {
      const nextSig = taskQueueSignature(nextTasks, nextCapacity);
      if (nextSig !== lastTaskSigRef.current) {
        lastTaskSigRef.current = nextSig;
        setTasks(nextTasks);
        if (nextCapacity) {
          setQueueCapacity(nextCapacity);
        }
      }
    };

    const inReach = (tile: { tx: number; ty: number } | null) => {
      const robot = robotTileRef.current;
      return Boolean(robot && tile && Math.max(Math.abs(robot.tx - tile.tx), Math.abs(robot.ty - tile.ty)) <= 1);
    };

    const applyInventory = (msg: InventoryPayload) => {
      if (msg.inventory) setRobotInventory(msg.inventory);
      setContainers(msg.containers ?? []);
      setPiles(msg.piles ?? []);
    };

    const scene = new MeadowScene({
      onMoveTo: (tx, ty, interrupt = false) => {
        setLayerMenuOpen(false);
        setMenuSelection(null);
        const ts = tileSizeRef.current;
        socketRef.current?.sendMoveIntent(tx * ts + ts * 0.5, ty * ts + ts * 0.5, interrupt);
      },
      onQuickGather: (tx, ty, objectId) => {
        setLayerMenuOpen(false);
        setMenuSelection(null);
        socketRef.current?.quickGather(tx, ty, objectId);
      },
      onSelect: (_ctx) => {
        setLayerMenuOpen(false);
        setMenuSelection(null);
      },
      onOpenContextMenu: (ctx) => {
        setLayerMenuOpen(false);
        if (!activeGhostRef.current) {
          scene.setGhostPlacement(null);
        }
        setMenuSelection(ctx);
      },
      onDismissMenu: () => {
        setMenuSelection(null);
        if (!activeGhostRef.current) {
          scene.setGhostPlacement(null);
        }
        scene.clearSelection();
      },
      onPlacementConfirm: (tx, ty, spec) => {
        if (spec.mode === 'relocate') {
          const src = relocateRef.current;
          if (src) {
            socketRef.current?.enqueueTask('relocate', src.tx, src.ty, {
              objectId: src.id,
              destTx: tx,
              destTy: ty,
            });
            scene.showTileFeedback(tx, ty);
          }
          setRelocateSource(null);
          setActiveGhost(null);
          scene.setGhostPlacement(null);
          return;
        }

        const taskType: TaskType = spec.layer === 'item_actual' ? 'place' : 'construct';
        socketRef.current?.enqueueTask(taskType, tx, ty, {
          kind: spec.kind,
          edgeSide: spec.edgeSide,
        });
        scene.showTileFeedback(tx, ty);
        setActiveGhost(null);
        scene.setGhostPlacement(null);
      },
      onCameraFollowChange: (following) => {
        setCameraFollowing(following);
      },
      onUserInteracted: () => {
        setLayerMenuOpen(false);
      },
      onAssetsReady: (icons) => {
        setPixelIcons(icons);
      },
      onContainerClick: (containerId) => {
        setLayerMenuOpen(false);
        setMenuSelection(null);
        pendingOpenRef.current = null;
        socketRef.current?.inventory('storage:approach', { containerId });
      },
      onPileClick: (pileId) => {
        setMenuSelection(null);
        const pile = pilesRef.current.find((p) => p.id === pileId);
        if (!pile) return;
        if (inReach(pile)) {
          socketRef.current?.inventory('inventory:collect', { pileId });
        } else if (tasksRef.current.length === 0) {
          const ts = tileSizeRef.current;
          socketRef.current?.sendMoveIntent(pile.tx * ts + ts * 0.5, pile.ty * ts + ts * 0.5, false);
          scene.showTileFeedback(pile.tx, pile.ty);
        } else {
          showHint('Too far away. LuxBot is busy with its instructions');
        }
      },
      onPileDragStart: (pileId, x, y) => {
        setMenuSelection(null);
        if (!panelRef.current || panelRef.current.kind === 'global') setPanel({ kind: 'robot' });
        setPileDrag({ pileId, x, y });
      },
      onPileDrop: (pileId, x, y) => {
        setPileDrag(null);
        const target = inventoryTargetAt(x, y);
        if (target && target !== 'world' && target.invId === 'robot') {
          socketRef.current?.inventory('inventory:collect', { pileId, toSlot: target.slot });
        }
      },
    });
    sceneRef.current = scene;

    const game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: container,
      width: container.clientWidth || window.innerWidth,
      height: container.clientHeight || window.innerHeight,
      backgroundColor: '#21361f',
      pixelArt: true,
      antialias: false,
      roundPixels: true,
      scale: {
        mode: Phaser.Scale.RESIZE,
        autoCenter: Phaser.Scale.NO_CENTER,
      },
      scene: [scene],
    });

    const socket = new WorldSocket({
      onStatusChange: (nextStatus) => {
        setStatus(nextStatus);
      },
      onWorldInit: (msg) => {
        tileSizeRef.current = msg.map.tileSize ?? 16;
        setMaterials(msg.materials ?? {});
        applyInventory(msg);
        robotTileRef.current = {
          tx: Math.floor(msg.player.x / tileSizeRef.current),
          ty: Math.floor(msg.player.y / tileSizeRef.current),
        };
        applyTasksIfChanged(msg.taskQueue ?? [], msg.queueCapacity);
        setActivityHistory(msg.activityHistory ?? []);
        setCatalog(msg.catalog ?? EMPTY_CATALOG);
        setChunkSize(msg.map.chunkSize ?? 32);
        scene.handleWorldInit(msg);
      },
      onStateUpdate: (msg) => {
        applyTasksIfChanged(msg.taskQueue ?? [], msg.queueCapacity);
        scene.handleStateUpdate(msg);
        const ts = tileSizeRef.current;
        robotTileRef.current = { tx: Math.floor(msg.player.x / ts), ty: Math.floor(msg.player.y / ts) };

        // Open a box once LuxBot has walked up to it; give up if it stopped short
        const pending = pendingOpenRef.current;
        if (pending) {
          const box = containersRef.current.find((c) => c.id === pending);
          if (box && inReach(box)) {
            pendingOpenRef.current = null;
            setPanel({ kind: 'storage', containerId: pending });
          } else if (!box || (msg.player.state !== 'walk' && (msg.taskQueue ?? []).length === 0)) {
            pendingOpenRef.current = null;
          } else if ((msg.taskQueue ?? []).length > 0) {
            pendingOpenRef.current = null;
          }
        }

        // Storage is physical: the window closes when LuxBot is no longer beside the box
        const open = panelRef.current;
        if (open?.kind === 'storage') {
          const box = containersRef.current.find((c) => c.id === open.containerId);
          if (!box || box.carried || !inReach(box)) {
            setPanel({ kind: 'robot' });
            showHint(`LuxBot moved away from ${box?.name ?? 'the box'}`);
          }
        }
      },
      onWorldDelta: (msg) => {
        setMaterials(msg.materials ?? {});
        applyInventory(msg);
        scene.setStorageState(msg.containers ?? [], msg.piles ?? []);
        applyTasksIfChanged(msg.taskQueue ?? [], msg.queueCapacity);
        if (msg.activityHistory !== undefined) {
          setActivityHistory(msg.activityHistory);
        }
        scene.handleWorldDelta(msg);
      },
      onMoveAccepted: (msg) => {
        scene.handleMoveAccepted(msg);
      },
      onTaskAccepted: (msg) => {
        scene.showTileFeedback(msg.tx, msg.ty);
        if (msg.notice) {
          showHint(msg.notice);
        }
      },
      onTaskRejected: (msg) => {
        scene.handleTaskRejected(msg);
        showHint(msg.reason);
      },
      onInventoryResult: (msg) => {
        if (msg.request === 'storage:approach' && msg.containerId) {
          const box = containersRef.current.find((c) => c.id === msg.containerId);
          if (msg.ok && msg.inReach) {
            setPanel({ kind: 'storage', containerId: msg.containerId });
          } else if (msg.ok && msg.travelling) {
            pendingOpenRef.current = msg.containerId;
            showHint(`LuxBot is walking to ${box?.name ?? 'the box'}`, 1600);
          }
        }
        if (msg.notice) showHint(msg.notice);
      },
    });
    socketRef.current = socket;
    socket.connect();

    return () => {
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
      }
      socket.destroy();
      socketRef.current = null;
      sceneRef.current = null;
      game.destroy(true);
    };
  }, []);

  const handleEnqueueTask = (
    taskType: TaskType,
    tx: number,
    ty: number,
    payload?: Record<string, unknown>
  ) => {
    socketRef.current?.enqueueTask(taskType, tx, ty, payload);
    sceneRef.current?.showTileFeedback(tx, ty);
    sceneRef.current?.clearSelection();
  };

  const handleStartRelocate = (obj: WorldObjectData) => {
    const spec: GhostPlacementSpec = {
      mode: 'relocate',
      kind: obj.kind,
      layer: obj.layer,
      label: obj.label,
      edgeSide: obj.edgeSide ?? undefined,
      objectId: obj.id,
    };
    setMenuSelection(null);
    setRelocateSource(obj);
    setActiveGhost(spec);
    sceneRef.current?.setGhostPlacement(spec, { tx: obj.tx, ty: obj.ty });
  };

  const handleStartBuildPlacement = (spec: GhostPlacementSpec) => {
    setMenuSelection(null);
    setRelocateSource(null);
    setActiveGhost(spec);
    sceneRef.current?.setGhostPlacement(spec);
  };

  const handlePreviewGhost = (
    spec: GhostPlacementSpec | null,
    tile?: { tx: number; ty: number }
  ) => {
    if (activeGhostRef.current) return;
    sceneRef.current?.setGhostPlacement(spec, tile ?? null);
  };

  const handleCancelPlacement = () => {
    setRelocateSource(null);
    setActiveGhost(null);
    sceneRef.current?.setGhostPlacement(null);
  };

  const handleCloseMenu = () => {
    setMenuSelection(null);
    if (!activeGhostRef.current) {
      sceneRef.current?.setGhostPlacement(null);
    }
    sceneRef.current?.clearSelection();
  };

  const handleCallAnimal = (animal: EntitySnapshot) => {
    socketRef.current?.callAnimal(animal.id);
    showHint(`Calling ${animal.name}...`, 1800);
    sceneRef.current?.clearSelection();
  };

  const handleInteractAnimal = (animal: EntitySnapshot, tx: number, ty: number) => {
    const ts = tileSizeRef.current;
    socketRef.current?.sendMoveIntent(tx * ts + ts * 0.5, ty * ts + ts * 0.5);
    sceneRef.current?.showTileFeedback(tx, ty);
    showHint(`Approaching ${animal.name}`, 1800);
    sceneRef.current?.clearSelection();
  };

  const handleSelectLayer = (layer: InfrastructureLayer) => {
    setInfraLayer(layer);
    setLayerMenuOpen(false);
    setMenuSelection(null);
    sceneRef.current?.setInfrastructureLayer(layer);
  };

  const handleRecenter = () => {
    setLayerMenuOpen(false);
    setMenuSelection(null);
    sceneRef.current?.recenterOnRobot();
  };

  const stopEvent = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const robotCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of robotInventory?.slots ?? []) {
      if (s) counts[s.item] = (counts[s.item] ?? 0) + s.qty;
    }
    return counts;
  }, [robotInventory]);
  const robotLoad = {
    used: robotInventory?.slots.filter(Boolean).length ?? 0,
    capacity: robotInventory?.capacity ?? 27,
  };

  const togglePanel = (kind: 'robot' | 'global') => {
    setMenuSelection(null);
    setLayerMenuOpen(false);
    pendingOpenRef.current = null;
    setPanel((prev) =>
      prev && (prev.kind === kind || (kind === 'robot' && prev.kind === 'storage')) ? null : { kind }
    );
  };

  const activeLayerMeta = INFRA_META.find((l) => l.id === infraLayer) ?? INFRA_META[0];
  const ActiveLayerIcon = activeLayerMeta.Icon;

  return (
    <main className="px-ui relative h-[100dvh] w-full overflow-hidden bg-[#21361f]">
      <div
        ref={containerRef}
        className="h-full w-full touch-none"
        aria-label="LuxGame pixel-art living world"
      />

      {/* Compact Top Floating Bar */}
      <header className="pointer-events-none fixed inset-x-0 top-2.5 z-20 flex items-start justify-between gap-2 px-3">
        <div className="pointer-events-auto flex items-center gap-2">
          <span className="hidden font-semibold text-[14px] text-[#e5be69] [text-shadow:1px_1px_0_#0d1214] sm:inline">
            LuxGame
          </span>
          <MainNav
            pixelIcons={pixelIcons}
            panel={panel}
            onTogglePanel={togglePanel}
            robotLoad={robotLoad}
          />
        </div>

        {/* Right Controls: Recenter + 6 Infrastructure Layers */}
        <div
          onPointerDown={stopEvent}
          onPointerUp={stopEvent}
          onMouseDown={stopEvent}
          onTouchStart={stopEvent}
          onWheel={stopEvent}
          className="pointer-events-auto flex shrink-0 items-center gap-1.5"
        >
          <button
            type="button"
            onClick={handleRecenter}
            aria-label="Recenter camera on LuxBot"
            title="Recenter on LuxBot"
            className={`flex min-h-[36px] items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium shadow-md backdrop-blur-md transition-colors ${
              cameraFollowing
                ? 'border-[#52998a]/35 bg-[#1a2224]/85 text-[#a3b5af] hover:bg-[#243033] hover:text-[#f5f2e6]'
                : 'border-[#8ef5d4]/60 bg-[#243b37]/95 text-[#8ef5d4] hover:bg-[#2c4b45]'
            }`}
          >
            <LocateFixed className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline whitespace-nowrap">Recenter</span>
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setMenuSelection(null);
                setLayerMenuOpen((prev) => !prev);
              }}
              aria-expanded={layerMenuOpen}
              aria-label="Select infrastructure layer view"
              className="flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[#52998a]/40 bg-[#1a2224]/90 px-2.5 py-1.5 text-xs font-medium text-[#f5f2e6] shadow-md backdrop-blur-md transition-colors hover:bg-[#243033]"
            >
              <ActiveLayerIcon className="h-3.5 w-3.5 text-[#8ef5d4]" />
              <span className="whitespace-nowrap">{activeLayerMeta.label}</span>
              <Layers className="h-3.5 w-3.5 text-[#a3b5af]" />
            </button>

            {layerMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-40 rounded-xl border border-[#52998a]/40 bg-[#1a2224]/95 p-1.5 text-xs text-[#f5f2e6] shadow-xl backdrop-blur-md">
                {INFRA_META.map(({ id, label, Icon }) => {
                  const active = id === infraLayer;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleSelectLayer(id)}
                      className={`flex w-full min-h-[36px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        active
                          ? 'bg-[#2c433e] font-semibold text-[#8ef5d4]'
                          : 'text-[#dbe3df] hover:bg-white/10'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Connection banner */}
      {status !== 'connected' && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 top-14 z-20 flex justify-center px-4"
        >
          <div className="rounded-lg bg-[#1a2224]/90 px-4 py-2 text-xs font-medium text-[#f5f2e6] shadow-md backdrop-blur-sm">
            {status === 'connecting' ? 'Loading LuxGame world...' : 'Reconnecting to simulation...'}
          </div>
        </div>
      )}

      {/* Brief non-intrusive inline feedback chip (rejections / animal call) */}
      {status === 'connected' && statusHint && !activeGhost && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 top-14 z-20 flex justify-center px-4"
        >
          <div className="rounded-lg border border-[#52998a]/35 bg-[#1a2224]/90 px-3 py-1.5 text-xs font-medium text-[#f5f2e6] shadow-md backdrop-blur-sm">
            {statusHint}
          </div>
        </div>
      )}

      {/* Ghost Placement / Relocate Destination Banner */}
      {activeGhost && (
        <div className="pointer-events-none fixed inset-x-0 top-14 z-30 flex justify-center px-4">
          <div
            onPointerDown={stopEvent}
            onPointerUp={stopEvent}
            onMouseDown={stopEvent}
            onTouchStart={stopEvent}
            className="pointer-events-auto flex items-center gap-3 rounded-xl border border-[#8ef5d4]/50 bg-[#1a2224]/95 px-3.5 py-2 text-xs text-[#f5f2e6] shadow-lg backdrop-blur-md"
          >
            <span>
              {activeGhost.mode === 'relocate' ? 'Click or tap destination for ' : 'Place '}
              <strong>{activeGhost.label}</strong>
            </span>
            <button
              type="button"
              onClick={handleCancelPlacement}
              className="flex h-7 items-center gap-1 rounded-lg bg-white/10 px-2 text-[#f28482] hover:bg-white/20"
            >
              <X className="h-3.5 w-3.5" />
              <span>Cancel</span>
            </button>
          </div>
        </div>
      )}

      {/* Contextual Action Menu */}
      {menuSelection && !activeGhost && (
        <ActionMenu
          key={`${menuSelection.tx}:${menuSelection.ty}:${menuSelection.animal?.id ?? ''}:${menuSelection.topObject?.id ?? ''}`}
          selection={menuSelection}
          catalog={catalog}
          materials={robotCounts}
          chunkSize={chunkSize}
          tasks={tasks}
          queueCapacity={queueCapacity}
          onEnqueueTask={handleEnqueueTask}
          onAdjustDuration={(taskId, opts) => socketRef.current?.adjustTaskDuration(taskId, opts)}
          onManualMove={(tx, ty) => {
            const ts = tileSizeRef.current;
            socketRef.current?.sendMoveIntent(tx * ts + ts * 0.5, ty * ts + ts * 0.5, false);
            sceneRef.current?.showTileFeedback(tx, ty);
            sceneRef.current?.clearSelection();
          }}
          onStartRelocate={handleStartRelocate}
          onStartBuildPlacement={handleStartBuildPlacement}
          onPreviewGhost={handlePreviewGhost}
          onCallAnimal={handleCallAnimal}
          onInteractAnimal={handleInteractAnimal}
          onClose={handleCloseMenu}
        />
      )}

      {/* Robot, storage and global inventory windows */}
      <InventoryWindows
        panel={panel}
        onClose={() => setPanel(null)}
        inventory={robotInventory}
        containers={containers}
        piles={piles}
        materials={materials}
        items={catalog.items ?? {}}
        colors={catalog.containerColors ?? []}
        pixelIcons={pixelIcons}
        connected={status === 'connected'}
        pileDrag={pileDrag}
        send={(type, fields) => {
          if (!socketRef.current?.inventory(type, fields)) showHint('Not connected');
        }}
        tileAtClient={(x, y) => sceneRef.current?.tileAtClient(x, y) ?? null}
      />

      {/* Always-visible Left-Anchored Compact Task Queue */}
      <CompactTaskQueue
        tasks={tasks}
        queueCapacity={queueCapacity}
        pixelIcons={pixelIcons}
        layout={DEFAULT_QUEUE_HUD_LAYOUT}
        onAdjustDuration={(taskId, opts) => socketRef.current?.adjustTaskDuration(taskId, opts)}
        onReorder={(taskId, direction) => socketRef.current?.reorderTask(taskId, direction)}
        onCancel={(taskId) => socketRef.current?.cancelTask(taskId)}
      />

      {/* Compact Activity History Access */}
      <TaskQueueBar
        history={activityHistory}
        onClearHistory={() => socketRef.current?.clearHistory()}
      />
    </main>
  );
}
