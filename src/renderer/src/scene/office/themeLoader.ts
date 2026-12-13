// Office loader: resolves the office's ThemeConfig into a ready-to-render map.
// It parses the Tiled JSON and patches the appended tileset atlases with their
// inline metadata.

import type { TiledMap } from './TiledMapRenderer';
import type { ThemeConfig } from './themeRegistry';
import { colors, type McTheme } from '@/design/tokens';
import type { Season } from '@/design/season';

/** Parse a theme's raw Tiled JSON and patch its tileset array.
 *  `embedded` atlases keep the map's own inline metadata; the rest are replaced
 *  by the theme's inline metadata (firstgid + image dimensions). The result's
 *  tileset order matches the texture-load order (texture[i] ↔ tilesets[i]). */
export function resolveThemeMap(theme: ThemeConfig): TiledMap {
  const m = JSON.parse(theme.mapRaw) as TiledMap;
  return {
    ...m,
    tilesets: theme.tilesets.map((t, i) => {
      if (t.embedded) return m.tilesets[i];
      // Strip the renderer-only fields (url/embedded); the rest is Tiled metadata.
      const { url: _url, embedded: _embedded, ...meta } = t;
      return meta as TiledMap['tilesets'][number];
    }),
  };
}

/** The ordered tileset image URLs to load as textures, matching the map's
 *  tileset order (so texture[i] lines up with tilesets[i]). */
export function themeTilesetUrls(theme: ThemeConfig): string[] {
  return theme.tilesets.map((t) => t.url);
}

// ── Night tint (Mission Control floor, blueprint 3.1) ──────────────────────
// The mission layout lays a faint "after hours" wash over the floor when the
// app is dark, so the status-lit desk screens read as the brightest things in
// the room. The floor asks for the strength here and draws it itself (one
// full-floor rect at this alpha in NIGHT_TINT_COLOR). Classic never asks, so
// it looks exactly as before.

/** Ink colour of the night wash (the deepest ink token, a purple-black). */
export const NIGHT_TINT_COLOR = colors.ink[900];

/** Night-tint strength (0..1) for a theme and season: 6 % in dark, none in light.
 *  The season never adds tint today (Halloween dresses the floor with its own
 *  props); it is a parameter so a later season can, without changing callers. */
export function nightTintFor(theme: McTheme, _season?: Season): number {
  if (theme === 'dark') return 0.06;
  return 0;
}
