// Pixel art for inventory items and the inventory interface, drawn in code like every other
// LuxGame sprite. The same maps feed Phaser textures (piles on the ground) and the HTML
// interface (slots and buttons), so an item looks the same wherever it is.

type Palette = Record<string, string>;

interface PixelArt {
  rows: string[];
  palette: Palette;
}

const OUTLINE = '#1c2326';

export const ITEM_ART: Record<string, PixelArt> = {
  logs: {
    palette: { k: '#2a1d14', b: '#8a552a', w: '#c4864b', h: '#e0a96f', r: '#f0d2a0', c: '#a8723f' },
    rows: [
      '............',
      '..kkkkkkkk..',
      '.kbwwwwwwkk.',
      'khbwwwwwwkrk',
      'kbbbbbbbbkck',
      '.kkkkkkkkkk.',
      '.kkkkkkkkk..',
      'kbwwwwwwkkk.',
      'hbwwwwwwkrrk',
      'kbbbbbbbkcrk',
      '.kkkkkkkkkk.',
      '............',
    ],
  },
  stone: {
    palette: { k: '#2f353b', s: '#8f99a3', h: '#c4cdd6', d: '#5c646d', m: '#6f8f5a' },
    rows: [
      '............',
      '....kkkk....',
      '..kkhhssk...',
      '.khhsssssk..',
      '.khssssdsdk.',
      'khssssssddk.',
      'kssssdssddk.',
      'ksssssdddddk',
      'kmssddddddk.',
      '.kkddddddkk.',
      '...kkkkkk...',
      '............',
    ],
  },
  berries: {
    palette: { k: '#2a1420', r: '#c2334d', p: '#7d2a5c', h: '#ff8a9a', g: '#5fae4f', d: '#3a7a35' },
    rows: [
      '.....gg.....',
      '....gddg....',
      '...kkgdkk...',
      '..krhrkrhk..',
      '..krrrkrrpk.',
      '.kkkpkkkpk..',
      'krhrkkrhrk..',
      'krrrpkrrrpk.',
      'kprrpkpprpk.',
      '.kppk.kppk..',
      '..kk...kk...',
      '............',
    ],
  },
  fibers: {
    palette: { k: '#1f3318', g: '#7fd466', h: '#b9f0a0', d: '#4f9a3c', t: '#c9a46a', b: '#8a6a3a' },
    rows: [
      '..k..k..k...',
      '.kgk.kgkkhk.',
      '.kgkkgdkhgk.',
      '..kgkgdkgk..',
      '..kgdgdgdk..',
      '...kgdgdk...',
      '..kttbttbk..',
      '...kgdgdk...',
      '..kgdgdgdk..',
      '.kgdk.kdgdk.',
      '.kk.....kk..',
      '............',
    ],
  },
  planks: {
    palette: { k: '#2a1d14', w: '#d49b63', h: '#f0c48a', d: '#9a6232', n: '#6e4220' },
    rows: [
      '............',
      'kkkkkkkkkkk.',
      'khhhhhhhhhhk',
      'kwwwwnwwwwwk',
      'kdddddddddk.',
      'kkkkkkkkkkk.',
      '.kkkkkkkkkkk',
      'khhhhhhhhhhk',
      'kwwwwwwnwwwk',
      '.kdddddddddk',
      '.kkkkkkkkkkk',
      '............',
    ],
  },
  cut_stone: {
    palette: { k: '#2f353b', s: '#a5afb9', h: '#dde4ea', d: '#6b737c' },
    rows: [
      '............',
      '.kkkkkkkkkk.',
      '.khhhhhhhhdk',
      '.khssssssssk',
      '.khssssssssk',
      '.kddddddddk.',
      'kkkkkkkkkkk.',
      'khhhhhkhhhdk',
      'khsssskssssk',
      'kdddddkddddk',
      'kkkkkkkkkkkk',
      '............',
    ],
  },
  berry_press: {
    palette: { k: '#1f1a22', l: '#c26b42', b: '#e5be69', g: '#d7e8ee', r: '#b3243f', h: '#ff7a8c', d: '#7a1a30' },
    rows: [
      '...kkkkkk...',
      '..klllllbk..',
      '..kkkkkkkk..',
      '..kgggggk...',
      '.kgrrrrrgk..',
      '.kghrrrrgk..',
      '.kgrbbbrgk..',
      '.kgrbbbrgk..',
      '.kgrrrrdgk..',
      '.kgddddddk..',
      '..kkkkkkk...',
      '............',
    ],
  },
};

const UI_PALETTE: Palette = {
  k: OUTLINE,
  w: '#fff6d6',
  g: '#8ef5d4',
  d: '#4f9687',
  y: '#ffd166',
  b: '#e5be69',
  r: '#b38336',
  o: '#c4864b',
  n: '#8a552a',
  m: '#a3b5af',
  x: '#f28482',
};

export type UiIconKey =
  | 'menu'
  | 'storage'
  | 'close'
  | 'give_all'
  | 'give_matching'
  | 'receive_all'
  | 'receive_matching'
  | 'split'
  | 'all_but_one'
  | 'lock'
  | 'lock_small'
  | 'edit';

export const UI_ART: Record<UiIconKey, PixelArt> = {
  menu: {
    palette: UI_PALETTE,
    rows: [
      '............',
      '.kkkkkkkkkk.',
      '.kwwwwwwwwk.',
      '.kkkkkkkkkk.',
      '............',
      '.kkkkkkkkkk.',
      '.kwwwwwwwwk.',
      '.kkkkkkkkkk.',
      '............',
      '.kkkkkkkkkk.',
      '.kwwwwwwwwk.',
      '.kkkkkkkkkk.',
    ],
  },
  storage: {
    palette: UI_PALETTE,
    rows: [
      '............',
      '.kkkkkkkkkk.',
      'kbbbbbbbbbbk',
      'krrrrkkrrrrk',
      'kkkkkyykkkkk',
      'kooooooooook',
      'kooooooooook',
      'knnnnnnnnnnk',
      'kooooooooook',
      'knnnnnnnnnnk',
      'kkkkkkkkkkkk',
      '............',
    ],
  },
  close: {
    palette: UI_PALETTE,
    rows: [
      '........',
      '.kk..kk.',
      '.kwkkwk.',
      '..kwwk..',
      '..kwwk..',
      '.kwkkwk.',
      '.kk..kk.',
      '........',
    ],
  },
  give_all: {
    palette: UI_PALETTE,
    rows: [
      '...kkkkkk...',
      '...kggggk...',
      '.kkkggggkkk.',
      '.kggggggggk.',
      '..kggggggk..',
      '...kggggk...',
      '.kkkkggkkkk.',
      '.kggkkkkggk.',
      '..kggggggk..',
      '...kggggk...',
      '....kggk....',
      '.....kk.....',
    ],
  },
  give_matching: {
    palette: UI_PALETTE,
    rows: [
      '....kkkk....',
      '....kggk....',
      '..kkkggkkk..',
      '..kggggggk..',
      '...kggggk...',
      '....kggk....',
      '.....kk.....',
      '.kkkkkkkkkk.',
      '.kyyyyyyyyk.',
      '.kkkkkkkkkk.',
      '.kyyyyyyyyk.',
      '.kkkkkkkkkk.',
    ],
  },
  receive_all: {
    palette: UI_PALETTE,
    rows: [
      '.....kk.....',
      '....kbbk....',
      '...kbbbbk...',
      '..kbbbbbbk..',
      '.kbbkkkkbbk.',
      '.kkkkbbkkkk.',
      '...kbbbbk...',
      '..kbbbbbbk..',
      '.kbbbbbbbbk.',
      '.kkkbbbbkkk.',
      '...kbbbbk...',
      '...kkkkkk...',
    ],
  },
  receive_matching: {
    palette: UI_PALETTE,
    rows: [
      '.kkkkkkkkkk.',
      '.kyyyyyyyyk.',
      '.kkkkkkkkkk.',
      '.kyyyyyyyyk.',
      '.kkkkkkkkkk.',
      '.....kk.....',
      '....kbbk....',
      '...kbbbbk...',
      '..kbbbbbbk..',
      '..kkkbbkkk..',
      '....kbbk....',
      '....kkkk....',
    ],
  },
  split: {
    palette: UI_PALETTE,
    rows: [
      '............',
      'kkkkk.......',
      'kwwwk....kk.',
      'kwwwk...kwk.',
      'kkkkk..kwk..',
      '......kwk...',
      '.....kwk....',
      '....kwk..kkk',
      '...kwk...kwk',
      '..kwk....kwk',
      '..kk.....kkk',
      '............',
    ],
  },
  all_but_one: {
    palette: UI_PALETTE,
    rows: [
      '............',
      '.kkkk..kkk..',
      '.kwwk.kwwk..',
      '.kkkk.kkwk..',
      '........kwk.',
      '.kkkkk..kwk.',
      '.kwwwk..kwk.',
      '.kkkkk..kwk.',
      '.......kkwkk',
      '.......kwwwk',
      '.......kkkkk',
      '............',
    ],
  },
  lock: {
    palette: UI_PALETTE,
    rows: [
      '...kkkkkk...',
      '..kmkkkkmk..',
      '..kmk..kmk..',
      '..kmk..kmk..',
      '.kkkkkkkkkk.',
      '.kbbbbbbbbk.',
      '.kbbbkkbbbk.',
      '.kbbbkkbbbk.',
      '.krrrkkrrrk.',
      '.krrrrrrrrk.',
      '.kkkkkkkkkk.',
      '............',
    ],
  },
  lock_small: {
    palette: UI_PALETTE,
    rows: [
      '.kkkk.',
      'kmkkmk',
      'kkkkkk',
      'kbbbbk',
      'kbkkbk',
      'kkkkkk',
    ],
  },
  edit: {
    palette: UI_PALETTE,
    rows: [
      '........kk..',
      '.......kwwk.',
      '......kgkwk.',
      '.....kgggk..',
      '....kgggk...',
      '...kgggk....',
      '..kgggk.....',
      '.kbggk......',
      '.kbbk.......',
      '.kkk........',
      '............',
      '............',
    ],
  },
};

export function paintArt(ctx: CanvasRenderingContext2D, art: PixelArt, ox = 0, oy = 0): void {
  art.rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = art.palette[row[x]];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(ox + x, oy + y, 1, 1);
    }
  });
}

export function artSize(art: PixelArt): { w: number; h: number } {
  return { w: Math.max(...art.rows.map((r) => r.length)), h: art.rows.length };
}

function toDataUrl(art: PixelArt): string {
  const { w, h } = artSize(art);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingEnabled = false;
  paintArt(ctx, art);
  return canvas.toDataURL('image/png');
}

let itemCache: Record<string, string> | null = null;
let uiCache: Record<UiIconKey, string> | null = null;

export function itemIconUrls(): Record<string, string> {
  if (!itemCache) {
    itemCache = Object.fromEntries(Object.entries(ITEM_ART).map(([k, art]) => [k, toDataUrl(art)]));
  }
  return itemCache;
}

export function uiIconUrls(): Record<UiIconKey, string> {
  if (!uiCache) {
    uiCache = Object.fromEntries(
      Object.entries(UI_ART).map(([k, art]) => [k, toDataUrl(art)])
    ) as Record<UiIconKey, string>;
  }
  return uiCache;
}

// Lid and trim colours for storage boxes; the timber body keeps its own colours.
export const CONTAINER_TRIM: Record<string, { lid: string; light: string; dark: string }> = {
  natural: { lid: '#a8723f', light: '#d49b63', dark: '#6e4220' },
  red: { lid: '#b3243f', light: '#e0535e', dark: '#701428' },
  orange: { lid: '#d9792b', light: '#f5a55a', dark: '#8a4516' },
  yellow: { lid: '#e0b23a', light: '#ffd166', dark: '#8f6a14' },
  green: { lid: '#4f9a3c', light: '#7fd466', dark: '#2c5c22' },
  teal: { lid: '#3f8f86', light: '#7ec9b8', dark: '#22524c' },
  blue: { lid: '#3a6fb8', light: '#63b8f2', dark: '#1f3d6e' },
  purple: { lid: '#7d4fb0', light: '#b48ae0', dark: '#45286b' },
  light_grey: { lid: '#a5afb9', light: '#dde4ea', dark: '#6b737c' },
  dark_grey: { lid: '#4a525b', light: '#7a838c', dark: '#262b30' },
};

/** A 16x16 storage box: timber body, coloured lid and trim, brass latch. */
export function paintStorageBox(ctx: CanvasRenderingContext2D, color: string): void {
  const trim = CONTAINER_TRIM[color] ?? CONTAINER_TRIM.natural;
  paintArt(
    ctx,
    {
      palette: {
        k: '#2a1d14',
        L: trim.lid,
        H: trim.light,
        D: trim.dark,
        w: '#c4864b',
        h: '#e0a96f',
        n: '#8a552a',
        y: '#ffd166',
        r: '#b38336',
      },
      rows: [
        '................',
        '................',
        '..kkkkkkkkkkkk..',
        '.kHHHHHHHHHHHHk.',
        '.kLLLLLLLLLLLLk.',
        '.kDDDDDkkDDDDDk.',
        '.kkkkkkyykkkkkk.',
        '.kDhhhhrrhhhhDk.',
        '.kDwwwwwwwwwwDk.',
        '.kDnnnnnnnnnnDk.',
        '.kDhhhhhhhhhhDk.',
        '.kDwwwwwwwwwwDk.',
        '.kDnnnnnnnnnnDk.',
        '.kkkkkkkkkkkkkk.',
        '..kk........kk..',
        '................',
      ],
    }
  );
}
