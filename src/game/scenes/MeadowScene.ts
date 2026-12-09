import Phaser from 'phaser';
import {
  buildCssCursorUrls,
  buildPixelIconDataUrls,
  generateAllPixelAssets,
  registerEntityAnimations,
} from '../pixelArt';
import { CONTAINER_TRIM, ITEM_ART, artSize, paintArt, paintStorageBox } from '../itemArt';
import type {
  ContainerData,
  CursorKind,
  Direction,
  EntitySnapshot,
  EntityState,
  GroundType,
  InfrastructureLayer,
  MoveAcceptedMessage,
  PileData,
  PixelIconMap,
  QueueCapacity,
  RecentOutcome,
  SelectionContext,
  StateUpdateMessage,
  TaskItem,
  TaskRejectedMessage,
  WorkTarget,
  WorldDeltaMessage,
  WorldInitMessage,
  WorldObjectData,
} from '../types';

interface VisualEntity {
  id: string;
  kind: EntitySnapshot['kind'];
  textureKey: string;
  sprite: Phaser.GameObjects.Sprite;
  shadow: Phaser.GameObjects.Image;
  authX: number;
  authY: number;
  authVx: number;
  authVy: number;
  waypoints: [number, number][];
  lastAuthAt: number;
  direction: Direction;
  state: EntityState;
  footOffsetY: number;
  carrying?: WorldObjectData | null;
  workTarget?: WorkTarget | null;
}

interface AmbientMote {
  sprite: Phaser.GameObjects.Rectangle;
  baseX: number;
  baseY: number;
  phase: number;
  speed: number;
  radius: number;
}

interface PointerTrack {
  id: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  isTouch: boolean;
  button: number;
  moved: boolean;
  longPressTimer: number | null;
  longPressFired: boolean;
  pileId: string | null;
  pileDragStarted: boolean;
}

interface PileVisual {
  image: Phaser.GameObjects.Image;
  label: Phaser.GameObjects.Text;
}

export interface GhostPlacementSpec {
  mode: 'relocate' | 'build';
  kind: string;
  layer: string;
  label: string;
  edgeSide?: 'n' | 'e' | 's' | 'w';
  objectId?: string;
}

export interface MeadowSceneCallbacks {
  onMoveTo: (tx: number, ty: number, interrupt?: boolean) => void;
  onQuickGather: (tx: number, ty: number, objectId?: string | null) => void;
  onSelect: (context: SelectionContext | null) => void;
  onOpenContextMenu: (context: SelectionContext) => void;
  onDismissMenu: () => void;
  onPlacementConfirm: (tx: number, ty: number, spec: GhostPlacementSpec) => void;
  onCameraFollowChange: (following: boolean) => void;
  onUserInteracted: () => void;
  onAssetsReady?: (icons: PixelIconMap) => void;
  /** Left click or tap on a storage box. */
  onContainerClick?: (containerId: string) => void;
  /** Left click or tap on a pile of dropped items. */
  onPileClick?: (pileId: string) => void;
  /** A pile is being dragged out of the world (the HTML layer follows the pointer). */
  onPileDragStart?: (pileId: string, clientX: number, clientY: number) => void;
  /** A dragged pile was released at this browser point. */
  onPileDrop?: (pileId: string, clientX: number, clientY: number) => void;
}

interface ResolvedWorldIntent {
  cursor: CursorKind;
  action: 'move' | 'gather' | 'select' | 'none';
  tx: number;
  ty: number;
  objectId: string | null;
  harvestableKind: string | null;
  animal: VisualEntity | null;
  topObject: WorldObjectData | null;
}

interface IndicatorSlot {
  container: Phaser.GameObjects.Container;
  bg: Phaser.GameObjects.Graphics;
  toolIcon: Phaser.GameObjects.Image;
  clockIcon: Phaser.GameObjects.Image;
  label: Phaser.GameObjects.Text;
}

interface OutcomeVisual {
  outcome: RecentOutcome;
  startedAt: number;
}

const KIND_TO_TEXTURE: Record<EntitySnapshot['kind'], string> = {
  robot: 'entity_robot',
  maine_coon: 'entity_maine_coon',
  rabbit: 'entity_rabbit',
  bear: 'entity_bear',
};

const KIND_SHADOW_SCALE: Record<EntitySnapshot['kind'], number> = {
  robot: 0.9,
  maine_coon: 0.85,
  rabbit: 0.65,
  bear: 1.35,
};

const SOLID_BIOME_KINDS = new Set(['tree', 'rock', 'berry_bush']);
const SOLID_MANUFACTURED_KINDS = new Set(['workbench', 'stone_lantern', 'storage_box']);
const SOLID_HOST_KINDS = new Set(['wood_table', 'garden_bench', 'display_shelf']);
const HARVESTABLE_OBJECT_KINDS = new Set(['tree', 'rock', 'berry_bush', 'sun_crop']);

function formatCompactDuration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function cursorForHarvestableKind(kind: string): CursorKind {
  if (kind === 'tree') return 'axe';
  if (kind === 'rock') return 'pickaxe';
  if (kind === 'berry_bush' || kind === 'sun_crop') return 'basket';
  if (kind === 'tall_grass') return 'scythe';
  return 'interact';
}

function objectTextureKey(kind: string, edgeSide?: string | null, color?: string): string {
  if (kind === 'storage_box') {
    return `prop_storage_box_${color && CONTAINER_TRIM[color] ? color : 'natural'}`;
  }
  if (kind === 'wood_fence' || kind === 'wood_gate') {
    const isVert = edgeSide === 'e' || edgeSide === 'w';
    return `prop_${kind}_${isVert ? 'v' : 'h'}`;
  }
  return `prop_${kind}`;
}

export class MeadowScene extends Phaser.Scene {
  private callbacks: MeadowSceneCallbacks;
  private worldInitialized = false;
  private pendingInit: WorldInitMessage | null = null;
  private pendingState: StateUpdateMessage | null = null;

  private worldWidthPx = 512;
  private worldHeightPx = 416;
  private mapWidthTiles = 32;
  private mapHeightTiles = 26;
  private tileSize = 16;

  private groundGrid: GroundType[][] = [];
  private worldObjects = new Map<string, WorldObjectData>();
  private objectSprites = new Map<string, Phaser.GameObjects.Image>();

  private waterTiles: Phaser.GameObjects.Image[] = [];
  private waterFrame = 0;
  private waterAnimAccum = 0;

  // Physical storage: box colours and names, and item piles on the ground
  private containers = new Map<string, ContainerData>();
  private piles = new Map<string, PileData>();
  private pileVisuals = new Map<string, PileVisual>();
  private hoverLabel: Phaser.GameObjects.Text | null = null;

  private entities = new Map<string, VisualEntity>();
  private robotId = 'player';
  private carriedSprite: Phaser.GameObjects.Image | null = null;

  // Provisional destination & click ripple markers
  private destMarker: Phaser.GameObjects.Image | null = null;
  private destTile: { tx: number; ty: number } | null = null;
  private clickRipple: Phaser.GameObjects.Image | null = null;
  private clickRippleStart = 0;
  private queuedMoveGraphics: Phaser.GameObjects.Graphics | null = null;
  private rejectGraphics: Phaser.GameObjects.Graphics | null = null;
  private rejectUntil = 0;
  private rejectTile: { tx: number; ty: number } | null = null;
  private acceptPulseGraphics: Phaser.GameObjects.Graphics | null = null;
  private acceptPulseTile: { tx: number; ty: number } | null = null;
  private acceptPulseUntil = 0;

  // Selection & ghost placement
  private selectionGraphics: Phaser.GameObjects.Graphics | null = null;
  private selectedTile: { tx: number; ty: number } | null = null;
  private selectedAnimalId: string | null = null;

  private ghostSpec: GhostPlacementSpec | null = null;
  private ghostSprite: Phaser.GameObjects.Image | null = null;
  private ghostGraphics: Phaser.GameObjects.Graphics | null = null;
  private ghostHoverTile: { tx: number; ty: number } | null = null;
  private ghostShakeUntil = 0;

  // Gravitational field VFX
  private gravityGraphics: Phaser.GameObjects.Graphics | null = null;
  private gravityWasActive = false;
  private gravityMotes: Phaser.GameObjects.Image[] = [];

  // Infrastructure layers
  private infraGraphics: Phaser.GameObjects.Graphics | null = null;
  private activeInfraLayer: InfrastructureLayer = 'world';

  // World-space task & outcome indicators (pooled for zero per-frame allocation)
  private indicatorPool: IndicatorSlot[] = [];
  private outcomePool: IndicatorSlot[] = [];
  private currentTasks: TaskItem[] = [];
  private queueCapacity: QueueCapacity = {
    maxSeconds: 86400,
    usedSeconds: 0,
    remainingSeconds: 86400,
  };
  private seenOutcomes = new Map<string, OutcomeVisual>();

  // Context-sensitive cursor & keyboard Shift tracking
  private cssCursors: Record<CursorKind, string> | null = null;
  private currentCursorKind: CursorKind = 'move';
  private lastAppliedCursorStyle = '';
  private lastPointerScreen = { x: -1, y: -1 };
  private shiftDown = false;
  private keyDownHandler: ((e: KeyboardEvent) => void) | null = null;
  private keyUpHandler: ((e: KeyboardEvent) => void) | null = null;

  private ambientMotes: AmbientMote[] = [];

  // Camera & gestures
  private cameraFollowingRobot = true;
  private minZoom = 2;
  private maxZoom = 6;
  private activePointers = new Map<number, PointerTrack>();
  private pinchStartDist = 0;
  private pinchStartZoom = 3;
  private isPinching = false;
  private menuOpen = false;
  private contextMenuHandler: ((e: MouseEvent) => void) | null = null;

  // Actual measured FPS & CPU frame-time tracking
  private fpsFrames = 0;
  private fpsWindowStart = 0;
  private measuredFps = 60;
  private updateCpuAccum = 0;
  private metricsCache = {
    fps: 60,
    updateCpuMs: 0,
    zoom: 3,
    scrollX: 0,
    scrollY: 0,
    followingRobot: true,
    entityCount: 0,
    cursorKind: 'move' as CursorKind,
    hoverTx: -1,
    hoverTy: -1,
  };

  constructor(callbacks: MeadowSceneCallbacks) {
    super({ key: 'MeadowScene' });
    this.callbacks = callbacks;
  }

  public create(): void {
    generateAllPixelAssets(this);
    this.createStorageTextures();
    registerEntityAnimations(this);
    this.cssCursors = buildCssCursorUrls(this);
    this.callbacks.onAssetsReady?.(buildPixelIconDataUrls(this));

    // Enable extra pointer for pinch-to-zoom on touch devices
    this.input.addPointer(1);

    // Suppress native context menu over the game canvas only
    this.contextMenuHandler = (e: MouseEvent) => {
      e.preventDefault();
    };
    this.game.canvas.addEventListener('contextmenu', this.contextMenuHandler);

    this.keyDownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && !this.shiftDown) {
        this.shiftDown = true;
        this.refreshCursorAtLastPointer();
      }
    };
    this.keyUpHandler = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && this.shiftDown) {
        this.shiftDown = false;
        this.refreshCursorAtLastPointer();
      }
    };
    window.addEventListener('keydown', this.keyDownHandler);
    window.addEventListener('keyup', this.keyUpHandler);

    this.destMarker = this.add.image(-100, -100, 'fx_tap_ring');
    this.destMarker.setVisible(false);
    this.destMarker.setDepth(500);

    this.clickRipple = this.add.image(-100, -100, 'fx_tap_ring');
    this.clickRipple.setVisible(false);
    this.clickRipple.setDepth(501);

    this.queuedMoveGraphics = this.add.graphics();
    this.queuedMoveGraphics.setDepth(499);

    this.selectionGraphics = this.add.graphics();
    this.selectionGraphics.setDepth(490);

    this.ghostGraphics = this.add.graphics();
    this.ghostGraphics.setDepth(492);

    this.ghostSprite = this.add.image(-100, -100, 'prop_stone_paving');
    this.ghostSprite.setVisible(false);
    this.ghostSprite.setAlpha(0.68);
    this.ghostSprite.setDepth(495);

    this.rejectGraphics = this.add.graphics();
    this.rejectGraphics.setDepth(505);

    this.acceptPulseGraphics = this.add.graphics();
    this.acceptPulseGraphics.setDepth(506);

    this.infraGraphics = this.add.graphics();
    this.infraGraphics.setDepth(450);

    this.gravityGraphics = this.add.graphics();
    this.gravityGraphics.setDepth(520);

    for (let i = 0; i < 6; i++) {
      const mote = this.add.image(-100, -100, 'fx_gravity_mote');
      mote.setVisible(false);
      mote.setDepth(525);
      this.gravityMotes.push(mote);
    }

    this.hoverLabel = this.add.text(-100, -100, '', {
      fontFamily: '"Pixelify Sans", monospace',
      fontSize: '10px',
      color: '#fff6d6',
      backgroundColor: '#1c2326e6',
      padding: { x: 3, y: 1 },
      resolution: 4,
    });
    this.hoverLabel.setOrigin(0.5, 1);
    this.hoverLabel.setScale(0.5);
    this.hoverLabel.setDepth(640);
    this.hoverLabel.setVisible(false);

    this.initIndicatorPools();
    this.setupInputHandlers();
    this.scale.on('resize', this.handleResize, this);

    this.fpsWindowStart = performance.now();
    this.fpsFrames = 0;

    if (this.pendingInit) {
      const initMsg = this.pendingInit;
      this.pendingInit = null;
      this.applyWorldInit(initMsg);
    }
  }

  private initIndicatorPools(): void {
    const createSlot = (depth: number): IndicatorSlot => {
      const bg = this.add.graphics();
      const toolIcon = this.add.image(0, 0, 'cursor_axe');
      const clockIcon = this.add.image(0, 0, 'fx_clock');
      const label = this.add.text(0, 0, '', {
        fontFamily: 'monospace',
        fontSize: '10px',
        color: '#f5f2e6',
        resolution: 2,
      });
      label.setOrigin(0, 0.5);
      const container = this.add.container(-200, -200, [bg, toolIcon, clockIcon, label]);
      container.setDepth(depth);
      container.setVisible(false);
      return { container, bg, toolIcon, clockIcon, label };
    };

    for (let i = 0; i < 32; i++) {
      this.indicatorPool.push(createSlot(610));
    }
    for (let i = 0; i < 6; i++) {
      this.outcomePool.push(createSlot(620));
    }
  }

  public shutdown(): void {
    if (this.contextMenuHandler && this.game?.canvas) {
      this.game.canvas.removeEventListener('contextmenu', this.contextMenuHandler);
    }
    if (this.keyDownHandler) {
      window.removeEventListener('keydown', this.keyDownHandler);
    }
    if (this.keyUpHandler) {
      window.removeEventListener('keyup', this.keyUpHandler);
    }
  }

  private setupInputHandlers(): void {
    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (!this.worldInitialized) return;
      this.callbacks.onUserInteracted();

      const track: PointerTrack = {
        id: pointer.id,
        startX: pointer.x,
        startY: pointer.y,
        lastX: pointer.x,
        lastY: pointer.y,
        isTouch: pointer.wasTouch,
        button: pointer.button,
        moved: false,
        longPressTimer: null,
        longPressFired: false,
        pileId: null,
        pileDragStarted: false,
      };

      this.activePointers.set(pointer.id, track);

      // A press on a pile of dropped items may become a drag into LuxBot's inventory
      if ((pointer.wasTouch || pointer.button === 0) && !this.menuOpen && !this.ghostSpec) {
        const { worldX, worldY } = this.screenToTile(pointer.x, pointer.y);
        track.pileId = this.findPileAtWorld(worldX, worldY)?.id ?? null;
      }

      if (pointer.wasTouch) {
        if (this.activePointers.size >= 2) {
          // Enter pinch mode: cancel any pending long-press
          this.isPinching = true;
          for (const p of this.activePointers.values()) {
            if (p.longPressTimer !== null) {
              window.clearTimeout(p.longPressTimer);
              p.longPressTimer = null;
            }
            p.moved = true;
          }
          const pts = Array.from(this.activePointers.values());
          this.pinchStartDist = Math.hypot(pts[1].lastX - pts[0].lastX, pts[1].lastY - pts[0].lastY);
          this.pinchStartZoom = this.cameras.main.zoom;
        } else if (!this.menuOpen && !this.ghostSpec) {
          // Arm long press for touch contextual menu
          track.longPressTimer = window.setTimeout(() => {
            const current = this.activePointers.get(pointer.id);
            if (!current || current.moved || this.isPinching) return;
            current.longPressFired = true;
            this.handleContextMenuAtScreen(current.lastX, current.lastY);
          }, 420);
        }
      }
    });

    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      if (!this.worldInitialized) return;

      if (!pointer.wasTouch) {
        this.lastPointerScreen.x = pointer.x;
        this.lastPointerScreen.y = pointer.y;
        const evShift = Boolean((pointer.event as MouseEvent | undefined)?.shiftKey);
        if (evShift !== this.shiftDown) {
          this.shiftDown = evShift;
        }
        this.updateHoverCursorAtScreen(pointer.x, pointer.y);
      }

      // Hover ghost preview on mouse move even when no button is held
      if (this.ghostSpec && !pointer.wasTouch && !pointer.isDown) {
        const { tx, ty } = this.screenToTile(pointer.x, pointer.y);
        if (!this.ghostHoverTile || this.ghostHoverTile.tx !== tx || this.ghostHoverTile.ty !== ty) {
          this.ghostHoverTile = { tx, ty };
          this.redrawGhostPreview();
        }
      }

      const track = this.activePointers.get(pointer.id);
      if (!track) return;

      const dx = pointer.x - track.lastX;
      const dy = pointer.y - track.lastY;
      track.lastX = pointer.x;
      track.lastY = pointer.y;

      const totalDist = Math.hypot(pointer.x - track.startX, pointer.y - track.startY);
      if (totalDist > 8) {
        track.moved = true;
        if (track.longPressTimer !== null) {
          window.clearTimeout(track.longPressTimer);
          track.longPressTimer = null;
        }
      }

      if (track.pileId) {
        if (track.moved && !track.pileDragStarted && !this.isPinching) {
          track.pileDragStarted = true;
          const ev = pointer.event as PointerEvent | MouseEvent | undefined;
          this.callbacks.onPileDragStart?.(track.pileId, ev?.clientX ?? pointer.x, ev?.clientY ?? pointer.y);
        }
        if (track.pileDragStarted) return; // the HTML drag layer follows the pointer, not the camera
      }

      // Pinch zoom (2 touch pointers)
      if (this.isPinching && this.activePointers.size >= 2) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[1].lastX - pts[0].lastX, pts[1].lastY - pts[0].lastY);
        if (this.pinchStartDist > 10) {
          const ratio = dist / this.pinchStartDist;
          const stepDelta = Math.round(Math.log(ratio) / Math.log(1.28));
          const targetZoom = Phaser.Math.Clamp(this.pinchStartZoom + stepDelta, this.minZoom, this.maxZoom);
          const midX = (pts[0].lastX + pts[1].lastX) * 0.5;
          const midY = (pts[0].lastY + pts[1].lastY) * 0.5;
          if (targetZoom !== this.cameras.main.zoom) {
            this.zoomTowardScreenPoint(targetZoom, midX, midY);
          }
        }
        return;
      }

      // Camera panning: Middle mouse drag, Right mouse drag (>8px), or single-finger touch drag (>8px)
      const isMousePan = !track.isTouch && (track.button === 1 || (track.button === 2 && track.moved));
      const isTouchPan = track.isTouch && track.moved && this.activePointers.size === 1;

      if (isMousePan || isTouchPan) {
        this.panCameraByScreenDelta(dx, dy);
      }
    });

    // Releasing a dragged pile, over the canvas or over an HTML window above it
    const finishPileDrag = (pointer: Phaser.Input.Pointer): boolean => {
      const track = this.activePointers.get(pointer.id);
      if (!track?.pileId || !track.pileDragStarted) return false;
      if (track.longPressTimer !== null) window.clearTimeout(track.longPressTimer);
      this.activePointers.delete(pointer.id);
      if (this.activePointers.size < 2) this.isPinching = false;
      const ev = pointer.event as PointerEvent | MouseEvent | undefined;
      this.callbacks.onPileDrop?.(track.pileId, ev?.clientX ?? pointer.x, ev?.clientY ?? pointer.y);
      return true;
    };
    this.input.on('pointerupoutside', (pointer: Phaser.Input.Pointer) => {
      if (!finishPileDrag(pointer)) {
        const track = this.activePointers.get(pointer.id);
        if (track?.longPressTimer !== null && track?.longPressTimer !== undefined) window.clearTimeout(track.longPressTimer);
        this.activePointers.delete(pointer.id);
        if (this.activePointers.size < 2) this.isPinching = false;
      }
    });

    this.input.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (finishPileDrag(pointer)) return;
      const track = this.activePointers.get(pointer.id);
      if (track?.longPressTimer !== null && track?.longPressTimer !== undefined) {
        window.clearTimeout(track.longPressTimer);
        track.longPressTimer = null;
      }
      this.activePointers.delete(pointer.id);

      if (this.activePointers.size < 2) {
        this.isPinching = false;
      }

      if (!this.worldInitialized || !track) return;

      // Ignore release after pan, pinch, or long-press
      if (track.moved || track.longPressFired) return;

      // Desktop right-click -> contextual menu (no movement!)
      if (!track.isTouch && track.button === 2) {
        this.handleContextMenuAtScreen(pointer.x, pointer.y);
        return;
      }

      // Ignore non-left desktop buttons (e.g. middle click without drag)
      if (!track.isTouch && track.button !== 0) return;

      // If contextual menu is open, clicking outside dismisses it without propagating to world
      if (this.menuOpen) {
        this.callbacks.onDismissMenu();
        return;
      }

      // If ghost placement / relocate mode is active, tap/click confirms placement
      if (this.ghostSpec) {
        const { tx, ty } = this.screenToTile(pointer.x, pointer.y);
        this.ghostHoverTile = { tx, ty };
        if (this.canPlaceLocally(this.ghostSpec, tx, ty)) {
          this.callbacks.onPlacementConfirm(tx, ty, this.ghostSpec);
        } else {
          this.ghostShakeUntil = performance.now() + 260;
          this.redrawGhostPreview();
        }
        return;
      }

      const shiftHeld =
        this.shiftDown || Boolean((pointer.event as MouseEvent | undefined)?.shiftKey);
      this.handlePrimaryTapOrClick(pointer.x, pointer.y, shiftHeld);
    });

    this.input.on('pointercancel', (pointer: Phaser.Input.Pointer) => {
      const track = this.activePointers.get(pointer.id);
      if (track?.longPressTimer !== null && track?.longPressTimer !== undefined) {
        window.clearTimeout(track.longPressTimer);
      }
      this.activePointers.delete(pointer.id);
      if (this.activePointers.size < 2) {
        this.isPinching = false;
      }
    });

    // Desktop mouse wheel zoom toward cursor
    this.input.on(
      'wheel',
      (pointer: Phaser.Input.Pointer, _currentlyOver: unknown[], _dx: number, dy: number) => {
        if (!this.worldInitialized || dy === 0) return;
        const deltaZoom = dy < 0 ? 1 : -1;
        const nextZoom = Phaser.Math.Clamp(this.cameras.main.zoom + deltaZoom, this.minZoom, this.maxZoom);
        if (nextZoom !== this.cameras.main.zoom) {
          this.zoomTowardScreenPoint(nextZoom, pointer.x, pointer.y);
        }
      }
    );
  }

  private isGatherLimitBlocked(
    harvestableKind: string,
    objectId: string | null,
    tx: number,
    ty: number
  ): boolean {
    if (this.queueCapacity.remainingSeconds > 0.01) return false;
    // If 24h capacity is exhausted, check if last task is an extendable quick gather on this exact resource
    const lastTask = this.currentTasks[this.currentTasks.length - 1];
    if (!lastTask || lastTask.type !== 'gather') return true;
    const sameObj = objectId ? lastTask.objectId === objectId : lastTask.tx === tx && lastTask.ty === ty;
    return !(sameObj && lastTask.targetResource === harvestableKind);
  }

  private resolveHoverIntent(
    screenX: number,
    screenY: number,
    shiftHeld: boolean
  ): ResolvedWorldIntent {
    const { tx, ty, worldX, worldY } = this.screenToTile(screenX, screenY);

    if (this.ghostSpec) {
      const valid = this.canPlaceLocally(this.ghostSpec, tx, ty);
      return {
        cursor: valid ? 'interact' : 'unavailable',
        action: 'none',
        tx,
        ty,
        objectId: null,
        harvestableKind: null,
        animal: null,
        topObject: null,
      };
    }

    // Shift + Left-Click shows movement arrow over traversable ground; only executes when idle
    if (shiftHeld) {
      const ground: GroundType = this.groundGrid[ty]?.[tx] ?? 'grass';
      if (ground === 'water' && !this.isTileLocallyWalkable(tx, ty)) {
        return {
          cursor: 'unavailable',
          action: 'none',
          tx,
          ty,
          objectId: null,
          harvestableKind: null,
          animal: null,
          topObject: null,
        };
      }
      return {
        cursor: 'move',
        action: 'move',
        tx,
        ty,
        objectId: null,
        harvestableKind: null,
        animal: null,
        topObject: null,
      };
    }

    const hitAnimal = this.findAnimalAtWorld(worldX, worldY);
    if (hitAnimal) {
      return {
        cursor: 'interact',
        action: 'select',
        tx,
        ty,
        objectId: null,
        harvestableKind: null,
        animal: hitAnimal,
        topObject: null,
      };
    }

    const objs = this.getObjectsAtTile(tx, ty);
    const topObject = this.pickTopObject(objs);
    if (topObject) {
      if (HARVESTABLE_OBJECT_KINDS.has(topObject.kind)) {
        const blocked = this.isGatherLimitBlocked(topObject.kind, topObject.id, topObject.tx, topObject.ty);
        return {
          cursor: blocked ? 'unavailable' : cursorForHarvestableKind(topObject.kind),
          action: 'gather',
          tx: topObject.tx,
          ty: topObject.ty,
          objectId: topObject.id,
          harvestableKind: topObject.kind,
          animal: null,
          topObject,
        };
      }
      return {
        cursor: topObject.kind === 'workbench' ? 'workbench' : 'interact',
        action: 'select',
        tx,
        ty,
        objectId: topObject.id,
        harvestableKind: null,
        animal: null,
        topObject,
      };
    }

    const ground: GroundType = this.groundGrid[ty]?.[tx] ?? 'grass';
    if (ground === 'tall_grass') {
      const blocked = this.isGatherLimitBlocked('tall_grass', null, tx, ty);
      return {
        cursor: blocked ? 'unavailable' : 'scythe',
        action: 'gather',
        tx,
        ty,
        objectId: null,
        harvestableKind: 'tall_grass',
        animal: null,
        topObject: null,
      };
    }

    if (ground === 'water') {
      // Water collection is not yet supported on unbridged water
      return {
        cursor: 'unavailable',
        action: 'none',
        tx,
        ty,
        objectId: null,
        harvestableKind: null,
        animal: null,
        topObject: null,
      };
    }

    // Empty traversable ground: ALWAYS display the normal movement arrow cursor
    return {
      cursor: 'move',
      action: 'move',
      tx,
      ty,
      objectId: null,
      harvestableKind: null,
      animal: null,
      topObject: null,
    };
  }

  private refreshCursorAtLastPointer(): void {
    if (!this.worldInitialized || this.lastPointerScreen.x < 0) return;
    this.updateHoverCursorAtScreen(this.lastPointerScreen.x, this.lastPointerScreen.y);
  }

  private updateHoverCursorAtScreen(screenX: number, screenY: number): void {
    if (this.menuOpen) {
      this.applyCanvasCursor('move');
      return;
    }
    const intent = this.resolveHoverIntent(screenX, screenY, this.shiftDown);
    this.metricsCache.hoverTx = intent.tx;
    this.metricsCache.hoverTy = intent.ty;
    this.applyCanvasCursor(intent.cursor);
    this.updateHoverLabel(screenX, screenY, intent.topObject);
  }

  private itemName(item: string | null, qty: number): string {
    const meta = this.itemCatalog[item ?? ''];
    if (!meta) return item ?? '';
    return qty === 1 ? meta.label : meta.plural;
  }

  private updateHoverLabel(screenX: number, screenY: number, topObject: WorldObjectData | null): void {
    if (!this.hoverLabel) return;
    const { worldX, worldY } = this.screenToTile(screenX, screenY);
    const pile = this.findPileAtWorld(worldX, worldY);
    let text = '';
    let x = 0;
    let y = 0;
    if (pile) {
      text = `${this.itemName(pile.item, pile.qty)} ×${pile.qty}`;
      x = pile.tx * this.tileSize + this.tileSize / 2;
      y = pile.ty * this.tileSize + 2;
    } else if (topObject?.kind === 'storage_box') {
      text = this.containers.get(topObject.id)?.name ?? topObject.label;
      x = topObject.tx * this.tileSize + this.tileSize / 2;
      y = topObject.ty * this.tileSize - 1;
    }
    if (!text) {
      this.hoverLabel.setVisible(false);
      return;
    }
    if (this.hoverLabel.text !== text) this.hoverLabel.setText(text);
    this.hoverLabel.setPosition(Math.round(x), Math.round(y));
    this.hoverLabel.setVisible(true);
  }

  private itemCatalog: Record<string, { label: string; plural: string }> = {};

  public setItemCatalog(items: Record<string, { label: string; plural: string }> | undefined): void {
    this.itemCatalog = items ?? {};
  }

  /** Box colours and names, and dropped piles, from the server's inventory payload. */
  public setStorageState(containers: ContainerData[], piles: PileData[]): void {
    if (!this.worldInitialized) return; // world:init carries the same data
    let coloursChanged = false;
    const next = new Map(containers.map((c) => [c.id, c]));
    for (const c of containers) {
      if (this.containers.get(c.id)?.color !== c.color) coloursChanged = true;
    }
    this.containers = next;
    if (coloursChanged) {
      for (const [id, spr] of this.objectSprites.entries()) {
        const obj = this.worldObjects.get(id);
        if (obj?.kind === 'storage_box') {
          spr.setTexture(objectTextureKey(obj.kind, obj.edgeSide, next.get(id)?.color));
        }
      }
    }

    this.piles = new Map(piles.filter((p) => p.item && p.qty > 0).map((p) => [p.id, p]));
    for (const [id, vis] of this.pileVisuals.entries()) {
      if (!this.piles.has(id)) {
        vis.image.destroy();
        vis.label.destroy();
        this.pileVisuals.delete(id);
      }
    }
    const perTile = new Map<string, number>();
    for (const pile of this.piles.values()) {
      const key = `${pile.tx},${pile.ty}`;
      const idx = perTile.get(key) ?? 0;
      perTile.set(key, idx + 1);
      let vis = this.pileVisuals.get(pile.id);
      const texKey = `item_${pile.item}`;
      if (!vis) {
        const image = this.add.image(0, 0, this.textures.exists(texKey) ? texKey : 'item_logs');
        const label = this.add.text(0, 0, '', {
          fontFamily: '"Pixelify Sans", monospace',
          fontSize: '10px',
          color: '#fff6d6',
          stroke: '#1c2326',
          strokeThickness: 3,
          resolution: 4,
        });
        label.setOrigin(1, 1);
        label.setScale(0.5);
        vis = { image, label };
        this.pileVisuals.set(pile.id, vis);
      } else if (vis.image.texture.key !== texKey && this.textures.exists(texKey)) {
        vis.image.setTexture(texKey);
      }
      const ox = (idx % 3) * 3 - 3;
      const oy = -Math.floor(idx / 3) * 3 - (idx % 3 === 1 ? 1 : 0);
      const cx = pile.tx * this.tileSize + this.tileSize / 2 + ox;
      const cy = pile.ty * this.tileSize + this.tileSize / 2 + 2 + oy;
      vis.image.setPosition(cx, cy);
      vis.image.setDepth(cy - 6);
      vis.label.setText(String(pile.qty));
      vis.label.setPosition(cx + 7, cy + 6);
      vis.label.setDepth(cy - 5);
    }
    this.refreshCursorAtLastPointer();
  }

  private findPileAtWorld(worldX: number, worldY: number): PileData | null {
    let best: PileData | null = null;
    let bestDist = Infinity;
    for (const pile of this.piles.values()) {
      const vis = this.pileVisuals.get(pile.id);
      const px = vis ? vis.image.x : pile.tx * this.tileSize + this.tileSize / 2;
      const py = vis ? vis.image.y : pile.ty * this.tileSize + this.tileSize / 2;
      const d = Math.hypot(worldX - px, worldY - py);
      if (d <= 7 && d < bestDist) {
        best = pile;
        bestDist = d;
      }
    }
    return best;
  }

  /** The tile under a browser (client) point, or null if it is outside the game canvas. */
  public tileAtClient(clientX: number, clientY: number): { tx: number; ty: number } | null {
    if (!this.worldInitialized || !this.game?.canvas) return null;
    const rect = this.game.canvas.getBoundingClientRect();
    if (clientX < rect.left || clientY < rect.top || clientX > rect.right || clientY > rect.bottom) return null;
    const sx = ((clientX - rect.left) / rect.width) * this.scale.width;
    const sy = ((clientY - rect.top) / rect.height) * this.scale.height;
    const { tx, ty } = this.screenToTile(sx, sy);
    return { tx, ty };
  }

  /** LuxBot's current tile, from the smoothed sprite position. */
  public robotTile(): { tx: number; ty: number } | null {
    const robot = this.entities.get(this.robotId);
    if (!robot) return null;
    return { tx: Math.floor(robot.authX / this.tileSize), ty: Math.floor(robot.authY / this.tileSize) };
  }

  private createStorageTextures(): void {
    for (const color of Object.keys(CONTAINER_TRIM)) {
      const key = `prop_storage_box_${color}`;
      if (this.textures.exists(key)) continue;
      const tex = this.textures.createCanvas(key, 16, 16);
      const ctx = tex?.getContext();
      if (!tex || !ctx) continue;
      ctx.imageSmoothingEnabled = false;
      paintStorageBox(ctx, color);
      tex.refresh();
    }
    for (const [item, art] of Object.entries(ITEM_ART)) {
      const key = `item_${item}`;
      if (this.textures.exists(key)) continue;
      const { w, h } = artSize(art);
      const tex = this.textures.createCanvas(key, w, h);
      const ctx = tex?.getContext();
      if (!tex || !ctx) continue;
      ctx.imageSmoothingEnabled = false;
      paintArt(ctx, art);
      tex.refresh();
    }
  }

  private applyCanvasCursor(kind: CursorKind): void {
    this.currentCursorKind = kind;
    this.metricsCache.cursorKind = kind;
    if (!this.cssCursors || !this.game?.canvas) return;
    const nextStyle = this.cssCursors[kind] ?? 'pointer';
    if (nextStyle !== this.lastAppliedCursorStyle) {
      this.lastAppliedCursorStyle = nextStyle;
      this.game.canvas.style.cursor = nextStyle;
    }
  }

  private handlePrimaryTapOrClick(screenX: number, screenY: number, shiftHeld: boolean): void {
    if (!shiftHeld) {
      const { worldX, worldY } = this.screenToTile(screenX, screenY);
      const pile = this.findPileAtWorld(worldX, worldY);
      if (pile && this.callbacks.onPileClick) {
        this.callbacks.onPileClick(pile.id);
        return;
      }
    }
    const intent = this.resolveHoverIntent(screenX, screenY, shiftHeld);

    if (!shiftHeld && intent.topObject?.kind === 'storage_box' && this.callbacks.onContainerClick) {
      this.selectedAnimalId = null;
      this.selectedTile = { tx: intent.topObject.tx, ty: intent.topObject.ty };
      this.redrawSelectionBox();
      this.callbacks.onContainerClick(intent.topObject.id);
      return;
    }

    if (shiftHeld) {
      if (intent.action === 'move' && this.isTileLocallyWalkable(intent.tx, intent.ty)) {
        if (this.currentTasks.length > 0) {
          // Occupied: show subtle ripple acknowledgement only without interrupting work or showing errors
          this.playClickRipple(intent.tx, intent.ty);
          return;
        }
        this.selectedAnimalId = null;
        this.selectedTile = null;
        this.redrawSelectionBox();
        this.callbacks.onSelect(null);
        this.playClickRipple(intent.tx, intent.ty);
        this.issueProvisionalMove(intent.tx, intent.ty, false);
      }
      return;
    }

    if (intent.action === 'gather') {
      this.selectedAnimalId = null;
      this.selectedTile = { tx: intent.tx, ty: intent.ty };
      this.redrawSelectionBox();
      this.pulseAcceptTile(intent.tx, intent.ty);
      this.callbacks.onSelect(null);
      this.callbacks.onQuickGather(intent.tx, intent.ty, intent.objectId);
      return;
    }

    if (intent.action === 'select') {
      this.selectedAnimalId = intent.animal ? intent.animal.id : null;
      this.selectedTile = intent.animal ? null : { tx: intent.tx, ty: intent.ty };
      this.redrawSelectionBox();
      const ctx = this.buildSelectionContext(
        intent.tx,
        intent.ty,
        screenX,
        screenY,
        intent.animal
      );
      this.callbacks.onSelect(ctx);
      return;
    }

    if (intent.action === 'move' && this.isTileLocallyWalkable(intent.tx, intent.ty)) {
      this.playClickRipple(intent.tx, intent.ty);
      if (this.currentTasks.length > 0) {
        // Robot has active or queued work: acknowledge click visually without moving, queuing, or showing an error
        return;
      }
      this.selectedAnimalId = null;
      this.selectedTile = null;
      this.redrawSelectionBox();
      this.callbacks.onSelect(null);
      this.issueProvisionalMove(intent.tx, intent.ty, false);
      return;
    }

    // Clicking non-walkable water while occupied does nothing silently
    if (this.currentTasks.length > 0) {
      return;
    }

    // Unbridged pond water while idle -> brief subtle select without moving
    this.selectedAnimalId = null;
    this.selectedTile = { tx: intent.tx, ty: intent.ty };
    this.redrawSelectionBox();
    this.rejectTile = { tx: intent.tx, ty: intent.ty };
    this.rejectUntil = performance.now() + 260;
    const ctx = this.buildSelectionContext(intent.tx, intent.ty, screenX, screenY, null);
    this.callbacks.onSelect(ctx);
  }

  private handleContextMenuAtScreen(screenX: number, screenY: number): void {
    const { tx, ty, worldX, worldY } = this.screenToTile(screenX, screenY);
    const hitAnimal = this.findAnimalAtWorld(worldX, worldY);
    this.selectedAnimalId = hitAnimal ? hitAnimal.id : null;
    this.selectedTile = hitAnimal ? null : { tx, ty };
    this.redrawSelectionBox();

    const ctx = this.buildSelectionContext(tx, ty, screenX, screenY, hitAnimal);
    this.callbacks.onOpenContextMenu(ctx);
  }

  private buildSelectionContext(
    tx: number,
    ty: number,
    screenX: number,
    screenY: number,
    animalEntity: VisualEntity | null
  ): SelectionContext {
    const objs = this.getObjectsAtTile(tx, ty);
    const topObject = this.pickTopObject(objs);
    const ground: GroundType = this.groundGrid[ty]?.[tx] ?? 'grass';
    const animalSnap: EntitySnapshot | null = animalEntity
      ? {
          id: animalEntity.id,
          kind: animalEntity.kind,
          name:
            animalEntity.kind === 'maine_coon'
              ? 'Maine Coon'
              : animalEntity.kind === 'rabbit'
              ? 'Rabbit'
              : 'Bear',
          x: animalEntity.authX,
          y: animalEntity.authY,
          direction: animalEntity.direction,
          state: animalEntity.state,
          targetX: null,
          targetY: null,
        }
      : null;

    const harvestableKind =
      topObject && HARVESTABLE_OBJECT_KINDS.has(topObject.kind)
        ? topObject.kind
        : !topObject && ground === 'tall_grass'
        ? 'tall_grass'
        : null;

    return {
      tx,
      ty,
      ground,
      objects: objs,
      topObject,
      animal: animalSnap,
      harvestableKind,
      screenX,
      screenY,
    };
  }

  private findAnimalAtWorld(worldX: number, worldY: number): VisualEntity | null {
    for (const entity of this.entities.values()) {
      if (entity.kind === 'robot') continue;
      const dx = worldX - entity.sprite.x;
      const dy = worldY - (entity.sprite.y - 6);
      if (Math.hypot(dx, dy) <= 11) {
        return entity;
      }
    }
    return null;
  }

  private screenToTile(screenX: number, screenY: number): {
    tx: number;
    ty: number;
    worldX: number;
    worldY: number;
  } {
    const cam = this.cameras.main;
    const worldX = cam.scrollX + cam.width * 0.5 + (screenX - cam.width * 0.5) / cam.zoom;
    const worldY = cam.scrollY + cam.height * 0.5 + (screenY - cam.height * 0.5) / cam.zoom;
    const tx = Phaser.Math.Clamp(Math.floor(worldX / this.tileSize), 0, this.mapWidthTiles - 1);
    const ty = Phaser.Math.Clamp(Math.floor(worldY / this.tileSize), 0, this.mapHeightTiles - 1);
    return { tx, ty, worldX, worldY };
  }

  private panCameraByScreenDelta(dx: number, dy: number): void {
    const cam = this.cameras.main;
    if (this.cameraFollowingRobot) {
      this.cameraFollowingRobot = false;
      this.callbacks.onCameraFollowChange(false);
    }
    cam.scrollX -= dx / cam.zoom;
    cam.scrollY -= dy / cam.zoom;
    this.clampCameraScroll();
  }

  private zoomTowardScreenPoint(nextZoom: number, screenX: number, screenY: number): void {
    const cam = this.cameras.main;
    const oldZoom = cam.zoom;
    if (oldZoom === nextZoom) return;
    if (
      this.cameraFollowingRobot &&
      Math.hypot(screenX - cam.width * 0.5, screenY - cam.height * 0.5) > 20
    ) {
      this.cameraFollowingRobot = false;
      this.callbacks.onCameraFollowChange(false);
    }
    const factor = 1 / oldZoom - 1 / nextZoom;
    cam.scrollX += (screenX - cam.width * 0.5) * factor;
    cam.scrollY += (screenY - cam.height * 0.5) * factor;
    cam.setZoom(nextZoom);
    this.clampCameraScroll();
  }

  private clampCameraScroll(): void {
    const cam = this.cameras.main;
    const halfViewW = cam.width / (2 * cam.zoom);
    const halfViewH = cam.height / (2 * cam.zoom);
    const centerMinX = halfViewW;
    const centerMaxX = Math.max(halfViewW, this.worldWidthPx - halfViewW);
    const centerMinY = halfViewH;
    const centerMaxY = Math.max(halfViewH, this.worldHeightPx - halfViewH);

    // Clamp via centerOn bounds math
    const currentCenterX = cam.scrollX + cam.width * 0.5;
    const currentCenterY = cam.scrollY + cam.height * 0.5;
    const clampedX = Phaser.Math.Clamp(currentCenterX, centerMinX, centerMaxX);
    const clampedY = Phaser.Math.Clamp(currentCenterY, centerMinY, centerMaxY);
    cam.scrollX = clampedX - cam.width * 0.5;
    cam.scrollY = clampedY - cam.height * 0.5;
  }

  public recenterOnRobot(): void {
    this.cameraFollowingRobot = true;
    this.callbacks.onCameraFollowChange(true);
  }

  public setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    if (!open) {
      this.refreshCursorAtLastPointer();
    }
  }

  public setGhostPlacement(
    spec: GhostPlacementSpec | null,
    initialTile?: { tx: number; ty: number } | null
  ): void {
    this.ghostSpec = spec;
    if (!spec) {
      this.ghostHoverTile = null;
      if (this.ghostSprite) this.ghostSprite.setVisible(false);
      this.ghostGraphics?.clear();
    } else {
      if (initialTile) {
        this.ghostHoverTile = { ...initialTile };
      } else if (this.selectedTile) {
        this.ghostHoverTile = { ...this.selectedTile };
      }
      this.redrawGhostPreview();
    }
    this.redrawSelectionBox();
  }

  public setInfrastructureLayer(layer: InfrastructureLayer): void {
    this.activeInfraLayer = layer;
    this.redrawInfraOverlay();
  }

  public clearSelection(): void {
    this.selectedTile = null;
    this.selectedAnimalId = null;
    this.redrawSelectionBox();
  }

  public showTileFeedback(tx: number, ty: number): void {
    this.pulseAcceptTile(tx, ty);
  }

  private pulseAcceptTile(tx: number, ty: number): void {
    this.acceptPulseTile = { tx, ty };
    this.acceptPulseUntil = performance.now() + 260;
  }

  private issueProvisionalMove(tx: number, ty: number, interrupt = false): void {
    this.destTile = { tx, ty };
    this.pulseDestMarker(tx, ty);
    this.callbacks.onMoveTo(tx, ty, interrupt);
  }

  private pulseDestMarker(tx: number, ty: number): void {
    if (!this.destMarker) return;
    const wx = tx * this.tileSize + this.tileSize / 2;
    const wy = ty * this.tileSize + this.tileSize / 2;
    this.destMarker.setPosition(wx, wy);
    this.destMarker.setScale(0.75);
    this.destMarker.setAlpha(0.95);
    this.destMarker.setVisible(true);
  }

  private playClickRipple(tx: number, ty: number): void {
    if (!this.clickRipple) return;
    const wx = tx * this.tileSize + this.tileSize / 2;
    const wy = ty * this.tileSize + this.tileSize / 2;
    this.clickRipple.setPosition(wx, wy);
    this.clickRipple.setScale(0.55);
    this.clickRipple.setAlpha(0.95);
    this.clickRipple.setVisible(true);
    this.clickRippleStart = performance.now();
  }

  public syncTaskVisuals(
    tasks: TaskItem[],
    recentOutcomes: RecentOutcome[],
    queueCapacity?: QueueCapacity
  ): void {
    const hadTasks = this.currentTasks.length > 0;
    this.currentTasks = tasks;
    const hasTasksNow = tasks.length > 0;
    if (queueCapacity) {
      this.queueCapacity = queueCapacity;
    }

    if (hasTasksNow && this.destMarker?.visible) {
      this.destMarker.setVisible(false);
      this.destTile = null;
    }
    if (hadTasks !== hasTasksNow) {
      this.refreshCursorAtLastPointer();
    }

    const now = performance.now();
    for (const outcome of recentOutcomes) {
      if (outcome.type === 'move' && outcome.status === 'completed') continue;
      if (!this.seenOutcomes.has(outcome.id)) {
        this.seenOutcomes.set(outcome.id, { outcome, startedAt: now });
      }
    }
    this.redrawQueuedMoveMarkers(tasks);
    this.refreshTaskBadges();
  }

  private redrawQueuedMoveMarkers(tasks: TaskItem[]): void {
    if (!this.queuedMoveGraphics) return;
    this.queuedMoveGraphics.clear();
    const ts = this.tileSize;
    for (const t of tasks) {
      if (t.type !== 'move') continue;
      const cx = t.tx * ts + ts * 0.5;
      const cy = t.ty * ts + ts * 0.5;
      const isTravelling = t.status === 'travelling' || t.status === 'working';
      this.queuedMoveGraphics.lineStyle(1, isTravelling ? 0x8ef5d4 : 0xffe58f, isTravelling ? 0.75 : 0.65);
      this.queuedMoveGraphics.strokeCircle(cx, cy, isTravelling ? 5 : 3.5);
    }
  }

  private taskToolTextureKey(task: TaskItem): string {
    if (task.type === 'gather') {
      return `cursor_${cursorForHarvestableKind(task.targetResource ?? '')}`;
    }
    if (task.type === 'process') return 'cursor_workbench';
    if (task.type === 'construct' || task.type === 'place') return 'cursor_construct';
    return 'cursor_interact';
  }

  private refreshTaskBadges(): void {
    const groups = new Map<string, { task: TaskItem; order: number; isActive: boolean }[]>();
    this.currentTasks.forEach((task, idx) => {
      if (task.type === 'move') return;
      const key = `${task.tx}:${task.ty}`;
      const arr = groups.get(key) ?? [];
      const isActive = idx === 0 && (task.status === 'working' || task.status === 'travelling');
      arr.push({ task, order: idx + 1, isActive });
      groups.set(key, arr);
    });

    const ts = this.tileSize;
    let slotIdx = 0;

    for (const items of groups.values()) {
      const anchorTask = items[0].task;
      const isTallTree =
        anchorTask.targetResource === 'tree' ||
        this.getObjectsAtTile(anchorTask.tx, anchorTask.ty).some((o) => o.kind === 'tree');
      const wx = anchorTask.tx * ts + ts * 0.5;
      const baseWy = anchorTask.ty * ts - (isTallTree ? 14 : 6);

      const activeItem = items.find((it) => it.isActive) ?? null;
      const queuedItems = items.filter((it) => !it.isActive);

      // 1. Active task indicator: action icon + clock icon + live countdown + cyan highlight
      if (activeItem && slotIdx < this.indicatorPool.length) {
        const slot = this.indicatorPool[slotIdx++];
        const first = activeItem.task;
        const toolKey = this.taskToolTextureKey(first);
        const textStr = formatCompactDuration(first.remainingDuration);

        if (slot.toolIcon.texture.key !== toolKey && this.textures.exists(toolKey)) {
          slot.toolIcon.setTexture(toolKey);
        }
        slot.toolIcon.setScale(toolKey.startsWith('cursor_') ? 0.56 : 0.9);
        slot.toolIcon.setVisible(true);
        slot.clockIcon.setTexture('fx_clock');
        slot.clockIcon.setScale(0.9);
        slot.clockIcon.setVisible(true);
        slot.label.setText(textStr);

        const contentW = 10 + 10 + slot.label.width + 6;
        const boxH = 12;
        const halfW = contentW * 0.5;

        slot.bg.clear();
        slot.bg.fillStyle(0x161e20, 0.88);
        slot.bg.fillRoundedRect(-halfW, -boxH * 0.5, contentW, boxH, 3);
        slot.bg.lineStyle(1, 0x8ef5d4, 0.95);
        slot.bg.strokeRoundedRect(-halfW, -boxH * 0.5, contentW, boxH, 3);

        slot.toolIcon.setPosition(-halfW + 6, 0);
        slot.clockIcon.setPosition(-halfW + 15, 0);
        slot.label.setPosition(-halfW + 21, 0);
        slot.label.setColor('#8ef5d4');

        slot.container.setPosition(Math.round(wx), Math.round(baseWy));
        slot.container.setAlpha(1);
        slot.container.setVisible(true);
      }

      // 2. Queued tasks: compact queue position numbers only (no icons, no duration), zero overlap
      if (queuedItems.length > 0) {
        const chipSpecs: { orderText: string; width: number }[] = [];
        for (const q of queuedItems) {
          const t = String(q.order);
          const charW = t.length * 6;
          chipSpecs.push({ orderText: t, width: charW + 6 });
        }
        const gap = 2;
        const totalW =
          chipSpecs.reduce((sum, c) => sum + c.width, 0) + gap * (chipSpecs.length - 1);
        let cursorX = wx - totalW * 0.5;
        const queueWy = activeItem ? baseWy - 13 : baseWy;

        for (let i = 0; i < queuedItems.length; i++) {
          if (slotIdx >= this.indicatorPool.length) break;
          const slot = this.indicatorPool[slotIdx++];
          const spec = chipSpecs[i];
          const boxW = spec.width;
          const boxH = 11;
          const halfW = boxW * 0.5;

          slot.toolIcon.setVisible(false);
          slot.clockIcon.setVisible(false);
          slot.label.setText(spec.orderText);
          slot.label.setColor('#f5f2e6');

          slot.bg.clear();
          slot.bg.fillStyle(0x161e20, 0.88);
          slot.bg.fillRoundedRect(-halfW, -boxH * 0.5, boxW, boxH, 3);
          slot.bg.lineStyle(1, 0x52998a, 0.9);
          slot.bg.strokeRoundedRect(-halfW, -boxH * 0.5, boxW, boxH, 3);

          slot.label.setPosition(-slot.label.width * 0.5, 0);

          const cx = cursorX + halfW;
          slot.container.setPosition(Math.round(cx), Math.round(queueWy));
          slot.container.setAlpha(1);
          slot.container.setVisible(true);

          cursorX += boxW + gap;
        }
      }
    }

    for (let i = slotIdx; i < this.indicatorPool.length; i++) {
      this.indicatorPool[i].container.setVisible(false);
    }
  }

  public handleWorldInit(msg: WorldInitMessage): void {
    if (!this.scene.isActive()) {
      this.pendingInit = msg;
      return;
    }
    this.applyWorldInit(msg);
  }

  public handleStateUpdate(msg: StateUpdateMessage): void {
    if (!this.worldInitialized) {
      this.pendingState = msg;
      return;
    }
    this.applyEntitySnapshot(msg.player, false);
    for (const animal of msg.animals) {
      this.applyEntitySnapshot(animal, false);
    }

    this.syncTaskVisuals(msg.taskQueue ?? [], msg.recentOutcomes ?? [], msg.queueCapacity);

    // Clear destination marker when manual movement arrives / stops
    if (msg.player.state !== 'walk' && this.destMarker?.visible) {
      this.destMarker.setVisible(false);
      this.destTile = null;
    }
  }

  public handleWorldDelta(msg: WorldDeltaMessage): void {
    if (!this.worldInitialized) return;
    this.syncObjects(msg.objects);
    this.syncTaskVisuals(msg.taskQueue ?? [], msg.recentOutcomes ?? [], msg.queueCapacity);
    this.redrawInfraOverlay();
    this.redrawGhostPreview();
  }

  public handleMoveAccepted(msg: MoveAcceptedMessage): void {
    if (!this.worldInitialized) return;
    if (typeof msg.tx === 'number' && typeof msg.ty === 'number') {
      this.destTile = { tx: msg.tx, ty: msg.ty };
    }
    this.pulseDestMarker(
      msg.tx ?? Math.floor(msg.targetX / this.tileSize),
      msg.ty ?? Math.floor(msg.targetY / this.tileSize)
    );
  }

  public handleTaskRejected(msg: TaskRejectedMessage): void {
    if (!this.worldInitialized) return;
    this.destMarker?.setVisible(false);
    this.destTile = null;
    this.rejectTile = { tx: msg.tx, ty: msg.ty };
    this.rejectUntil = performance.now() + 420;
  }

  private isTileLocallyWalkable(tx: number, ty: number): boolean {
    if (tx < 0 || ty < 0 || tx >= this.mapWidthTiles || ty >= this.mapHeightTiles) return false;
    const ground = this.groundGrid[ty]?.[tx];
    const objs = this.getObjectsAtTile(tx, ty);
    const hasBridge = objs.some((o) => o.kind === 'wood_bridge');
    if (ground === 'water' && !hasBridge) return false;
    for (const obj of objs) {
      if (obj.layer === 'biome' && SOLID_BIOME_KINDS.has(obj.kind)) return false;
      if (obj.layer === 'manufactured' && SOLID_MANUFACTURED_KINDS.has(obj.kind)) return false;
      if (obj.layer === 'item_host' && SOLID_HOST_KINDS.has(obj.kind)) return false;
    }
    return true;
  }

  private canPlaceLocally(spec: GhostPlacementSpec, tx: number, ty: number): boolean {
    if (tx < 0 || ty < 0 || tx >= this.mapWidthTiles || ty >= this.mapHeightTiles) return false;
    const ground = this.groundGrid[ty]?.[tx];
    const existing = this.getObjectsAtTile(tx, ty).filter((o) => o.id !== spec.objectId);

    if (spec.kind === 'wood_bridge') {
      return ground === 'water' && !existing.some((o) => o.layer === 'manufactured');
    }

    if (ground === 'water' && !existing.some((o) => o.kind === 'wood_bridge')) {
      return false;
    }

    if (spec.layer === 'biome' || spec.layer === 'manufactured') {
      return !existing.some((o) => ['biome', 'manufactured', 'item_host'].includes(o.layer));
    }
    if (spec.layer === 'farm_flowers') {
      return !existing.some((o) => ['biome', 'farm_flowers', 'manufactured', 'item_host'].includes(o.layer));
    }
    if (spec.layer === 'edge') {
      const side = spec.edgeSide ?? 's';
      return !existing.some((o) => o.layer === 'edge' && o.edgeSide === side);
    }
    if (spec.layer === 'item_host') {
      return (
        !existing.some((o) => ['biome', 'item_host'].includes(o.layer)) &&
        !existing.some((o) => o.layer === 'manufactured' && SOLID_MANUFACTURED_KINDS.has(o.kind))
      );
    }
    if (spec.layer === 'item_actual') {
      return existing.some((o) => o.layer === 'item_host');
    }
    return true;
  }

  private getObjectsAtTile(tx: number, ty: number): WorldObjectData[] {
    const result: WorldObjectData[] = [];
    for (const obj of this.worldObjects.values()) {
      if (
        tx >= obj.tx &&
        tx < obj.tx + obj.footprintW &&
        ty >= obj.ty &&
        ty < obj.ty + obj.footprintH
      ) {
        result.push(obj);
      }
    }
    return result;
  }

  private pickTopObject(objs: WorldObjectData[]): WorldObjectData | null {
    if (!objs.length) return null;
    const order: Record<string, number> = {
      ground: 0,
      farm_flowers: 1,
      manufactured: 2,
      edge: 3,
      biome: 4,
      item_host: 5,
      item_actual: 6,
    };
    return [...objs].sort((a, b) => (order[b.layer] ?? 0) - (order[a.layer] ?? 0))[0];
  }

  private applyWorldInit(msg: WorldInitMessage): void {
    if (this.worldInitialized) {
      this.clearWorld();
    }

    this.tileSize = msg.map.tileSize;
    this.mapWidthTiles = msg.map.width;
    this.mapHeightTiles = msg.map.height;
    this.worldWidthPx = msg.map.width * this.tileSize;
    this.worldHeightPx = msg.map.height * this.tileSize;
    this.groundGrid = msg.map.tiles;

    this.buildGroundLayer(msg.map.tiles, msg.map.width, msg.map.height);
    this.containers.clear();
    this.piles.clear();
    this.setItemCatalog(msg.catalog?.items);
    this.syncObjects(msg.map.objects);
    this.createAmbientLife();

    this.applyEntitySnapshot(msg.player, true);
    for (const animal of msg.animals) {
      this.applyEntitySnapshot(animal, true);
    }

    const robotEntity = this.entities.get(this.robotId);
    const cam = this.cameras.main;
    cam.setBounds(0, 0, this.worldWidthPx, this.worldHeightPx);
    cam.setRoundPixels(true);
    this.updateZoomBounds(this.scale.width, this.scale.height);
    cam.setZoom(Math.max(this.minZoom, 3));

    if (robotEntity) {
      cam.centerOn(robotEntity.sprite.x, robotEntity.sprite.y);
      this.clampCameraScroll();
    }

    this.cameraFollowingRobot = true;
    this.callbacks.onCameraFollowChange(true);
    this.worldInitialized = true;
    this.setStorageState(msg.containers ?? [], msg.piles ?? []);
    this.syncTaskVisuals(msg.taskQueue ?? [], msg.recentOutcomes ?? [], msg.queueCapacity);
    this.redrawInfraOverlay();

    if (this.pendingState) {
      const st = this.pendingState;
      this.pendingState = null;
      this.handleStateUpdate(st);
    }
  }

  private clearWorld(): void {
    for (const entity of this.entities.values()) {
      entity.sprite.destroy();
      entity.shadow.destroy();
    }
    this.entities.clear();

    for (const spr of this.objectSprites.values()) {
      spr.destroy();
    }
    this.objectSprites.clear();
    this.worldObjects.clear();
    for (const vis of this.pileVisuals.values()) {
      vis.image.destroy();
      vis.label.destroy();
    }
    this.pileVisuals.clear();

    if (this.carriedSprite) {
      this.carriedSprite.destroy();
      this.carriedSprite = null;
    }

    for (const m of this.ambientMotes) {
      m.sprite.destroy();
    }
    this.ambientMotes = [];
    this.waterTiles = [];

    const keep = new Set<Phaser.GameObjects.GameObject | null>([
      this.destMarker,
      this.clickRipple,
      this.queuedMoveGraphics,
      this.selectionGraphics,
      this.ghostGraphics,
      this.ghostSprite,
      this.rejectGraphics,
      this.acceptPulseGraphics,
      this.infraGraphics,
      this.gravityGraphics,
      this.hoverLabel,
      ...this.gravityMotes,
      ...this.indicatorPool.map((s) => s.container),
      ...this.outcomePool.map((s) => s.container),
    ]);
    this.children.each((child) => {
      if (!keep.has(child)) {
        child.destroy();
      }
    });
  }

  private buildGroundLayer(tiles: GroundType[][], width: number, height: number): void {
    const ts = this.tileSize;
    const bakedKey = `world_ground_baked_${width}x${height}`;
    if (this.textures.exists(bakedKey)) {
      this.textures.remove(bakedKey);
    }

    const canvasTex = this.textures.createCanvas(bakedKey, width * ts, height * ts);
    const ctx = canvasTex?.getContext();
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
    }

    for (let ty = 0; ty < height; ty++) {
      for (let tx = 0; tx < width; tx++) {
        const tile = tiles[ty][tx];
        const px = tx * ts;
        const py = ty * ts;
        const cx = px + ts / 2;
        const cy = py + ts / 2;

        if (tile === 'water') {
          const waterImg = this.add.image(cx, cy, 'tile_water_0');
          waterImg.setDepth(0);
          this.waterTiles.push(waterImg);

          if (ctx) {
            ctx.fillStyle = 'rgba(203, 179, 130, 0.75)';
            if (ty > 0 && tiles[ty - 1][tx] !== 'water') {
              ctx.fillRect(px, py, ts, 2);
            }
            if (ty < height - 1 && tiles[ty + 1][tx] !== 'water') {
              ctx.fillRect(px, py + ts - 2, ts, 2);
            }
            if (tx > 0 && tiles[ty][tx - 1] !== 'water') {
              ctx.fillRect(px, py, 2, ts);
            }
            if (tx < width - 1 && tiles[ty][tx + 1] !== 'water') {
              ctx.fillRect(px + ts - 2, py, 2, ts);
            }
          }
          continue;
        }

        let groundKey = `tile_grass_${(tx * 7 + ty * 13) % 3}`;
        if (tile === 'flower_grass') groundKey = 'tile_flower_grass';
        else if (tile === 'tall_grass') groundKey = 'tile_tall_grass';
        else if (tile === 'path') groundKey = 'tile_path';
        else if (tile === 'mud') groundKey = 'tile_mud';
        else if (tile === 'sand') groundKey = 'tile_sand';

        if (ctx && this.textures.exists(groundKey)) {
          const src = this.textures.get(groundKey).getSourceImage() as CanvasImageSource;
          ctx.drawImage(src, px, py);
        }
      }
    }

    if (canvasTex) {
      canvasTex.refresh();
      const groundLayer = this.add.image(0, 0, bakedKey);
      groundLayer.setOrigin(0, 0);
      groundLayer.setDepth(0);
    }
  }

  private syncObjects(objects: WorldObjectData[]): void {
    const nextIds = new Set(objects.map((o) => o.id));

    for (const [id, spr] of this.objectSprites.entries()) {
      if (!nextIds.has(id)) {
        spr.destroy();
        this.objectSprites.delete(id);
        this.worldObjects.delete(id);
      }
    }

    for (const obj of objects) {
      this.worldObjects.set(obj.id, obj);
      const texKey = objectTextureKey(obj.kind, obj.edgeSide, this.containers.get(obj.id)?.color);
      let spr = this.objectSprites.get(obj.id);
      if (!spr) {
        spr = this.add.image(0, 0, texKey);
        this.objectSprites.set(obj.id, spr);
      } else if (spr.texture.key !== texKey) {
        spr.setTexture(texKey);
      }
      this.positionObjectSprite(spr, obj);
    }
  }

  private positionObjectSprite(spr: Phaser.GameObjects.Image, obj: WorldObjectData): void {
    const ts = this.tileSize;
    const cx = obj.tx * ts + (obj.footprintW * ts) / 2;
    const cy = obj.ty * ts + (obj.footprintH * ts) / 2;

    if (obj.layer === 'farm_flowers') {
      spr.setOrigin(0.5, 0.5);
      spr.setPosition(cx, cy);
      spr.setDepth(2);
      return;
    }

    if (obj.layer === 'manufactured') {
      if (obj.kind === 'stone_paving' || obj.kind === 'wood_bridge' || obj.kind === 'wood_deck') {
        spr.setOrigin(0.5, 0.5);
        spr.setPosition(cx, cy);
        spr.setDepth(3);
      } else {
        spr.setOrigin(0.5, 0.78);
        spr.setPosition(cx, cy + 4);
        spr.setDepth(cy + 4);
      }
      return;
    }

    if (obj.layer === 'edge') {
      spr.setOrigin(0.5, 0.5);
      if (obj.edgeSide === 'n') {
        spr.setPosition(cx, obj.ty * ts + 2);
        spr.setDepth(obj.ty * ts + 2);
      } else if (obj.edgeSide === 's') {
        spr.setPosition(cx, (obj.ty + 1) * ts - 2);
        spr.setDepth((obj.ty + 1) * ts - 2);
      } else if (obj.edgeSide === 'w') {
        spr.setPosition(obj.tx * ts + 2, cy);
        spr.setDepth(cy + 2);
      } else {
        spr.setPosition((obj.tx + 1) * ts - 2, cy);
        spr.setDepth(cy + 2);
      }
      return;
    }

    if (obj.layer === 'item_host') {
      spr.setOrigin(0.5, 0.78);
      spr.setPosition(cx, cy + 4);
      spr.setDepth(cy + 4);
      return;
    }

    if (obj.layer === 'item_actual') {
      spr.setOrigin(0.5, 0.8);
      spr.setPosition(cx + obj.attachX, cy + obj.attachY);
      spr.setDepth(cy + 6);
      return;
    }

    if (obj.kind === 'tree') {
      spr.setOrigin(0.5, 0.88);
      spr.setPosition(cx, cy + 6);
      spr.setDepth(cy + 6);
    } else {
      spr.setOrigin(0.5, 0.75);
      spr.setPosition(cx, cy + 4);
      spr.setDepth(cy + 4);
    }
  }

  private createAmbientLife(): void {
    for (let i = 0; i < 10; i++) {
      const bx = 36 + ((i * 47) % (this.worldWidthPx - 72));
      const by = 36 + ((i * 61) % (this.worldHeightPx - 72));
      const rect = this.add.rectangle(bx, by, 1.5, 1.5, 0xfff5c0, 0.55);
      rect.setDepth(460);
      this.ambientMotes.push({
        sprite: rect,
        baseX: bx,
        baseY: by,
        phase: i * 1.1,
        speed: 0.45 + (i % 3) * 0.2,
        radius: 6 + (i % 4) * 2,
      });
    }
  }

  private applyEntitySnapshot(snap: EntitySnapshot, snapImmediately: boolean): void {
    let entity = this.entities.get(snap.id);
    if (!entity) {
      const textureKey = KIND_TO_TEXTURE[snap.kind];
      const shadow = this.add.image(snap.x, snap.y + 1, 'fx_shadow');
      shadow.setScale(KIND_SHADOW_SCALE[snap.kind]);
      shadow.setDepth(snap.y - 0.5);

      const sprite = this.add.sprite(snap.x, snap.y, textureKey, 0);
      sprite.setOrigin(0.5, snap.kind === 'robot' ? 0.92 : 0.85);
      sprite.setDepth(snap.y);

      entity = {
        id: snap.id,
        kind: snap.kind,
        textureKey,
        sprite,
        shadow,
        authX: snap.x,
        authY: snap.y,
        authVx: snap.vx ?? 0,
        authVy: snap.vy ?? 0,
        waypoints: snap.waypoints ?? [],
        lastAuthAt: performance.now(),
        direction: snap.direction,
        state: snap.state,
        footOffsetY: 1,
        carrying: snap.carrying ?? null,
        workTarget: snap.workTarget ?? null,
      };
      this.entities.set(snap.id, entity);
      sprite.anims.play(`${textureKey}_${snap.state}_${snap.direction}`, true);
    } else {
      entity.authX = snap.x;
      entity.authY = snap.y;
      entity.authVx = snap.vx ?? 0;
      entity.authVy = snap.vy ?? 0;
      entity.waypoints = snap.waypoints ?? [];
      entity.lastAuthAt = performance.now();
      entity.direction = snap.direction;
      entity.state = snap.state;
      entity.carrying = snap.carrying ?? null;
      entity.workTarget = snap.workTarget ?? null;
    }

    if (snapImmediately) {
      entity.sprite.setPosition(snap.x, snap.y);
      entity.shadow.setPosition(snap.x, snap.y + entity.footOffsetY);
      entity.sprite.setDepth(snap.y);
      entity.shadow.setDepth(snap.y - 0.5);
    }
  }

  private redrawSelectionBox(): void {
    if (!this.selectionGraphics) return;
    this.selectionGraphics.clear();

    if (this.selectedAnimalId) {
      const animal = this.entities.get(this.selectedAnimalId);
      if (animal) {
        const ax = animal.sprite.x;
        const ay = animal.sprite.y - 2;
        this.selectionGraphics.lineStyle(1, 0xffe58f, 0.9);
        this.selectionGraphics.strokeCircle(ax, ay, 8);
      }
      return;
    }

    if (!this.selectedTile) return;
    const x = this.selectedTile.tx * this.tileSize;
    const y = this.selectedTile.ty * this.tileSize;
    const s = this.tileSize;
    // Subtle corner brackets around selected tile/object
    this.selectionGraphics.lineStyle(1.5, 0xffe58f, 0.95);
    // Top-left
    this.selectionGraphics.lineBetween(x, y + 4, x, y);
    this.selectionGraphics.lineBetween(x, y, x + 4, y);
    // Top-right
    this.selectionGraphics.lineBetween(x + s - 4, y, x + s, y);
    this.selectionGraphics.lineBetween(x + s, y, x + s, y + 4);
    // Bottom-left
    this.selectionGraphics.lineBetween(x, y + s - 4, x, y + s);
    this.selectionGraphics.lineBetween(x, y + s, x + 4, y + s);
    // Bottom-right
    this.selectionGraphics.lineBetween(x + s - 4, y + s, x + s, y + s);
    this.selectionGraphics.lineBetween(x + s, y + s - 4, x + s, y + s);
  }

  private redrawGhostPreview(): void {
    if (!this.ghostGraphics || !this.ghostSprite) return;
    this.ghostGraphics.clear();

    if (!this.ghostSpec || !this.ghostHoverTile) {
      this.ghostSprite.setVisible(false);
      return;
    }

    const { tx, ty } = this.ghostHoverTile;
    const valid = this.canPlaceLocally(this.ghostSpec, tx, ty);
    const texKey = objectTextureKey(
      this.ghostSpec.kind,
      this.ghostSpec.edgeSide,
      this.ghostSpec.objectId ? this.containers.get(this.ghostSpec.objectId)?.color : undefined
    );
    if (this.ghostSprite.texture.key !== texKey) {
      this.ghostSprite.setTexture(texKey);
    }

    const shakeX =
      performance.now() < this.ghostShakeUntil ? Math.sin(performance.now() * 0.08) * 2 : 0;

    const cx = tx * this.tileSize + this.tileSize / 2 + shakeX;
    const cy = ty * this.tileSize + this.tileSize / 2;

    this.ghostSprite.setPosition(cx, cy);
    this.ghostSprite.setTint(valid ? 0x8ef5d4 : 0xff7b7b);
    this.ghostSprite.setVisible(true);

    this.ghostGraphics.lineStyle(1.5, valid ? 0x8ef5d4 : 0xff6b6b, 0.95);
    this.ghostGraphics.fillStyle(valid ? 0x8ef5d4 : 0xff6b6b, 0.16);
    this.ghostGraphics.fillRect(tx * this.tileSize + shakeX, ty * this.tileSize, this.tileSize, this.tileSize);
    this.ghostGraphics.strokeRect(
      tx * this.tileSize + 0.5 + shakeX,
      ty * this.tileSize + 0.5,
      this.tileSize - 1,
      this.tileSize - 1
    );
  }

  private redrawInfraOverlay(): void {
    if (!this.infraGraphics) return;
    this.infraGraphics.clear();
    const layer = this.activeInfraLayer;
    if (layer === 'world') return;

    const ts = this.tileSize;

    if (layer === 'water') {
      for (let ty = 0; ty < this.mapHeightTiles; ty++) {
        for (let tx = 0; tx < this.mapWidthTiles; tx++) {
          const ground = this.groundGrid[ty]?.[tx];
          const objs = this.getObjectsAtTile(tx, ty);
          const hasBridge = objs.some((o) => o.kind === 'wood_bridge');
          if (ground === 'water') {
            this.infraGraphics.fillStyle(hasBridge ? 0x62d9b8 : 0x4cc9f0, 0.35);
            this.infraGraphics.fillRect(tx * ts, ty * ts, ts, ts);
            this.infraGraphics.lineStyle(1, 0xb8f2ff, 0.65);
            this.infraGraphics.strokeRect(tx * ts + 0.5, ty * ts + 0.5, ts - 1, ts - 1);
          }
        }
      }
      return;
    }

    if (layer === 'transportation') {
      for (let ty = 0; ty < this.mapHeightTiles; ty++) {
        for (let tx = 0; tx < this.mapWidthTiles; tx++) {
          const ground = this.groundGrid[ty]?.[tx];
          const objs = this.getObjectsAtTile(tx, ty);
          const isTransport =
            ground === 'path' ||
            objs.some((o) =>
              ['stone_paving', 'wood_bridge', 'wood_deck', 'wood_gate'].includes(o.kind)
            );
          if (isTransport) {
            this.infraGraphics.fillStyle(0xf2c14e, 0.32);
            this.infraGraphics.fillRect(tx * ts, ty * ts, ts, ts);
            this.infraGraphics.lineStyle(1, 0xffe8a3, 0.65);
            this.infraGraphics.strokeRect(tx * ts + 0.5, ty * ts + 0.5, ts - 1, ts - 1);
          }
        }
      }
      return;
    }

    const colorMap: Record<'energy' | 'gas' | 'data', number> = {
      energy: 0xffc857,
      gas: 0xa7c957,
      data: 0x72efdd,
    };
    const color = colorMap[layer];
    this.infraGraphics.lineStyle(0.5, color, 0.2);
    for (let tx = 0; tx <= this.mapWidthTiles; tx++) {
      this.infraGraphics.lineBetween(tx * ts, 0, tx * ts, this.worldHeightPx);
    }
    for (let ty = 0; ty <= this.mapHeightTiles; ty++) {
      this.infraGraphics.lineBetween(0, ty * ts, this.worldWidthPx, ty * ts);
    }
    this.infraGraphics.lineStyle(1.5, color, 0.65);
    this.infraGraphics.strokeRect(0, 0, this.worldWidthPx, this.worldHeightPx);
  }

  private handleResize(gameSize: Phaser.Structs.Size): void {
    if (!this.cameras?.main) return;
    this.updateZoomBounds(gameSize.width, gameSize.height);
    if (this.cameras.main.zoom < this.minZoom) {
      this.cameras.main.setZoom(this.minZoom);
    }
    this.clampCameraScroll();
  }

  private updateZoomBounds(viewW: number, viewH: number): void {
    const minNeededZoom = Math.max(viewW / this.worldWidthPx, viewH / this.worldHeightPx);
    this.minZoom = Math.max(2, Math.ceil(minNeededZoom));
    this.maxZoom = Math.max(this.minZoom + 2, 6);
  }

  private updateGravityVisuals(time: number, robot: VisualEntity): void {
    if (!this.gravityGraphics) return;

    const wt = robot.workTarget;
    const isWorking = robot.state === 'work' && wt != null;
    const isCarrying = robot.carrying != null;

    if (!isWorking && !isCarrying) {
      if (this.gravityWasActive) {
        this.gravityGraphics.clear();
        for (const m of this.gravityMotes) m.setVisible(false);
        if (this.carriedSprite) this.carriedSprite.setVisible(false);
        this.gravityWasActive = false;
      }
      return;
    }

    this.gravityWasActive = true;
    this.gravityGraphics.clear();

    const rx = robot.sprite.x;
    const ry = robot.sprite.y - 8;

    if (isCarrying && robot.carrying) {
      const texKey = objectTextureKey(
        robot.carrying.kind,
        robot.carrying.edgeSide,
        this.containers.get(robot.carrying.id)?.color
      );
      const bob = Math.sin(time * 0.008) * 1.4;
      const cx = rx;
      const cy = ry - 12 + bob;

      if (!this.carriedSprite) {
        this.carriedSprite = this.add.image(cx, cy, texKey);
        this.carriedSprite.setDepth(530);
      } else {
        if (this.carriedSprite.texture.key !== texKey) {
          this.carriedSprite.setTexture(texKey);
        }
        this.carriedSprite.setPosition(cx, cy);
        this.carriedSprite.setVisible(true);
      }

      this.gravityGraphics.lineStyle(1, 0x8ef5d4, 0.55);
      this.gravityGraphics.lineBetween(rx, ry - 4, cx, cy + 4);
      this.gravityGraphics.lineStyle(1, 0xffe58f, 0.45);
      this.gravityGraphics.strokeCircle(cx, cy, 7 + Math.sin(time * 0.01) * 1);
    } else if (this.carriedSprite) {
      this.carriedSprite.setVisible(false);
    }

    if (isWorking && wt) {
      const tx = wt.x;
      const ty = wt.y;

      const pulse = (time * 0.004) % 1;
      this.gravityGraphics.lineStyle(1.5, 0x8ef5d4, 0.55);
      this.gravityGraphics.lineBetween(rx, ry, tx, ty);

      for (let r = 0; r < 2; r++) {
        const phase = (pulse + r * 0.5) % 1;
        const px = Phaser.Math.Linear(rx, tx, phase);
        const py = Phaser.Math.Linear(ry, ty, phase);
        const radius = 3 + phase * 6;
        this.gravityGraphics.lineStyle(1, r === 0 ? 0x8ef5d4 : 0xffe58f, (1 - phase) * 0.75);
        this.gravityGraphics.strokeCircle(px, py, radius);
      }

      for (let i = 0; i < this.gravityMotes.length; i++) {
        const mote = this.gravityMotes[i];
        const t = ((time * 0.0018) + i / this.gravityMotes.length) % 1;
        const wave = Math.sin(time * 0.01 + i * 1.7) * 3;
        mote.setPosition(
          Phaser.Math.Linear(rx, tx, t) + wave * 0.4,
          Phaser.Math.Linear(ry, ty, t) - Math.abs(wave) * 0.5
        );
        mote.setAlpha(0.85 - Math.abs(t - 0.5) * 0.7);
        mote.setVisible(true);
      }

      const bw = 14;
      const bx = tx - bw / 2;
      const by = ty - 14;
      this.gravityGraphics.fillStyle(0x1b2226, 0.85);
      this.gravityGraphics.fillRect(bx - 1, by - 1, bw + 2, 4);
      this.gravityGraphics.fillStyle(0x8ef5d4, 1);
      this.gravityGraphics.fillRect(bx, by, Math.max(1, Math.round(bw * wt.progress)), 2);
    } else {
      for (const m of this.gravityMotes) m.setVisible(false);
    }
  }

  public update(time: number, delta: number): void {
    const now = performance.now();
    const dt = Math.min(0.05, delta / 1000);

    // Measure actual render FPS and update() CPU time
    this.fpsFrames += 1;
    const fpsElapsed = now - this.fpsWindowStart;
    if (fpsElapsed >= 1000) {
      this.measuredFps = Math.round((this.fpsFrames * 1000) / fpsElapsed);
      this.metricsCache.fps = this.measuredFps;
      this.metricsCache.updateCpuMs = Math.round((this.updateCpuAccum / Math.max(1, this.fpsFrames)) * 100) / 100;
      this.fpsFrames = 0;
      this.updateCpuAccum = 0;
      this.fpsWindowStart = now;
    }

    // Gentle pond water animation
    this.waterAnimAccum += delta;
    if (this.waterAnimAccum >= 460) {
      this.waterAnimAccum = 0;
      this.waterFrame = (this.waterFrame + 1) % 3;
      const frameKey = `tile_water_${this.waterFrame}`;
      for (let i = 0; i < this.waterTiles.length; i++) {
        this.waterTiles[i].setTexture(frameKey);
      }
    }

    // Subtle drifting sunlit motes
    for (let i = 0; i < this.ambientMotes.length; i++) {
      const m = this.ambientMotes[i];
      const t = time * 0.001 * m.speed + m.phase;
      m.sprite.setPosition(
        m.baseX + Math.cos(t) * m.radius,
        m.baseY + Math.sin(t * 0.8) * (m.radius * 0.6)
      );
      m.sprite.setAlpha(0.25 + 0.3 * (0.5 + 0.5 * Math.sin(t * 1.4)));
    }

    // Destination pulse animation
    if (this.destMarker?.visible && this.destTile) {
      const s = 0.85 + Math.sin(time * 0.008) * 0.14;
      this.destMarker.setScale(s);
    }

    // Transient click ripple animation (used for terrain acknowledgement both idle & occupied)
    if (this.clickRipple?.visible) {
      const elapsed = now - this.clickRippleStart;
      const p = elapsed / 360;
      if (p >= 1) {
        this.clickRipple.setVisible(false);
      } else {
        this.clickRipple.setScale(0.55 + p * 0.55);
        this.clickRipple.setAlpha(0.95 * (1 - p));
      }
    }

    // Rejection flash cleanup
    if (this.rejectTile && this.rejectGraphics) {
      if (now < this.rejectUntil) {
        this.rejectGraphics.clear();
        const rx = this.rejectTile.tx * this.tileSize;
        const ry = this.rejectTile.ty * this.tileSize;
        this.rejectGraphics.lineStyle(1.5, 0xff6b6b, 0.95);
        this.rejectGraphics.strokeRect(rx + 0.5, ry + 0.5, this.tileSize - 1, this.tileSize - 1);
      } else {
        this.rejectGraphics.clear();
        this.rejectTile = null;
      }
    }

    // Immediate quick-accept pulse feedback
    if (this.acceptPulseTile && this.acceptPulseGraphics) {
      if (now < this.acceptPulseUntil) {
        const remRatio = (this.acceptPulseUntil - now) / 260;
        const rx = this.acceptPulseTile.tx * this.tileSize;
        const ry = this.acceptPulseTile.ty * this.tileSize;
        this.acceptPulseGraphics.clear();
        this.acceptPulseGraphics.lineStyle(1.5, 0x8ef5d4, remRatio);
        this.acceptPulseGraphics.strokeRect(rx - 0.5, ry - 0.5, this.tileSize + 1, this.tileSize + 1);
      } else {
        this.acceptPulseGraphics.clear();
        this.acceptPulseTile = null;
      }
    }

    // Naturally fading Completed & Blocked outcome world badges
    this.updateOutcomeBadges(now);

    // Ghost shake refresh
    if (this.ghostSpec && now < this.ghostShakeUntil) {
      this.redrawGhostPreview();
    }

    // Dead-reckoned continuous entity interpolation at 60 FPS
    const blend = 1 - Math.exp(-22 * dt);
    for (const entity of this.entities.values()) {
      const prevX = entity.sprite.x;
      const prevY = entity.sprite.y;

      // Extrapolate smoothly up to 90ms ahead of latest authoritative snapshot using velocity
      const ageSec = Math.min(0.09, Math.max(0, (now - entity.lastAuthAt) / 1000));
      let targetX = entity.authX;
      let targetY = entity.authY;

      if (entity.state === 'walk') {
        targetX += entity.authVx * ageSec;
        targetY += entity.authVy * ageSec;
        // Clamp extrapolated point so it doesn't overshoot final waypoint
        if (entity.waypoints.length === 1) {
          const [wx, wy] = entity.waypoints[0];
          const maxDx = wx - entity.authX;
          const maxDy = wy - entity.authY;
          if (Math.hypot(targetX - entity.authX, targetY - entity.authY) > Math.hypot(maxDx, maxDy)) {
            targetX = wx;
            targetY = wy;
          }
        }
      }

      const dx = targetX - prevX;
      const dy = targetY - prevY;
      const dist = Math.hypot(dx, dy);

      if (dist > 64 || dist < 0.08) {
        entity.sprite.x = targetX;
        entity.sprite.y = targetY;
      } else {
        entity.sprite.x += dx * blend;
        entity.sprite.y += dy * blend;
      }

      if (entity.kind === 'robot') {
        const hoverOffset = entity.state === 'idle' ? -2.2 + Math.sin(time * 0.0045) * 1.1 : -2.5;
        const vx = (entity.sprite.x - prevX) / Math.max(0.001, dt);
        const targetTilt = entity.state === 'walk' ? Phaser.Math.Clamp(vx * 0.002, -0.14, 0.14) : 0;
        entity.sprite.setRotation(Phaser.Math.Linear(entity.sprite.rotation, targetTilt, Math.min(1, dt * 12)));

        entity.shadow.setPosition(entity.sprite.x, entity.sprite.y + 1);
        entity.shadow.setScale(entity.state === 'idle' ? 0.88 - Math.sin(time * 0.0045) * 0.05 : 0.85);
        entity.sprite.setDepth(entity.sprite.y + 2);
        entity.shadow.setDepth(entity.sprite.y - 0.5);
        entity.sprite.setOrigin(0.5, 0.92 - hoverOffset / 20);

        this.updateGravityVisuals(time, entity);
      } else {
        entity.shadow.setPosition(entity.sprite.x, entity.sprite.y + entity.footOffsetY);
        entity.sprite.setDepth(entity.sprite.y);
        entity.shadow.setDepth(entity.sprite.y - 0.5);
      }

      // Only switch animation when state or direction genuinely changes
      const animKey = `${entity.textureKey}_${entity.state}_${entity.direction}`;
      if (entity.sprite.anims.currentAnim?.key !== animKey) {
        entity.sprite.anims.play(animKey, true);
      }
    }

    // Update animal selection ring cleanly if following an animal
    if (this.selectedAnimalId) {
      this.redrawSelectionBox();
    }

    // Smooth camera follow ONLY when attached to robot
    if (this.cameraFollowingRobot) {
      const robot = this.entities.get(this.robotId);
      if (robot) {
        const cam = this.cameras.main;
        const targetScrollX = robot.sprite.x - cam.width * 0.5;
        const targetScrollY = robot.sprite.y - cam.height * 0.5;
        const camBlend = 1 - Math.exp(-8 * dt);
        cam.scrollX += (targetScrollX - cam.scrollX) * camBlend;
        cam.scrollY += (targetScrollY - cam.scrollY) * camBlend;
        this.clampCameraScroll();
      }
    }

    this.updateCpuAccum += performance.now() - now;
    this.metricsCache.zoom = this.cameras.main.zoom;
    this.metricsCache.scrollX = this.cameras.main.scrollX;
    this.metricsCache.scrollY = this.cameras.main.scrollY;
    this.metricsCache.followingRobot = this.cameraFollowingRobot;
    this.metricsCache.entityCount = this.entities.size;
    this.metricsCache.cursorKind = this.currentCursorKind;
    (window as unknown as Record<string, unknown>).__LUX_METRICS__ = this.metricsCache;
  }

  private updateOutcomeBadges(now: number): void {
    let slotIdx = 0;
    const ts = this.tileSize;

    for (const [id, entry] of this.seenOutcomes.entries()) {
      const age = now - entry.startedAt;
      const ttl = entry.outcome.status === 'blocked' ? 2400 : 1600;
      if (
        age >= ttl ||
        entry.outcome.status === 'cancelled' ||
        (entry.outcome.type === 'move' && entry.outcome.status === 'completed')
      ) {
        if (age >= ttl) {
          this.seenOutcomes.delete(id);
        }
        continue;
      }
      if (slotIdx >= this.outcomePool.length) break;
      const slot = this.outcomePool[slotIdx++];
      const isBlocked = entry.outcome.status === 'blocked';
      const iconKey = isBlocked ? 'fx_warn' : 'fx_check';
      const txt = isBlocked ? 'Blocked' : 'Done';

      if (slot.toolIcon.texture.key !== iconKey) {
        slot.toolIcon.setTexture(iconKey);
      }
      slot.toolIcon.setScale(1);
      slot.clockIcon.setVisible(false);
      slot.label.setText(txt);
      slot.label.setColor(isBlocked ? '#ffb4b4' : '#8ef5d4');

      const contentW = 12 + slot.label.width + 6;
      const boxH = 11;
      const halfW = contentW * 0.5;

      slot.bg.clear();
      slot.bg.fillStyle(0x161e20, 0.85);
      slot.bg.fillRoundedRect(-halfW, -boxH * 0.5, contentW, boxH, 3);
      slot.bg.lineStyle(1, isBlocked ? 0xff6b6b : 0x8ef5d4, 0.85);
      slot.bg.strokeRoundedRect(-halfW, -boxH * 0.5, contentW, boxH, 3);

      slot.toolIcon.setPosition(-halfW + 6, 0);
      slot.label.setPosition(-halfW + 12, 0);

      const drift = isBlocked ? 0 : (age / ttl) * 8;
      const alpha = age > ttl * 0.6 ? Math.max(0, 1 - (age - ttl * 0.6) / (ttl * 0.4)) : 1;
      const wx = entry.outcome.tx * ts + ts * 0.5;
      const wy = entry.outcome.ty * ts - 12 - drift;
      slot.container.setPosition(Math.round(wx), Math.round(wy));
      slot.container.setAlpha(alpha);
      slot.container.setVisible(true);
    }

    for (let i = slotIdx; i < this.outcomePool.length; i++) {
      this.outcomePool[i].container.setVisible(false);
    }
  }
}
