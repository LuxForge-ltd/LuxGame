import type Phaser from 'phaser';
import type { CursorKind, PixelIconMap } from './types';

type Palette = Record<string, string>;

function paintPixelMap(
  ctx: CanvasRenderingContext2D,
  rows: string[],
  palette: Palette,
  offsetX = 0,
  offsetY = 0
): void {
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const color = palette[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(offsetX + x, offsetY + y, 1, 1);
    }
  }
}

function createCanvasTexture(
  scene: Phaser.Scene,
  key: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void
): void {
  if (scene.textures.exists(key)) return;
  const tex = scene.textures.createCanvas(key, width, height);
  if (!tex) return;
  const ctx = tex.getContext();
  ctx.imageSmoothingEnabled = false;
  draw(ctx);
  tex.refresh();
}

function createSpriteSheetFromFrames(
  scene: Phaser.Scene,
  key: string,
  frameWidth: number,
  frameHeight: number,
  cols: number,
  rows: number,
  drawFrame: (ctx: CanvasRenderingContext2D, row: number, col: number, ox: number, oy: number) => void
): void {
  if (scene.textures.exists(key)) return;
  const tex = scene.textures.createCanvas(key, frameWidth * cols, frameHeight * rows);
  if (!tex) return;
  const ctx = tex.getContext();
  ctx.imageSmoothingEnabled = false;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      drawFrame(ctx, r, c, c * frameWidth, r * frameHeight);
    }
  }
  tex.refresh();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tex.add(r * cols + c, 0, c * frameWidth, r * frameHeight, frameWidth, frameHeight);
    }
  }
}

function createTerrainTextures(scene: Phaser.Scene): void {
  // Base grass variants (16x16)
  for (let v = 0; v < 3; v++) {
    createCanvasTexture(scene, `tile_grass_${v}`, 16, 16, (ctx) => {
      ctx.fillStyle = '#68a64c';
      ctx.fillRect(0, 0, 16, 16);

      // Subtle grass texture flecks
      const flecks =
        v === 0
          ? [
              [2, 3],
              [10, 5],
              [5, 11],
              [13, 13],
            ]
          : v === 1
          ? [
              [4, 2],
              [12, 4],
              [3, 9],
              [9, 12],
            ]
          : [
              [1, 6],
              [8, 3],
              [11, 10],
              [6, 14],
            ];
      for (const [fx, fy] of flecks) {
        ctx.fillStyle = '#7bbd5c';
        ctx.fillRect(fx, fy, 1, 2);
        ctx.fillStyle = '#56903d';
        ctx.fillRect(fx + 1, fy + 1, 1, 1);
      }
    });
  }

  // Wildflower grass (16x16)
  createCanvasTexture(scene, 'tile_flower_grass', 16, 16, (ctx) => {
    ctx.fillStyle = '#68a64c';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#56903d';
    ctx.fillRect(3, 4, 2, 1);
    ctx.fillRect(11, 10, 2, 1);
    ctx.fillRect(6, 13, 2, 1);

    // Sunny yellow blossom
    ctx.fillStyle = '#f8e16c';
    ctx.fillRect(4, 3, 1, 1);
    ctx.fillRect(3, 4, 1, 1);
    ctx.fillRect(5, 4, 1, 1);
    ctx.fillRect(4, 5, 1, 1);
    ctx.fillStyle = '#e07a5f';
    ctx.fillRect(4, 4, 1, 1);

    // White daisy
    ctx.fillStyle = '#f9f7ef';
    ctx.fillRect(11, 9, 1, 1);
    ctx.fillRect(10, 10, 1, 1);
    ctx.fillRect(12, 10, 1, 1);
    ctx.fillRect(11, 11, 1, 1);
    ctx.fillStyle = '#f4c95d';
    ctx.fillRect(11, 10, 1, 1);

    // Clover dot
    ctx.fillStyle = '#a4db7e';
    ctx.fillRect(7, 12, 1, 1);
    ctx.fillStyle = '#f29cb0';
    ctx.fillRect(13, 4, 1, 1);
  });

  // Tall grass tile (16x16)
  createCanvasTexture(scene, 'tile_tall_grass', 16, 16, (ctx) => {
    ctx.fillStyle = '#5d9b43';
    ctx.fillRect(0, 0, 16, 16);
    const blades: [number, number, number][] = [
      [2, 5, 4],
      [5, 3, 5],
      [9, 4, 5],
      [12, 6, 4],
      [3, 10, 5],
      [7, 9, 5],
      [11, 10, 5],
      [14, 11, 4],
    ];
    for (const [bx, by, h] of blades) {
      ctx.fillStyle = '#3f732d';
      ctx.fillRect(bx, by + h - 1, 2, 1);
      ctx.fillStyle = '#4e8938';
      ctx.fillRect(bx, by + 1, 1, h - 1);
      ctx.fillRect(bx + 1, by + 2, 1, h - 2);
      ctx.fillStyle = '#8ad064';
      ctx.fillRect(bx, by, 1, 2);
      ctx.fillStyle = '#a3e07b';
      ctx.fillRect(bx + 1, by + 1, 1, 1);
    }
  });

  // Open dirt path (16x16)
  createCanvasTexture(scene, 'tile_path', 16, 16, (ctx) => {
    ctx.fillStyle = '#d4ad77';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#e1be8b';
    ctx.fillRect(2, 2, 3, 2);
    ctx.fillRect(9, 6, 4, 2);
    ctx.fillRect(4, 11, 3, 2);
    ctx.fillStyle = '#b98e59';
    ctx.fillRect(6, 4, 2, 1);
    ctx.fillRect(12, 12, 2, 1);
    ctx.fillRect(1, 13, 1, 1);
    ctx.fillRect(13, 2, 1, 1);
  });

  // Mud terrain (16x16)
  createCanvasTexture(scene, 'tile_mud', 16, 16, (ctx) => {
    ctx.fillStyle = '#8b6546';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#735036';
    ctx.fillRect(2, 4, 4, 2);
    ctx.fillRect(10, 10, 4, 2);
    ctx.fillStyle = '#a37b59';
    ctx.fillRect(6, 2, 3, 1);
    ctx.fillRect(3, 11, 3, 1);
  });

  // Sand terrain (16x16)
  createCanvasTexture(scene, 'tile_sand', 16, 16, (ctx) => {
    ctx.fillStyle = '#e5cf94';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#f0ddaa';
    ctx.fillRect(2, 3, 4, 1);
    ctx.fillRect(9, 8, 4, 1);
    ctx.fillStyle = '#cfb478';
    ctx.fillRect(5, 11, 2, 1);
    ctx.fillRect(12, 4, 2, 1);
  });

  // Animated pond water (3 frames, 16x16)
  for (let frame = 0; frame < 3; frame++) {
    createCanvasTexture(scene, `tile_water_${frame}`, 16, 16, (ctx) => {
      ctx.fillStyle = '#3a82c4';
      ctx.fillRect(0, 0, 16, 16);
      ctx.fillStyle = '#2d6ba6';
      ctx.fillRect(0, 0, 16, 2);
      ctx.fillRect(0, 14, 16, 2);

      // Shimmer waves shift per frame
      const shift = frame * 4;
      ctx.fillStyle = '#62a9e3';
      ctx.fillRect((2 + shift) % 13, 4, 3, 1);
      ctx.fillRect((8 + shift) % 12, 10, 4, 1);
      ctx.fillStyle = '#b9e3fa';
      ctx.fillRect((3 + shift) % 13, 4, 1, 1);
      ctx.fillRect((9 + shift) % 12, 10, 1, 1);
    });
  }
}

function createObstacleTextures(scene: Phaser.Scene): void {
  // Lush woodland tree (24x26, trunk anchored near bottom)
  const treePalette: Palette = {
    k: '#21371c', // outline dark forest
    a: '#2c6134', // deep canopy shadow
    b: '#3d8242', // mid canopy
    c: '#56a44e', // bright leaf
    d: '#7ecb65', // sunlit highlight
    t: '#6d4526', // trunk mid
    s: '#4c2e17', // trunk shadow
    h: '#8b5b34', // trunk highlight
    w: '#355c27', // ground shadow
  };
  const treeMap = [
    '........kkkkkkkk........',
    '......kkcccccccckk......',
    '....kkcccdddddcccckk....',
    '...kccddddddddcccccak...',
    '..kccddddccccccccccbak..',
    '..kccdddcccbbbbbcccbak..',
    '.kcddccbbbbbbbbbbbbaaak.',
    '.kccbbcccddddcccbbbbaak.',
    '.kcbcccdddddddcccbbbaak.',
    '.kcbbcdddcccccbbbbbaaak.',
    '.kbbbcbbbccccbbbbbaaaak.',
    '.kbbbbbbbbbbbbbbaaaaaak.',
    '..kbbbbbbaaaaaaaaaaaak..',
    '..kbaaaaaaaaaaaaaaaaaak.',
    '...kbaaaaaaaaaaaaaabk...',
    '....kkaaaaaaaaaaaakk....',
    '......kkkkkkkkkkkk......',
    '.........kshhtk.........',
    '.........kshhtk.........',
    '.........kshttk.........',
    '.........kshttk.........',
    '........ksshtttk........',
    '.......kwwsssswwk.......',
    '........wwwwwwww........',
  ];
  createCanvasTexture(scene, 'prop_tree', 24, 26, (ctx) => {
    paintPixelMap(ctx, treeMap, treePalette, 0, 1);
  });

  // Flowering berry bush (16x16)
  const bushPalette: Palette = {
    k: '#1f391b',
    a: '#2c6434',
    b: '#408b46',
    c: '#5db355',
    d: '#86d46c',
    r: '#e0535e',
    y: '#f7c5c9',
  };
  const bushMap = [
    '................',
    '....kkkkkkkk....',
    '..kkcccddccckk..',
    '.kccddddccccbck.',
    '.kcddccrcccbbak.',
    'kccbcryyccbbbakk',
    'kcbbccrbbbbbaakk',
    'kbbbbbbccbbbaaak',
    'kbbcrbbcdcbbaaak',
    'kbbryybbbbbaaaak',
    '.kbbbbaaaaaabak.',
    '.kbaaaaaaaaaaak.',
    '..kkaaaaaaaakk..',
    '....kkkkkkkk....',
    '................',
    '................',
  ];
  createCanvasTexture(scene, 'prop_berry_bush', 16, 16, (ctx) => {
    paintPixelMap(ctx, bushMap, bushPalette);
  });

  // Mossy boulder rock (16x16)
  const rockPalette: Palette = {
    k: '#333b42',
    s: '#5c6670',
    m: '#838e99',
    l: '#aeb8c2',
    h: '#d4dce3',
    g: '#4a853c',
    p: '#6eb354',
  };
  const rockMap = [
    '................',
    '................',
    '.....kkkkkk.....',
    '...kkllllhhkk...',
    '..kllhhhhhllmk..',
    '.klhhmmmpppmmmk.',
    '.klmmmmmggmmmsk.',
    'klmmmmmggggmmssk',
    'kmmmmmmmmmmssssk',
    'kmmssssmmssssssk',
    '.kssssssssssssk.',
    '.kksssssssssskk.',
    '...kkkkkkkkkk...',
    '................',
    '................',
    '................',
  ];
  createCanvasTexture(scene, 'prop_rock', 16, 16, (ctx) => {
    paintPixelMap(ctx, rockMap, rockPalette);
  });

  // Farm & Flowers: Wildflower bed (16x16)
  createCanvasTexture(scene, 'prop_wildflowers', 16, 16, (ctx) => {
    ctx.fillStyle = '#4f8c39';
    ctx.fillRect(3, 4, 2, 2);
    ctx.fillRect(10, 5, 2, 2);
    ctx.fillRect(6, 10, 2, 2);
    ctx.fillRect(11, 11, 2, 2);
    // Petals
    ctx.fillStyle = '#f8e16c';
    ctx.fillRect(3, 3, 2, 1);
    ctx.fillRect(2, 4, 1, 1);
    ctx.fillRect(5, 4, 1, 1);
    ctx.fillStyle = '#e87ca0';
    ctx.fillRect(10, 4, 2, 1);
    ctx.fillRect(9, 5, 1, 1);
    ctx.fillRect(12, 5, 1, 1);
    ctx.fillStyle = '#92d8f8';
    ctx.fillRect(6, 9, 2, 1);
    ctx.fillRect(5, 10, 1, 1);
    ctx.fillRect(8, 10, 1, 1);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(11, 10, 2, 1);
    ctx.fillRect(10, 11, 1, 1);
    ctx.fillRect(13, 11, 1, 1);
  });

  // Farm & Flowers: Sunberry crop (16x16)
  createCanvasTexture(scene, 'prop_sun_crop', 16, 16, (ctx) => {
    ctx.fillStyle = '#734f32';
    ctx.fillRect(2, 3, 12, 3);
    ctx.fillRect(2, 9, 12, 3);
    ctx.fillStyle = '#5c3d24';
    ctx.fillRect(2, 6, 12, 1);
    ctx.fillRect(2, 12, 12, 1);
    for (const bx of [4, 8, 12]) {
      ctx.fillStyle = '#4e963d';
      ctx.fillRect(bx - 1, 2, 2, 3);
      ctx.fillRect(bx - 1, 8, 2, 3);
      ctx.fillStyle = '#8ad662';
      ctx.fillRect(bx, 1, 1, 2);
      ctx.fillRect(bx, 7, 1, 2);
      ctx.fillStyle = '#f2b749';
      ctx.fillRect(bx - 1, 3, 1, 1);
      ctx.fillRect(bx - 1, 9, 1, 1);
    }
  });

  // Manufactured: Stone paving (16x16)
  createCanvasTexture(scene, 'prop_stone_paving', 16, 16, (ctx) => {
    ctx.fillStyle = '#7b828a';
    ctx.fillRect(1, 1, 14, 14);
    ctx.fillStyle = '#aeb6bf';
    ctx.fillRect(2, 2, 5, 5);
    ctx.fillRect(8, 2, 6, 4);
    ctx.fillRect(2, 8, 6, 6);
    ctx.fillRect(9, 7, 5, 7);
    ctx.fillStyle = '#cad2db';
    ctx.fillRect(2, 2, 4, 1);
    ctx.fillRect(8, 2, 5, 1);
    ctx.fillRect(2, 8, 5, 1);
    ctx.fillRect(9, 7, 4, 1);
  });

  // Manufactured: Timber bridge (16x16)
  createCanvasTexture(scene, 'prop_wood_bridge', 16, 16, (ctx) => {
    ctx.fillStyle = '#5c3c22';
    ctx.fillRect(0, 1, 16, 14);
    for (let x = 0; x < 16; x += 3) {
      ctx.fillStyle = '#b47c4a';
      ctx.fillRect(x, 2, 2, 12);
      ctx.fillStyle = '#cb9561';
      ctx.fillRect(x, 3, 2, 2);
    }
    // Side rails
    ctx.fillStyle = '#7a4f2d';
    ctx.fillRect(0, 1, 16, 2);
    ctx.fillRect(0, 13, 16, 2);
  });

  // Manufactured: LuxForge Workbench (16x16)
  const benchPal: Palette = {
    k: '#2a1d14',
    w: '#c4864b',
    h: '#e0a96f',
    d: '#8a552a',
    m: '#5a8f82',
    g: '#ffd166',
    s: '#929ca6',
  };
  paintPixelMap;
  createCanvasTexture(scene, 'prop_workbench', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '................',
        '..kkkkkkkkkkkk..',
        '.khhhhhhhhhhhhk.',
        '.kwwwwmsswwggwk.',
        '.kwwwwmsssswwwk.',
        '.kddddddddddddk.',
        '..kdkkkkkkkdkk..',
        '..kdk..k...kdk..',
        '..kdk..k...kdk..',
        '..kkk......kkk..',
        '................',
        '................',
        '................',
        '................',
        '................',
        '................',
      ],
      benchPal,
      0,
      2
    );
  });

  // Manufactured: Garden stone lantern (16x18)
  const lanternPal: Palette = {
    k: '#2f353b',
    s: '#8f99a3',
    h: '#c4cdd6',
    d: '#5c646d',
    g: '#ffe082',
    w: '#fff5cc',
  };
  createCanvasTexture(scene, 'prop_stone_lantern', 16, 18, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '......kkkk......',
        '....kkhhhhkk....',
        '..kkhhhhhhhhkk..',
        '..kddddddddddk..',
        '....kggwwggk....',
        '....kggggggk....',
        '....kssssssk....',
        '.....kssddk.....',
        '.....kssddk.....',
        '.....kssddk.....',
        '....kssddddk....',
        '...kddddddddk...',
        '...kkkkkkkkkk...',
      ],
      lanternPal,
      0,
      3
    );
  });

  // Edge: Wood fence (horizontal 16x6, vertical 6x16)
  createCanvasTexture(scene, 'prop_wood_fence_h', 16, 6, (ctx) => {
    ctx.fillStyle = '#3b2413';
    ctx.fillRect(0, 1, 16, 4);
    ctx.fillStyle = '#b47a46';
    ctx.fillRect(1, 0, 3, 6);
    ctx.fillRect(12, 0, 3, 6);
    ctx.fillRect(0, 2, 16, 2);
    ctx.fillStyle = '#d49b63';
    ctx.fillRect(1, 0, 3, 1);
    ctx.fillRect(12, 0, 3, 1);
  });
  createCanvasTexture(scene, 'prop_wood_fence_v', 6, 16, (ctx) => {
    ctx.fillStyle = '#3b2413';
    ctx.fillRect(1, 0, 4, 16);
    ctx.fillStyle = '#b47a46';
    ctx.fillRect(0, 1, 6, 3);
    ctx.fillRect(0, 12, 6, 3);
    ctx.fillRect(2, 0, 2, 16);
    ctx.fillStyle = '#d49b63';
    ctx.fillRect(0, 1, 6, 1);
    ctx.fillRect(0, 12, 6, 1);
  });

  // Edge: Wood gate (horizontal 16x6, vertical 6x16)
  createCanvasTexture(scene, 'prop_wood_gate_h', 16, 6, (ctx) => {
    ctx.fillStyle = '#3b2413';
    ctx.fillRect(0, 0, 3, 6);
    ctx.fillRect(13, 0, 3, 6);
    ctx.fillStyle = '#6eb8a6';
    ctx.fillRect(3, 2, 10, 2);
    ctx.fillStyle = '#e6be6b';
    ctx.fillRect(1, 1, 1, 4);
    ctx.fillRect(14, 1, 1, 4);
    ctx.fillRect(7, 2, 2, 2);
  });
  createCanvasTexture(scene, 'prop_wood_gate_v', 6, 16, (ctx) => {
    ctx.fillStyle = '#3b2413';
    ctx.fillRect(0, 0, 6, 3);
    ctx.fillRect(0, 13, 6, 3);
    ctx.fillStyle = '#6eb8a6';
    ctx.fillRect(2, 3, 2, 10);
    ctx.fillStyle = '#e6be6b';
    ctx.fillRect(1, 1, 4, 1);
    ctx.fillRect(1, 14, 4, 1);
    ctx.fillRect(2, 7, 2, 2);
  });

  // Item host: Meadow Wood Table (16x16)
  createCanvasTexture(scene, 'prop_wood_table', 16, 16, (ctx) => {
    ctx.fillStyle = '#382213';
    ctx.fillRect(2, 4, 12, 7);
    ctx.fillRect(3, 11, 2, 3);
    ctx.fillRect(11, 11, 2, 3);
    ctx.fillStyle = '#cf965c';
    ctx.fillRect(3, 5, 10, 4);
    ctx.fillStyle = '#e5b37c';
    ctx.fillRect(3, 5, 10, 1);
    ctx.fillStyle = '#996537';
    ctx.fillRect(3, 9, 10, 1);
    ctx.fillRect(4, 11, 1, 2);
    ctx.fillRect(11, 11, 1, 2);
  });

  // Item actual: Ceramic Cup (8x8)
  createCanvasTexture(scene, 'prop_ceramic_cup', 8, 8, (ctx) => {
    ctx.fillStyle = '#2d353b';
    ctx.fillRect(2, 2, 4, 4);
    ctx.fillStyle = '#f4efe6';
    ctx.fillRect(2, 2, 3, 3);
    ctx.fillStyle = '#68a68e';
    ctx.fillRect(3, 2, 2, 1);
    ctx.fillStyle = '#d9cbb8';
    ctx.fillRect(5, 3, 1, 1);
  });

  // Item actual: Potted Bloom (8x10)
  createCanvasTexture(scene, 'prop_potted_bloom', 8, 10, (ctx) => {
    ctx.fillStyle = '#b85b3b';
    ctx.fillRect(2, 5, 4, 3);
    ctx.fillStyle = '#4e963d';
    ctx.fillRect(3, 3, 2, 2);
    ctx.fillStyle = '#ffd166';
    ctx.fillRect(2, 1, 4, 2);
    ctx.fillStyle = '#e07a5f';
    ctx.fillRect(3, 1, 2, 1);
  });
}

function createEffectTextures(scene: Phaser.Scene): void {
  // Soft drop shadow (14x7)
  createCanvasTexture(scene, 'fx_shadow', 14, 7, (ctx) => {
    ctx.fillStyle = 'rgba(22, 38, 19, 0.34)';
    ctx.fillRect(3, 1, 8, 5);
    ctx.fillRect(1, 2, 12, 3);
    ctx.fillRect(4, 0, 6, 7);
  });

  // Pixel tap destination ring (16x16)
  createCanvasTexture(scene, 'fx_tap_ring', 16, 16, (ctx) => {
    ctx.fillStyle = '#fff8d6';
    ctx.fillRect(5, 2, 6, 1);
    ctx.fillRect(5, 13, 6, 1);
    ctx.fillRect(2, 5, 1, 6);
    ctx.fillRect(13, 5, 1, 6);
    ctx.fillRect(3, 3, 2, 2);
    ctx.fillRect(11, 3, 2, 2);
    ctx.fillRect(3, 11, 2, 2);
    ctx.fillRect(11, 11, 2, 2);
    ctx.fillStyle = '#f2c14e';
    ctx.fillRect(7, 7, 2, 2);
  });

  // Gravity particle mote (4x4)
  createCanvasTexture(scene, 'fx_gravity_mote', 4, 4, (ctx) => {
    ctx.fillStyle = '#9be8d8';
    ctx.fillRect(1, 0, 2, 4);
    ctx.fillRect(0, 1, 4, 2);
    ctx.fillStyle = '#ffe58f';
    ctx.fillRect(1, 1, 2, 2);
  });

  // Tiny pixel clock icon (8x8)
  createCanvasTexture(scene, 'fx_clock', 8, 8, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '..kkkk..',
        '.kwwwwk.',
        'kwwkkwwk',
        'kwwkkwwk',
        'kwwwkkwk',
        'kwwwwwwk',
        '.kwwwwk.',
        '..kkkk..',
      ],
      { k: '#1c2326', w: '#ffe58f' }
    );
  });

  // Tiny pixel check icon (8x8)
  createCanvasTexture(scene, 'fx_check', 8, 8, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '........',
        '......kk',
        '.....kgk',
        'kk..kgk.',
        'kgkkgk..',
        '.kggk...',
        '..kk....',
        '........',
      ],
      { k: '#172920', g: '#8ef5d4' }
    );
  });

  // Tiny pixel warning icon (8x8)
  createCanvasTexture(scene, 'fx_warn', 8, 8, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '...kk...',
        '..krrk..',
        '..kwwk..',
        '.krwwrk.',
        '.krwwrk.',
        'krrrrrrk',
        'krrwwrrk',
        'kkkkkkkk',
      ],
      { k: '#291515', r: '#ff6b6b', w: '#fff5e0' }
    );
  });
}

function createCursorTextures(scene: Phaser.Scene): void {
  // Move cursor (16x16): crisp glowing directional pointer + step pad
  const movePal: Palette = {
    k: '#1a2326',
    g: '#8ef5d4',
    d: '#4f9687',
    w: '#fff6d6',
    y: '#ffd166',
  };
  createCanvasTexture(scene, 'cursor_move', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '.kk.............',
        '.kwk............',
        '.kwwk...........',
        '.kwgwk..........',
        '.kwggwk.........',
        '.kwgggwk........',
        '.kwggggwk.......',
        '.kwgggddk.......',
        '.kwgkkkk........',
        '.kdk............',
        '..k....kkkkkk...',
        '......kgyyyygk..',
        '.....kgywwwwygk.',
        '......kgyyyygk..',
        '.......kkkkkk...',
        '................',
      ],
      movePal
    );
  });

  // Axe cursor (16x16) for trees
  const toolPal: Palette = {
    k: '#1c2024',
    s: '#b8c4cf',
    h: '#edf3f8',
    d: '#768390',
    w: '#b87b44',
    b: '#7a4b24',
    r: '#e0535e',
    g: '#7fd466',
    c: '#63b8f2',
    a: '#bfe9ff',
    y: '#ffd166',
  };
  createCanvasTexture(scene, 'cursor_axe', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '........kkkkk...',
        '......kkshhssk..',
        '.....kshhhsssk..',
        '.....kshhsssdk..',
        '.....ksssdkkdk..',
        '......kkwkkk....',
        '.......kwbk.....',
        '......kwbk......',
        '.....kwbk.......',
        '....kwbk........',
        '...kwbk.........',
        '..kwbk..........',
        '.kwbk...........',
        '.kbk............',
        '..k.............',
        '................',
      ],
      toolPal
    );
  });

  // Pickaxe cursor (16x16) for rocks
  createCanvasTexture(scene, 'cursor_pickaxe', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '....kkkkkkk.....',
        '..kkshhhhhskk...',
        '.kshsskkkkssdk..',
        'kssk..kwbk..kdk.',
        '.kk...kwbk...k..',
        '......kwbk......',
        '.....kwbk.......',
        '....kwbk........',
        '...kwbk.........',
        '..kwbk..........',
        '.kwbk...........',
        '.kbk............',
        '..k.............',
        '................',
        '................',
        '................',
      ],
      toolPal
    );
  });

  // Basket cursor (16x16) for berry bushes & crops
  createCanvasTexture(scene, 'cursor_basket', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '.....kkkkkk.....',
        '....kbbbbbbk....',
        '...kbk....kbk...',
        '...kbk.rk.kbk...',
        '..kkkkkkkkkkkk..',
        '.kwwwwywwywwwwk.',
        '.kbbwbbbbbbwbbk.',
        '..kwwbbbbbbwwk..',
        '..kbwbbbbbbwbk..',
        '...kwwwwwwwwk...',
        '...kbbbbbbbbk...',
        '....kkkkkkkk....',
        '................',
        '................',
        '................',
        '................',
      ],
      toolPal
    );
  });

  // Cutting sickle/tool cursor (16x16) for tall grass
  createCanvasTexture(scene, 'cursor_scythe', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '.....kkkkkkk....',
        '...kkshhhhhskk..',
        '..kshhssssssshk.',
        '.kshskkkkkksssk.',
        '.kshk......kkkk.',
        '.kshk...........',
        '..kdk...........',
        '...kwk..........',
        '....kwbk........',
        '.....kwbk.......',
        '......kwbk......',
        '.......kwbk.....',
        '........kbk.....',
        '.........k......',
        '................',
        '................',
      ],
      toolPal
    );
  });

  // Water collection droplet cursor (16x16)
  createCanvasTexture(scene, 'cursor_water', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '.......kk.......',
        '......kcck......',
        '.....kcack......',
        '....kcaccck.....',
        '...kcaccccck....',
        '..kcaccccccck...',
        '..kccacccccck...',
        '.kccccccccccck..',
        '.kccccccccccck..',
        '.kcccccccccdck..',
        '..kccccccddck...',
        '..kccddddcck....',
        '...kkkkkkkk.....',
        '................',
        '................',
        '................',
      ],
      toolPal
    );
  });

  // Workbench gear/craft cursor (16x16)
  createCanvasTexture(scene, 'cursor_workbench', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '......kkkk......',
        '..kk..kyyk..kk..',
        '.kyykkyyyykkyyk.',
        '..kyyyyyyyyyyk..',
        '..kyyykkkkkyyk..',
        'kkyyyk....kyyykk',
        'kyyyyk....kyyyyk',
        'kkyyyk....kyyykk',
        '..kyyykkkkkyyk..',
        '..kyyyyyyyyyyk..',
        '.kyykkyyyykkyyk.',
        '..kk..kyyk..kk..',
        '......kkkk......',
        '................',
        '................',
        '................',
      ],
      toolPal
    );
  });

  // Interact / inspect cursor (16x16)
  createCanvasTexture(scene, 'cursor_interact', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '.......kk.......',
        '......kyyk......',
        '..kk..kyyk..kk..',
        '.kyyk.kwwk.kyyk.',
        '..kwwkwwwwkwwk..',
        '...kwwwwwwwwk...',
        '.kkkwwyyyywwkkk.',
        'kyyywwyyyywwyyyk',
        '.kkkwwyyyywwkkk.',
        '...kwwwwwwwwk...',
        '..kwwkwwwwkwwk..',
        '.kyyk.kwwk.kyyk.',
        '..kk..kyyk..kk..',
        '......kyyk......',
        '.......kk.......',
        '................',
      ],
      { k: '#1c2326', y: '#ffd166', w: '#fff6d6' }
    );
  });

  // Construct / hammer icon (16x16)
  createCanvasTexture(scene, 'cursor_construct', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '....kkkkkkkk....',
        '...ksshhhhssk...',
        '...ksshhhhddk...',
        '....kkkwkkkk....',
        '......kwbk......',
        '.....kwbk.......',
        '....kwbk........',
        '...kwbk.........',
        '..kwbk..........',
        '.kwbk...........',
        '.kbk............',
        '..k.............',
        '................',
        '................',
        '................',
        '................',
      ],
      toolPal
    );
  });

  // Unavailable / disabled cursor (16x16)
  createCanvasTexture(scene, 'cursor_unavailable', 16, 16, (ctx) => {
    paintPixelMap(
      ctx,
      [
        '....kkkkkkkk....',
        '..kksssssssskk..',
        '.kssrrrrrrrrssk.',
        '.ksrrkkkkkkrrsk.',
        'ksrrk......krrsk',
        'ksrk..rrrr..krsk',
        'ksrk.rrrrrr.krsk',
        'ksrkrrrr..rrkrsk',
        'ksrkrr..rrrrkrsk',
        'ksrk.rrrrrr.krsk',
        'ksrk..rrrr..krsk',
        'ksrrk......krrsk',
        '.ksrrkkkkkkrrsk.',
        '.kssrrrrrrrrssk.',
        '..kksssssssskk..',
        '....kkkkkkkk....',
      ],
      { k: '#1c2024', s: '#7d8892', r: '#ef5350' }
    );
  });
}

export function buildCssCursorUrls(scene: Phaser.Scene): Record<CursorKind, string> {
  const kinds: CursorKind[] = [
    'move',
    'axe',
    'pickaxe',
    'basket',
    'scythe',
    'water',
    'workbench',
    'interact',
    'unavailable',
  ];
  const result = {} as Record<CursorKind, string>;

  for (const kind of kinds) {
    const texKey = `cursor_${kind}`;
    const fallback = kind === 'unavailable' ? 'not-allowed' : 'pointer';
    if (!scene.textures.exists(texKey)) {
      result[kind] = fallback;
      continue;
    }
    const src = scene.textures.get(texKey).getSourceImage() as HTMLCanvasElement | undefined;
    if (!src) {
      result[kind] = fallback;
      continue;
    }
    const out = document.createElement('canvas');
    out.width = 28;
    out.height = 28;
    const ctx = out.getContext('2d');
    if (!ctx) {
      result[kind] = fallback;
      continue;
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, 28, 28);
    const hotX = kind === 'move' ? 2 : 6;
    const hotY = kind === 'move' ? 2 : 6;
    result[kind] = `url("${out.toDataURL('image/png')}") ${hotX} ${hotY}, ${fallback}`;
  }
  return result;
}

/**
 * Generates 4x10 spritesheet for Companion Robot LuxBot (18x20 per frame).
 * Rounded egg-shaped sage-teal ceramic body, brushed brass dorsal fin & band,
 * recessed dark LCD visor with expressive glowing amber/mint eyes, no arms,
 * copper hover emitter below. Distinct silhouette & palette.
 * Rows: 0=down, 1=up, 2=left, 3=right
 * Cols: 0..3=idle (blink & glance), 4..7=walk/glide, 8..9=work (energized eyes)
 */
function createRobotSheet(scene: Phaser.Scene): void {
  const pal: Palette = {
    k: '#1c2326', // crisp dark outline
    m: '#4f9687', // sage-teal ceramic mid
    h: '#7ec9b8', // ceramic highlight
    d: '#33665c', // ceramic shade
    b: '#e5be69', // brushed brass fin & ring
    r: '#b38336', // brass shadow
    c: '#c26b42', // copper thruster collar
    v: '#1b2226', // recessed charcoal LCD visor
    e: '#ffd166', // expressive warm amber LCD eyes
    g: '#8ef5d4', // energized mint-cyan work eyes & core
    w: '#fff6d6', // eye glint
  };

  createSpriteSheetFromFrames(scene, 'entity_robot', 18, 20, 10, 4, (ctx, dir, col, ox, oy) => {
    const isIdle = col < 4;
    const isWork = col >= 8;
    const hoverShift = isIdle
      ? col === 1 || col === 2
        ? 1
        : 0
      : col === 5 || col === 7 || col === 9
      ? -1
      : 0;

    // Dorsal brass antenna fin (top center)
    const by = oy + 1 + hoverShift;
    paintPixelMap(
      ctx,
      [
        '.......kkkk.......',
        '......kbbbbk......',
        '.....kkrrrrkk.....',
      ],
      pal,
      ox,
      by
    );

    // Egg-shaped ceramic chassis (rows 3..14 relative to by)
    if (dir === 0) {
      // Facing down (front visor visible)
      paintPixelMap(
        ctx,
        [
          '....kkhhhhhhkk....',
          '...khhmmmmmmhhk...',
          '..khmmmmmmmmmmmk..',
          '..khmmvvvvvvmmmk..',
          '.khmvvvvvvvvvvmmd.',
          '.khmvvvvvvvvvvmmd.',
          '.khmvvvvvvvvvvmmd.',
          '..kmmmvvvvvvmmmd..',
          '..kbbbbbbbbbbbbk..',
          '..kmmddddddddmdk..',
          '...kdddddddddmk...',
          '....kkcccccckk....',
          '......kkkkkk......',
        ],
        pal,
        ox,
        by + 3
      );

      // Expressive LCD eyes on front visor
      const ey = by + 7;
      if (col === 1) {
        // Blink
        ctx.fillStyle = pal.e;
        ctx.fillRect(ox + 5, ey + 1, 3, 1);
        ctx.fillRect(ox + 10, ey + 1, 3, 1);
      } else if (col === 3) {
        // Happy curved glance
        ctx.fillStyle = pal.e;
        ctx.fillRect(ox + 5, ey + 1, 1, 1);
        ctx.fillRect(ox + 6, ey, 1, 1);
        ctx.fillRect(ox + 7, ey + 1, 1, 1);
        ctx.fillRect(ox + 10, ey + 1, 1, 1);
        ctx.fillRect(ox + 11, ey, 1, 1);
        ctx.fillRect(ox + 12, ey + 1, 1, 1);
      } else if (isWork) {
        // Energized glowing mint-gold work eyes
        ctx.fillStyle = pal.g;
        ctx.fillRect(ox + 5, ey, 3, 2);
        ctx.fillRect(ox + 10, ey, 3, 2);
        ctx.fillStyle = pal.w;
        ctx.fillRect(ox + 6, ey, 1, 1);
        ctx.fillRect(ox + 11, ey, 1, 1);
      } else {
        // Default warm amber eyes
        ctx.fillStyle = pal.e;
        ctx.fillRect(ox + 5, ey, 2, 2);
        ctx.fillRect(ox + 11, ey, 2, 2);
        ctx.fillStyle = pal.w;
        ctx.fillRect(ox + 5, ey, 1, 1);
        ctx.fillRect(ox + 11, ey, 1, 1);
      }
    } else if (dir === 1) {
      // Facing up (back ceramic shell + brass status bar)
      paintPixelMap(
        ctx,
        [
          '....kkhhhhhhkk....',
          '...khhmmmmmmhhk...',
          '..khmmmmmmmmmmmk..',
          '..khmmmmmmmmmmmk..',
          '.khmddddddddddmmd.',
          '.khmddmmmmmmddmmd.',
          '.khmddddddddddmmd.',
          '..kmmmmmmmmmmmmd..',
          '..kbbbbbbbbbbbbk..',
          '..kmmddddddddmdk..',
          '...kdddddddddmk...',
          '....kkcccccckk....',
          '......kkkkkk......',
        ],
        pal,
        ox,
        by + 3
      );
      // Tiny rear indicator pip
      ctx.fillStyle = isWork ? pal.g : pal.e;
      ctx.fillRect(ox + 8, by + 11, 2, 1);
    } else {
      // Side profile (left=2, right=3)
      const flip = dir === 3;
      const drawFlipped = (rows: string[], startY: number) => {
        const mapped = flip ? rows.map((r) => r.split('').reverse().join('')) : rows;
        paintPixelMap(ctx, mapped, pal, ox, startY);
      };
      drawFlipped(
        [
          '....kkhhhhhhkk....',
          '...khhmmmmmmhhk...',
          '..khmmmmmmmmmmmk..',
          '..kvvvvmmmmmmmmk..',
          '.kvvvvvvmmmmmmmdk.',
          '.kvvvvvvmmmmmmmdk.',
          '.kvvvvvvmmmmmmmdk.',
          '..kvvvvmmmmmmmmd..',
          '..kbbbbbbbbbbbbk..',
          '..kmmddddddddmdk..',
          '...kdddddddddmk...',
          '....kkcccccckk....',
          '......kkkkkk......',
        ],
        by + 3
      );

      // Side visor eye
      const ex = flip ? ox + 12 : ox + 4;
      const ey = by + 7;
      if (col === 1) {
        ctx.fillStyle = pal.e;
        ctx.fillRect(ex, ey + 1, 2, 1);
      } else {
        ctx.fillStyle = isWork ? pal.g : pal.e;
        ctx.fillRect(ex, ey, 2, 2);
        ctx.fillStyle = pal.w;
        ctx.fillRect(ex, ey, 1, 1);
      }
    }

    // Hover emitter glow beneath copper collar (shows floating levitation!)
    const glowY = by + 16;
    ctx.fillStyle = isWork ? pal.g : pal.e;
    if (col % 2 === 0) {
      ctx.fillRect(ox + 7, glowY, 4, 1);
      ctx.fillStyle = pal.w;
      ctx.fillRect(ox + 8, glowY, 2, 1);
    } else {
      ctx.fillRect(ox + 6, glowY, 6, 1);
      ctx.fillStyle = pal.w;
      ctx.fillRect(ox + 8, glowY + 1, 2, 1);
    }
  });
}

/**
 * Generates 4x6 spritesheet for Maine Coon cat (20x20 per frame).
 * Fluffy tabby coat, ear tufts, cream chest ruff, plumed tail.
 */
function createMaineCoonSheet(scene: Phaser.Scene): void {
  const pal: Palette = {
    k: '#2a1b12', // outline
    g: '#c97b3e', // warm ginger-brown tabby
    d: '#8a4c21', // dark tabby stripes
    c: '#f2e2ca', // cream chest ruff & paws
    e: '#6eb85c', // bright green cat eyes
    n: '#d97b82', // pink nose
    t: '#b0642f', // tail fluff
  };

  createSpriteSheetFromFrames(scene, 'entity_maine_coon', 20, 20, 6, 4, (ctx, dir, col, ox, oy) => {
    const isWalk = col >= 2;
    const phase = col - 2;
    const bob = !isWalk ? (col === 1 ? 1 : 0) : phase === 1 || phase === 3 ? -1 : 0;
    const tailWag = col === 1 || phase === 1 || phase === 2 ? 1 : 0;
    const legA = isWalk ? (phase === 0 ? -1 : phase === 2 ? 1 : 0) : 0;
    const legB = isWalk ? (phase === 2 ? -1 : phase === 0 ? 1 : 0) : 0;

    if (dir === 0 || dir === 1) {
      // Front (down=0) or Back (up=1)
      const headY = oy + 3 + bob;
      // Tufted ears
      paintPixelMap(
        ctx,
        [
          '....kk......kk......',
          '...kdkk....kkdk.....',
          '...kdgkkkkkkgdk.....',
          '..kkdggggggggdkk....',
        ],
        pal,
        ox,
        headY
      );
      if (dir === 0) {
        paintPixelMap(
          ctx,
          [
            '..kggdggggggdggk....',
            '..kgegggnngggegk....',
            '...kggccccccggk.....',
            '....kcccccccck......',
          ],
          pal,
          ox,
          headY + 4
        );
      } else {
        paintPixelMap(
          ctx,
          [
            '..kggdgdggdgdggk....',
            '..kggggdggdggggk....',
            '...kggggggggggk.....',
            '....kggddddggk......',
          ],
          pal,
          ox,
          headY + 4
        );
      }

      // Fluffy body
      const by = oy + 11 + bob;
      paintPixelMap(
        ctx,
        [
          '....kggggggggk......',
          '...kggddddddggk.....',
          '...kggggggggggk.....',
          '....kcccccccck......',
        ],
        pal,
        ox,
        by
      );

      // Plumed tail peeking out behind
      const tx = ox + 13 + tailWag;
      ctx.fillStyle = pal.k;
      ctx.fillRect(tx, by - 3, 4, 4);
      ctx.fillStyle = pal.t;
      ctx.fillRect(tx + 1, by - 2, 2, 2);
      ctx.fillStyle = pal.c;
      ctx.fillRect(tx + 2, by - 2, 1, 1);

      // Paws
      ctx.fillStyle = pal.k;
      ctx.fillRect(ox + 5, oy + 15 + legA, 3, 3);
      ctx.fillRect(ox + 11, oy + 15 + legB, 3, 3);
      ctx.fillStyle = pal.c;
      ctx.fillRect(ox + 6, oy + 16 + legA, 1, 1);
      ctx.fillRect(ox + 12, oy + 16 + legB, 1, 1);
    } else {
      // Side profile (left=2, right=3)
      const flip = dir === 3;
      const drawFlipped = (rows: string[], startY: number) => {
        const mapped = flip ? rows.map((r) => r.split('').reverse().join('')) : rows;
        paintPixelMap(ctx, mapped, pal, ox, startY);
      };

      const y0 = oy + 4 + bob;
      drawFlipped(
        [
          '...kk..kk...........',
          '..kdkkkdk...........',
          '..kggggggk..........',
          '.kgegggggk..........',
          '.knggcccck..........',
          '..kggccccgggggkk....',
          '...kccggggddddggkk..',
          '....kgggggggggggdk..',
          '.....kggggggggggk...',
        ],
        y0
      );

      // Plumed tail waving behind
      const tailX = flip ? ox + 1 : ox + 15;
      ctx.fillStyle = pal.k;
      ctx.fillRect(tailX, y0 + 2 - tailWag, 4, 5);
      ctx.fillStyle = pal.t;
      ctx.fillRect(tailX + 1, y0 + 3 - tailWag, 2, 3);
      ctx.fillStyle = pal.d;
      ctx.fillRect(tailX + 1, y0 + 4 - tailWag, 1, 1);

      // Four paws
      const px1 = flip ? ox + 12 : ox + 5;
      const px2 = flip ? ox + 6 : ox + 12;
      ctx.fillStyle = pal.k;
      ctx.fillRect(px1, oy + 13 + legA, 3, 4);
      ctx.fillRect(px2, oy + 13 + legB, 3, 4);
      ctx.fillStyle = pal.c;
      ctx.fillRect(px1 + 1, oy + 15 + legA, 1, 1);
      ctx.fillRect(px2 + 1, oy + 15 + legB, 1, 1);
    }
  });
}

/**
 * Generates 4x6 spritesheet for Rabbit (16x18 per frame).
 * Tall ears, creamy ivory coat, pink nose, cotton tail, bouncy hop.
 */
function createRabbitSheet(scene: Phaser.Scene): void {
  const pal: Palette = {
    k: '#362d28', // soft dark outline
    w: '#f7f2e8', // warm ivory fur
    s: '#d8cfc0', // taupe fur shade
    p: '#f2b1b5', // pink inner ear & nose
    e: '#261f1d', // dark eye
    c: '#ffffff', // cotton tail
  };

  createSpriteSheetFromFrames(scene, 'entity_rabbit', 16, 18, 6, 4, (ctx, dir, col, ox, oy) => {
    const isWalk = col >= 2;
    const phase = col - 2;
    const hopY = isWalk ? (phase === 1 || phase === 2 ? -2 : 0) : col === 1 ? 1 : 0;
    const earTwitch = !isWalk && col === 1 ? 1 : 0;

    if (dir === 0 || dir === 1) {
      const y0 = oy + 2 + hopY;
      // Tall ears
      paintPixelMap(
        ctx,
        [
          '....kk....kk....',
          '...kwpk..kpwk...',
          '...kwpk..kpwk...',
          '...kwwkkkkwwk...',
        ],
        pal,
        ox,
        y0 + earTwitch
      );
      if (dir === 0) {
        paintPixelMap(
          ctx,
          [
            '...kwwwwwwwwk...',
            '..kwewwppwwewk..',
            '..kwwwwwwwwwwk..',
            '...ksswwwwssk...',
            '...kwwwwwwwwk...',
            '....kwwsswwk....',
          ],
          pal,
          ox,
          y0 + 4
        );
      } else {
        paintPixelMap(
          ctx,
          [
            '...kwwwwwwwwk...',
            '...kwwsssswwk...',
            '...kwwwwwwwwk...',
            '...ksswwwwssk...',
            '....kwccccwk....',
            '....kkcccckk....',
          ],
          pal,
          ox,
          y0 + 4
        );
      }
      // Feet
      ctx.fillStyle = pal.k;
      ctx.fillRect(ox + 4, oy + 12 + (isWalk && phase === 1 ? -1 : 0), 3, 3);
      ctx.fillRect(ox + 9, oy + 12 + (isWalk && phase === 1 ? -1 : 0), 3, 3);
      ctx.fillStyle = pal.w;
      ctx.fillRect(ox + 5, oy + 13 + (isWalk && phase === 1 ? -1 : 0), 1, 1);
      ctx.fillRect(ox + 10, oy + 13 + (isWalk && phase === 1 ? -1 : 0), 1, 1);
    } else {
      const flip = dir === 3;
      const drawFlipped = (rows: string[], startY: number) => {
        const mapped = flip ? rows.map((r) => r.split('').reverse().join('')) : rows;
        paintPixelMap(ctx, mapped, pal, ox, startY);
      };
      const y0 = oy + 2 + hopY;
      drawFlipped(
        [
          '.....kk.kk......',
          '....kwpkwpk.....',
          '....kwwkwwk.....',
          '...kwwwwwwk.....',
          '..kpwewwwwk.....',
          '..kwwwwwwwkkk...',
          '...ksswwwwwcck..',
          '....kwwwwwwcck..',
          '....ksswwwsskk..',
        ],
        y0
      );
      // Hopping paws
      const frontX = flip ? ox + 9 : ox + 4;
      const backX = flip ? ox + 4 : ox + 9;
      const stretch = isWalk && (phase === 1 || phase === 2) ? 1 : 0;
      ctx.fillStyle = pal.k;
      ctx.fillRect(frontX - stretch, oy + 11 + hopY, 3, 3);
      ctx.fillRect(backX + stretch, oy + 11 + hopY, 4, 3);
      ctx.fillStyle = pal.w;
      ctx.fillRect(frontX + 1 - stretch, oy + 12 + hopY, 1, 1);
      ctx.fillRect(backX + 1 + stretch, oy + 12 + hopY, 2, 1);
    }
  });
}

/**
 * Generates 4x6 spritesheet for Bear (24x24 per frame).
 * Broad woodland brown bear, lighter tan snout/belly, rounded ears, sturdy gait.
 */
function createBearSheet(scene: Phaser.Scene): void {
  const pal: Palette = {
    k: '#241710', // outline
    b: '#7c4c2b', // bear rich brown
    d: '#593319', // bear shadow
    l: '#9c663f', // bear highlight
    m: '#cfa174', // tan muzzle & belly
    n: '#1e1512', // nose & eyes
  };

  createSpriteSheetFromFrames(scene, 'entity_bear', 24, 24, 6, 4, (ctx, dir, col, ox, oy) => {
    const isWalk = col >= 2;
    const phase = col - 2;
    const bob = !isWalk ? (col === 1 ? 1 : 0) : phase === 1 || phase === 3 ? -1 : 0;
    const legA = isWalk ? (phase === 0 ? -1 : phase === 2 ? 1 : 0) : 0;
    const legB = isWalk ? (phase === 2 ? -1 : phase === 0 ? 1 : 0) : 0;

    if (dir === 0 || dir === 1) {
      const y0 = oy + 2 + bob;
      paintPixelMap(
        ctx,
        [
          '....kkk..........kkk....',
          '...kllbk........kbllk...',
          '...kbbkkkkkkkkkkkkbbk...',
          '..kbbllllllllllllllbbk..',
        ],
        pal,
        ox,
        y0
      );
      if (dir === 0) {
        paintPixelMap(
          ctx,
          [
            '..kbbnbbbbbbbbbbbbnbbk..',
            '..kbbbbbbmmmmmmbbbbbbk..',
            '..kbbbbbmmmnnmmmbbbbbk..',
            '...kbbbbmmmmmmmmbbbbk...',
            '..kddbbbbbbbbbbbbbbddk..',
            '.kdbbbbbbmmmmmmbbbbbbdk.',
            '.kdbbbbbmmmmmmmmbbbbbdk.',
            '.kddbbbbmmmmmmmmbbbbddk.',
            '..kddddbbbbbbbbbbddddk..',
          ],
          pal,
          ox,
          y0 + 4
        );
      } else {
        paintPixelMap(
          ctx,
          [
            '..kbbbbbbbbbbbbbbbbbbk..',
            '..kbbbbbbddddddbbbbbbk..',
            '..kbbbbbbbbbbbbbbbbbbk..',
            '...kbbbbbbbbbbbbbbbbk...',
            '..kddbbbbbbbbbbbbbbddk..',
            '.kdbbbbbbbbbbbbbbbbbbdk.',
            '.kdbbbbbbbddddbbbbbbbdk.',
            '.kddbbbbbbbbbbbbbbbbddk.',
            '..kddddbbbbbbbbbbddddk..',
          ],
          pal,
          ox,
          y0 + 4
        );
      }
      // Heavy paws
      ctx.fillStyle = pal.k;
      ctx.fillRect(ox + 4, oy + 15 + legA, 5, 5);
      ctx.fillRect(ox + 15, oy + 15 + legB, 5, 5);
      ctx.fillStyle = pal.d;
      ctx.fillRect(ox + 5, oy + 16 + legA, 3, 3);
      ctx.fillRect(ox + 16, oy + 16 + legB, 3, 3);
    } else {
      const flip = dir === 3;
      const drawFlipped = (rows: string[], startY: number) => {
        const mapped = flip ? rows.map((r) => r.split('').reverse().join('')) : rows;
        paintPixelMap(ctx, mapped, pal, ox, startY);
      };
      const y0 = oy + 3 + bob;
      drawFlipped(
        [
          '.....kkk................',
          '....kllbk...............',
          '...kbbbbbbkkk...........',
          '..kbnbbbbbbbbkkkkkk.....',
          '.kmmbbbbbbbbllllllllkk..',
          '.kmnmbbbbbbbbbbbbbbbbdk.',
          '..kmmbbbbbbbbbbbbbbbbbdk',
          '...kddbbbbbbbbbbbbbbbbdk',
          '....kdbbbmmmmmmbbbbbbdk.',
          '.....kddbbbbbbbbdddddk..',
        ],
        y0
      );
      const px1 = flip ? ox + 13 : ox + 5;
      const px2 = flip ? ox + 5 : ox + 14;
      ctx.fillStyle = pal.k;
      ctx.fillRect(px1, oy + 13 + legA, 5, 5);
      ctx.fillRect(px2, oy + 13 + legB, 5, 5);
      ctx.fillStyle = pal.d;
      ctx.fillRect(px1 + 1, oy + 14 + legA, 3, 3);
      ctx.fillRect(px2 + 1, oy + 14 + legB, 3, 3);
    }
  });
}

export function generateAllPixelAssets(scene: Phaser.Scene): void {
  createTerrainTextures(scene);
  createObstacleTextures(scene);
  createEffectTextures(scene);
  createCursorTextures(scene);
  createRobotSheet(scene);
  createMaineCoonSheet(scene);
  createRabbitSheet(scene);
  createBearSheet(scene);
}

export function registerEntityAnimations(scene: Phaser.Scene): void {
  const dirs = ['down', 'up', 'left', 'right'] as const;

  // Companion robot (4 rows x 10 cols: 0..3 idle, 4..7 walk, 8..9 work)
  dirs.forEach((dir, rowIdx) => {
    const base = rowIdx * 10;
    const idleKey = `entity_robot_idle_${dir}`;
    if (!scene.anims.exists(idleKey)) {
      scene.anims.create({
        key: idleKey,
        frames: [
          { key: 'entity_robot', frame: base + 0 },
          { key: 'entity_robot', frame: base + 0 },
          { key: 'entity_robot', frame: base + 1 },
          { key: 'entity_robot', frame: base + 0 },
          { key: 'entity_robot', frame: base + 2 },
          { key: 'entity_robot', frame: base + 3 },
        ],
        frameRate: 2.5,
        repeat: -1,
      });
    }

    const walkKey = `entity_robot_walk_${dir}`;
    if (!scene.anims.exists(walkKey)) {
      scene.anims.create({
        key: walkKey,
        frames: [
          { key: 'entity_robot', frame: base + 4 },
          { key: 'entity_robot', frame: base + 5 },
          { key: 'entity_robot', frame: base + 6 },
          { key: 'entity_robot', frame: base + 7 },
        ],
        frameRate: 9,
        repeat: -1,
      });
    }

    const workKey = `entity_robot_work_${dir}`;
    if (!scene.anims.exists(workKey)) {
      scene.anims.create({
        key: workKey,
        frames: [
          { key: 'entity_robot', frame: base + 8 },
          { key: 'entity_robot', frame: base + 9 },
        ],
        frameRate: 6,
        repeat: -1,
      });
    }
  });

  // Animals (4 rows x 6 cols)
  const animalKeys = ['entity_maine_coon', 'entity_rabbit', 'entity_bear'];
  for (const key of animalKeys) {
    dirs.forEach((dir, rowIdx) => {
      const base = rowIdx * 6;
      const idleKey = `${key}_idle_${dir}`;
      if (!scene.anims.exists(idleKey)) {
        scene.anims.create({
          key: idleKey,
          frames: [
            { key, frame: base + 0 },
            { key, frame: base + 1 },
          ],
          frameRate: key === 'entity_rabbit' ? 3 : 2.2,
          repeat: -1,
        });
      }

      const walkKey = `${key}_walk_${dir}`;
      if (!scene.anims.exists(walkKey)) {
        scene.anims.create({
          key: walkKey,
          frames: [
            { key, frame: base + 2 },
            { key, frame: base + 3 },
            { key, frame: base + 4 },
            { key, frame: base + 5 },
          ],
          frameRate: key === 'entity_bear' ? 6 : key === 'entity_rabbit' ? 10 : 8,
          repeat: -1,
        });
      }
    });
  }
}

export function buildPixelIconDataUrls(scene: Phaser.Scene): PixelIconMap {
  const keyMap: Partial<Record<keyof PixelIconMap, string>> = {
    axe: 'cursor_axe',
    pickaxe: 'cursor_pickaxe',
    basket: 'cursor_basket',
    scythe: 'cursor_scythe',
    workbench: 'cursor_workbench',
    construct: 'cursor_construct',
    interact: 'cursor_interact',
    clock: 'fx_clock',
  };
  const result: PixelIconMap = {};
  (Object.keys(keyMap) as (keyof PixelIconMap)[]).forEach((iconKey) => {
    const texKey = keyMap[iconKey];
    if (!texKey || !scene.textures.exists(texKey)) return;
    const src = scene.textures.get(texKey).getSourceImage() as HTMLCanvasElement | undefined;
    if (!src) return;
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0);
    result[iconKey] = out.toDataURL('image/png');
  });
  // LuxBot's idle front frame (18x20) for the robot inventory button
  if (scene.textures.exists('entity_robot')) {
    const src = scene.textures.get('entity_robot').getSourceImage() as HTMLCanvasElement | undefined;
    const out = document.createElement('canvas');
    out.width = 18;
    out.height = 20;
    const ctx = out.getContext('2d');
    if (src && ctx) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(src, 0, 0, 18, 20, 0, 0, 18, 20);
      result.robot = out.toDataURL('image/png');
    }
  }
  return result;
}

