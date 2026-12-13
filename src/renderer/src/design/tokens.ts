// Design tokens — single source of truth. Mirrors tokens.css for non-styled consumers (Pixi).
// Any change here must also update tokens.css.

export const colors = {
  cream: {
    50: 0xfffdf5,
    100: 0xfff8e7,
    200: 0xf4e9c7,
    300: 0xe8d9a0
  },
  paper: {
    100: 0xfcfaf0,
    200: 0xf0ead2
  },
  ink: {
    900: 0x1a1320,
    700: 0x3d2e4a,
    500: 0x6b5878,
    300: 0xa899b5,
    100: 0xd9cfe0
  },
  // v0.3.4 recalibration: same hues, professional saturation (mirrors tokens.css)
  accent: {
    coral: 0xd96a62,
    coralLight: 0xf3d3cd,
    mint: 0x5ca97a,
    mintLight: 0xd2e7da,
    sky: 0x4f9faf,
    skyLight: 0xcfe5e9,
    lemon: 0xdcab3c,
    lemonLight: 0xf3e4bc,
    lilac: 0x9482d3,
    lilacLight: 0xe0daf2,
    peach: 0xd99168,
    peachLight: 0xf3daca
  },
  // Every status tokens.css names (light theme). `waiting`, `compacting`,
  // `looping`, `typing` and `sleeping` were missing, so the floor had no number
  // for them; `done` is the Mission Control name for `success`.
  status: {
    idle: 0xa199ab,
    sleeping: 0xa199ab,
    thinking: 0x4f9faf,
    working: 0xdcab3c,
    waiting: 0x6d87d6,
    blocked: 0xd96a62,
    success: 0x5ca97a,
    done: 0x5ca97a,
    ghost: 0xd9d3de,
    compacting: 0x8f7cc7,
    looping: 0xd6903f,
    typing: 0xc89838
  },
  // The dark theme's counterparts (tokens.css, :root[data-cth-theme='dark']).
  statusDark: {
    idle: 0x6f6c77,
    sleeping: 0x6f6c77,
    thinking: 0x64acbb,
    working: 0xd8b052,
    waiting: 0x8095dc,
    blocked: 0xdf8078,
    success: 0x6fb88b,
    done: 0x6fb88b,
    ghost: 0x6c6a76,
    compacting: 0x9d8bd2,
    looping: 0xd69a55,
    typing: 0xcba24a
  },
  world: {
    grassLight: 0xd4eab0,
    grassDark: 0xb5d589,
    woodLight: 0xe5c896,
    woodDark: 0xc9a66b,
    path: 0xe8d8b0,
    wall: 0x8b6f47
  }
} as const;

export const space = {
  0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32, 7: 48, 8: 64
} as const;

export const type = {
  display: '"Press Start 2P", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Geeza Pro", "Noto Naskh Arabic", "Segoe UI Historic", monospace',
  ui: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Geeza Pro", "Noto Naskh Arabic", "Segoe UI Historic", sans-serif',
  mono: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, "PingFang SC", "Microsoft YaHei", "Noto Sans Mono CJK SC", "Noto Sans CJK SC", "Geeza Pro", "Noto Naskh Arabic", "Segoe UI Historic", monospace',
  // Arabic runs (blueprint 4.2). In CSS these join the stacks only under
  // :lang(ar) (fonts.css); a canvas has no :lang, so Pixi picks one itself.
  arabic: '"IBM Plex Sans Arabic", "Readex Pro", "Segoe UI", Tahoma, "Geeza Pro", "Noto Naskh Arabic", sans-serif',
  heading: '"Readex Pro", "Inter", "IBM Plex Sans Arabic", "Segoe UI", Tahoma, sans-serif'
} as const;

// ── Mission Control semantic layer (mirrors the --mc-* block in tokens.css) ──
// Numbers for Pixi; CSS consumers read var(--mc-*) instead.

export type McTheme = 'light' | 'dark';

export interface McPalette {
  bgApp: number;
  bgRail: number;
  bgStage: number;
  bgInbox: number;
  bgSheet: number;
  sheetRing: number;
  text1: number;
  text2: number;
  text3: number;
  divider: number;
  focus: number;
  p0: number;
  p0Soft: number;
  p1: number;
  p1Soft: number;
  p2: number;
  p2Soft: number;
  dangerInk: number;
  successInk: number;
  warnInk: number;
  /** Scrim colour and its alpha, kept apart for Pixi's fill({ color, alpha }). */
  scrim: number;
  scrimAlpha: number;
}

export const mc: Record<McTheme, McPalette> = {
  light: {
    bgApp: 0xf7f3e8,
    bgRail: 0xefe7d0,
    bgStage: 0xfffdf5,
    bgInbox: 0xfcfaf0,
    bgSheet: 0xffffff,
    sheetRing: 0xa899b5,
    text1: 0x1a1320,
    text2: 0x3d2e4a,
    text3: 0x6b5878,
    divider: 0xd9cfe0,
    focus: 0x6d87d6,
    p0: 0xd96a62,
    p0Soft: 0xf3d3cd,
    p1: 0xdcab3c,
    p1Soft: 0xf3e4bc,
    p2: 0x4f9faf,
    p2Soft: 0xcfe5e9,
    dangerInk: 0x8e2f28,
    successInk: 0x2f7a4e,
    warnInk: 0x8a6514,
    scrim: 0x1a1320,
    scrimAlpha: 0.55
  },
  dark: {
    bgApp: 0x121217,
    bgRail: 0x1b1b21,
    bgStage: 0x17171b,
    bgInbox: 0x1f1f25,
    bgSheet: 0x26262d,
    sheetRing: 0x787684,
    text1: 0xdedbd6,
    text2: 0xb3b0ac,
    text3: 0x96919f,
    divider: 0x3e3d46,
    focus: 0x8fa4e6,
    p0: 0xe5847c,
    p0Soft: 0x3b2724,
    p1: 0xe7be5e,
    p1Soft: 0x332c1d,
    p2: 0x6fb7c6,
    p2Soft: 0x1f3238,
    dangerInk: 0xf0a39b,
    successInk: 0x7cc495,
    warnInk: 0xe7be5e,
    scrim: 0x000000,
    scrimAlpha: 0.6
  }
};

/** The six Mission Control status names (blueprint 4.1). */
export type McStatus = 'working' | 'thinking' | 'waiting' | 'blocked' | 'done' | 'idle';

/** A status colour as a number, for the floor and any other canvas. */
export function mcStatusColor(status: McStatus, theme: McTheme = 'light'): number {
  return (theme === 'dark' ? colors.statusDark : colors.status)[status];
}

/** Layer order (blueprint 4.4), the same numbers as the --mc-z-* tokens. */
export const z = {
  floor: 0,
  floorChrome: 10,
  inboxFloat: 100,
  focus: 200,
  ide: 300,
  palette: 400,
  dialog: 500,
  toast: 600,
  boot: 700
} as const;

/** Motion (blueprint 4.5), in milliseconds. Honour prefers-reduced-motion. */
export const motion = {
  ease: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  collapseMs: 160,
  rowOpenMs: 120,
  arriveMs: 400,
  arriveSteps: 2,
  workingStepsPerSecond: 8,
  paletteMs: 90,
  paletteScaleFrom: 0.98
} as const;

/** Type scale (blueprint 4.2): [size, line height] in px, before the Arabic bump. */
export const typeScale = {
  meta: [11, 16],
  caption: [12, 18],
  small: [13, 20],
  body: [14, 22],
  section: [16, 24],
  view: [20, 28],
  empty: [28, 36]
} as const;

/** Arabic text: +1px on every step (+2 at the larger setting), never under 13px. */
export const arabicType = { bump: 1, min: 13 } as const;

/** Corner radius (blueprint 4.3). */
export const radius = { 0: 0, 1: 3, pill: 999 } as const;

export const tileSize = 32; // px — the world is built from 32×32 tiles

export type AccentColorName =
  | 'coral' | 'mint' | 'sky' | 'lemon' | 'lilac' | 'peach';

export const accentByName: Record<AccentColorName, number> = {
  coral: colors.accent.coral,
  mint:  colors.accent.mint,
  sky:   colors.accent.sky,
  lemon: colors.accent.lemon,
  lilac: colors.accent.lilac,
  peach: colors.accent.peach
};

export const accentLightByName: Record<AccentColorName, number> = {
  coral: colors.accent.coralLight,
  mint:  colors.accent.mintLight,
  sky:   colors.accent.skyLight,
  lemon: colors.accent.lemonLight,
  lilac: colors.accent.lilacLight,
  peach: colors.accent.peachLight
};

// Convert 0xRRGGBB to "#RRGGBB"
export function hex(c: number): string {
  return '#' + c.toString(16).padStart(6, '0').toUpperCase();
}
