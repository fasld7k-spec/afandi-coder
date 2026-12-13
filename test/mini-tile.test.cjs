'use strict';

// The live floor tile's rules (src/renderer/src/shell/miniTile.ts, office
// cleanup, audit F6): on the Terminal tab only, foldable to a chip, the box
// sized as a tile anywhere in the workspace, the bottom corner at the inline end
// by default (right in English, left in Arabic: the visual check superseded
// ruling 9), and placed in the terminal area itself so it never covers the chat
// pane beside the terminal, in either direction.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const mt = loadTs('src/renderer/src/shell/miniTile.ts');

const tile = (o) => mt.miniTile({ view: 'workspace', tab: 'terminal', folded: false, corner: null, rtl: false, ...o });

test('shown on the Terminal tab only; folded it is a chip', () => {
  assert.deepEqual(tile({}), { sized: true, onTerminal: true, show: true, chip: false, cramped: false, corner: 'bottom-end' });
  assert.deepEqual(tile({ folded: true }), { sized: true, onTerminal: true, show: false, chip: true, cramped: false, corner: 'bottom-end' });
  for (const tab of ['history', 'tools', 'git', 'plan']) {
    const x = tile({ tab });
    assert.equal(x.show, false, tab);
    assert.equal(x.chip, false, tab);
    assert.equal(x.sized, true, `${tab}: the box keeps the tile size, so a tab switch never resizes the canvas`);
  }
  for (const view of ['floor', 'board', 'chat', 'fleet']) {
    assert.deepEqual(tile({ view, tab: null }), { sized: false, onTerminal: false, show: false, chip: false, cramped: false, corner: 'bottom-end' }, view);
  }
});

test('the default corner is the bottom of the inline end, mirrored in Arabic; a dragged corner is kept', () => {
  assert.equal(tile({ rtl: false }).corner, 'bottom-end');
  assert.equal(tile({ rtl: true }).corner, 'bottom-end', 'Arabic: the end is the left');
  assert.equal(tile({ corner: 'top-start', rtl: true }).corner, 'top-start');
  assert.equal(mt.isMiniCorner('bottom-end'), true);
  assert.equal(mt.isMiniCorner('middle'), false);
  assert.equal(mt.isMiniCorner(null), false);
});

// A 1000x600 stage body at (100, 50). The workspace's terminal starts 120px
// down (header, now line, tabs) and ends 56px above the body's foot (the
// message box). With the chat pane open it takes 40% of the width beside it.
const body = { left: 100, top: 50, right: 1100, bottom: 650 };

test('English, chat pane open on the right: the tile sits beside the pane, not on it', () => {
  const term = { left: 100, top: 170, right: 700, bottom: 594 };
  const ins = mt.areaInsets(term, body, false);
  assert.deepEqual(ins, { blockStart: 120, blockEnd: 56, inlineStart: 0, inlineEnd: 400 });
  // bottom-end = physical right: its right edge sits 400px + the gap from the body's right, past the pane.
  assert.equal(tile({ rtl: false }).corner, 'bottom-end');
});

test('Arabic, chat pane open on the left: the tile sits at the terminal’s left, beside the pane, not on it', () => {
  const term = { left: 500, top: 170, right: 1100, bottom: 594 };
  const ins = mt.areaInsets(term, body, true);
  // In RTL inline-start is the right: the terminal touches it; the pane is on the inline end.
  assert.deepEqual(ins, { blockStart: 120, blockEnd: 56, inlineStart: 0, inlineEnd: 400 });
  // bottom-end = physical left: its left edge sits 400px + the gap from the body's left, past the pane.
  assert.equal(tile({ rtl: true }).corner, 'bottom-end');
});

test('no chat pane: the terminal spans the width; a stacked pane moves the bottom up', () => {
  assert.deepEqual(mt.areaInsets({ left: 100, top: 170, right: 1100, bottom: 594 }, body, false),
    { blockStart: 120, blockEnd: 56, inlineStart: 0, inlineEnd: 0 });
  // Narrow workspace: the pane stacks under the terminal (45% of the split).
  assert.equal(mt.areaInsets({ left: 100, top: 170, right: 1100, bottom: 403 }, body, true).blockEnd, 247);
  // Never negative, always whole pixels.
  assert.deepEqual(mt.areaInsets({ left: 90.4, top: 40, right: 1110, bottom: 660 }, body, false),
    { blockStart: 0, blockEnd: 0, inlineStart: 0, inlineEnd: 0 });
});

test('a short or narrow terminal area: the chip stands in, and the tile never leaves the area', () => {
  // Stacked split at 1366x768: the terminal gets about 55% of the split, well under the 356px the tile needs.
  const short = { width: 900, height: 300 };
  assert.equal(mt.tileFits(short), false);
  assert.deepEqual(tile({ area: short }), {
    sized: true, onTerminal: true, show: false, chip: true, cramped: true, corner: 'bottom-end'
  });
  // Exactly enough room: the tile (240) + the clear band at the foot (104) + the gap (12).
  assert.equal(tile({ area: { width: 344, height: 356 } }).show, true);
  assert.equal(tile({ area: { width: 344, height: 355 } }).show, false);
  assert.equal(tile({ area: { width: 343, height: 600 } }).cramped, true, 'too narrow for 320 + two gaps');
  // Folded by the person in a short area: the plain chip, not a stand-in.
  assert.deepEqual(tile({ area: short, folded: true }), {
    sized: true, onTerminal: true, show: false, chip: true, cramped: false, corner: 'bottom-end'
  });
  // Not even room for the chip: nothing shows, but the box keeps its size and the area is still measured.
  const tiny = { width: 900, height: 120 };
  assert.deepEqual(tile({ area: tiny }), {
    sized: true, onTerminal: true, show: false, chip: false, cramped: false, corner: 'bottom-end'
  });
  // Not measured yet: the tile shows (the first measure follows before paint).
  assert.equal(tile({ area: null }).show, true);
  // Off the Terminal tab the area changes nothing.
  assert.equal(tile({ tab: 'git', area: short }).chip, false);
});

test('the CSS uses the same measures as the fit rule', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/shell/workspace.css'), 'utf8');
  const block = (sel) => css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)));
  assert.match(block('.mc-stage-floor[data-mini]'), new RegExp(`width: ${mt.MINI_W}px;`));
  assert.match(block('.mc-stage-floor[data-mini]'), new RegExp(`height: ${mt.MINI_H}px;`));
  assert.match(block('.mc-mini-chip'), new RegExp(`height: ${mt.CHIP_H}px;`));
  assert.match(css, new RegExp(`--mc-mini-gap: ${mt.MINI_GAP}px;`));
  assert.match(css, new RegExp(`--mc-mini-bottom: ${mt.MINI_BOTTOM}px;`));
});

test('the tile keeps clear of the empty terminal message and its fold button sits inside it (visual check 2)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/shell/workspace.css'), 'utf8');
  // No live terminal: no engine input box, so the tile goes to the very corner ...
  assert.match(css, /\.mc-stage-body:has\(\.mc-ws-panel-term:not\(\[hidden\]\) > \.mc-view-empty\) \{ --mc-mini-bottom: var\(--mc-mini-gap\); \}/);
  // ... and the message centres in the width the tile leaves, on whichever side the tile is.
  for (const [end, side] of [['-end', 'padding-inline-end'], ['-start', 'padding-inline-start']]) {
    const sel = `.mc-stage-body:has(> .mc-stage-floor[data-mini]:not([data-hidden])[data-corner$="${end}"]) .mc-ws-panel-term > .mc-view-empty {`;
    const i = css.indexOf(sel);
    assert.ok(i >= 0, sel);
    assert.match(css.slice(i, css.indexOf('}', i)), new RegExp(`${side}: calc\\(${mt.MINI_W}px \\+ 2 \\* var\\(--mc-mini-gap\\)\\);`));
  }
  // .cth-tip (global.css) sets position: relative on the fold button; the tile's rule must outrank it.
  assert.match(css, /\.mc-stage-floor \.mc-mini-fold \{\s*position: absolute;/);
  assert.doesNotMatch(css, /^\.mc-mini-fold \{/m);
});
