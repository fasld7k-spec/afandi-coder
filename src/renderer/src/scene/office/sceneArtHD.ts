// The floor's characters, drawn smooth: the same recipes as the pixel cast (portraitArt.ts), painted
// with canvas shapes at four times the size, soft shading and a thin outline, to match the rendered
// office (tools/office-art). Every recipe draws, built-in, preset or custom, so an avatar made in the
// editor walks the floor in the new look with nothing else to do.
//
// A frame is HD_W × HD_H (4 × the 18 × 32 pixel sprite), feet at the bottom centre: CharacterSprite
// scales it back to the pixel sprite's footprint, so seats, paths and the seated leg crop are unchanged.

import type { AvatarRecipe, RGB, Skin } from '@shared/avatars';
import { migrateRecipe } from '@shared/avatars';

export const HD = 4;
export const HD_W = 18 * HD;
export const HD_H = 32 * HD;

export const SKIN: Record<Skin, { base: RGB; shade: RGB; line: RGB }> = {
  pale: { base: [250, 225, 207], shade: [229, 194, 172], line: [176, 128, 104] },
  light: { base: [244, 201, 170], shade: [221, 168, 136], line: [160, 108, 80] },
  tan: { base: [214, 163, 118], shade: [187, 134, 92], line: [130, 88, 58] },
  brown: { base: [160, 114, 80], shade: [133, 92, 63], line: [88, 58, 38] },
  dark: { base: [122, 82, 57], shade: [100, 65, 45], line: [62, 40, 27] },
  deep: { base: [92, 60, 42], shade: [72, 45, 31], line: [42, 25, 16] },
};
export const OUTLINE = 'rgba(34, 30, 42, 0.9)';

export const css = (c: RGB, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
export const tone = (c: RGB, k: number): RGB => [
  Math.max(0, Math.min(255, Math.round(c[0] * k))),
  Math.max(0, Math.min(255, Math.round(c[1] * k))),
  Math.max(0, Math.min(255, Math.round(c[2] * k))),
];

type Ctx = CanvasRenderingContext2D;

export function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
/** Fill the current path with a top-light gradient of `c`. */
export function shadeFill(ctx: Ctx, c: RGB, y0: number, y1: number, hi = 1.1, lo = 0.82): void {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, css(tone(c, hi)));
  g.addColorStop(1, css(tone(c, lo)));
  ctx.fillStyle = g;
  ctx.fill();
}

const JACKETS = new Set(['suit', 'blazer_tee', 'blazer_w', 'cardigan', 'vest', 'shirt_open']);
const LONG_SLEEVES = new Set(['suit', 'dressshirt', 'sweater', 'sweater_v', 'hoodie', 'blazer_tee', 'turtleneck', 'cardigan', 'blazer_w', 'shirt_w', 'wrap', 'shirt_open']);

export function pantsOf(r: AvatarRecipe): RGB {
  if (r.pants) return r.pants;
  return r.cloth === 'suit' ? tone(r.c1, 0.85) : [58, 62, 78];
}

// ── body ────────────────────────────────────────────────────────────────────
// Layout (canvas px): head centre (36, 34); torso 50..92; legs 88..122; shoes to 127.
const CX = 36;

function legs(ctx: Ctx, r: AvatarRecipe, phase: number): void {
  const pants = pantsOf(r);
  const lift = [0, 5, -0][phase] ?? 0;      // phase 1: left leg up, phase 2: right leg up
  const liftR = phase === 2 ? 5 : 0;
  const dress = r.cloth === 'dress';
  const legC: RGB = dress ? SKIN[r.skin].base : pants;
  for (const [x, up] of [[CX - 12, lift], [CX + 1, liftR]] as const) {
    rr(ctx, x, 86 - up, 11, 34, 4);
    shadeFill(ctx, legC, 86, 120, 1.05, 0.8);
    rr(ctx, x - 1, 118 - up, 13, 8, 4);
    shadeFill(ctx, [44, 40, 46], 118, 126, 1.3, 0.9);
  }
}

function arms(ctx: Ctx, r: AvatarRecipe, phase: number, heavy: boolean): void {
  const sleeve = JACKETS.has(r.cloth) && r.cloth !== 'vest' ? r.c1 : r.cloth === 'cami' ? SKIN[r.skin].base : r.c1;
  const long = LONG_SLEEVES.has(r.cloth);
  const swing = phase === 1 ? 3 : phase === 2 ? -3 : 0;
  const w = heavy ? 11 : 9;
  for (const [x, s] of [[CX - 19 - (heavy ? 3 : 0), swing], [CX + 19 - w + (heavy ? 3 : 0) + 1, -swing]] as const) {
    rr(ctx, x, 54 + s, w, long ? 32 : 14, 5);
    shadeFill(ctx, sleeve, 54, 86);
    if (!long) {
      rr(ctx, x + 1, 66 + s, w - 2, 18, 4);
      shadeFill(ctx, SKIN[r.skin].base, 66, 86, 1.03, 0.9);
    }
    ctx.beginPath(); ctx.ellipse(x + w / 2, 88 + s, w / 2, 4.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = css(SKIN[r.skin].base); ctx.fill();
  }
}

function torso(ctx: Ctx, r: AvatarRecipe, back: boolean, heavy: boolean): void {
  const half = heavy ? 18 : 15;
  const skin = SKIN[r.skin];
  // neck
  rr(ctx, CX - 5, 44, 10, 10, 3); ctx.fillStyle = css(skin.shade); ctx.fill();
  // body shape: shoulders to hips
  ctx.beginPath();
  ctx.moveTo(CX - half, 56);
  ctx.quadraticCurveTo(CX - half, 49, CX - half + 7, 49);
  ctx.lineTo(CX + half - 7, 49);
  ctx.quadraticCurveTo(CX + half, 49, CX + half, 56);
  ctx.lineTo(CX + half - (heavy ? 0 : 2), 92);
  ctx.lineTo(CX - half + (heavy ? 0 : 2), 92);
  ctx.closePath();
  const inner = r.c2 ?? [244, 242, 238];
  const isJacket = JACKETS.has(r.cloth);
  shadeFill(ctx, isJacket && !back && r.cloth !== 'vest' ? r.c1 : r.c1, 49, 92);
  if (r.cloth === 'dress') {
    ctx.beginPath();
    ctx.moveTo(CX - half + 1, 80); ctx.lineTo(CX + half - 1, 80);
    ctx.lineTo(CX + half + 4, 108); ctx.lineTo(CX - half - 4, 108); ctx.closePath();
    shadeFill(ctx, r.c1, 80, 108, 1.0, 0.78);
  }
  if (back) {
    if (r.cloth === 'hoodie') { rr(ctx, CX - 11, 49, 22, 12, 6); shadeFill(ctx, tone(r.c1, 0.9), 49, 61); }
    // a soft seam down the back
    ctx.strokeStyle = css(tone(r.c1, 0.78), 0.6); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(CX, 54); ctx.lineTo(CX, 90); ctx.stroke();
    return;
  }
  // front details per garment
  const V = (depth: number, c: RGB) => {
    ctx.beginPath(); ctx.moveTo(CX - 7, 49); ctx.lineTo(CX, 49 + depth); ctx.lineTo(CX + 7, 49); ctx.closePath();
    ctx.fillStyle = css(c); ctx.fill();
  };
  switch (r.cloth) {
    case 'suit': case 'blazer_tee': case 'blazer_w': case 'cardigan': case 'shirt_open': case 'vest': {
      // the inner layer down the middle, lapels either side
      const shirt: RGB = r.cloth === 'suit' ? [240, 242, 246] : inner;
      ctx.beginPath(); ctx.moveTo(CX - 7, 49); ctx.lineTo(CX + 7, 49); ctx.lineTo(CX + 4, 92); ctx.lineTo(CX - 4, 92); ctx.closePath();
      shadeFill(ctx, shirt, 49, 92, 1.02, 0.9);
      if (r.tie || r.cloth === 'suit') {
        const t = r.tie ?? [60, 60, 70];
        ctx.beginPath(); ctx.moveTo(CX - 2.5, 51); ctx.lineTo(CX + 2.5, 51); ctx.lineTo(CX + 3.5, 76); ctx.lineTo(CX, 80); ctx.lineTo(CX - 3.5, 76); ctx.closePath();
        shadeFill(ctx, t, 51, 80);
      }
      ctx.fillStyle = css(tone(r.c1, 0.8));
      for (const s of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(CX + s * 7, 49); ctx.lineTo(CX + s * 2, 70); ctx.lineTo(CX + s * 9, 58); ctx.closePath(); ctx.fill();
      }
      if (r.cloth === 'suit' || r.cloth === 'blazer_tee' || r.cloth === 'blazer_w') {
        ctx.fillStyle = css(tone(r.c1, 0.7));
        ctx.beginPath(); ctx.arc(CX + 6, 80, 1.4, 0, Math.PI * 2); ctx.fill();
      }
      break;
    }
    case 'dressshirt': case 'shirt_w': case 'polo': case 'blouse': {
      // collar points and a button line
      ctx.fillStyle = css(tone(r.c1, 1.12));
      for (const s of [-1, 1]) {
        ctx.beginPath(); ctx.moveTo(CX, 51); ctx.lineTo(CX + s * 8, 48); ctx.lineTo(CX + s * 6, 56); ctx.closePath(); ctx.fill();
      }
      if (r.tie) {
        ctx.beginPath(); ctx.moveTo(CX - 2.5, 52); ctx.lineTo(CX + 2.5, 52); ctx.lineTo(CX + 3.5, 78); ctx.lineTo(CX, 82); ctx.lineTo(CX - 3.5, 78); ctx.closePath();
        shadeFill(ctx, r.tie, 52, 82);
      } else {
        ctx.fillStyle = css(tone(r.c1, 0.75));
        for (let y = 58; y < 90; y += 8) { ctx.beginPath(); ctx.arc(CX, y, 1.1, 0, Math.PI * 2); ctx.fill(); }
      }
      if (r.cloth === 'polo' && r.c2) { rr(ctx, CX - half, 88, half * 2, 4, 2); ctx.fillStyle = css(r.c2); ctx.fill(); }
      break;
    }
    case 'sweater_v': V(12, [240, 240, 244]); if (r.tie) { V(0, r.tie); } break;
    case 'hoodie': {
      rr(ctx, CX - 10, 47, 20, 7, 4); ctx.fillStyle = css(tone(r.c1, 0.85)); ctx.fill();
      ctx.strokeStyle = css([245, 245, 245]); ctx.lineWidth = 1.2;
      for (const s of [-3, 3]) { ctx.beginPath(); ctx.moveTo(CX + s, 53); ctx.lineTo(CX + s, 64); ctx.stroke(); }
      rr(ctx, CX - 10, 74, 20, 9, 3); ctx.fillStyle = css(tone(r.c1, 0.88)); ctx.fill();
      break;
    }
    case 'turtleneck': rr(ctx, CX - 7, 44, 14, 9, 4); shadeFill(ctx, tone(r.c1, 0.95), 44, 53); break;
    case 'stripe_tee': {
      ctx.save(); ctx.clip();
      ctx.fillStyle = css(r.c2 ?? [40, 50, 80]);
      for (let y = 54; y < 92; y += 6) ctx.fillRect(CX - half, y, half * 2, 2.5);
      ctx.restore();
      break;
    }
    case 'cami': case 'boatneck': case 'wrap': case 'dress': case 'tee': case 'sweater': default: {
      if (r.cloth === 'wrap') {
        ctx.strokeStyle = css(tone(r.c1, 0.72)); ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(CX - 8, 49); ctx.lineTo(CX + 6, 76); ctx.stroke();
      }
      if (r.cloth === 'cami') {
        ctx.beginPath(); ctx.rect(CX - half, 48, half * 2, 8); ctx.fillStyle = css(skin.base); ctx.fill();
      }
      // a soft neckline
      ctx.beginPath(); ctx.ellipse(CX, 49, r.cloth === 'boatneck' ? 10 : 6, 4, 0, 0, Math.PI);
      ctx.fillStyle = css(skin.shade); ctx.fill();
    }
  }
}

// ── head ────────────────────────────────────────────────────────────────────
function headShape(r: AvatarRecipe): { rx: number; ry: number; jaw: number } {
  switch (r.face) {
    case 'round': return { rx: 16, ry: 16, jaw: 1 };
    case 'square': return { rx: 15.5, ry: 16.5, jaw: 0.4 };
    case 'long': return { rx: 14, ry: 18, jaw: 0.8 };
    case 'heart': return { rx: 15.5, ry: 17, jaw: 1.3 };
    case 'heavy': return { rx: 17.5, ry: 17, jaw: 0.6 };
    default: return { rx: 15, ry: 17, jaw: 1 };
  }
}
const HY = 31;

function headSkin(ctx: Ctx, r: AvatarRecipe): void {
  const { rx, ry, jaw } = headShape(r);
  const skin = SKIN[r.skin];
  ctx.beginPath();
  ctx.moveTo(CX - rx, HY);
  ctx.bezierCurveTo(CX - rx, HY - ry * 1.35, CX + rx, HY - ry * 1.35, CX + rx, HY);
  ctx.bezierCurveTo(CX + rx, HY + ry * (0.55 + 0.2 * jaw), CX + rx * 0.45 * jaw, HY + ry, CX, HY + ry);
  ctx.bezierCurveTo(CX - rx * 0.45 * jaw, HY + ry, CX - rx, HY + ry * (0.55 + 0.2 * jaw), CX - rx, HY);
  ctx.closePath();
  const g = ctx.createRadialGradient(CX - 4, HY - 6, 3, CX, HY, rx * 1.4);
  g.addColorStop(0, css(tone(skin.base, 1.05)));
  g.addColorStop(0.7, css(skin.base));
  g.addColorStop(1, css(skin.shade));
  ctx.fillStyle = g; ctx.fill();
  // ears
  for (const s of [-1, 1]) {
    ctx.beginPath(); ctx.ellipse(CX + s * (rx + 0.5), HY + 2, 3, 4.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = css(skin.shade); ctx.fill();
  }
}

function face(ctx: Ctx, r: AvatarRecipe): void {
  const skin = SKIN[r.skin];
  const eyeC = r.eyec ?? [46, 38, 42];
  const ey = HY + 3, ex = 6.5;
  // eyes
  for (const s of [-1, 1]) {
    const x = CX + s * ex;
    switch (r.eyes) {
      case 'happy':
        ctx.strokeStyle = css(eyeC); ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(x, ey + 1, 2.4, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke(); break;
      case 'squint':
        ctx.strokeStyle = css(eyeC); ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(x - 2.5, ey); ctx.lineTo(x + 2.5, ey); ctx.stroke(); break;
      case 'dot':
        ctx.fillStyle = css(eyeC); ctx.beginPath(); ctx.arc(x, ey, 1.6, 0, Math.PI * 2); ctx.fill(); break;
      default: {
        const big = r.eyes === 'wide' ? 1.2 : 1;
        ctx.fillStyle = '#fbfbfb'; ctx.beginPath(); ctx.ellipse(x, ey, 2.9 * big, 2.5 * big, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = css(eyeC); ctx.beginPath(); ctx.arc(x + 0.3, ey + 0.3, 1.8 * big, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.beginPath(); ctx.arc(x + 0.9, ey - 0.6, 0.6, 0, Math.PI * 2); ctx.fill();
        if (r.eyes === 'lashed') {
          ctx.strokeStyle = css([40, 30, 36]); ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.moveTo(x - 3.2, ey - 1.6); ctx.quadraticCurveTo(x, ey - 3.6, x + 3.4, ey - 2.2); ctx.stroke();
        }
      }
    }
  }
  // brows
  ctx.strokeStyle = css(tone(r.hairc, 0.85)); ctx.lineCap = 'round';
  ctx.lineWidth = r.brow === 'thick' ? 2.4 : 1.6;
  for (const s of [-1, 1]) {
    const x = CX + s * ex, y = ey - 5;
    ctx.beginPath();
    switch (r.brow) {
      case 'angry': ctx.moveTo(x - s * 3, y - 1); ctx.lineTo(x + s * 3, y + 1); break;
      case 'raised': ctx.moveTo(x - 3, y - 1); ctx.quadraticCurveTo(x, y - 3, x + 3, y - 1); break;
      case 'arched': ctx.moveTo(x - 3, y + 0.5); ctx.quadraticCurveTo(x, y - 2.5, x + 3, y + 0.5); break;
      case 'soft': ctx.moveTo(x - 3, y); ctx.quadraticCurveTo(x, y - 1.2, x + 3, y); break;
      default: ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y);
    }
    ctx.stroke();
  }
  // nose
  ctx.strokeStyle = css(skin.line, 0.7); ctx.lineWidth = 1.2;
  const nl = r.nose === 'long' ? 6 : r.nose === 'small' ? 3 : 4.5;
  const nw = r.nose === 'wide' ? 2.6 : 1.6;
  ctx.beginPath(); ctx.moveTo(CX, ey + 2); ctx.lineTo(CX - nw * 0.4, ey + 2 + nl); ctx.lineTo(CX + nw, ey + 2 + nl); ctx.stroke();
  // blush
  if (r.blush) {
    ctx.fillStyle = 'rgba(240, 120, 130, 0.35)';
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.ellipse(CX + s * 9, ey + 6, 3, 1.8, 0, 0, Math.PI * 2); ctx.fill(); }
  }
  // facial hair under the mouth
  const my = HY + 12.5;
  if (r.facial === 'stubble' || r.facial === 'goatee') {
    ctx.fillStyle = css(r.hairc, r.facial === 'stubble' ? 0.25 : 0.85);
    ctx.beginPath();
    if (r.facial === 'stubble') ctx.ellipse(CX, my + 2, 10, 5, 0, 0, Math.PI * 2);
    else ctx.ellipse(CX, my + 4, 3.5, 3, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // mouth
  const lip = r.mouthc ?? [158, 86, 80];
  ctx.strokeStyle = css(lip); ctx.fillStyle = css(lip); ctx.lineWidth = 1.5;
  ctx.beginPath();
  switch (r.mouth) {
    case 'smile': ctx.moveTo(CX - 4, my - 0.5); ctx.quadraticCurveTo(CX, my + 3.5, CX + 4, my - 0.5); ctx.stroke(); break;
    case 'grin': ctx.moveTo(CX - 4.5, my - 1); ctx.quadraticCurveTo(CX, my + 5, CX + 4.5, my - 1); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillRect(CX - 3, my - 0.6, 6, 1.4); break;
    case 'frown': ctx.moveTo(CX - 3.5, my + 1.5); ctx.quadraticCurveTo(CX, my - 1.5, CX + 3.5, my + 1.5); ctx.stroke(); break;
    case 'open': ctx.ellipse(CX, my + 0.8, 2.6, 2.2, 0, 0, Math.PI * 2); ctx.fill(); break;
    case 'smirk': ctx.moveTo(CX - 3.5, my + 0.5); ctx.quadraticCurveTo(CX + 1, my + 1.5, CX + 4, my - 1.5); ctx.stroke(); break;
    default: ctx.moveTo(CX - 3, my + 0.5); ctx.lineTo(CX + 3, my + 0.5); ctx.stroke();
  }
  if (r.facial === 'mustache' || r.facial === 'mustacheSm') {
    const w = r.facial === 'mustache' ? 6 : 4;
    ctx.fillStyle = css(r.hairc);
    ctx.beginPath(); ctx.ellipse(CX, my - 2.4, w, 1.8, 0, 0, Math.PI * 2); ctx.fill();
  }
  if (r.glasses) {
    ctx.strokeStyle = css([40, 40, 48]); ctx.lineWidth = 1.3;
    for (const s of [-1, 1]) { rr(ctx, CX + s * ex - 4.2, ey - 3.4, 8.4, 6.6, 2.4); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(CX - 2.2, ey - 1); ctx.lineTo(CX + 2.2, ey - 1); ctx.stroke();
  }
}

// ── hair ────────────────────────────────────────────────────────────────────
/** Hair in two passes: `under` before the head (long hair, buns behind), `over` after the face. */
function hair(ctx: Ctx, r: AvatarRecipe, back: boolean, pass: 'under' | 'over'): void {
  const c = r.hairc;
  const { rx, ry } = headShape(r);
  const a = r.hairargs ?? {};
  const top = HY - ry * 1.02;
  const fill = (y0 = top - 4, y1 = HY + ry) => shadeFill(ctx, c, y0, y1, 1.18, 0.82);
  const cap = (depth: number, extra = 0) => {
    // the hair cap over the skull, down to `depth` px below the head centre at the sides
    ctx.beginPath();
    ctx.moveTo(CX - rx - 1 - extra, HY + depth);
    ctx.bezierCurveTo(CX - rx - 2 - extra, top - 6 - extra, CX + rx + 2 + extra, top - 6 - extra, CX + rx + 1 + extra, HY + depth);
    ctx.lineTo(CX + rx - 2, HY + depth);
    ctx.quadraticCurveTo(CX + rx - 3, HY - ry * 0.55, CX, HY - ry * 0.62);
    ctx.quadraticCurveTo(CX - rx + 3, HY - ry * 0.55, CX - rx + 2, HY + depth);
    ctx.closePath();
    fill();
  };
  const backCap = (down: number, extra = 0) => {
    ctx.beginPath(); ctx.ellipse(CX, HY - 2, rx + 1.5 + extra, ry + 1 + extra, 0, Math.PI, 0);
    ctx.lineTo(CX + rx + 1.5 + extra, HY + down); ctx.quadraticCurveTo(CX, HY + down + 4, CX - rx - 1.5 - extra, HY + down);
    ctx.closePath(); fill();
  };
  const style = r.hair;
  if (pass === 'under') {
    if (style === 'styleLong' || style === 'styleFrame') {
      const len = (a.length ?? 18) * 1.6 + (style === 'styleLong' ? 18 : 6);
      const vol = (a.vol ?? 1) * 1.5;
      rr(ctx, CX - rx - 3 - vol, HY - 8, (rx + 3 + vol) * 2, len, 9); fill(HY - 8, HY + len);
    }
    if (style === 'styleBun') { ctx.beginPath(); ctx.arc(CX, top - 5, 7, 0, Math.PI * 2); fill(top - 12, top + 2); }
    if (style === 'styleAfro') { ctx.beginPath(); ctx.ellipse(CX, HY - 6, rx + 8, ry + 6, 0, 0, Math.PI * 2); fill(top - 12, HY + 12); }
    if (style === 'styleCurly') {
      for (let i = 0; i < 9; i++) {
        const ang = Math.PI * (0.95 + i * 0.14);
        ctx.beginPath(); ctx.arc(CX + Math.cos(ang) * (rx + 2), HY - 4 + Math.sin(ang) * (ry + 1), 6, 0, Math.PI * 2); fill();
      }
      for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(CX + s * (rx + 2), HY + 6, 5.5, 0, Math.PI * 2); fill(); }
    }
    return;
  }
  if (back) {
    switch (style) {
      case 'styleBald': ctx.beginPath(); ctx.ellipse(CX, HY + 6, rx, 5, 0, 0, Math.PI); ctx.fillStyle = css(c, 0.5); ctx.fill(); return;
      case 'styleBuzz': backCap(6); ctx.globalAlpha = 1; return;
      case 'styleRecede': backCap(8); return;
      case 'styleMohawk': rr(ctx, CX - 4, top - 8, 8, ry + 14, 4); fill(); return;
      case 'styleAfro': ctx.beginPath(); ctx.ellipse(CX, HY - 4, rx + 8, ry + 7, 0, 0, Math.PI * 2); fill(); return;
      case 'styleLong': case 'styleFrame': backCap(16, 2); return;
      default: backCap(10); return;
    }
  }
  switch (style) {
    case 'styleBald': {
      ctx.fillStyle = css(c, 0.55);
      for (const s of [-1, 1]) { rr(ctx, CX + s * (rx - 1) - 2, HY - 6, 4, 9, 2); ctx.fill(); }
      ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.beginPath(); ctx.ellipse(CX - 4, top + 4, 5, 2.5, -0.3, 0, Math.PI * 2); ctx.fill();
      return;
    }
    case 'styleBuzz': ctx.globalAlpha = 0.85; cap(-2); ctx.globalAlpha = 1; return;
    case 'styleRecede': {
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, HD_W, HY + 4); ctx.clip();
      for (const s of [-1, 1]) { ctx.beginPath(); ctx.ellipse(CX + s * (rx - 1), HY - 6, 4, 9, 0, 0, Math.PI * 2); fill(); }
      ctx.restore(); return;
    }
    case 'styleMohawk': rr(ctx, CX - 4, top - 9, 8, 16, 4); fill(); return;
    case 'styleSpiky': {
      cap(-3);
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath(); ctx.moveTo(CX + i * 6 - 4, top + 3); ctx.lineTo(CX + i * 6.5, top - 8 + Math.abs(i)); ctx.lineTo(CX + i * 6 + 4, top + 3); ctx.closePath(); fill();
      }
      return;
    }
    case 'styleAfro': cap(-2, 3); return;
    case 'styleCurly': cap(-1, 1); return;
    case 'styleMessy': {
      cap(0, 1);
      for (const [dx, dy] of [[-9, 2], [-2, 4], [6, 3]]) { ctx.beginPath(); ctx.ellipse(CX + dx, top + 4 + dy, 4, 6, 0.4, 0, Math.PI * 2); fill(); }
      return;
    }
    case 'styleFloppy': {
      cap(-1, 1);
      ctx.beginPath(); ctx.moveTo(CX - rx, HY - 9); ctx.quadraticCurveTo(CX - 2, HY - 16, CX + rx - 1, HY - 4);
      ctx.quadraticCurveTo(CX + 3, HY - 8, CX - rx, HY - 4); ctx.closePath(); fill();
      return;
    }
    case 'styleLong': case 'styleFrame': {
      cap(8, 2);
      // a parting fringe
      ctx.beginPath(); ctx.moveTo(CX - 1, top - 2); ctx.quadraticCurveTo(CX - rx * 0.7, HY - 12, CX - rx - 2, HY + 4);
      ctx.lineTo(CX - rx + 2, HY - 4); ctx.closePath(); fill();
      return;
    }
    case 'styleBun': cap(-3); return;
    default: { // styleShort, with a side part
      cap(-2, 0.5);
      const s = a.part === 'R' ? 1 : -1;
      ctx.strokeStyle = css(tone(c, 0.7)); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(CX + s * 5, top - 1); ctx.quadraticCurveTo(CX + s * 6, HY - 13, CX + s * 9, HY - 11); ctx.stroke();
      if (a.recede) {
        ctx.fillStyle = css(SKIN[r.skin].base);
        for (const t of [-1, 1]) { ctx.beginPath(); ctx.ellipse(CX + t * 8, HY - 12, 3.5, 3, 0, 0, Math.PI * 2); ctx.fill(); }
      }
    }
  }
}

// ── one frame ───────────────────────────────────────────────────────────────
/** Paint one frame: `phase` 0 stand, 1 left step, 2 right step; `back` the view from behind. */
export function paintHDFrame(target: HTMLCanvasElement, recipe: AvatarRecipe, phase: number, back: boolean): void {
  const r = migrateRecipe(recipe);
  const heavy = !!r.heavy;
  const art = document.createElement('canvas');
  art.width = HD_W; art.height = HD_H;
  const ctx = art.getContext('2d')!;
  const bob = phase === 0 ? 0 : -1.5;
  ctx.translate(0, bob + 1);
  legs(ctx, r, phase);
  if (back) {
    torso(ctx, r, true, heavy);
    arms(ctx, r, phase, heavy);
    hair(ctx, r, true, 'under');
    headSkin(ctx, r);
    hair(ctx, r, true, 'over');
  } else {
    hair(ctx, r, false, 'under');
    arms(ctx, r, phase, heavy);
    torso(ctx, r, false, heavy);
    headSkin(ctx, r);
    face(ctx, r);
    hair(ctx, r, false, 'over');
  }
  // the outline: the silhouette, darkened and spread a pixel, behind the art
  const out = target.getContext('2d')!;
  out.clearRect(0, 0, HD_W, HD_H);
  const sil = document.createElement('canvas');
  sil.width = HD_W; sil.height = HD_H;
  const sctx = sil.getContext('2d')!;
  sctx.drawImage(art, 0, 0);
  sctx.globalCompositeOperation = 'source-in';
  sctx.fillStyle = OUTLINE; sctx.fillRect(0, 0, HD_W, HD_H);
  for (const [dx, dy] of [[-1.5, 0], [1.5, 0], [0, -1.5], [0, 1.5], [-1, -1], [1, 1], [-1, 1], [1, -1]]) out.drawImage(sil, dx, dy);
  out.drawImage(art, 0, 0);
}

/** Paint a portrait bust (head and shoulders) for cards, into a `w`×`h` context. */
export function paintHDPortrait(ctx: CanvasRenderingContext2D, recipe: AvatarRecipe, w: number, h: number): void {
  const frame = document.createElement('canvas');
  frame.width = HD_W; frame.height = HD_H;
  paintHDFrame(frame, recipe, 0, false);
  // the bust: from above the hair to the chest
  const sy = 2, sh = 74, sw = HD_W;
  const k = Math.min(w / sw, h / sh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(frame, 0, sy, sw, sh, (w - sw * k) / 2, h - sh * k, sw * k, sh * k);
}
