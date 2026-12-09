import { useMemo, useState } from 'react';
import { uiIconUrls } from '../game/itemArt';
import type { PixelIconMap } from '../game/types';
import type { InventoryPanel } from './inventory/InventoryWindows';

// Three compact pixel buttons: the main menu, LuxBot's inventory and the global overview.

interface Props {
  pixelIcons: PixelIconMap;
  panel: InventoryPanel | null;
  onTogglePanel: (kind: 'robot' | 'global') => void;
  robotLoad: { used: number; capacity: number };
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

const MENU: { section: string; entries: { label: string; available: boolean; note?: string }[] }[] = [
  {
    section: 'Game',
    entries: [
      { label: 'Save', available: false, note: 'Not available yet' },
      { label: 'Load', available: false, note: 'Not available yet' },
    ],
  },
  {
    section: 'Settings',
    entries: [
      { label: 'Interface scale', available: false, note: 'Not available yet' },
      { label: 'Sound', available: false, note: 'Not available yet' },
      { label: 'Music', available: false, note: 'Not available yet' },
      { label: 'Controls', available: false, note: 'Not available yet' },
    ],
  },
];

const HELP: [string, string][] = [
  ['Click a resource', '5 s of gathering; click again for more, up to 60 s'],
  ['Right-click / hold', 'Longer instructions and more actions'],
  ['Shift + click', 'Walk there when LuxBot is idle'],
  ['Click a box', 'Walk over and open it'],
  ['Click / right-click a slot', 'Move one / the whole stack across'],
  ['Hold a slot (touch)', 'Move the whole stack across'],
  ['Drag a stack', 'Rearrange, merge, or drop it on the ground'],
  ['Drag a pile', 'Pick it up into LuxBot'],
];

export function MainNav({ pixelIcons, panel, onTogglePanel, robotLoad }: Props) {
  const ui = useMemo(() => uiIconUrls(), []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  return (
    <div
      className="pointer-events-auto relative flex items-center gap-1"
      onPointerDown={stop}
      onPointerUp={stop}
      onMouseDown={stop}
      onTouchStart={stop}
      onWheel={stop}
    >
      <button
        type="button"
        className="px-btn"
        aria-label="Main menu"
        aria-expanded={menuOpen}
        aria-pressed={menuOpen}
        title="Menu"
        onClick={() => {
          setMenuOpen(!menuOpen);
          setHelpOpen(false);
        }}
      >
        <img src={ui.menu} alt="" width={16} height={16} style={{ width: 16, height: 16 }} />
      </button>
      <button
        type="button"
        className="px-btn"
        aria-label="LuxBot's inventory"
        aria-pressed={panel?.kind === 'robot' || panel?.kind === 'storage'}
        title={`LuxBot's inventory (${robotLoad.used}/${robotLoad.capacity} slots used)`}
        onClick={() => onTogglePanel('robot')}
      >
        {pixelIcons.robot ? (
          <img src={pixelIcons.robot} alt="" width={18} height={20} style={{ width: 18, height: 20 }} />
        ) : (
          'Bot'
        )}
        <span className="text-[11px] tabular-nums text-[#a3b5af]">
          {robotLoad.used}/{robotLoad.capacity}
        </span>
      </button>
      <button
        type="button"
        className="px-btn"
        aria-label="Everything you own"
        aria-pressed={panel?.kind === 'global'}
        title="Everything you own"
        onClick={() => onTogglePanel('global')}
      >
        <img src={ui.storage} alt="" width={16} height={16} style={{ width: 16, height: 16 }} />
      </button>

      {menuOpen && (
        <div data-px-panel className="px-panel absolute left-0 top-full z-40 mt-1 w-52 p-1.5 text-[12px]" role="menu">
          {MENU.map((group) => (
            <div key={group.section} className="mb-1">
              <div className="px-title px-1 pb-0.5">{group.section}</div>
              {group.entries.map((entry) => (
                <button
                  key={entry.label}
                  type="button"
                  role="menuitem"
                  disabled={!entry.available}
                  aria-disabled={!entry.available}
                  title={entry.note}
                  className="flex w-full items-center justify-between px-2 py-1 text-left text-[#f5f2e6] disabled:cursor-not-allowed disabled:text-[#6f7d79]"
                >
                  <span>{entry.label}</span>
                  {!entry.available && <span className="text-[10px] text-[#6f7d79]">soon</span>}
                </button>
              ))}
            </div>
          ))}
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center justify-between px-2 py-1 text-left text-[#f5f2e6] hover:bg-white/10"
            onClick={() => {
              setHelpOpen(true);
              setMenuOpen(false);
            }}
          >
            <span className="px-title">Help</span>
          </button>
        </div>
      )}

      {helpOpen && (
        <div data-px-panel className="px-panel absolute left-0 top-full z-40 mt-1 w-[min(92vw,320px)] p-2 text-[11px]" role="dialog" aria-label="Help">
          <div className="mb-1 flex items-center">
            <span className="px-title">Help</span>
            <span className="flex-1" />
            <button type="button" className="px-btn px-small" aria-label="Close help" onClick={() => setHelpOpen(false)}>
              <img src={ui.close} alt="" style={{ width: 8, height: 8 }} />
            </button>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
            {HELP.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-[#e5be69]">{k}</dt>
                <dd className="text-[#dbe3df]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
