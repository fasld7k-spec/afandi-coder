import { CanvasTextMetrics, Container, Graphics, Rectangle, Text, type FederatedPointerEvent, type TextStyle } from 'pixi.js';
import { colors, mc, type McTheme } from '@/design/tokens';
import { toolIcon } from './ToolBubble';
import { headOf, type WorkCardView } from './workCardView';

// ── Work card mode (the floor work card, 2026-12-11) ─────────────────────────
// setWorkCard(view) turns the bubble into a small cream card for an agent with
// a card in work: the card's title (two lines at most, cut with "…"), then a
// row with the status word, a 60 px bar and the number (workCardView.ts says
// what goes in them). setWorkCard(null) gives the thought cloud back. Priority:
// a question card hides the work card while it shows (setQuestion(null) brings
// the work card back); the work card hides the thought cloud the same way the
// question card does (show() only records the activity, startLinger() does
// nothing). hide() drops the work card too. Clickable like the question card:
//   const off = bubble.onWorkCardClick((cardId) => …);
// with the pointerdown/pointertap stopped so the avatar under it is not selected.

// ── Question mode (Mission Control, blueprint 3.1 / phase 5) ────────────────
// setQuestion(text) turns the bubble into a lilac question card (the `waiting`
// status colour, a '?' badge, the question truncated to a couple of lines)
// for an agent that is waiting on the human. setQuestion(null) puts the
// thought cloud back. While a question shows it stays up: show() only records
// the live activity (it returns when the question is cleared) and
// startLinger() does nothing. hide() clears the question too.
//
// The card is clickable (pointer cursor, hit area over the card). Listen with
//   const off = bubble.onQuestionClick(({ globalX, globalY, event }) => …);
// globalX/globalY are the click in the Pixi canvas (CSS px from the canvas's
// top-left), so the floor can turn them into container coordinates and
// dispatch 'mc:bubble-question'. The click's pointerdown/pointertap are
// stopped so the avatar under the card is not selected too. `off()` removes
// the listener. Classic never calls setQuestion, so the bubble stays
// eventMode 'none' and looks and behaves as before.

/** What a question-card click hands its listeners. */
export interface QuestionClick {
  /** Click point in the canvas, CSS px. */
  globalX: number;
  globalY: number;
  event: FederatedPointerEvent;
}

// A comic "thought cloud" pinned above an avatar's head showing what it's doing
// RIGHT NOW (the agent's live `action`, e.g. "edit App.tsx" / "bash npm test").
// Distinct from the darker ToolBubble speech bubble: a light cream cloud with a
// trailing-puff tail — the visual shorthand for "thinking". Built to DESIGN.md:
// integer pixels, hard 1px ink outline, limited palette, no soft shadows.
//
// Shares ToolBubble's fade state machine and word-wrapping so behaviour reads
// consistently; the differences are the look (cloud + tail, light fill) and that
// it stays put until the action changes (no auto-linger while the agent works).

const PADDING_X = 6;
const PADDING_Y = 3;
const CORNER_RADIUS = 5;
const MAX_WIDTH = 150;
const FILL_COLOR = colors.cream[50];   // light cloud
const OUTLINE_COLOR = colors.ink[900];
const TEXT_COLOR = '#3d2e4a';           // ink-700
const FONT_SIZE = 12;
const RENDER_SCALE = 0.5;               // render at 2x, scale down for crispness
const OFFSET_Y = -38;                   // a touch higher than the tool bubble
const FADE_IN_DURATION = 0.15;
const FADE_OUT_DURATION = 0.3;
const LINGER_DURATION = 1.2;            // only used when hide() is requested
const DOTS_CYCLE_SPEED = 0.45;
// Word-wrap width in the inner (unscaled) space — the inner container renders at
// RENDER_SCALE, so the on-screen cap is MAX_WIDTH. breakWords splits unbroken
// tokens (long paths/hashes) that would otherwise still spill past the cloud.
const WRAP_WIDTH = MAX_WIDTH / RENDER_SCALE - PADDING_X * 2;
// Hard cap on raw characters so a pathological action string wraps to a few
// lines instead of a runaway-tall cloud (~4 lines at this width).
const MAX_CHARS = 160;
// Question card: lilac (the `waiting` status colour) on its light tint; in
// the dark theme the dark sheet surface with the dark `waiting` outline.
const Q_BADGE_TEXT = colors.cream[50];
interface QuestionPalette { fill: number; outline: number; badge: number; text: number }
function questionPalette(theme: McTheme): QuestionPalette {
  return theme === 'dark'
    ? { fill: mc.dark.bgSheet, outline: colors.statusDark.waiting, badge: colors.statusDark.waiting, text: mc.dark.text1 }
    : { fill: colors.accent.lilacLight, outline: colors.status.waiting, badge: colors.status.waiting, text: colors.ink[700] };
}
const Q_BADGE_R = 8;                    // inner (2x) px
const Q_GAP = 4;
const Q_MAX_CHARS = 80;                 // about two wrapped lines
const Q_WRAP_WIDTH = WRAP_WIDTH - Q_BADGE_R * 2 - Q_GAP;
// Work card (inner, 2x space): the cloud's cream and ink, the line and number
// one size down, a bar 60 screen px wide filled in the mint accent (the colour
// the floor uses for done, so the bar fills toward it), and a striped stub at
// the start when there is no number.
const W_FILL = FILL_COLOR;
const W_OUTLINE = OUTLINE_COLOR;
const W_TITLE = colors.ink[700];
const W_SUB = colors.ink[500];
const W_TRACK = colors.cream[200];
const W_BAR = colors.accent.mint;
const W_SMALL = 11;
const W_TITLE_LINES = 2;
const W_TITLE_MAX_CHARS = 200;          // measured, then cut to W_TITLE_LINES
const W_ROW_GAP = 2;                    // title → row
const W_GAP = 6;                        // between line, bar and number
const W_BAR_W = Math.round(60 / RENDER_SCALE);
const W_BAR_H = 8;
const W_STUB_W = 24;                    // the striped stub when there is no number
const W_POINTER = 6;                    // the little pointer toward the head
// Bidi isolates for an RTL title's lines (fitTitle): right-to-left, left-to-right, and their end.
const RLI = '\u2067';
const LRI = '\u2066';
const PDI = '\u2069';

type BubbleState = 'hidden' | 'fading-in' | 'visible' | 'lingering' | 'fading-out';

export class ThoughtBubble {
  readonly container: Container;
  private inner: Container;
  private bg: Graphics;
  private tail: Graphics;
  private label: Text;
  private state: BubbleState = 'hidden';
  private fadeElapsed = 0;
  private lingerElapsed = 0;
  private bgW = 0;
  private bgH = 0;
  private isThinking = false;
  private dotsElapsed = 0;
  private dotsPhase = 0;
  // Extra upward shift (px) applied on top of OFFSET_Y so two nearby bubbles can
  // stack instead of overlapping. Set each frame by the scene's overlap pass.
  private extraLift = 0;
  // Current camera zoom. The bubble lives inside the zoomed world container, so
  // when the window shrinks (fit-to-screen zoom < 1) the text used to scale
  // down with the map and turn into ragged mush. Counter-scale so the bubble
  // never renders below its designed 1:1 screen size; at zoom ≥ 1 it keeps
  // scaling with the world as before.
  private zoom = 1;
  // World bounds (map size in px). An avatar near the map edge — Michael's CEO
  // room sits in the top-left corner — would otherwise push its cloud out of
  // the visible world. setPosition clamps the rect back inside, tooltip-style.
  private boundsW = 0;
  private boundsH = 0;
  private boundsX = 0;
  private boundsY = 0;
  // Question mode (see the header): the card's layer and its parts.
  private question: string | null = null;
  private qLayer: Container;
  private qBg: Graphics;
  private qBadge: Graphics;
  private qMark: Text;
  private qLabel: Text;
  // The agent has a live activity (show() since the last startLinger/hide),
  // so clearing a question brings the thought cloud back instead of hiding.
  private activityLive = false;
  private questionListeners = new Set<(click: QuestionClick) => void>();
  // The question card's look: theme, reading direction and the '?' glyph (set by the floor).
  private qTheme: McTheme = 'light';
  private qRtl = false;
  // Work card mode (see the header above the constants): the card shown, its
  // change key, its layer and parts.
  private work: WorkCardView | null = null;
  private workKey = '';
  private wLayer: Container;
  private wBg: Graphics;
  private wTitle: Text;
  private wLine: Text;
  private wBar: Graphics;
  private wPct: Text;
  private workListeners = new Set<(cardId: string) => void>();

  constructor() {
    this.container = new Container();
    this.container.zIndex = 100000;
    this.container.eventMode = 'none';
    this.container.alpha = 0;
    this.container.visible = false;

    this.inner = new Container();
    this.inner.scale.set(RENDER_SCALE);
    this.container.addChild(this.inner);

    this.tail = new Graphics();
    this.bg = new Graphics();
    this.label = new Text({
      text: '',
      style: {
        fontSize: FONT_SIZE,
        fontWeight: 'bold',
        fill: TEXT_COLOR,
        fontFamily: 'monospace',
        align: 'left',
        wordWrap: true,
        wordWrapWidth: WRAP_WIDTH,
        breakWords: true
      }
    });
    this.label.x = PADDING_X;
    this.label.y = PADDING_Y;

    // tail first so it sits behind the body
    this.inner.addChild(this.tail, this.bg, this.label);

    // Question card, hidden until setQuestion(text).
    this.qLayer = new Container();
    this.qLayer.visible = false;
    this.qBg = new Graphics();
    this.qBadge = new Graphics();
    this.qMark = new Text({
      text: '?',
      style: { fontSize: FONT_SIZE, fontWeight: 'bold', fill: Q_BADGE_TEXT, fontFamily: 'monospace' }
    });
    this.qMark.anchor.set(0.5);
    this.qLabel = new Text({
      text: '',
      style: {
        fontSize: FONT_SIZE,
        fontWeight: 'bold',
        fill: TEXT_COLOR,
        fontFamily: 'monospace',
        align: 'left',
        wordWrap: true,
        wordWrapWidth: Q_WRAP_WIDTH,
        breakWords: true
      }
    });
    this.qLayer.addChild(this.qBg, this.qBadge, this.qMark, this.qLabel);
    this.inner.addChild(this.qLayer);

    // Work card, hidden until setWorkCard(view).
    this.wLayer = new Container();
    this.wLayer.visible = false;
    this.wBg = new Graphics();
    this.wBar = new Graphics();
    this.wTitle = new Text({
      text: '',
      style: {
        fontSize: FONT_SIZE,
        fontWeight: 'bold',
        fill: W_TITLE,
        fontFamily: 'monospace',
        align: 'left',
        // fitTitle wraps (measuring with wordWrap on) and sets the lines; drawing them must not re-wrap.
        wordWrap: false,
        wordWrapWidth: WRAP_WIDTH,
        breakWords: true
      }
    });
    const small = { fontSize: W_SMALL, fontWeight: 'bold' as const, fill: W_SUB, fontFamily: 'monospace' };
    this.wLine = new Text({ text: '', style: small });
    this.wPct = new Text({ text: '', style: small });
    this.wLayer.addChild(this.wBg, this.wTitle, this.wLine, this.wBar, this.wPct);
    this.inner.addChild(this.wLayer);

    const stop = (e: FederatedPointerEvent) => { if (this.question || this.work) e.stopPropagation(); };
    this.container.on('pointerdown', stop);
    this.container.on('pointertap', (e: FederatedPointerEvent) => {
      if (this.question) {
        e.stopPropagation();
        const click: QuestionClick = { globalX: e.global.x, globalY: e.global.y, event: e };
        for (const cb of [...this.questionListeners]) cb(click);
        return;
      }
      if (!this.work) return;
      e.stopPropagation();
      const id = this.work.cardId;
      for (const cb of [...this.workListeners]) cb(id);
    });
  }

  /** Listen for clicks on the work card (the card's id); returns the unsubscribe. */
  onWorkCardClick(cb: (cardId: string) => void): () => void {
    this.workListeners.add(cb);
    return () => { this.workListeners.delete(cb); };
  }

  /** Show the work card of the agent's card in work, or null for the thought
   *  cloud. A question card wins while it shows. Calling it every refresh with
   *  the same view is cheap. */
  setWorkCard(v: WorkCardView | null): void {
    const key = v ? [v.cardId, v.key, v.title, v.moreText, v.titleRtl, v.line, v.pct, v.pctText, v.rtl].join('\u0000') : '';
    if (key === this.workKey && (v === null || this.state !== 'hidden' || this.question)) return;
    this.workKey = key;
    this.work = v;
    if (v) {
      this.wTitle.text = this.fitTitle(v);
      this.wTitle.style.align = v.titleRtl ? 'right' : 'left';
      this.wLine.text = v.line;
      this.wPct.text = v.pctText;
      // The question card stays up; the work card waits behind it.
      if (this.question) return;
      this.showWorkCard();
      return;
    }
    if (this.question) return;
    this.wLayer.visible = false;
    this.container.eventMode = 'none';
    this.container.cursor = 'auto';
    this.container.hitArea = null;
    this.setCloudVisible(true);
    if (this.activityLive && this.state !== 'hidden') this.redraw();
    else this.hide();
  }

  /** Whether a work card is up (not counting one waiting behind a question). */
  hasWorkCard(): boolean {
    return this.work !== null && this.question === null;
  }

  private setCloudVisible(on: boolean): void {
    this.tail.visible = on;
    this.bg.visible = on;
    this.label.visible = on;
  }

  private showWorkCard(): void {
    this.setCloudVisible(false);
    this.qLayer.visible = false;
    this.wLayer.visible = true;
    this.redrawWorkCard();
    this.container.eventMode = 'static';
    this.container.cursor = 'pointer';
    this.reveal();
  }

  /** The title (the key in front for the selected agent) wrapped to at most W_TITLE_LINES lines, the last
   *  one cut with "…" before the " +N", which is always kept. The canvas lays text out left to right, so each
   *  line of a right-to-left title is isolated right to left (RLI…PDI): a mixed line ("إصلاح API الدخول")
   *  would otherwise read out of order and the "…" would land on the right; the "+N" is isolated left to right
   *  inside it, so it reads "+2" at the line's end (its left). */
  private fitTitle(v: WorkCardView): string {
    const raw = v.key ? `${v.key} ${v.title}` : v.title;
    // Cut by code point (headOf), so an emoji is never split into "\uFFFD".
    const text = headOf(raw, W_TITLE_MAX_CHARS);
    const more = v.moreText.trim();
    const style = this.wTitle.style as TextStyle;
    const wrap = (s: string): string[] => CanvasTextMetrics.measureText(s, style, undefined, true).lines.map((l) => l.trimEnd());
    const fits = (s: string): boolean => CanvasTextMetrics.measureText(s, style, undefined, false).width <= WRAP_WIDTH;
    let lines = wrap(`${text}${v.moreText}`);
    if (lines.length > W_TITLE_LINES || text !== raw) {
      const kept = wrap(text).slice(0, W_TITLE_LINES);
      const tail = more ? ` ${more}` : '';
      let last = kept[kept.length - 1];
      while (last.length > 0 && !fits(`${last}…${tail}`)) last = headOf(last, Array.from(last).length - 1).trimEnd();
      kept[kept.length - 1] = `${last}…${tail}`;
      lines = kept;
    }
    if (!v.titleRtl) return lines.join('\n');
    return lines.map((line, i) => {
      const l = i === lines.length - 1 && more && line.endsWith(more) ? `${line.slice(0, -more.length)}${LRI}${more}${PDI}` : line;
      return `${RLI}${l}${PDI}`;
    }).join('\n');
  }

  /** The question card's theme, direction (RTL: badge at the start on the
   *  right, text right-aligned) and mark glyph ('?' or the locale's, e.g. '؟'). */
  setQuestionStyle(theme: McTheme, rtl: boolean, mark: string): void {
    const m = mark.trim() || '?';
    if (theme === this.qTheme && rtl === this.qRtl && m === this.qMark.text) return;
    this.qTheme = theme;
    this.qRtl = rtl;
    this.qMark.text = m;
    this.qLabel.style.align = rtl ? 'right' : 'left';
    if (this.question) this.redrawQuestion();
  }

  /** Listen for clicks on the question card; returns the unsubscribe. */
  onQuestionClick(cb: (click: QuestionClick) => void): () => void {
    this.questionListeners.add(cb);
    return () => { this.questionListeners.delete(cb); };
  }

  /** Show a question card (agent waiting on the human), or null to go back to
   *  the thought cloud. Calling it every frame with the same text is cheap. */
  setQuestion(text: string | null): void {
    const q = text?.trim() ? text.trim() : null;
    if (q === this.question && (q === null || this.state !== 'hidden')) return;
    this.question = q;
    if (q) {
      this.qLabel.text = q.length > Q_MAX_CHARS ? q.slice(0, Q_MAX_CHARS - 1).trimEnd() + '…' : q;
      this.setCloudVisible(false);
      this.wLayer.visible = false;
      this.qLayer.visible = true;
      this.redrawQuestion();
      this.container.eventMode = 'static';
      this.container.cursor = 'pointer';
      this.reveal();
      return;
    }
    this.qLayer.visible = false;
    // A work card waiting behind the question comes back.
    if (this.work) { this.showWorkCard(); return; }
    this.container.eventMode = 'none';
    this.container.cursor = 'auto';
    this.container.hitArea = null;
    this.setCloudVisible(true);
    if (this.activityLive && this.state !== 'hidden') this.redraw();
    else this.hide();
  }

  /** Whether a question card is up. */
  hasQuestion(): boolean {
    return this.question !== null;
  }

  /** Show the current activity. Empty text → an animated "…" (model thinking).
   *  `tool` (an agent's `carrying`) prefixes a small glyph when present. */
  show(text: string, tool?: string): void {
    this.activityLive = true;
    this.isThinking = !text.trim();
    if (this.isThinking) {
      this.dotsElapsed = 0;
      this.dotsPhase = 0;
      this.label.text = '.';
    } else {
      const display = tool ? `${toolIcon(tool)} ${text}` : text;
      // Word-wrap (style.wordWrap) handles the horizontal fit, so the card can no
      // longer overflow; we only cap the raw length so a very long action wraps to
      // a few lines rather than a wall of text.
      this.label.text = display.length > MAX_CHARS
        ? display.slice(0, MAX_CHARS - 1).trimEnd() + '…'
        : display;
    }
    // A question or work card stays up; the activity waits behind it (setQuestion(null) /
    // setWorkCard(null) bring it back).
    if (this.question || this.work) return;
    this.redraw();
    this.reveal();
  }

  private reveal(): void {
    if (this.state === 'hidden' || this.state === 'fading-out') {
      this.state = 'fading-in';
      this.fadeElapsed = 0;
      this.container.visible = true;
    } else {
      // already up — swap text in place without re-fading
      this.state = 'visible';
      this.container.alpha = 1;
    }
    this.lingerElapsed = 0;
  }

  /** Show the container again after the owner hid it by hand (Character, while praying), when the bubble is
   *  still up: a question or work card, or a cloud not yet faded out. */
  unhide(): void {
    if (this.state !== 'hidden') this.container.visible = true;
  }

  /** Begin fading out (after a short linger) — call when the agent goes quiet. */
  startLinger(): void {
    this.activityLive = false;
    if (this.question || this.work) return; // the question stays until it is answered, the work card while the card is in work
    if (this.state === 'hidden') return;
    this.state = 'lingering';
    this.lingerElapsed = 0;
  }

  /** Update for the camera zoom: keep the bubble's SCREEN size from dropping
   *  below 1:1 by counter-scaling while the world is zoomed out. */
  setZoom(z: number): void {
    if (!(z > 0) || z === this.zoom) return;
    this.zoom = z;
    this.container.scale.set(this.compensation());
  }

  /** World-units multiplier that cancels a < 1 camera zoom (1 at zoom ≥ 1). */
  private compensation(): number {
    return 1 / Math.min(this.zoom, 1);
  }

  /** The world rect the bubble must stay inside, in map px: the map, or the part shown inside the edge. */
  setBounds(w: number, h: number, x = 0, y = 0): void {
    this.boundsW = w;
    this.boundsH = h;
    this.boundsX = x;
    this.boundsY = y;
  }

  setPosition(px: number, py: number): void {
    const comp = this.compensation();
    const w = this.bgW * RENDER_SCALE * comp;
    const h = this.bgH * RENDER_SCALE * comp;
    let x = px - w / 2;
    let y = py + OFFSET_Y - h;
    if (this.boundsW > 0) {
      // Clamp into the world, tooltip-style: slide horizontally, and a cloud
      // that would poke above the top edge slides down instead (it may then
      // cover the avatar's hat — better than being unreadable off-world).
      // The lift is measured from this clamped base (getLayout reports it to
      // the overlap pass), so it is added after the clamp, then clamped again:
      // a lift down from a clamped base must not vanish into the clamp.
      const x0 = this.boundsX + 1, y0 = this.boundsY + 1;
      const yMax = Math.max(y0, this.boundsY + this.boundsH - h - 1);
      x = Math.min(Math.max(x, x0), Math.max(x0, this.boundsX + this.boundsW - w - 1));
      y = Math.min(Math.max(y, y0), yMax) - this.extraLift;
      y = Math.min(Math.max(y, y0), yMax);
    } else {
      y -= this.extraLift;
    }
    this.container.x = Math.round(x);
    this.container.y = Math.round(y);
  }

  /** Extra upward shift (px), set by the scene's bubble-overlap pass. */
  setLift(px: number): void {
    this.extraLift = px;
  }

  /** The bubble's base screen rect (ignoring any lift) for a given anchor, or
   *  null when hidden. Used by the scene to detect and resolve overlaps. */
  getLayout(px: number, py: number): { x: number; y: number; w: number; h: number } | null {
    if (this.state === 'hidden') return null;
    const comp = this.compensation();
    const w = this.bgW * RENDER_SCALE * comp;
    const h = this.bgH * RENDER_SCALE * comp;
    let x = px - w / 2;
    let y = py + OFFSET_Y - h;
    if (this.boundsW > 0) {
      // Report the CLAMPED base rect so the overlap resolver stacks bubbles
      // where they actually render, not where they ideally would.
      const x0 = this.boundsX + 1, y0 = this.boundsY + 1;
      x = Math.min(Math.max(x, x0), Math.max(x0, this.boundsX + this.boundsW - w - 1));
      y = Math.min(Math.max(y, y0), Math.max(y0, this.boundsY + this.boundsH - h - 1));
    }
    return { x, y, w, h };
  }

  hide(): void {
    this.state = 'hidden';
    this.isThinking = false;
    this.activityLive = false;
    if (this.question || this.work) {
      // Drop the question and work cards too; a later setQuestion(text) /
      // setWorkCard(view) shows them again.
      this.question = null;
      this.work = null;
      this.workKey = '';
      this.container.eventMode = 'none';
      this.container.cursor = 'auto';
      this.container.hitArea = null;
      this.qLayer.visible = false;
      this.wLayer.visible = false;
      this.setCloudVisible(true);
    }
    this.container.alpha = 0;
    this.container.visible = false;
  }

  isHidden(): boolean {
    return this.state === 'hidden';
  }

  update(dt: number): void {
    if (this.isThinking && !this.question && !this.work && (this.state === 'visible' || this.state === 'fading-in')) {
      this.dotsElapsed += dt;
      const newPhase = Math.floor(this.dotsElapsed / DOTS_CYCLE_SPEED) % 3;
      if (newPhase !== this.dotsPhase) {
        this.dotsPhase = newPhase;
        this.label.text = ['.', '..', '...'][this.dotsPhase];
        this.redraw();
      }
    }

    switch (this.state) {
      case 'fading-in': {
        this.fadeElapsed += dt;
        const t = Math.min(this.fadeElapsed / FADE_IN_DURATION, 1);
        this.container.alpha = t;
        if (t >= 1) this.state = 'visible';
        break;
      }
      case 'lingering': {
        this.lingerElapsed += dt;
        if (this.lingerElapsed >= LINGER_DURATION) {
          this.state = 'fading-out';
          this.fadeElapsed = 0;
        }
        break;
      }
      case 'fading-out': {
        this.fadeElapsed += dt;
        const t = Math.min(this.fadeElapsed / FADE_OUT_DURATION, 1);
        this.container.alpha = 1 - t;
        if (t >= 1) this.hide();
        break;
      }
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }

  private redraw(): void {
    // The cloud always wraps the MEASURED text. Clamping the bg to MAX_WIDTH
    // while the label keeps its real width let text paint past the bubble edge
    // whenever the measurement overshot wordWrapWidth a touch (emoji glyphs,
    // fallback-font metrics) — on the dark map that read as "horizontally cut".
    // wordWrap already bounds the label, so the bg needs no clamp of its own.
    this.bgW = this.label.width + PADDING_X * 2;
    this.bgH = this.label.height + PADDING_Y * 2;

    this.bg.clear();
    this.bg.roundRect(0, 0, this.bgW, this.bgH, CORNER_RADIUS);
    this.bg.fill({ color: FILL_COLOR });
    this.bg.stroke({ color: OUTLINE_COLOR, width: 1 });

    // Thought-cloud tail: two shrinking puffs trailing down from the bubble's
    // lower-left toward the head below — the cue that says "thinking", not "speech".
    this.tail.clear();
    const baseX = this.bgW * 0.32;
    const puff = (cx: number, cy: number, r: number) => {
      this.tail.circle(cx, cy, r).fill({ color: FILL_COLOR }).stroke({ color: OUTLINE_COLOR, width: 1 });
    };
    puff(baseX, this.bgH + 4, 3);
    puff(baseX - 5, this.bgH + 9, 2);
  }

  /** Lay out the question card (inner, 2x space): '?' badge, wrapped text, a
   *  small pointer toward the head, and the hit area over all of it. */
  private redrawQuestion(): void {
    const pal = questionPalette(this.qTheme);
    this.qLabel.style.fill = pal.text;
    const textX = PADDING_X + Q_BADGE_R * 2 + Q_GAP;
    this.bgW = textX + this.qLabel.width + PADDING_X;
    this.bgH = Math.max(this.qLabel.height, Q_BADGE_R * 2) + PADDING_Y * 2;
    // RTL: the badge leads on the right and the text sits at the left padding.
    this.qLabel.x = this.qRtl ? PADDING_X : textX;
    this.qLabel.y = PADDING_Y;

    const g = this.qBg;
    g.clear();
    // Pointer first so the card's outline closes over its base.
    const px = Math.round(this.bgW * 0.32);
    g.poly([px - 4, this.bgH - 1, px + 4, this.bgH - 1, px, this.bgH + 6])
      .fill({ color: pal.fill })
      .stroke({ color: pal.outline, width: 1.5 });
    g.roundRect(0, 0, this.bgW, this.bgH, CORNER_RADIUS)
      .fill({ color: pal.fill })
      .stroke({ color: pal.outline, width: 1.5 });
    // Re-fill the seam so the pointer reads as part of the card.
    g.rect(px - 3, this.bgH - 2, 6, 2).fill({ color: pal.fill });

    const cx = this.qRtl ? this.bgW - PADDING_X - Q_BADGE_R : PADDING_X + Q_BADGE_R;
    const cy = PADDING_Y + Q_BADGE_R;
    this.qBadge.clear();
    this.qBadge.circle(cx, cy, Q_BADGE_R).fill({ color: pal.badge });
    this.qMark.x = cx;
    this.qMark.y = cy;

    this.container.hitArea = new Rectangle(0, 0, this.bgW * RENDER_SCALE, (this.bgH + 6) * RENDER_SCALE);
  }

  /** Lay out the work card (inner, 2x space): the title, then the row (line,
   *  bar, number; mirrored for RTL), a small pointer toward the head, and the
   *  hit area over all of it. Sets bgW/bgH, so getLayout (the overlap
   *  resolver's box) and setPosition measure the card. */
  private redrawWorkCard(): void {
    const v = this.work;
    if (!v) return;
    const rtl = v.rtl;
    const hasPct = v.pctText !== '';
    this.wPct.visible = hasPct;
    const titleW = Math.ceil(this.wTitle.width);
    const titleH = Math.ceil(this.wTitle.height);
    const lineW = Math.ceil(this.wLine.width);
    const pctW = hasPct ? Math.ceil(this.wPct.width) : 0;
    const rowH = Math.ceil(Math.max(this.wLine.height, W_BAR_H, hasPct ? this.wPct.height : 0));
    const rowW = lineW + W_GAP + W_BAR_W + (hasPct ? W_GAP + pctW : 0);
    this.bgW = Math.max(titleW, rowW) + PADDING_X * 2;
    const rowY = PADDING_Y + titleH + W_ROW_GAP;
    this.bgH = rowY + rowH + PADDING_Y;

    this.wTitle.x = rtl ? this.bgW - PADDING_X - titleW : PADDING_X;
    this.wTitle.y = PADDING_Y;

    // The row from its start edge: the left in LTR, the right in RTL.
    let cursor = rtl ? this.bgW - PADDING_X : PADDING_X;
    const place = (w: number): number => {
      const x = rtl ? cursor - w : cursor;
      cursor = rtl ? cursor - w - W_GAP : cursor + w + W_GAP;
      return x;
    };
    const mid = (h: number): number => Math.round(rowY + (rowH - h) / 2);
    this.wLine.x = place(lineW);
    this.wLine.y = mid(this.wLine.height);
    const barX = place(W_BAR_W);
    const barY = mid(W_BAR_H);
    if (hasPct) {
      this.wPct.x = place(pctW);
      this.wPct.y = mid(this.wPct.height);
    }

    const g = this.wBg;
    g.clear();
    // Pointer first so the card's outline closes over its base (as the question card).
    const px = Math.round(this.bgW * 0.32);
    g.poly([px - 4, this.bgH - 1, px + 4, this.bgH - 1, px, this.bgH + W_POINTER])
      .fill({ color: W_FILL })
      .stroke({ color: W_OUTLINE, width: 1.5 });
    g.roundRect(0, 0, this.bgW, this.bgH, CORNER_RADIUS)
      .fill({ color: W_FILL })
      .stroke({ color: W_OUTLINE, width: 1.5 });
    g.rect(px - 3, this.bgH - 2, 6, 2).fill({ color: W_FILL });

    // The bar: a track with a 1px ink outline, filled from the start edge.
    const b = this.wBar;
    b.clear();
    b.rect(barX, barY, W_BAR_W, W_BAR_H).fill({ color: W_TRACK }).stroke({ color: W_OUTLINE, width: 1 });
    const innerW = W_BAR_W - 2;
    if (v.pct !== null) {
      const fw = Math.round((innerW * Math.min(100, Math.max(0, v.pct))) / 100);
      if (fw > 0) b.rect(rtl ? barX + 1 + innerW - fw : barX + 1, barY + 1, fw, W_BAR_H - 2).fill({ color: W_BAR });
    } else {
      // No number: a short striped stub says "writing" without claiming a figure.
      for (let i = 0; i < Math.min(W_STUB_W, innerW); i += 4) {
        b.rect(rtl ? barX + 1 + innerW - i - 2 : barX + 1 + i, barY + 1, 2, W_BAR_H - 2).fill({ color: W_BAR });
      }
    }

    this.container.hitArea = new Rectangle(0, 0, this.bgW * RENDER_SCALE, (this.bgH + W_POINTER) * RENDER_SCALE);
  }
}
