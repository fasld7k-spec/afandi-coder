'use strict';

// Rewind (checkpoints) and the Changes pane: src/main/checkpoints.ts, src/shared/diffModel.ts.
// Temp folders and temp git repositories only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { CheckpointStore, toolFiles, insideCwd, promptHead, MAX_FILE_BYTES } = loadTs('src/main/checkpoints.ts');
const { parseUnifiedDiff, revertHunk, hunkKey } = loadTs('src/shared/diffModel.ts');

function setup({ repo = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-cp-')));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'proj');
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  if (repo) {
    const g = (...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString();
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');
    g('config', 'commit.gpgsign', 'false');
  }
  let clock = 1_000_000;
  const store = new CheckpointStore({ home: () => home, cwdOf: () => cwd, now: () => (clock += 1000) });
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), text); };
  const r = (rel) => fs.readFileSync(path.join(cwd, rel), 'utf8');
  const has = (rel) => fs.existsSync(path.join(cwd, rel));
  const done = () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return { root, home, cwd, store, w, r, has, done };
}

test('snapshot, list and restore only the files changed since; the restore can be undone', async () => {
  const t = setup();
  try {
    t.w('a.txt', 'one\n');
    t.w('src/b.txt', 'bee\r\n'); // CRLF bytes must come back exactly
    const cp1 = await t.store.snapshot('pam', { prompt: 'fix the thing' });
    assert.ok(cp1, 'first checkpoint');
    t.w('a.txt', 'two\n');
    t.w('new.txt', 'made by the agent\n');
    fs.rmSync(path.join(t.cwd, 'src/b.txt'));
    t.store.noteTool('pam', 'Write', { file_path: path.join(t.cwd, 'new.txt') });
    assert.deepEqual(t.store.list('pam')[0].files, ['new.txt'], 'live files from the tools');
    const cp2 = await t.store.snapshot('pam', { prompt: 'second turn\nmore' });
    assert.ok(cp2);
    const list = t.store.list('pam');
    assert.equal(list.length, 2);
    assert.equal(list[0].prompt, 'second turn\nmore');
    assert.deepEqual([...list[1].files].sort(), ['a.txt', 'new.txt', 'src/b.txt']);

    const prev = await t.store.preview('pam', cp1.id);
    assert.equal(prev.ok, true);
    assert.deepEqual(prev.files.map((f) => `${f.status}:${f.path}`).sort(), ['added:new.txt', 'deleted:src/b.txt', 'modified:a.txt']);

    t.w('untouched.txt', 'keep me');
    const res = await t.store.restore('pam', cp1.id);
    assert.equal(res.ok, true);
    assert.equal(t.r('a.txt'), 'one\n');
    assert.equal(fs.readFileSync(path.join(t.cwd, 'src/b.txt'), 'utf8'), 'bee\r\n');
    assert.equal(t.has('new.txt'), false);
    assert.equal(t.has('untouched.txt'), false, 'a file made after the checkpoint is removed too');
    assert.ok(res.undoId);

    const undo = await t.store.restore('pam', res.undoId);
    assert.equal(undo.ok, true);
    assert.equal(t.r('a.txt'), 'two\n');
    assert.equal(t.r('new.txt'), 'made by the agent\n');
    assert.equal(t.r('untouched.txt'), 'keep me');
    assert.equal(t.has('src/b.txt'), false);
  } finally { t.done(); }
});

test('honours .gitignore and the default excludes, keeps big files out and never deletes them', async () => {
  const t = setup();
  try {
    t.w('.gitignore', 'secret.env\n');
    t.w('secret.env', 'x');
    t.w('node_modules/pkg/index.js', 'x');
    t.w('dist/app.js', 'x');
    t.w('keep.txt', 'k');
    const cp = await t.store.snapshot('pam', {});
    assert.ok(cp);
    t.w('big.bin', Buffer.alloc(MAX_FILE_BYTES + 10, 1));
    t.w('secret.env', 'changed');
    t.w('node_modules/pkg/index.js', 'changed');
    const prev = await t.store.preview('pam', cp.id);
    assert.equal(prev.ok, true);
    assert.deepEqual(prev.files, [], 'ignored, excluded and too big files are not changes a restore makes');
    await t.store.restore('pam', cp.id);
    assert.equal(t.has('big.bin'), true, 'a big file is never removed');
    assert.equal(t.r('secret.env'), 'changed');
  } finally { t.done(); }
});

test('the agent repository is untouched: branch, index and HEAD stay as they were', async () => {
  const t = setup({ repo: true });
  try {
    const g = (...a) => execFileSync('git', a, { cwd: t.cwd, stdio: 'pipe' }).toString();
    t.w('f.txt', 'base\n');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    const head = g('rev-parse', 'HEAD');
    t.w('f.txt', 'staged\n');
    g('add', 'f.txt');
    t.w('f.txt', 'working\n');
    const statusBefore = g('status', '--porcelain');
    const cp = await t.store.snapshot('pam', {});
    assert.ok(cp);
    t.w('f.txt', 'agent edit\n');
    await t.store.restore('pam', cp.id);
    assert.equal(t.r('f.txt'), 'working\n');
    assert.equal(g('rev-parse', 'HEAD'), head);
    assert.equal(g('status', '--porcelain'), statusBefore);
    assert.equal(g('show', ':f.txt'), 'staged\n', 'the index entry is the one the person staged');
    assert.equal(g('stash', 'list'), '');
  } finally { t.done(); }
});

test('keeps the newest 50 checkpoints', async () => {
  const t = setup();
  try {
    for (let i = 0; i < 53; i++) { t.w('n.txt', String(i)); assert.ok(await t.store.snapshot('pam', {})); }
    const list = t.store.list('pam');
    assert.equal(list.length, 50);
    const refs = execFileSync('git', ['--git-dir', path.join(t.home, '.checkpoints', 'pam', 'git'), 'for-each-ref', 'refs/cp/']).toString().trim().split('\n');
    assert.equal(refs.length, 50);
    await t.store.idle('pam');
  } finally { t.done(); }
});

test('an unchanged folder does not add a checkpoint', async () => {
  const t = setup();
  try {
    t.w('a.txt', 'a');
    const a = await t.store.snapshot('pam', { prompt: 'one' });
    const b = await t.store.snapshot('pam', { prompt: 'two' });
    assert.equal(a.id, b.id);
    assert.equal(t.store.list('pam').length, 1);
  } finally { t.done(); }
});

test('review against a card start checkpoint: per file and per hunk revert and accept', async () => {
  const t = setup();
  try {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    t.w('code.txt', lines.join('\n') + '\n');
    t.w('gone.txt', 'old\n');
    const cp = await t.store.snapshot('pam', {});
    const edited = [...lines];
    edited[1] = 'line 2 changed';
    edited[25] = 'line 26 changed';
    t.w('code.txt', edited.join('\n') + '\n');
    fs.rmSync(path.join(t.cwd, 'gone.txt'));
    t.w('added.txt', 'brand new\n');

    const spec = { kind: 'since', at: cp.at };
    const rv = await t.store.review('pam', spec);
    assert.equal(rv.ok, true, JSON.stringify(rv));
    const code = rv.files.find((f) => f.path === 'code.txt');
    assert.equal(code.hunks.length, 2);
    assert.deepEqual(rv.files.map((f) => `${f.status}:${f.path}`).sort(), ['added:added.txt', 'deleted:gone.txt', 'modified:code.txt']);

    // Accept the first hunk, revert the second.
    assert.equal((await t.store.accept('pam', 'code.txt', { key: hunkKey('code.txt', code.hunks[0]) })).ok, true);
    const rev = await t.store.revert('pam', spec, 'code.txt', { key: hunkKey('code.txt', code.hunks[1]) });
    assert.equal(rev.ok, true, JSON.stringify(rev));
    const after = t.r('code.txt').split('\n');
    assert.equal(after[1], 'line 2 changed');
    assert.equal(after[25], 'line 26');

    const rv2 = await t.store.review('pam', spec);
    const code2 = rv2.files.find((f) => f.path === 'code.txt');
    assert.equal(code2.hunks.length, 1);
    assert.deepEqual(code2.acceptedHunks, [true]);

    // A stale hunk key is refused, not applied blind.
    assert.equal((await t.store.revert('pam', spec, 'code.txt', { key: hunkKey('code.txt', code.hunks[1]) })).error, 'stale');

    // Whole files: bring the deleted one back, drop the added one, accept a file.
    assert.equal((await t.store.revert('pam', spec, 'gone.txt')).ok, true);
    assert.equal(t.r('gone.txt'), 'old\n');
    assert.equal((await t.store.revert('pam', spec, 'added.txt')).ok, true);
    assert.equal(t.has('added.txt'), false);
    assert.equal((await t.store.accept('pam', 'code.txt')).ok, true);
    const rv3 = await t.store.review('pam', spec);
    assert.deepEqual(rv3.files.map((f) => [f.path, f.accepted]), [['code.txt', true]]);

    // Never outside the folder.
    assert.equal((await t.store.revert('pam', spec, '../escape.txt')).ok, false);
  } finally { t.done(); }
});

test('review against the worktree base branch reads the real repository objects', async () => {
  const t = setup({ repo: true });
  try {
    const g = (...a) => execFileSync('git', a, { cwd: t.cwd, stdio: 'pipe' }).toString().trim();
    t.w('f.txt', 'base\n');
    t.w('build/out.js', 'tracked build output\n');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    g('switch', '-q', '-c', 'agent');
    t.w('f.txt', 'committed on the branch\n');
    g('commit', '-q', '-am', 'agent work');
    t.w('new.txt', 'untracked\n');
    const store = new CheckpointStore({
      home: () => t.home, cwdOf: () => t.cwd, baseBranchOf: () => 'main',
      resolveRepoBase: async (cwd, base) => ({
        commit: g('merge-base', 'HEAD', base), prefix: '',
        objects: path.join(t.cwd, '.git', 'objects'), label: base
      })
    });
    const rv = await store.review('pam', { kind: 'auto' });
    assert.equal(rv.ok, true, JSON.stringify(rv));
    assert.equal(rv.base.kind, 'branch');
    assert.deepEqual(rv.files.map((f) => `${f.status}:${f.path}`).sort(), ['added:new.txt', 'modified:f.txt'], 'build/ is excluded, not shown as deleted');
    assert.equal((await store.revert('pam', { kind: 'auto' }, 'f.txt')).ok, true);
    assert.equal(t.r('f.txt'), 'base\n');
  } finally { t.done(); }
});

test('tool files, prompt heads and the inside-cwd guard', () => {
  const cwd = path.resolve(os.tmpdir(), 'proj');
  assert.deepEqual(toolFiles('Edit', { file_path: path.join(cwd, 'a', 'b.ts') }, cwd), ['a/b.ts']);
  assert.deepEqual(toolFiles('Write', { file_path: path.resolve(cwd, '..', 'x.ts') }, cwd), []);
  assert.deepEqual(toolFiles('apply_patch', { input: '*** Begin Patch\n*** Update File: src/x.ts\n*** Add File: y.md\n*** End Patch' }, cwd).sort(), ['src/x.ts', 'y.md']);
  assert.equal(promptHead('\n  first line  \nsecond'), 'first line');
  assert.equal(insideCwd(cwd, '../x'), null);
  assert.equal(insideCwd(cwd, 'a/../../x'), null);
  assert.equal(insideCwd(cwd, '.git/config'), null);
  assert.equal(insideCwd(cwd, 'a/b.txt'), path.join(cwd, 'a', 'b.txt'));
});

test('diff model: parse and revert one hunk, also at a last line without a newline', () => {
  const diff = [
    'diff --git a/x.txt b/x.txt',
    'index 1..2 100644',
    '--- a/x.txt',
    '+++ b/x.txt',
    '@@ -1,3 +1,3 @@',
    ' a',
    '-b',
    '+B',
    ' c',
    '\\ No newline at end of file',
    'diff --git a/n.txt b/n.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/n.txt',
    '@@ -0,0 +1 @@',
    '+hi',
    ''
  ].join('\n');
  const files = parseUnifiedDiff(diff);
  assert.equal(files.length, 2);
  assert.equal(files[1].status, 'added');
  assert.equal(revertHunk('a\nB\nc', files[0].hunks[0]), 'a\nb\nc');
  assert.equal(revertHunk('a\nX\nc', files[0].hunks[0]), null, 'changed since: refused');
  assert.equal(revertHunk('hi\n', files[1].hunks[0]), '');
  // Found again when lines moved.
  const moved = parseUnifiedDiff(['diff --git a/m b/m', '--- a/m', '+++ b/m', '@@ -2,1 +2,1 @@', '-old', '+new', ''].join('\n'));
  assert.equal(revertHunk('top\nextra\nnew\n', moved[0].hunks[0]), 'top\nextra\nold\n');
});
