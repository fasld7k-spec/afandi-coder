'use strict';

// Auto-allow for project .codex folders inside the office's own folders
// (src/main/codexFolderTrust.ts): off by default, on inside a trusted root,
// held outside one, and no escape through a link or "..".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { autoAllowedCodexFolders } = loadTs('src/main/codexFolderTrust.ts');
const { codexLayers } = loadTs('src/main/codexLayers.ts');

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function tree() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-trust-')));
  made.push(base);
  const mk = (...p) => { const d = path.join(base, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  const project = mk('hive', 'projects', 'site');
  mk('hive', 'projects', 'site', '.git');
  fs.writeFileSync(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mk('hive', 'projects', 'site', '.codex');
  fs.writeFileSync(path.join(project, '.codex', 'hooks.json'), '{}');
  const outside = mk('elsewhere', 'repo');
  mk('elsewhere', 'repo', '.codex');
  fs.writeFileSync(path.join(outside, '.codex', 'config.toml'), '');
  return { base, project, outside, projectsRoot: path.join(base, 'hive', 'projects') };
}

function probe(cwd, roots, enabled) {
  const layers = codexLayers(cwd, {});
  const folders = layers.map((l) => l.key);
  return { folders, auto: autoAllowedCodexFolders(folders, layers, { enabled, roots }) };
}

test('off by default: nothing is allowed, even inside a root', () => {
  const t = tree();
  const layers = codexLayers(t.project, {});
  const folders = layers.map((l) => l.key);
  assert.equal(folders.length, 1);
  assert.deepEqual(autoAllowedCodexFolders(folders, layers, { roots: [t.projectsRoot] }), []);
  assert.deepEqual(probe(t.project, [t.projectsRoot], false).auto, []);
});

test('on: a .codex inside the office projects folder is allowed', () => {
  const t = tree();
  const r = probe(t.project, [t.projectsRoot], true);
  assert.deepEqual(r.auto, r.folders);
});

test('on: a registered repo is a root too, compared without case on Windows', () => {
  const t = tree();
  const root = process.platform === 'win32' ? t.outside.toUpperCase() : t.outside;
  const r = probe(t.outside, [root], true);
  assert.deepEqual(r.auto, r.folders);
});

test('on: a .codex outside every root still waits', () => {
  const t = tree();
  assert.deepEqual(probe(t.outside, [t.projectsRoot], true).auto, []);
});

test('a disk top, a relative path or a missing folder trusts nothing', () => {
  const t = tree();
  const top = path.parse(t.base).root;
  assert.deepEqual(probe(t.outside, [top, 'elsewhere', path.join(t.base, 'gone')], true).auto, []);
});

test('path escape refused: ".." in a root and a link that leads out', () => {
  const t = tree();
  // "<projects>/../../elsewhere/repo" resolves outside projects; only that spelling is a root here.
  const sneaky = path.join(t.projectsRoot, 'site', '..', '..', '..', 'elsewhere', 'repo');
  const dotted = path.join(t.projectsRoot, 'site') + `${path.sep}..${path.sep}..${path.sep}..${path.sep}elsewhere${path.sep}repo${path.sep}.codex`;
  const ld = [{ key: dotted, own: dotted, main: null }];
  assert.deepEqual(autoAllowedCodexFolders([dotted], ld, { enabled: true, roots: [t.projectsRoot] }), []);
  // A link inside projects that leads out: the .codex it reaches is outside the root.
  const link = path.join(t.projectsRoot, 'linked');
  fs.symlinkSync(t.outside, link, 'junction');
  const layers = [{ key: path.join(link, '.codex'), own: path.join(link, '.codex'), main: null }];
  assert.deepEqual(autoAllowedCodexFolders([layers[0].key], layers, { enabled: true, roots: [t.projectsRoot] }), []);
  // A .codex that is itself a link out of a trusted project.
  const p2 = path.join(t.projectsRoot, 'p2');
  fs.mkdirSync(p2);
  fs.symlinkSync(path.join(t.outside, '.codex'), path.join(p2, '.codex'), 'junction');
  const l2 = [{ key: path.join(p2, '.codex'), own: path.join(p2, '.codex'), main: null }];
  assert.deepEqual(autoAllowedCodexFolders([l2[0].key], l2, { enabled: true, roots: [t.projectsRoot] }), []);
  // The sneaky root really is the outside repo, so it trusts it: ".." is resolved, not matched as text.
  assert.equal(probe(t.outside, [sneaky], true).auto.length, 1);
});

test('a linked worktree: own folder under the office worktrees folder, main checkout trusted', () => {
  const t = tree();
  const wt = path.join(t.base, 'hive', 'worktrees', 'site-wt', '.codex');
  fs.mkdirSync(wt, { recursive: true });
  const layers = [{ key: path.join(t.project, '.codex'), own: wt, main: path.join(t.project, '.codex') }];
  const worktreeRoots = [path.join(t.base, 'hive', 'worktrees')];
  assert.deepEqual(autoAllowedCodexFolders([layers[0].key], layers, { enabled: true, roots: [t.projectsRoot], worktreeRoots }), [layers[0].key]);
  // Without the worktrees root the worktree's own folder is outside: held.
  assert.deepEqual(autoAllowedCodexFolders([layers[0].key], layers, { enabled: true, roots: [t.projectsRoot] }), []);
  // A folder under worktrees alone (main not trusted) is held.
  const bad = [{ key: path.join(t.outside, '.codex'), own: wt, main: path.join(t.outside, '.codex') }];
  assert.deepEqual(autoAllowedCodexFolders([bad[0].key], bad, { enabled: true, roots: [t.projectsRoot], worktreeRoots }), []);
});

test('on: a project copy in <harnessHome>/playground is allowed; a link out of it is not', () => {
  const t = tree();
  const playground = path.join(t.base, 'hive', 'playground');
  const copy = path.join(playground, 'site-copy');
  fs.mkdirSync(path.join(copy, '.git'), { recursive: true });
  fs.writeFileSync(path.join(copy, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.mkdirSync(path.join(copy, '.codex'));
  fs.writeFileSync(path.join(copy, '.codex', 'hooks.json'), '{}');
  const r = probe(copy, [t.projectsRoot, playground], true);
  assert.equal(r.folders.length, 1);
  assert.deepEqual(r.auto, r.folders);
  // Without the playground root it waits.
  assert.deepEqual(probe(copy, [t.projectsRoot], true).auto, []);
  // A link inside the playground that leads out is refused.
  const link = path.join(playground, 'linked');
  fs.symlinkSync(t.outside, link, 'junction');
  const l = [{ key: path.join(link, '.codex'), own: path.join(link, '.codex'), main: null }];
  assert.deepEqual(autoAllowedCodexFolders([l[0].key], l, { enabled: true, roots: [playground] }), []);
});
