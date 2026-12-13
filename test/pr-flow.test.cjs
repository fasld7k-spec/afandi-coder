'use strict';
/** Pull requests and CI for a card (owner, 2026-12-09): shared/prFlow.ts, main/prFlow.ts, the "pr" control request.
 *  gh, git and the push are fakes: no network, no push. */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const rules = loadTs('src/shared/prFlow.ts');
const { PrFlow } = loadTs('src/main/prFlow.ts');
const cr = loadTs('src/shared/controlRequest.ts');
const projects = loadTs('src/shared/projects.ts');

test('control request: "pr" needs a card, needs no terminal', () => {
  assert.deepEqual(cr.parseControlRequest({ action: 'pr', card: ' V53-12 ', reason: 'reviewed' }, 'jim.json'),
    { ok: true, agent: 'jim', action: 'pr', reason: 'reviewed', text: '', card: 'V53-12' });
  assert.match(cr.parseControlRequest({ action: 'pr' }, 'jim.json').error, /"card"/);
  const c = new cr.ControlRequests(() => 0);
  const facts = { isGod: false, known: true, sleeping: true, temp: false, live: false };
  assert.equal(c.refusal('jim', 'pr', facts), null);
  assert.match(c.refusal('god', 'pr', { ...facts, isGod: true }), /yourself/);
});

test('projects: allowPr is read, kept by saves that do not name it, and set only when named', () => {
  const list = projects.parseProjects({ projects: [{ id: 'a', name: 'A', members: [], allowPr: true }, { id: 'b', name: 'B', members: [], allowPr: 'yes' }] });
  assert.equal(list[0].allowPr, true);
  assert.equal('allowPr' in list[1], false);
  const kept = projects.upsertProject(list, { id: 'a', name: 'A2', members: [] }, 'now');
  assert.equal(kept.project.allowPr, true);
  const off = projects.upsertProject(list, { id: 'a', name: 'A', members: [], allowPr: false }, 'now');
  assert.equal('allowPr' in off.project, false);
  const fresh = projects.upsertProject([], { name: 'New', members: [] }, 'now');
  assert.equal('allowPr' in fresh.project, false);
});

test('branchProblem: never the default branch, main or master, nor odd names', () => {
  assert.equal(rules.branchProblem('agent/jim-login', 'main'), null);
  assert.match(rules.branchProblem('trunk2', 'trunk2'), /default branch/);
  assert.match(rules.branchProblem('main', 'dev'), /never pushes/);
  assert.match(rules.branchProblem('Master'), /never pushes/);
  assert.match(rules.branchProblem('HEAD'), /detached/);
  for (const bad of ['-f', 'a..b', 'x y', 'a/', '+feat', 'a@{1}', 'x.lock']) assert.notEqual(rules.branchProblem(bad, 'main'), null, bad);
});

test('push address: github.com by name only', () => {
  assert.equal(rules.pushUrl('octo/app'), 'https://github.com/octo/app.git');
  assert.equal(rules.pushUrl('octo/../x'), null);
  assert.equal(rules.repoFromRemote('git@github.com:octo/app.git'), 'octo/app');
  assert.equal(rules.repoFromRemote('https://github.com/octo/app'), 'octo/app');
  assert.equal(rules.repoFromRemote('https://gitlab.com/octo/app.git'), null);
});

test('gitSafe allows push in one form only', () => {
  const g = loadTs('src/core/gitSafe.ts');
  assert.equal(g.pushOk(['https://github.com/octo/app.git', 'refs/heads/agent/x:refs/heads/agent/x']), true);
  assert.equal(g.pushOk(['https://github.com/octo/app.git', '+refs/heads/a:refs/heads/a']), false);
  assert.equal(g.pushOk(['https://github.com/octo/app.git', ':refs/heads/a']), false);
  assert.equal(g.pushOk(['https://github.com/octo/app.git', 'refs/heads/a:refs/heads/main']), false);
  assert.equal(g.pushOk(['--force', 'https://github.com/octo/app.git', 'refs/heads/a:refs/heads/a']), false);
  assert.equal(g.pushOk(['https://evil.example/octo/app.git', 'refs/heads/a:refs/heads/a']), false);
  assert.equal(g.pushOk(['origin', 'refs/heads/a:refs/heads/a']), false);
});

test('checks summary, run ids, log trim, backoff and the 24 hour watch', () => {
  assert.equal(rules.summarizeChecks([]).state, 'none');
  assert.equal(rules.summarizeChecks([{ bucket: 'pass' }, { bucket: 'skipping' }]).state, 'passing');
  assert.equal(rules.summarizeChecks([{ bucket: 'pass' }, { bucket: 'pending' }]).state, 'pending');
  const f = rules.summarizeChecks([{ bucket: 'pending' }, { name: 'test', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/123/job/9' }]);
  assert.equal(f.state, 'failing');
  assert.deepEqual(rules.failedRunIds(f.failing), ['123']);
  const log = Array.from({ length: 200 }, (_, i) => `\u001b[31mline ${i}\u001b[0m`).join('\r\n');
  const tail = rules.trimLog(log);
  assert.equal(tail.split('\n').length, rules.LOG_TAIL_LINES);
  assert.match(tail, /line 199$/);
  assert.doesNotMatch(tail, /\u001b/);
  assert.equal(rules.nextPollDelay(0), 2 * 60_000);
  assert.equal(rules.nextPollDelay(3), 8 * 60_000);
  assert.equal(rules.nextPollDelay(50), 10 * 60_000);
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  assert.equal(rules.watchExpired({ openedAt: '2026-12-09T00:00:00Z', lastPushAt: '2026-12-09T00:00:00Z' }, t0 + rules.PR_WATCH_MS - 1), false);
  assert.equal(rules.watchExpired({ openedAt: '2026-12-09T00:00:00Z', lastPushAt: '2026-12-09T10:00:00Z' }, t0 + rules.PR_WATCH_MS + 1), false);
  assert.equal(rules.watchExpired({ openedAt: '2026-12-09T00:00:00Z', lastPushAt: '2026-12-09T00:00:00Z' }, t0 + rules.PR_WATCH_MS), true);
});

test('comments: each sent once, empty ones skipped', () => {
  const list = rules.commentsOf(
    { comments: [{ id: 'C1', author: { login: 'owner' }, body: 'rename this' }], reviews: [{ id: 'R1', author: { login: 'owner' }, body: '' }] },
    [{ id: 77, user: { login: 'owner' }, body: 'off by one', path: 'src/a.ts', line: 4 }]
  );
  const a = rules.newComments([], list);
  assert.deepEqual(a.fresh.map((c) => c.id), ['c:C1', 'i:77']);
  assert.equal(rules.newComments(a.seen, list).fresh.length, 0);
  const m = rules.commentsMail({ number: 5, url: 'u', branch: 'agent/x', card: 'K-1' }, a.fresh);
  assert.match(m.body, /src\/a\.ts:4: off by one/);
});

/* ---- the engine, with a fake gh ----------------------------------------- */

function harness(over = {}) {
  const calls = { gh: [], git: [], push: [], mail: [], log: [], prs: {} };
  let now = Date.parse('2026-12-09T08:00:00Z');
  const project = { id: 'shop', name: 'Shop', goal: '', cwd: 'C:/repo', members: ['jim'], color: 'sky', allowPr: true, createdAt: '', updatedAt: '' };
  const state = {
    project,
    cards: [{ id: 'SHOP-7', title: 'Login page', description: 'Add login', status: 'done', assignee: 'jim', coder: 'jim', reviewer: 'pam' }],
    branch: 'agent/jim-login',
    dirty: '',
    localSha: 'a'.repeat(40),
    ghPrs: [],
    view: { state: 'OPEN', headRefOid: 'a'.repeat(40), comments: [], reviews: [] },
    checks: [{ name: 'build', bucket: 'pending' }],
    inline: [],
    ...over
  };
  const gh = async (cwd, args, stdin) => {
    calls.gh.push({ cwd, args, stdin });
    const a = args.join(' ');
    if (a.startsWith('repo view')) return { code: 0, out: JSON.stringify({ nameWithOwner: 'octo/shop', defaultBranchRef: { name: 'main' } }), err: '' };
    if (a.startsWith('pr list')) return { code: 0, out: JSON.stringify(state.ghPrs), err: '' };
    if (a.startsWith('pr create')) return { code: 0, out: 'https://github.com/octo/shop/pull/42\n', err: '' };
    if (a.startsWith('pr view')) return { code: 0, out: JSON.stringify(state.view), err: '' };
    if (a.startsWith('api ')) return { code: 0, out: JSON.stringify(state.inline), err: '' };
    if (a.startsWith('pr checks')) return { code: state.checks.some((c) => c.bucket === 'fail') ? 1 : 8, out: JSON.stringify(state.checks), err: '' };
    if (a.startsWith('run view')) return { code: 0, out: 'step 1\nError: expected 2 got 3\ntoken ghp_abcdefghijklmnopqrstuvwxyz0123456789\n', err: '' };
    return { code: 1, out: '', err: `unexpected gh ${a}` };
  };
  const git = async (cwd, args) => {
    calls.git.push({ cwd, args });
    const a = args.join(' ');
    if (a === 'rev-parse --abbrev-ref HEAD') return { code: 0, out: `${state.branch}\n`, err: '' };
    if (a.startsWith('status')) return { code: 0, out: state.dirty, err: '' };
    if (a === 'rev-parse HEAD' || a.startsWith('rev-parse refs/heads/')) return { code: 0, out: `${state.localSha}\n`, err: '' };
    return { code: 1, out: '', err: 'unexpected git' };
  };
  const flow = new PrFlow({
    gh, git,
    push: async (cwd, repo, branch) => { calls.push.push({ cwd, repo, branch }); return { ok: true }; },
    projects: () => [state.project],
    cards: () => state.cards,
    workdirOf: () => 'C:/repo/.wt/jim',
    handoffOf: () => '## SHOP-7\nDid the login. Key sk-live-should-not-leak\n## OTHER-1\nnope',
    nameOf: (id) => ({ jim: 'Jim', pam: 'Pam' }[id] ?? id),
    readPrs: (id) => calls.prs[id] ?? [],
    writePrs: (id, list) => { calls.prs[id] = list; },
    mail: (to, subject, body, work) => calls.mail.push({ to, subject, body, work }),
    log: (e) => calls.log.push(e),
    now: () => now
  });
  return { flow, calls, state, advance: (ms) => { now += ms; }, now: () => now };
}

test('openPr: pushes the author branch and opens the PR from the card and its handoff section', async () => {
  const h = harness();
  const r = await h.flow.openPr('jim', 'SHOP-7');
  assert.equal(r.ok, true, r.error);
  assert.equal(r.pr.number, 42);
  assert.deepEqual(h.calls.push, [{ cwd: 'C:/repo/.wt/jim', repo: 'octo/shop', branch: 'agent/jim-login' }]);
  const create = h.calls.gh.find((c) => c.args[0] === 'pr' && c.args[1] === 'create');
  assert.deepEqual(create.args.slice(0, 10), ['pr', 'create', '--repo', 'octo/shop', '--base', 'main', '--head', 'agent/jim-login', '--title', 'SHOP-7: Login page']);
  assert.match(create.stdin, /Did the login/);
  assert.doesNotMatch(create.stdin, /OTHER-1/);
  assert.match(create.stdin, /reviewed by Pam/);
  assert.match(create.stdin, /does not merge/);
  assert.equal(h.calls.prs.shop.length, 1);
  assert.equal(h.calls.prs.shop[0].watching, true);
  // Never a merge, anywhere.
  assert.equal(h.calls.gh.some((c) => c.args.includes('merge')), false);
});

test('openPr refuses: allowPr off, default branch, uncommitted work, card not done, not the author', async () => {
  for (const [over, re] of [
    [{ project: { id: 'shop', name: 'Shop', goal: '', cwd: 'C:/repo', members: ['jim'], color: 'sky', createdAt: '', updatedAt: '' } }, /allowPr is off/],
    [{ branch: 'main' }, /default branch/],
    [{ dirty: ' M src/a.ts\n' }, /uncommitted/],
    [{ cards: [{ id: 'SHOP-7', title: 't', status: 'doing', assignee: 'jim' }] }, /not done/],
    [{ cards: [{ id: 'SHOP-7', title: 't', status: 'done', assignee: 'pam', coder: 'pam' }] }, /not jim's work/]
  ]) {
    const h = harness(over);
    const r = await h.flow.openPr('jim', 'SHOP-7');
    assert.equal(r.ok, false);
    assert.match(r.error, re);
    assert.equal(h.calls.push.length, 0, 'nothing pushed');
    assert.equal(h.calls.gh.some((c) => c.args[1] === 'create'), false);
  }
});

test('openPr adopts a PR already open for the branch', async () => {
  const h = harness({ ghPrs: [{ number: 9, url: 'https://github.com/octo/shop/pull/9' }] });
  const r = await h.flow.openPr('jim', 'SHOP-7');
  assert.equal(r.ok, true);
  assert.equal(r.pr.number, 9);
  assert.equal(h.calls.gh.some((c) => c.args[1] === 'create'), false);
});

test('watch: backoff while pending, the failing log tail mailed to the author once, redacted', async () => {
  const h = harness();
  await h.flow.openPr('jim', 'SHOP-7');
  // Not due yet.
  await h.flow.tick();
  assert.equal(h.calls.gh.filter((c) => c.args[1] === 'checks').length, 0);
  h.advance(2 * 60_000);
  await h.flow.tick();
  let rec = h.calls.prs.shop[0];
  assert.equal(rec.checks, 'pending');
  assert.equal(rec.nextPollAt - h.now(), 4 * 60_000);
  h.state.checks = [{ name: 'build', bucket: 'pass' }, { name: 'unit tests', bucket: 'fail', link: 'https://github.com/octo/shop/actions/runs/555/job/1' }];
  h.advance(4 * 60_000);
  await h.flow.tick();
  rec = h.calls.prs.shop[0];
  assert.equal(rec.checks, 'failing');
  const mail = h.calls.mail.filter((m) => m.to === 'jim');
  assert.equal(mail.length, 1);
  assert.equal(mail[0].subject, 'CI failed on PR #42: unit tests — fix on the same branch');
  assert.match(mail[0].body, /expected 2 got 3/);
  assert.doesNotMatch(mail[0].body, /ghp_abcdefghijklmnop/);
  assert.ok(h.calls.gh.some((c) => c.args.join(' ') === 'run view 555 --repo octo/shop --log-failed'));
  // The same failing commit is not mailed twice.
  h.advance(rec.nextPollAt - h.now());
  await h.flow.tick();
  assert.equal(h.calls.mail.filter((m) => m.to === 'jim').length, 1);
});

test('watch: new commits on the branch are pushed (the push resets the backoff); comments go to the author', async () => {
  const h = harness();
  await h.flow.openPr('jim', 'SHOP-7');
  h.state.localSha = 'b'.repeat(40);
  h.state.view = { ...h.state.view, comments: [{ id: 'X', author: { login: 'owner' }, body: 'please add a test' }] };
  h.advance(2 * 60_000);
  await h.flow.tick();
  assert.equal(h.calls.push.length, 2);
  const rec = h.calls.prs.shop[0];
  assert.equal(rec.headSha, 'b'.repeat(40));
  assert.equal(rec.quietPolls, 0);
  const m = h.calls.mail.find((x) => x.to === 'jim' && /Review comments/.test(x.subject));
  assert.match(m.body, /please add a test/);
});

test('watch: stops when merged (by the owner) and after 24 hours', async () => {
  const h = harness();
  await h.flow.openPr('jim', 'SHOP-7');
  h.state.view = { ...h.state.view, state: 'MERGED' };
  h.advance(2 * 60_000);
  await h.flow.tick();
  assert.equal(h.calls.prs.shop[0].watching, false);
  assert.equal(h.calls.prs.shop[0].state, 'merged');

  const g = harness();
  await g.flow.openPr('jim', 'SHOP-7');
  g.advance(rules.PR_WATCH_MS + 1);
  await g.flow.tick();
  assert.equal(g.calls.prs.shop[0].watching, false);
  assert.equal(g.calls.prs.shop[0].stopReason, 'timeout');
});

test('watch: nothing pushed once the owner turns allowPr off', async () => {
  const h = harness();
  await h.flow.openPr('jim', 'SHOP-7');
  h.state.project = { ...h.state.project, allowPr: false };
  h.state.localSha = 'c'.repeat(40);
  h.advance(2 * 60_000);
  await h.flow.tick();
  assert.equal(h.calls.push.length, 1);
});

test('prs.json: bad rows dropped', () => {
  const list = rules.parsePrs({ prs: [
    { number: 3, repo: 'o/r', branch: 'agent/a', card: 'K', author: 'jim', projectId: 'p', openedAt: 'x', state: 'open', checks: 'failing' },
    { number: 0, repo: 'o/r', branch: 'b' },
    { number: 4, repo: 'bad repo', branch: 'b' },
    { number: 5, repo: 'o/r', branch: '-x' }
  ] });
  assert.equal(list.length, 1);
  assert.equal(list[0].checks, 'failing');
  assert.equal(list[0].watching, true);
});
