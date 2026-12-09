import { useEffect, useMemo, useRef, useState } from 'react';
import { CONTAINER_TRIM, itemIconUrls, uiIconUrls } from '../../game/itemArt';
import type {
  ContainerData,
  InventoryData,
  ItemInfo,
  PileData,
  PixelIconMap,
} from '../../game/types';

// The robot, storage and global inventory windows. The browser only shows state and sends
// intents; the simulation decides what really moves (see backend/inventory.py).

export type InventoryPanel = { kind: 'robot' } | { kind: 'storage'; containerId: string } | { kind: 'global' };

type Mode = 'none' | 'split' | 'lock';

interface Held {
  invId: string;
  slot: number;
  item: string;
  qty: number;
}

interface DragSource {
  kind: 'slot' | 'pile';
  invId: string;
  slot: number;
  item: string;
  qty: number;
  pileId?: string;
}

interface PressState {
  invId: string;
  slot: number;
  pointerId: number;
  button: number;
  x: number;
  y: number;
  longPress: number | null;
  consumed: boolean;
}

interface Props {
  panel: InventoryPanel | null;
  onClose: () => void;
  inventory: InventoryData | null;
  containers: ContainerData[];
  piles: PileData[];
  materials: Record<string, number>;
  items: Record<string, ItemInfo>;
  colors: { id: string; label: string }[];
  pixelIcons: PixelIconMap;
  connected: boolean;
  pileDrag: { pileId: string; x: number; y: number } | null;
  send: (type: string, fields: Record<string, unknown>) => void;
  tileAtClient: (clientX: number, clientY: number) => { tx: number; ty: number } | null;
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** What lies under a browser point: an inventory slot, the open game world, or nothing. */
export function inventoryTargetAt(x: number, y: number): { invId: string; slot: number | null } | 'world' | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const slotEl = el.closest('[data-slot]') as HTMLElement | null;
  const invEl = el.closest('[data-inv]') as HTMLElement | null;
  if (invEl?.dataset.inv) {
    return { invId: invEl.dataset.inv, slot: slotEl ? Number(slotEl.dataset.slot) : null };
  }
  if (el.closest('[data-px-panel]')) return null;
  if (el.tagName === 'CANVAS') return 'world';
  return null;
}

function itemName(items: Record<string, ItemInfo>, item: string, qty = 2): string {
  const meta = items[item];
  if (!meta) return item.replace(/_/g, ' ');
  return qty === 1 ? meta.label : meta.plural;
}

function Icon({ src, alt, size = 24 }: { src?: string; alt: string; size?: number }) {
  if (!src) return null;
  return <img src={src} alt={alt} width={size} height={size} draggable={false} />;
}

export function InventoryWindows(props: Props) {
  const {
    panel,
    onClose,
    inventory,
    containers,
    piles,
    materials,
    items,
    colors,
    pixelIcons,
    connected,
    pileDrag,
    send,
    tileAtClient,
  } = props;

  const itemIcons = useMemo(() => itemIconUrls(), []);
  const ui = useMemo(() => uiIconUrls(), []);

  const [mode, setMode] = useState<Mode>('none');
  const [allButOne, setAllButOne] = useState(false);
  const [held, setHeld] = useState<Held | null>(null);
  const [drag, setDragState] = useState<(DragSource & { x: number; y: number }) | null>(null);
  // Pointer handlers read the ref: a fast flick can release before React re-renders
  const dragRef = useRef<(DragSource & { x: number; y: number }) | null>(null);
  const setDrag = (next: (DragSource & { x: number; y: number }) | null) => {
    dragRef.current = next;
    setDragState(next);
  };
  const [hoverTarget, setHoverTarget] = useState<string | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [tooltip, setTooltip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const pressRef = useRef<PressState | null>(null);

  const container =
    panel?.kind === 'storage' ? containers.find((c) => c.id === panel.containerId) ?? null : null;
  const inventories = useMemo(() => {
    const map = new Map<string, InventoryData>();
    if (inventory) map.set('robot', inventory);
    for (const c of containers) map.set(c.id, c.inventory);
    return map;
  }, [inventory, containers]);

  // A held split portion exists only in this window: closing, switching or losing the
  // connection simply lets go of it, and the items never left their slot on the server.
  useEffect(() => {
    setHeld(null);
    setSettingsOpen(false);
    setTooltip(null);
  }, [panel?.kind, container?.id]);
  useEffect(() => {
    if (!connected) {
      setHeld(null);
      setDrag(null);
    }
  }, [connected]);
  useEffect(() => {
    if (mode !== 'split') setHeld(null);
  }, [mode]);

  // Keep a held portion honest if the source stack changes underneath it
  useEffect(() => {
    if (!held) return;
    const src = inventories.get(held.invId)?.slots[held.slot];
    if (!src || src.item !== held.item) setHeld(null);
    else if (src.qty < held.qty) setHeld({ ...held, qty: src.qty });
  }, [inventories, held]);

  // Window listeners use the capture phase: the panel stops bubbling so clicks never reach
  // the world behind it.

  // Clicking anywhere outside the window puts a held split portion back
  useEffect(() => {
    if (!held) return;
    const down = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.('[data-px-panel]')) setHeld(null);
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [held]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (held) {
        setHeld(null);
        e.stopImmediatePropagation();
      } else if (drag) {
        setDrag(null);
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [held, drag]);

  const opposite = (invId: string): string | null => {
    if (panel?.kind !== 'storage' || !container) return null;
    return invId === 'robot' ? container.id : 'robot';
  };

  const transfer = (from: string, fromSlot: number, to: string, toSlot: number | null, qty: number) => {
    send('inventory:transfer', { from, fromSlot, to, toSlot, qty, allButOne });
  };

  const targetAt = inventoryTargetAt;

  // Follow the pointer while dragging a stack, a pile, or carrying a split portion
  useEffect(() => {
    if (!drag && !held && !pileDrag) return;
    const move = (e: PointerEvent) => {
      setPointer({ x: e.clientX, y: e.clientY });
      if (drag || pileDrag) {
        const t = targetAt(e.clientX, e.clientY);
        setHoverTarget(t && t !== 'world' ? `${t.invId}:${t.slot ?? ''}` : null);
      }
    };
    window.addEventListener('pointermove', move, true);
    return () => window.removeEventListener('pointermove', move, true);
  });

  // A pile dragged in from the world follows the pointer until the scene reports the drop
  useEffect(() => {
    if (pileDrag) setPointer({ x: pileDrag.x, y: pileDrag.y });
    else setHoverTarget(null);
  }, [pileDrag]);

  const slotClick = (invId: string, slot: number, button: number) => {
    const inv = inventories.get(invId);
    const stack = inv?.slots[slot] ?? null;

    if (mode === 'split') {
      if (held) {
        if (held.invId === invId && held.slot === slot) {
          setHeld(null); // put it back
          return;
        }
        if (held.invId === invId) {
          send('inventory:transfer', { from: invId, fromSlot: held.slot, to: invId, toSlot: slot, qty: held.qty });
        } else {
          transfer(held.invId, held.slot, invId, slot, held.qty);
        }
        setHeld(null);
        return;
      }
      if (stack) setHeld({ invId, slot, item: stack.item, qty: Math.ceil(stack.qty / 2) });
      return;
    }
    if (!stack) return;
    if (mode === 'lock') {
      send('inventory:lock', { inventoryId: invId, item: stack.item });
      return;
    }
    const to = opposite(invId);
    if (!to) return;
    transfer(invId, slot, to, null, button === 2 ? stack.qty : 1);
  };

  const onSlotPointerDown = (e: React.PointerEvent, invId: string, slot: number) => {
    e.stopPropagation();
    if (e.button !== 0 && e.button !== 2) return;
    const press: PressState = {
      invId,
      slot,
      pointerId: e.pointerId,
      button: e.button,
      x: e.clientX,
      y: e.clientY,
      longPress: null,
      consumed: false,
    };
    if (e.pointerType === 'touch' && mode === 'none') {
      // Touch: hold a slot to move the whole stack (the right-click of a phone)
      press.longPress = window.setTimeout(() => {
        if (pressRef.current !== press || dragRef.current) return;
        press.consumed = true;
        slotClick(invId, slot, 2);
      }, 450);
    }
    pressRef.current = press;
  };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const press = pressRef.current;
      if (!press || dragRef.current || e.pointerId !== press.pointerId || mode !== 'none' || held) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) return;
      const stack = inventories.get(press.invId)?.slots[press.slot];
      if (press.longPress !== null) window.clearTimeout(press.longPress);
      if (!stack || press.consumed) {
        pressRef.current = null;
        return;
      }
      setDrag({ kind: 'slot', invId: press.invId, slot: press.slot, item: stack.item, qty: stack.qty, x: e.clientX, y: e.clientY });
      setTooltip(null);
    };
    const up = (e: PointerEvent) => {
      const press = pressRef.current;
      if (press && e.pointerId === press.pointerId) {
        if (press.longPress !== null) window.clearTimeout(press.longPress);
        pressRef.current = null;
        const drag = dragRef.current;
        if (drag) {
          const t = targetAt(e.clientX, e.clientY);
          if (t === 'world') {
            if (drag.invId === 'robot') {
              const tile = tileAtClient(e.clientX, e.clientY);
              send('inventory:drop', { fromSlot: drag.slot, qty: drag.qty, tx: tile?.tx, ty: tile?.ty, allButOne });
            }
          } else if (t) {
            if (t.invId === drag.invId) {
              if (t.slot !== null && t.slot !== drag.slot) {
                send('inventory:transfer', { from: drag.invId, fromSlot: drag.slot, to: t.invId, toSlot: t.slot, qty: drag.qty });
              }
            } else {
              transfer(drag.invId, drag.slot, t.invId, t.slot, drag.qty);
            }
          }
          setDrag(null);
          setHoverTarget(null);
        } else if (!press.consumed) {
          const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-slot]') as HTMLElement | null;
          const sameSlot =
            el && Number(el.dataset.slot) === press.slot && el.closest('[data-inv]')?.getAttribute('data-inv') === press.invId;
          if (sameSlot) slotClick(press.invId, press.slot, press.button);
        }
      }
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  });

  const showTip = (e: React.PointerEvent, invId: string, slot: number) => {
    if (drag || e.pointerType === 'touch') return;
    const inv = inventories.get(invId);
    const stack = inv?.slots[slot];
    if (!inv || !stack) {
      setTooltip(null);
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const locked = inv.locks.includes(stack.item);
    const total = inv.slots.reduce((n, s) => n + (s && s.item === stack.item ? s.qty : 0), 0);
    let text = `${itemName(items, stack.item, stack.qty)} ×${stack.qty}`;
    if (total !== stack.qty) text += ` (${total} in all)`;
    if (locked) text += ' · locked: the last one stays';
    setTooltip({ text, x: rect.left + rect.width / 2, y: rect.top - 4 });
  };

  const renderGrid = (inv: InventoryData, owner: string) => (
    <div data-inv={inv.id} className="px-grid" aria-label={`${owner} inventory`}>
      {inv.slots.map((stack, i) => {
        let qty = stack?.qty ?? 0;
        if (held && held.invId === inv.id && held.slot === i) qty -= held.qty;
        if (drag && drag.kind === 'slot' && drag.invId === inv.id && drag.slot === i) qty = 0;
        const shown = stack && qty > 0;
        const locked = stack ? inv.locks.includes(stack.item) : false;
        return (
          <div
            key={i}
            data-slot={i}
            className="px-slot"
            data-empty={!shown}
            data-target={hoverTarget === `${inv.id}:${i}` || undefined}
            role="button"
            aria-label={`${owner} slot ${i + 1}: ${shown ? `${itemName(items, stack.item, qty)} ×${qty}${locked ? ', locked' : ''}` : 'empty'}`}
            onPointerDown={(e) => onSlotPointerDown(e, inv.id, i)}
            onPointerEnter={(e) => showTip(e, inv.id, i)}
            onPointerLeave={() => setTooltip(null)}
            onContextMenu={(e) => e.preventDefault()}
          >
            {shown && (
              <>
                <img className="px-item" src={itemIcons[stack.item]} alt={itemName(items, stack.item)} draggable={false} />
                <span className="px-qty">{qty}</span>
                {locked && <img className="px-lock" src={ui.lock_small} alt="locked" />}
              </>
            )}
          </div>
        );
      })}
    </div>
  );

  const modeButtons = (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className="px-btn px-small"
        aria-pressed={mode === 'split'}
        title="Split: click a stack to pick up half, then click where it goes"
        onClick={() => setMode(mode === 'split' ? 'none' : 'split')}
      >
        <Icon src={ui.split} alt="Split" />
      </button>
      <button
        type="button"
        className="px-btn px-small"
        aria-pressed={allButOne}
        title="All but one: transfers keep one of each item type behind"
        onClick={() => setAllButOne(!allButOne)}
      >
        <Icon src={ui.all_but_one} alt="All but one" />
      </button>
      <button
        type="button"
        className="px-btn px-small"
        aria-pressed={mode === 'lock'}
        title="Lock: click an item to always keep its last one in this inventory"
        onClick={() => setMode(mode === 'lock' ? 'none' : 'lock')}
      >
        <Icon src={ui.lock} alt="Lock" />
      </button>
    </div>
  );

  const header = (iconSrc: string | undefined, title: string, extra?: React.ReactNode) => (
    <div className="mb-1 flex items-center gap-1.5">
      {iconSrc && <img src={iconSrc} alt="" width={16} height={16} className="shrink-0" />}
      <span className="px-title truncate">{title}</span>
      <span className="flex-1" />
      {extra}
    </div>
  );

  const closeButton = (
    <button type="button" className="px-btn px-small" aria-label="Close" onClick={onClose}>
      <Icon src={ui.close} alt="Close" size={8} />
    </button>
  );

  const modeHint =
    held
      ? `Holding ${held.qty} ${itemName(items, held.item, held.qty).toLowerCase()}: click a slot to place, Esc to put back`
      : mode === 'split'
      ? 'Split: click a stack to pick up half'
      : mode === 'lock'
      ? 'Lock: click an item to keep its last one here'
      : null;

  let body: React.ReactNode = null;

  if (panel?.kind === 'robot' && inventory) {
    body = (
      <>
        {header(pixelIcons.robot, 'LuxBot', (
          <>
            {modeButtons}
            {closeButton}
          </>
        ))}
        {renderGrid(inventory, 'LuxBot')}
        <div className="px-label mt-1 w-0 min-w-full">{modeHint ?? 'Drag to rearrange · drag onto the world to drop'}</div>
      </>
    );
  } else if (panel?.kind === 'storage' && inventory && container) {
    const trim = CONTAINER_TRIM[container.color] ?? CONTAINER_TRIM.natural;
    const bulk = (direction: 'give' | 'receive', matching: boolean) =>
      send('inventory:bulk', { containerId: container.id, direction, matching, allButOne });
    body = (
      <>
        {header(pixelIcons.robot, 'LuxBot', (
          <>
            {modeButtons}
            {closeButton}
          </>
        ))}
        {renderGrid(inventory, 'LuxBot')}
        <div className="my-1.5 grid grid-cols-2 gap-1" role="group" aria-label="Bulk transfer">
          <div className="flex justify-center gap-1" title="LuxBot gives to the box">
            <button type="button" className="px-btn flex-1" title="Give all: LuxBot puts everything in the box" onClick={() => bulk('give', false)}>
              <Icon src={ui.give_all} alt="Give all" />
            </button>
            <button type="button" className="px-btn flex-1" title="Give matching: only items the box already holds" onClick={() => bulk('give', true)}>
              <Icon src={ui.give_matching} alt="Give matching" />
            </button>
          </div>
          <div className="flex justify-center gap-1" title="LuxBot takes from the box">
            <button type="button" className="px-btn flex-1" title="Receive all: LuxBot takes everything from the box" onClick={() => bulk('receive', false)}>
              <Icon src={ui.receive_all} alt="Receive all" />
            </button>
            <button type="button" className="px-btn flex-1" title="Receive matching: only items LuxBot already carries" onClick={() => bulk('receive', true)}>
              <Icon src={ui.receive_matching} alt="Receive matching" />
            </button>
          </div>
        </div>
        <div
          className="mb-1 flex items-center gap-1.5 border-t-2 pt-1"
          style={{ borderColor: trim.dark }}
        >
          <span className="inline-block h-3 w-3 shrink-0" style={{ background: trim.lid, boxShadow: `inset 0 -1px 0 ${trim.dark}` }} />
          <span className="px-title truncate" style={{ color: trim.light }}>
            {container.name}
          </span>
          <span className="px-label">
            {container.inventory.playerFilter.length > 0
              ? `· ${container.inventory.playerFilter.map((i) => itemName(items, i)).join(', ')} only`
              : ''}
          </span>
          <span className="flex-1" />
          <button
            type="button"
            className="px-btn px-small"
            aria-pressed={settingsOpen}
            title="Name, colour and filter"
            onClick={() => setSettingsOpen(!settingsOpen)}
          >
            <Icon src={ui.edit} alt="Customise box" />
          </button>
        </div>
        {renderGrid(container.inventory, container.name)}
        {settingsOpen && (
          <ContainerSettings
            key={container.id}
            container={container}
            items={items}
            itemIcons={itemIcons}
            colors={colors}
            send={send}
          />
        )}
        <div className="px-label mt-1 w-0 min-w-full">{modeHint ?? 'Click: move one · right-click: move a stack · drag: choose the slot'}</div>
      </>
    );
  } else if (panel?.kind === 'global') {
    body = (
      <GlobalInventory
        inventory={inventory}
        containers={containers}
        piles={piles}
        materials={materials}
        items={items}
        itemIcons={itemIcons}
        boxIcon={ui.storage}
        close={closeButton}
      />
    );
  }

  const ghost = drag
    ? { item: drag.item, qty: drag.qty, x: pointer?.x ?? drag.x, y: pointer?.y ?? drag.y }
    : held && pointer
    ? { item: held.item, qty: held.qty, x: pointer.x, y: pointer.y }
    : pileDrag
    ? (() => {
        const pile = piles.find((p) => p.id === pileDrag.pileId);
        return pile?.item ? { item: pile.item, qty: pile.qty, x: pointer?.x ?? pileDrag.x, y: pointer?.y ?? pileDrag.y } : null;
      })()
    : null;

  return (
    <>
      {body && (
        <div className="pointer-events-none fixed inset-x-0 bottom-14 z-30 flex justify-center px-2">
          <div
            data-px-panel
            role="dialog"
            aria-label={panel?.kind === 'global' ? 'Everything you own' : 'Inventory'}
            className="px-panel pointer-events-auto max-h-[calc(100dvh-140px)] overflow-y-auto p-2"
            onPointerDown={stop}
            onPointerUp={stop}
            onMouseDown={stop}
            onTouchStart={stop}
            onWheel={stop}
            onContextMenu={(e) => e.preventDefault()}
          >
            {body}
          </div>
        </div>
      )}
      {tooltip && body && !ghost && (
        <div className="px-tooltip" style={{ left: tooltip.x, top: tooltip.y, transform: 'translate(-50%, -100%)' }}>
          {tooltip.text}
        </div>
      )}
      {ghost && (
        <div className="px-ghost" style={{ left: ghost.x, top: ghost.y }}>
          <img src={itemIcons[ghost.item]} alt="" />
          <span className="px-qty absolute -right-1 bottom-0 text-[11px] text-[#f5f2e6] [text-shadow:1px_1px_0_#0d1214]">
            {ghost.qty}
          </span>
        </div>
      )}
    </>
  );
}

function ContainerSettings({
  container,
  items,
  itemIcons,
  colors,
  send,
}: {
  container: ContainerData;
  items: Record<string, ItemInfo>;
  itemIcons: Record<string, string>;
  colors: { id: string; label: string }[];
  send: (type: string, fields: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(container.name);
  const filter = new Set(container.inventory.playerFilter);
  const allowed = container.inventory.mandatoryFilter;
  const configure = (fields: Record<string, unknown>) => send('storage:configure', { containerId: container.id, ...fields });
  const saveName = () => {
    if (name.trim() && name !== container.name) configure({ name });
  };

  return (
    <div className="mt-1.5 flex flex-col gap-1.5 border-t-2 border-[#0d1214] pt-1.5">
      <label className="flex items-center gap-1.5">
        <span className="px-label w-12 shrink-0">Name</span>
        <input
          className="px-input"
          value={name}
          maxLength={24}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
      <div className="flex items-center gap-1.5">
        <span className="px-label w-12 shrink-0">Colour</span>
        <div className="flex flex-wrap gap-1">
          {colors.map((c) => (
            <button
              key={c.id}
              type="button"
              className="px-swatch"
              title={c.label}
              aria-label={c.label}
              aria-pressed={container.color === c.id}
              style={{ background: CONTAINER_TRIM[c.id]?.lid }}
              onClick={() => configure({ color: c.id })}
            />
          ))}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="px-label w-12 shrink-0">Accepts</span>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className="px-btn px-small"
            aria-pressed={filter.size === 0}
            title="No filter: accepts anything"
            onClick={() => configure({ filter: [] })}
          >
            Any
          </button>
          {Object.keys(items)
            .filter((i) => !allowed || allowed.includes(i))
            .map((item) => (
              <button
                key={item}
                type="button"
                className="px-btn px-small"
                aria-pressed={filter.has(item)}
                title={items[item].plural}
                onClick={() => {
                  const next = new Set(filter);
                  if (next.has(item)) next.delete(item);
                  else next.add(item);
                  configure({ filter: [...next] });
                }}
              >
                <img src={itemIcons[item]} alt={items[item].plural} width={12} height={12} />
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}

function GlobalInventory({
  inventory,
  containers,
  piles,
  materials,
  items,
  itemIcons,
  boxIcon,
  close,
}: {
  inventory: InventoryData | null;
  containers: ContainerData[];
  piles: PileData[];
  materials: Record<string, number>;
  items: Record<string, ItemInfo>;
  itemIcons: Record<string, string>;
  boxIcon: string;
  close: React.ReactNode;
}) {
  const count = (inv: InventoryData | null | undefined, item: string) =>
    inv ? inv.slots.reduce((n, s) => n + (s && s.item === item ? s.qty : 0), 0) : 0;
  const rows = Object.keys(items)
    .map((item) => ({
      item,
      total: materials[item] ?? 0,
      robot: count(inventory, item),
      boxes: containers.reduce((n, c) => n + count(c.inventory, item), 0),
      ground: piles.reduce((n, p) => n + (p.item === item ? p.qty : 0), 0),
    }))
    .filter((r) => r.total > 0);

  return (
    <div className="w-[min(92vw,300px)]">
      <div className="mb-1 flex items-center gap-1.5">
        <img src={boxIcon} alt="" width={16} height={16} />
        <span className="px-title">Everything you own</span>
        <span className="flex-1" />
        {close}
      </div>
      {rows.length === 0 ? (
        <div className="px-label py-2">Nothing gathered yet.</div>
      ) : (
        <table className="w-full border-separate border-spacing-y-0.5 text-[12px]">
          <thead>
            <tr className="px-label text-left">
              <th className="font-normal" />
              <th className="font-normal">Item</th>
              <th className="text-right font-normal">Total</th>
              <th className="text-right font-normal" title="Carried by LuxBot">Bot</th>
              <th className="text-right font-normal" title="In storage boxes">Box</th>
              <th className="text-right font-normal" title="On the ground">Gnd</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.item} className="tabular-nums">
                <td className="w-5">
                  <img src={itemIcons[r.item]} alt="" width={16} height={16} />
                </td>
                <td>{itemName(items, r.item, r.total)}</td>
                <td className="text-right text-[#e5be69]">{r.total}</td>
                <td className="text-right text-[#a3b5af]">{r.robot || '·'}</td>
                <td className="text-right text-[#a3b5af]">{r.boxes || '·'}</td>
                <td className="text-right text-[#a3b5af]">{r.ground || '·'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="px-label mt-1 w-0 min-w-full">A view only: items move physically with LuxBot.</div>
    </div>
  );
}
