/**
 * Engagement heartbeat for gameplay statistics.
 *
 * Each browser keeps a random id in localStorage (an anonymous player) and each tab a random id
 * in sessionStorage. When the WebSocket opens the tab says hello; then it sends a heartbeat every
 * 30 s, whenever its visibility changes, and on the first input after 15 s without one. Only the
 * visibility and how long ago the last input was are sent: never what was typed or clicked, and
 * never the user agent (just a coarse platform and browser family).
 */

declare const __LUXGAME_VERSION__: string;

const BROWSER_KEY = 'luxgame.browserId';
const TAB_KEY = 'luxgame.tabId';
const HEARTBEAT_MS = 30_000;
const INPUT_REPORT_MS = 15_000;

let memoryBrowserId: string | null = null;
let memoryTabId: string | null = null;

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function stored(storage: () => Storage, key: string, fallback: () => string | null, keep: (v: string) => void): string {
  try {
    const existing = storage().getItem(key);
    if (existing) return existing;
    const created = randomId();
    storage().setItem(key, created);
    return created;
  } catch {
    // Storage blocked (private mode, policies): this page load still gets a stable id.
    const existing = fallback();
    if (existing) return existing;
    const created = randomId();
    keep(created);
    return created;
  }
}

export function browserId(): string {
  return stored(() => window.localStorage, BROWSER_KEY, () => memoryBrowserId, (v) => (memoryBrowserId = v));
}

export function tabId(): string {
  return stored(() => window.sessionStorage, TAB_KEY, () => memoryTabId, (v) => (memoryTabId = v));
}

export function platform(): 'desktop' | 'mobile' | 'tablet' | 'unknown' {
  const ua = navigator.userAgent || '';
  if (/iPad|Tablet/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'tablet';
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|Android/i.test(ua)) return 'mobile';
  if (ua) return 'desktop';
  return 'unknown';
}

export function clientFamily(): string {
  const ua = navigator.userAgent || '';
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

export class Presence {
  private lastInput = Date.now();
  private lastReport = 0;
  private timer: number | null = null;
  private readonly send: (msg: Record<string, unknown>) => boolean;

  constructor(send: (msg: Record<string, unknown>) => boolean) {
    this.send = send;
  }

  /** Call when the WebSocket opens. */
  public connected(): void {
    this.report('client:hello', {
      browserId: browserId(),
      tabId: tabId(),
      platform: platform(),
      clientFamily: clientFamily(),
      clientVersion: typeof __LUXGAME_VERSION__ === 'string' ? __LUXGAME_VERSION__ : 'dev',
    });
    if (this.timer === null) {
      this.timer = window.setInterval(() => this.report('client:heartbeat'), HEARTBEAT_MS);
      document.addEventListener('visibilitychange', this.onVisibility);
      for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
        window.addEventListener(type, this.onInput, { passive: true, capture: true });
      }
    }
  }

  public stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
      window.removeEventListener(type, this.onInput, { capture: true });
    }
  }

  private readonly onVisibility = (): void => {
    this.report('client:heartbeat');
  };

  private readonly onInput = (): void => {
    const now = Date.now();
    const quiet = now - this.lastInput >= INPUT_REPORT_MS;
    this.lastInput = now;
    if (quiet || now - this.lastReport >= INPUT_REPORT_MS) {
      this.report('client:heartbeat');
    }
  };

  private report(type: string, extra: Record<string, unknown> = {}): void {
    const now = Date.now();
    const sent = this.send({
      type,
      visible: document.visibilityState === 'visible',
      inputAgoMs: Math.max(0, now - this.lastInput),
      ...extra,
    });
    if (sent) this.lastReport = now;
  }
}
