/**
 * PRAYER POSES (spec 2026-12-10-office-prayer-design.md, "Poses").
 *
 * The walking frames show a character from the front and the back only. The prayer needs the side: the rows
 * face the qibla (right on the floor), so every pose is painted in profile facing right, from the same recipe
 * as the walk frames (skin, hair, clothes) and with the same soft shading and outline (sceneArtHD.ts).
 *
 * A pose frame is twice as wide as a walk frame (ruku and sujud reach forward), the same height, with the feet
 * at the centre: CharacterSprite keeps the walk frames' scale, so a praying figure is the same size as a
 * walking one. Two rows per character (cast.ts): plain, and with a simple prayer scarf (the women's rows).
 */
import type { AvatarRecipe, RGB } from '@shared/avatars';
import { migrateRecipe } from '@shared/avatars';
import { HD_H, HD_W, OUTLINE, SKIN, css, pantsOf, rr, tone } from './sceneArtHD';
import type { Pose } from './prayerPlan';

export const POSE_ORDER: readonly Pose[] = ['qiyam', 'ruku', 'sujud', 'jalsa', 'salamR', 'salamL'];
export const PRAYER_W = HD_W * 2;
export const PRAYER_H = HD_H;
export const PRAYER_FEET_X = PRAYER_W / 2;
/** The pose rows sit after the walk rows (down, up, right) in a character's frame grid. */
export const PRAYER_ROW = 3;

/** Two rows of frames, plain then with the scarf, in POSE_ORDER. */
export function prayerRows<T>(paint: (pose: Pose, scarf: boolean) => T): T[][] {
  return [POSE_ORDER.map((p) => paint(p, false)), POSE_ORDER.map((p) => paint(p, true))];
}

export function poseFrame(pose: Pose, scarf: boolean): { row: number; col: number } {
  return { row: PRAYER_ROW + (scarf ? 1 : 0), col: POSE_ORDER.indexOf(pose) };
}

type Ctx = CanvasRenderingContext2D;
const SCARF: RGB = [238, 234, 228];
const SHOE: RGB = [44, 40, 46];

/** A rounded limb from (x1, y1) to (x2, y2), `w` thick, shaded across its width. */
function limb(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, w: number, c: RGB): void {
  const len = Math.hypot(x2 - x1, y2 - y1);
  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
  rr(ctx, -w / 2, -w / 2, len + w, w, w / 2);
  const g = ctx.createLinearGradient(0, -w / 2, 0, w / 2);
  g.addColorStop(0, css(tone(c, 1.1)));
  g.addColorStop(1, css(tone(c, 0.82)));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
}

function dot(ctx: Ctx, x: number, y: number, rx: number, ry: number, c: RGB): void {
  ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = css(c); ctx.fill();
}

type Look = 'side' | 'front' | 'back';

/** The head at (hx, hy), facing right in profile, toward the viewer, or away from him. */
function head(ctx: Ctx, r: AvatarRecipe, hx: number, hy: number, look: Look, scarf: boolean): void {
  const skin = SKIN[r.skin];
  const eye: RGB = r.eyec ?? [46, 38, 42];
  if (scarf) dot(ctx, hx - 1, hy - 1, 16, 18, tone(SCARF, 0.92));
  ctx.beginPath(); ctx.ellipse(hx, hy, 13, 15, 0, 0, Math.PI * 2);
  const g = ctx.createRadialGradient(hx + 2, hy - 5, 2, hx, hy, 18);
  g.addColorStop(0, css(tone(skin.base, 1.05))); g.addColorStop(1, css(skin.shade));
  ctx.fillStyle = g; ctx.fill();
  if (look === 'side') dot(ctx, hx + 12.5, hy + 3, 3, 3.6, skin.base);          // the nose
  if (scarf) {
    // the scarf frames the face: everything but an oval at the front (or the whole head from behind)
    ctx.save();
    ctx.beginPath(); ctx.ellipse(hx - 1, hy - 1, 16, 18, 0, 0, Math.PI * 2);
    if (look !== 'back') {
      const fx = look === 'side' ? hx + 6 : hx;
      ctx.ellipse(fx, hy + 2, look === 'side' ? 8 : 10, 11, 0, 0, Math.PI * 2, true);
    }
    ctx.fillStyle = css(SCARF); ctx.fill('evenodd');
    ctx.restore();
  } else if (r.hair === 'styleBald' || r.hair === 'styleRecede') {
    // a fringe of hair round the back of the head only
    ctx.beginPath();
    if (look === 'back') ctx.ellipse(hx, hy + 5, 12, 7, 0, 0, Math.PI * 2);
    else if (look === 'side') ctx.ellipse(hx - 9, hy + 2, 5, 8, 0, 0, Math.PI * 2);
    else { ctx.ellipse(hx - 12, hy + 1, 3, 6, 0, 0, Math.PI * 2); ctx.ellipse(hx + 12, hy + 1, 3, 6, 0, 0, Math.PI * 2); }
    ctx.fillStyle = css(tone(r.hairc, 0.95)); ctx.fill();
  } else {
    ctx.beginPath();
    if (look === 'back') {
      ctx.ellipse(hx, hy - 1, 13.5, 15, 0, 0, Math.PI * 2);
    } else if (look === 'side') {
      ctx.moveTo(hx + 11, hy - 8);
      ctx.bezierCurveTo(hx + 6, hy - 20, hx - 16, hy - 18, hx - 14, hy + 2);
      ctx.bezierCurveTo(hx - 13, hy + 9, hx - 8, hy + 10, hx - 6, hy + 6);
      ctx.quadraticCurveTo(hx - 2, hy - 6, hx + 11, hy - 8);
    } else {
      ctx.moveTo(hx - 13.5, hy);
      ctx.bezierCurveTo(hx - 14, hy - 21, hx + 14, hy - 21, hx + 13.5, hy);
      ctx.quadraticCurveTo(hx, hy - 12, hx - 13.5, hy);
    }
    const hg = ctx.createLinearGradient(0, hy - 18, 0, hy + 10);
    hg.addColorStop(0, css(tone(r.hairc, 1.18))); hg.addColorStop(1, css(tone(r.hairc, 0.82)));
    ctx.fillStyle = hg; ctx.fill();
  }
  if (look === 'side') {
    dot(ctx, hx + 7, hy - 1, 1.8, 2, eye);
    ctx.strokeStyle = css(skin.line, 0.8); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(hx + 8, hy + 8); ctx.lineTo(hx + 11, hy + 8); ctx.stroke();
  } else if (look === 'front') {
    dot(ctx, hx - 4.5, hy + 1, 1.8, 2, eye);
    dot(ctx, hx + 4.5, hy + 1, 1.8, 2, eye);
    ctx.strokeStyle = css(skin.line, 0.8); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(hx - 3, hy + 8); ctx.quadraticCurveTo(hx, hy + 10, hx + 3, hy + 8); ctx.stroke();
  }
}

/** The scarf's drape over the shoulders, from the head down the back. */
function drape(ctx: Ctx, hx: number, hy: number, angle: number): void {
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(-15, 4); ctx.lineTo(10, 10); ctx.lineTo(14, 30); ctx.lineTo(-18, 30); ctx.closePath();
  ctx.fillStyle = css(tone(SCARF, 0.96)); ctx.fill();
  ctx.restore();
}

interface Colours { skin: RGB; shirt: RGB; sleeve: RGB; legs: RGB; legW: number }

function colours(r: AvatarRecipe, scarf: boolean): Colours {
  const skirt = scarf || r.cloth === 'dress';
  const long = !['tee', 'polo', 'cami', 'stripe_tee', 'boatneck', 'blouse', 'vest'].includes(r.cloth) || scarf;
  return {
    skin: SKIN[r.skin].base,
    shirt: r.c1,
    sleeve: long ? r.c1 : SKIN[r.skin].base,
    legs: skirt ? tone(r.c1, 0.78) : pantsOf(r),
    legW: skirt ? 17 : 13
  };
}

function paintPose(ctx: Ctx, r: AvatarRecipe, pose: Pose, scarf: boolean): void {
  const c = colours(r, scarf);
  const X = PRAYER_FEET_X;
  switch (pose) {
    case 'qiyam': {
      limb(ctx, X - 2, 90, X - 2, 118, c.legW, tone(c.legs, 0.85));
      limb(ctx, X + 2, 90, X + 2, 118, c.legW, c.legs);
      rr(ctx, X - 8, 117, 24, 9, 4); ctx.fillStyle = css(SHOE); ctx.fill();
      limb(ctx, X, 88, X, 56, 26, c.shirt);
      limb(ctx, X + 1, 52, X + 2, 44, 9, SKIN[r.skin].shade);
      limb(ctx, X + 1, 58, X + 3, 74, 9, c.sleeve);
      limb(ctx, X + 3, 74, X + 14, 64, 8, c.sleeve);
      dot(ctx, X + 15, 63, 4.5, 4.5, c.skin);
      head(ctx, r, X + 2, 31, 'side', scarf);
      if (scarf) drape(ctx, X + 1, 31, 0);
      break;
    }
    case 'ruku': {
      limb(ctx, X - 2, 90, X - 2, 118, c.legW, tone(c.legs, 0.85));
      limb(ctx, X + 2, 90, X + 2, 118, c.legW, c.legs);
      rr(ctx, X - 8, 117, 24, 9, 4); ctx.fillStyle = css(SHOE); ctx.fill();
      limb(ctx, X, 88, X + 32, 84, 24, c.shirt);
      limb(ctx, X + 28, 88, X + 9, 104, 9, c.sleeve);
      dot(ctx, X + 8, 105, 4.5, 4.5, c.skin);
      limb(ctx, X + 34, 84, X + 40, 85, 9, SKIN[r.skin].shade);
      head(ctx, r, X + 48, 87, 'side', scarf);
      if (scarf) drape(ctx, X + 46, 87, Math.PI / 2.2);
      break;
    }
    case 'sujud': {
      limb(ctx, X - 20, 121, X + 8, 121, 11, c.legs);
      dot(ctx, X - 24, 122, 4, 3.5, SHOE);
      limb(ctx, X - 6, 98, X + 8, 118, c.legW + 1, c.legs);
      limb(ctx, X + 26, 120, X + 48, 121, 8, c.sleeve);
      dot(ctx, X + 51, 121, 4.5, 3.8, c.skin);
      limb(ctx, X - 6, 98, X + 28, 112, 22, c.shirt);
      head(ctx, r, X + 38, 113, 'side', scarf);
      if (scarf) drape(ctx, X + 36, 113, Math.PI / 1.6);
      break;
    }
    default: {
      // jalsa, and the taslim turning the head toward the viewer (right) and away (left)
      limb(ctx, X - 18, 121, X + 12, 121, 11, tone(c.legs, 0.9));
      dot(ctx, X - 22, 122, 4, 3.5, SHOE);
      limb(ctx, X - 14, 113, X + 16, 113, c.legW + 2, c.legs);
      limb(ctx, X - 8, 110, X - 6, 76, 26, c.shirt);
      limb(ctx, X - 5, 72, X - 4, 64, 9, SKIN[r.skin].shade);
      limb(ctx, X - 4, 80, X, 96, 9, c.sleeve);
      limb(ctx, X, 96, X + 16, 108, 8, c.sleeve);
      dot(ctx, X + 18, 109, 4.5, 4, c.skin);
      const look: Look = pose === 'salamR' ? 'front' : pose === 'salamL' ? 'back' : 'side';
      head(ctx, r, X - 4, 51, look, scarf);
      if (scarf) drape(ctx, X - 5, 51, 0);
    }
  }
}

/** Paint one pose into `target` (PRAYER_W × PRAYER_H), outlined like the walk frames. */
export function paintPrayerFrame(target: HTMLCanvasElement, recipe: AvatarRecipe, pose: Pose, scarf: boolean): void {
  const r = migrateRecipe(recipe);
  const art = document.createElement('canvas');
  art.width = PRAYER_W; art.height = PRAYER_H;
  paintPose(art.getContext('2d')!, r, pose, scarf);
  const out = target.getContext('2d')!;
  out.clearRect(0, 0, PRAYER_W, PRAYER_H);
  const sil = document.createElement('canvas');
  sil.width = PRAYER_W; sil.height = PRAYER_H;
  const sctx = sil.getContext('2d')!;
  sctx.drawImage(art, 0, 0);
  sctx.globalCompositeOperation = 'source-in';
  sctx.fillStyle = OUTLINE; sctx.fillRect(0, 0, PRAYER_W, PRAYER_H);
  for (const [dx, dy] of [[-1.5, 0], [1.5, 0], [0, -1.5], [0, 1.5], [-1, -1], [1, 1], [-1, 1], [1, -1]]) out.drawImage(sil, dx, dy);
  out.drawImage(art, 0, 0);
}
