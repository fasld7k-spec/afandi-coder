'use strict';

// Every design token the renderer READS must be DEFINED (redesign phase 0,
// design/redesign-2026-12/blueprint.md, section 7).
//
// A var(--cth-x) with no definition does not fail loudly: the browser takes the
// inline fallback if there is one, and otherwise drops the whole declaration, so
// a border or a colour silently disappears. Before this test, about twenty such
// names were in use (--cth-ink-200, --cth-radius-md, --cth-green, ...). This scan
// keeps the count at zero, for the old --cth-* palette and for the --mc-*
// semantic layer alike.
//
// A token counts as defined when design/*.css declares it. A component may also
// keep a private one (LimitsChip declares --cth-lim-blue in its own <style>);
// that counts only for reads in the same file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const SRC = path.join(root, 'src/renderer/src');
const DESIGN = path.join(SRC, 'design');

const READ_RE = /var\(\s*(--(?:cth|mc)-[A-Za-z0-9-]*)/g;
const DECL_RE = /(--(?:cth|mc)-[A-Za-z0-9-]+)['"]?\s*:/g;

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.(tsx?|css)$/.test(ent.name) && !ent.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const stripCssComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function declsIn(text) {
  const set = new Set();
  for (const m of text.matchAll(DECL_RE)) set.add(m[1]);
  return set;
}

function designDefs() {
  const set = new Set();
  for (const f of fs.readdirSync(DESIGN)) {
    if (!f.endsWith('.css')) continue;
    for (const n of declsIn(stripCssComments(fs.readFileSync(path.join(DESIGN, f), 'utf8')))) set.add(n);
  }
  return set;
}

/** Every read, with whether it is a whole name or a template prefix (`--cth-status-${s}`). */
function readsIn(text) {
  const out = [];
  for (const m of text.matchAll(READ_RE)) {
    const after = text[m.index + m[0].length];
    out.push({ name: m[1], prefix: after === '$' || m[1].endsWith('-') });
  }
  return out;
}

const rel = (p) => path.relative(root, p).split(path.sep).join('/');

test('every var(--cth-*) and var(--mc-*) the renderer reads is defined', () => {
  const defs = designDefs();
  const files = walk(SRC);
  assert.ok(files.length > 50, `scanned only ${files.length} files, is the path right?`);
  const missing = [];
  let reads = 0;
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const text = file.endsWith('.css') ? stripCssComments(raw) : raw;
    const local = declsIn(text);
    for (const r of readsIn(text)) {
      reads++;
      if (r.prefix) {
        // A template read: at least one defined token has to start with it.
        const ok = [...defs, ...local].some((d) => d.startsWith(r.name));
        if (!ok) missing.push(`${rel(file)}: ${r.name}\${...} (no token starts with it)`);
        continue;
      }
      if (!defs.has(r.name) && !local.has(r.name)) missing.push(`${rel(file)}: ${r.name}`);
    }
  }
  assert.ok(reads > 100, `found only ${reads} token reads, is the regex right?`);
  assert.deepEqual(missing, [], `undefined tokens:\n  ${missing.join('\n  ')}`);
});

test('the blueprint 4.1-4.5 semantic layer is all there', () => {
  const defs = designDefs();
  const required = [
    '--mc-bg-app', '--mc-bg-rail', '--mc-bg-stage', '--mc-bg-inbox', '--mc-bg-sheet', '--mc-sheet-ring',
    '--mc-text-1', '--mc-text-2', '--mc-text-3', '--mc-divider', '--mc-focus',
    '--mc-p0', '--mc-p0-soft', '--mc-p1', '--mc-p1-soft', '--mc-p2', '--mc-p2-soft',
    '--mc-status-working', '--mc-status-thinking', '--mc-status-waiting',
    '--mc-status-blocked', '--mc-status-done', '--mc-status-idle',
    '--mc-scrim', '--mc-danger-ink', '--mc-success-ink',
    '--mc-radius-0', '--mc-radius-1', '--mc-radius-pill',
    '--mc-elev-0', '--mc-elev-1', '--mc-elev-2',
    '--mc-z-floor', '--mc-z-floor-chrome', '--mc-z-inbox-float', '--mc-z-focus', '--mc-z-ide',
    '--mc-z-palette', '--mc-z-dialog', '--mc-z-toast', '--mc-z-boot',
    '--mc-ease', '--mc-dur-collapse', '--mc-dur-row-open', '--mc-dur-arrive', '--mc-dur-palette',
    '--mc-fs-meta', '--mc-fs-caption', '--mc-fs-small', '--mc-fs-body', '--mc-fs-section',
    '--mc-fs-view', '--mc-fs-empty', '--mc-ar-bump',
    '--cth-ink-200', '--cth-ink-400', '--cth-radius-sm', '--cth-radius-md', '--cth-radius-lg',
    '--cth-radius-pill', '--cth-green', '--cth-coral-dark'
  ];
  const absent = required.filter((n) => !defs.has(n));
  assert.deepEqual(absent, [], `missing from design/*.css: ${absent.join(', ')}`);
});

test('the colours that differ in the dark theme are restated there', () => {
  const css = stripCssComments(fs.readFileSync(path.join(DESIGN, 'tokens.css'), 'utf8'));
  const dark = new Set();
  for (const m of css.matchAll(/:root\[data-cth-theme='dark'\]\s*\{([^}]*)\}/g)) {
    for (const n of declsIn(m[1])) dark.add(n);
  }
  for (const n of ['--mc-bg-app', '--mc-bg-rail', '--mc-bg-inbox', '--mc-bg-sheet', '--mc-focus',
                   '--mc-p0', '--mc-p1', '--mc-p2', '--mc-scrim', '--mc-danger-ink', '--mc-success-ink',
                   '--cth-ink-200', '--cth-ink-400']) {
    assert.ok(dark.has(n), `${n} has no dark-theme value`);
  }
});

test('Arabic gets its +1px through :lang(ar)', () => {
  const css = stripCssComments(fs.readFileSync(path.join(DESIGN, 'tokens.css'), 'utf8'));
  assert.match(css, /:lang\(ar\)\s*\{[^}]*--mc-ar-bump:\s*1px/);
});

test('tokens.ts mirrors the z scale and the status colours', () => {
  const css = stripCssComments(fs.readFileSync(path.join(DESIGN, 'tokens.css'), 'utf8'));
  const tokens = require('./load-ts.cjs')('src/renderer/src/design/tokens.ts');
  const zCss = (n) => Number(css.match(new RegExp(`--mc-z-${n}:\\s*(\\d+)`))[1]);
  assert.equal(tokens.z.floor, zCss('floor'));
  assert.equal(tokens.z.floorChrome, zCss('floor-chrome'));
  assert.equal(tokens.z.inboxFloat, zCss('inbox-float'));
  assert.equal(tokens.z.focus, zCss('focus'));
  assert.equal(tokens.z.ide, zCss('ide'));
  assert.equal(tokens.z.palette, zCss('palette'));
  assert.equal(tokens.z.dialog, zCss('dialog'));
  assert.equal(tokens.z.toast, zCss('toast'));
  assert.equal(tokens.z.boot, zCss('boot'));
  // The first declaration of each status is the light theme's.
  for (const s of ['idle', 'thinking', 'working', 'waiting', 'blocked', 'success', 'ghost', 'compacting', 'looping', 'typing']) {
    const m = css.match(new RegExp(`--cth-status-${s}:\\s*#([0-9A-Fa-f]{6})`));
    assert.ok(m, `--cth-status-${s} has no light hex`);
    assert.equal(tokens.colors.status[s], parseInt(m[1], 16), `colors.status.${s} drifted from tokens.css`);
  }
  assert.equal(tokens.colors.status.done, tokens.colors.status.success);
});
