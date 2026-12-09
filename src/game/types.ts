export type Direction = 'down' | 'up' | 'left' | 'right';
export type EntityState = 'idle' | 'walk' | 'work';
export type GroundType =
  | 'grass'
  | 'flower_grass'
  | 'tall_grass'
  | 'path'
  | 'water'
  | 'mud'
  | 'sand';

export type WorldSublayer =
  | 'biome'
  | 'ground'
  | 'farm_flowers'
  | 'manufactured'
  | 'edge'
  | 'item_host'
  | 'item_actual';

export type InfrastructureLayer =
  | 'world'
  | 'energy'
  | 'water'
  | 'gas'
  | 'data'
  | 'transportation';

export type TaskType =
  | 'move'
  | 'gather'
  | 'process'
  | 'construct'
  | 'remove'
  | 'place'
  | 'relocate';

export type TaskStatus =
  | 'queued'
  | 'travelling'
  | 'working'
  | 'completed'
  | 'blocked'
  | 'cancelled';

export type CursorKind =
  | 'move'
  | 'axe'
  | 'pickaxe'
  | 'basket'
  | 'scythe'
  | 'water'
  | 'workbench'
  | 'interact'
  | 'unavailable';

export interface WorldObjectData {
  id: string;
  kind: string;
  layer: WorldSublayer;
  tx: number;
  ty: number;
  footprintW: number;
  footprintH: number;
  edgeSide: 'n' | 'e' | 's' | 'w' | null;
  hostId: string | null;
  attachX: number;
  attachY: number;
  label: string;
  description: string;
}

export interface WorkTarget {
  tx: number;
  ty: number;
  x: number;
  y: number;
  label: string;
  progress: number;
  remaining?: number;
}

export interface EntitySnapshot {
  id: string;
  kind: 'robot' | 'maine_coon' | 'rabbit' | 'bear';
  name: string;
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  direction: Direction;
  state: EntityState;
  targetX: number | null;
  targetY: number | null;
  waypoints?: [number, number][];
  carrying?: WorldObjectData | null;
  workTarget?: WorkTarget | null;
}

export interface TaskItem {
  id: string;
  type: TaskType;
  label: string;
  tx: number;
  ty: number;
  status: TaskStatus;
  phase: string;
  duration: number;
  assignedDuration?: number;
  elapsed: number;
  remainingDuration: number;
  progress: number;
  payload: Record<string, unknown>;
  targetResource?: string | null;
  objectId?: string | null;
  yieldedUnits?: number;
  blockedReason?: string | null;
}

export interface QueueCapacity {
  maxSeconds: number;
  usedSeconds: number;
  remainingSeconds: number;
}

export interface RecentOutcome {
  id: string;
  type: TaskType;
  label: string;
  tx: number;
  ty: number;
  status: 'completed' | 'blocked' | 'cancelled';
  resourceKind?: string | null;
  reason?: string | null;
}

export type HistoryIconKind =
  | 'axe'
  | 'pickaxe'
  | 'basket'
  | 'scythe'
  | 'workbench'
  | 'construct'
  | 'interact';

export interface ActivityHistoryEntry {
  id: string;
  taskId: string;
  taskType: TaskType;
  action: string;
  iconKind: HistoryIconKind;
  resource: string;
  resourceLabel: string;
  quantity: number;
  workingDurationSeconds: number;
  completedAt: number;
  status: 'completed' | 'cancelled';
  summary: string;
}

export interface HarvestRateInfo {
  material: string;
  interval: number;
}

export interface CatalogItem {
  kind: string;
  layer: WorldSublayer;
  label: string;
  cost: Record<string, number>;
  complexity: number;
  target?: string;
}

export interface ProcessRecipe {
  recipe: string;
  label: string;
  input: Record<string, number>;
  output: Record<string, number>;
  complexity: number;
}

export interface WorldCatalog {
  build: CatalogItem[];
  plant: CatalogItem[];
  hosted: CatalogItem[];
  process: ProcessRecipe[];
  harvestRates?: Record<string, HarvestRateInfo>;
}

export interface WorldMapData {
  width: number;
  height: number;
  tileSize: number;
  chunkSize: number;
  activeBounds: { min_tx: number; max_tx: number; min_ty: number; max_ty: number };
  tiles: GroundType[][];
  objects: WorldObjectData[];
  infrastructureLayers: InfrastructureLayer[];
}

export interface WorldInitMessage {
  type: 'world:init';
  tick: number;
  t: number;
  map: WorldMapData;
  player: EntitySnapshot;
  animals: EntitySnapshot[];
  materials: Record<string, number>;
  taskQueue: TaskItem[];
  queueCapacity?: QueueCapacity;
  recentOutcomes?: RecentOutcome[];
  activityHistory?: ActivityHistoryEntry[];
  catalog: WorldCatalog;
}

export interface StateUpdateMessage {
  type: 'state:update';
  tick: number;
  t: number;
  player: EntitySnapshot;
  animals: EntitySnapshot[];
  taskQueue: TaskItem[];
  queueCapacity?: QueueCapacity;
  recentOutcomes?: RecentOutcome[];
}

export interface WorldDeltaMessage {
  type: 'world:delta';
  tick: number;
  objects: WorldObjectData[];
  materials: Record<string, number>;
  taskQueue: TaskItem[];
  queueCapacity?: QueueCapacity;
  recentOutcomes?: RecentOutcome[];
  activityHistory?: ActivityHistoryEntry[];
}

export interface MoveAcceptedMessage {
  type: 'move:accepted';
  targetX: number;
  targetY: number;
  tx?: number;
  ty?: number;
}

export interface TaskAcceptedMessage {
  type: 'task:accepted';
  taskId: string;
  tx: number;
  ty: number;
  duration: number;
  remainingDuration: number;
  notice?: string | null;
  capped?: boolean;
}

export interface TaskRejectedMessage {
  type: 'task:rejected';
  tx: number;
  ty: number;
  reason: string;
}

export type ServerMessage =
  | WorldInitMessage
  | StateUpdateMessage
  | WorldDeltaMessage
  | MoveAcceptedMessage
  | TaskAcceptedMessage
  | TaskRejectedMessage
  | { type: 'pong' };

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

export interface SelectionContext {
  tx: number;
  ty: number;
  ground: GroundType;
  objects: WorldObjectData[];
  topObject: WorldObjectData | null;
  animal?: EntitySnapshot | null;
  harvestableKind?: string | null;
  screenX: number;
  screenY: number;
}

export type HudAnchorEdge = 'left' | 'right' | 'top' | 'bottom';
export type HudAlignment = 'start' | 'center' | 'end';

export interface QueueHudLayout {
  anchor: HudAnchorEdge;
  align: HudAlignment;
  scale: number;
}

export type PixelIconKey =
  | 'axe'
  | 'pickaxe'
  | 'basket'
  | 'scythe'
  | 'workbench'
  | 'construct'
  | 'interact'
  | 'clock';

export type PixelIconMap = Partial<Record<PixelIconKey, string>>;

