import type {
  ConnectionStatus,
  InventoryResultMessage,
  MoveAcceptedMessage,
  ServerMessage,
  StateUpdateMessage,
  TaskAcceptedMessage,
  TaskRejectedMessage,
  TaskType,
  WorldDeltaMessage,
  WorldInitMessage,
} from '../types';
import { Presence } from './presence';

export interface WorldSocketHandlers {
  onStatusChange: (status: ConnectionStatus) => void;
  onWorldInit: (msg: WorldInitMessage) => void;
  onStateUpdate: (msg: StateUpdateMessage) => void;
  onWorldDelta?: (msg: WorldDeltaMessage) => void;
  onMoveAccepted?: (msg: MoveAcceptedMessage) => void;
  onTaskAccepted?: (msg: TaskAcceptedMessage) => void;
  onTaskRejected?: (msg: TaskRejectedMessage) => void;
  onInventoryResult?: (msg: InventoryResultMessage) => void;
}

export class WorldSocket {
  private ws: WebSocket | null = null;
  private handlers: WorldSocketHandlers;
  private closedByUser = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private presence: Presence;

  constructor(handlers: WorldSocketHandlers) {
    this.handlers = handlers;
    this.presence = new Presence((msg) => this.send(msg));
  }

  public connect(): void {
    this.closedByUser = false;
    this.clearTimers();
    this.handlers.onStatusChange(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const socket = new WebSocket(wsUrl);
    this.ws = socket;

    socket.onopen = () => {
      this.reconnectAttempt = 0;
      this.handlers.onStatusChange('connected');
      this.presence.connected();
      this.pingTimer = window.setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 15000);
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as ServerMessage;
        if (msg.type === 'world:init') {
          this.handlers.onWorldInit(msg);
        } else if (msg.type === 'state:update') {
          this.handlers.onStateUpdate(msg);
        } else if (msg.type === 'world:delta') {
          this.handlers.onWorldDelta?.(msg);
        } else if (msg.type === 'move:accepted') {
          this.handlers.onMoveAccepted?.(msg);
        } else if (msg.type === 'task:accepted') {
          this.handlers.onTaskAccepted?.(msg);
        } else if (msg.type === 'task:rejected') {
          this.handlers.onTaskRejected?.(msg);
        } else if (msg.type === 'inventory:result') {
          this.handlers.onInventoryResult?.(msg);
        }
      } catch {
        // ignore malformed packets
      }
    };

    socket.onclose = () => {
      this.clearTimers();
      this.ws = null;
      if (!this.closedByUser) {
        this.scheduleReconnect();
      }
    };

    socket.onerror = () => {
      socket.close();
    };
  }

  public sendMoveIntent(worldX: number, worldY: number, interrupt = false): void {
    this.send({
      type: 'move_intent',
      x: worldX,
      y: worldY,
      interrupt,
    });
  }

  public quickGather(tx: number, ty: number, objectId?: string | null): void {
    this.send({
      type: 'gather:quick',
      tx,
      ty,
      objectId: objectId ?? null,
    });
  }

  public enqueueTask(
    taskType: TaskType,
    tx: number,
    ty: number,
    payload?: Record<string, unknown>
  ): void {
    this.send({
      type: 'task:enqueue',
      taskType,
      tx,
      ty,
      payload: payload ?? {},
    });
  }

  public adjustTaskDuration(
    taskId: string,
    options: { deltaSeconds?: number; setRemainingSeconds?: number }
  ): void {
    this.send({
      type: 'task:adjust_duration',
      taskId,
      deltaSeconds: options.deltaSeconds,
      setRemainingSeconds: options.setRemainingSeconds,
    });
  }

  public callAnimal(animalId: string): void {
    this.send({
      type: 'animal:call',
      animalId,
    });
  }

  public reorderTask(taskId: string, direction: 'up' | 'down'): void {
    this.send({
      type: 'task:reorder',
      taskId,
      direction,
    });
  }

  public cancelTask(taskId: string): void {
    this.send({
      type: 'task:cancel',
      taskId,
    });
  }

  public clearPendingTasks(clearAll = false): void {
    this.send({
      type: 'task:clear',
      clearAll,
    });
  }

  public clearHistory(): void {
    this.send({
      type: 'history:clear',
    });
  }

  /** Inventory and storage intents; the server validates and answers with inventory:result. */
  public inventory(type: string, fields: Record<string, unknown>): boolean {
    return this.send({ type, ...fields });
  }

  private send(data: Record<string, unknown>): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  public destroy(): void {
    this.closedByUser = true;
    this.clearTimers();
    this.presence.stop();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private scheduleReconnect(): void {
    this.handlers.onStatusChange('reconnecting');
    const delayMs = Math.min(4000, 450 * Math.pow(1.5, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.connect();
    }, delayMs);
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
