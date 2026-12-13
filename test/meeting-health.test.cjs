'use strict';

// Meeting member health (owner, 2026-12-12: in MT-C5DK 9 of 21 members never answered, each for a hidden reason):
// the problem kinds and their validation (shared/meeting.ts), the check itself with injected runners
// (main/meetingHealth.ts: no real CLI runs here), what a member's start would run (memberLaunchOf), and the
// renderer's pure parts (views/chat/meetingViewModel.ts: the warning, «ابدأ من غيرهم», the chip's reason).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const M = loadTs('src/shared/meeting.ts');
const H = loadTs('src/main/meetingHealth.ts');
const V = loadTs('src/renderer/src/views/chat/meetingViewModel.ts');

const T0 = 1_765_000_000_000;
const MEMBERS = [
  { id: 'yasser', name: 'Yasser', engine: 'claude' },
  { id: 'mariam', name: 'Mariam', engine: 'opencode' },
  { id: 'hoda-2', name: 'Hoda 2', engine: 'antigravity' }
];

// — the kinds and their validation —

test('MEMBER_PROBLEMS: the three kinds, and isMemberProblem knows only them', () => {
  assert.deepEqual([...M.MEMBER_PROBLEMS], ['signed-out', 'model-missing', 'not-installed']);
  for (const k of M.MEMBER_PROBLEMS) assert.equal(M.isMemberProblem(k), true);
  for (const k of ['unknown', '', null, undefined, 1, 'Signed-out']) assert.equal(M.isMemberProblem(k), false);
});

test('cleanProblems: known kinds of listed members only; nothing kept is undefined', () => {
  const ids = ['yasser', 'mariam', 'hoda-2'];
  assert.deepEqual(
    M.cleanProblems({ yasser: 'signed-out', mariam: 'model-missing', 'hoda-2': 'not-installed' }, ids),
    { yasser: 'signed-out', mariam: 'model-missing', 'hoda-2': 'not-installed' }
  );
  assert.deepEqual(M.cleanProblems({ yasser: 'signed-out', ghost: 'signed-out', mariam: 'tired', 'hoda-2': null }, ids), { yasser: 'signed-out' });
  for (const bad of [undefined, null, 'signed-out', 3, ['signed-out'], {}, { ghost: 'signed-out' }]) {
    assert.equal(M.cleanProblems(bad, ids), undefined, JSON.stringify(bad));
  }
  // Without a member list (main's IPC check), only the kinds and the id shape are checked.
  assert.deepEqual(M.cleanProblems({ yasser: 'signed-out', ghost: 'not-installed', x: 'nope', '': 'signed-out' }), { yasser: 'signed-out', ghost: 'not-installed' });
  // A prototype key is never taken.
  assert.equal(M.cleanProblems(JSON.parse('{"__proto__":"signed-out"}'), ['__proto__']), undefined);
});

test('newMeeting keeps the problems found at start for its members only; none: no field', () => {
  const base = {
    id: 'MT-4KQ2', projectId: 'p-1', projectName: 'Paper', question: 'Which model?', members: MEMBERS,
    roundMs: M.MEETING_ROUND_MS, now: T0, conversation: 'meeting-MT-4KQ2'
  };
  const rec = M.newMeeting({ ...base, problems: { yasser: 'signed-out', nour: 'model-missing', mariam: 'bogus' } });
  assert.deepEqual(rec.problems, { yasser: 'signed-out' });
  assert.equal('problems' in M.newMeeting(base), false, 'an old-style start has no problems field');
  assert.equal('problems' in M.newMeeting({ ...base, problems: {} }), false);
});

test('seriesMemberIds: every member a series had, once each, oldest meeting first', () => {
  const recs = [
    { createdAt: T0 + 2, members: [{ id: 'pam' }, { id: 'dwight' }] },
    { createdAt: T0, members: [{ id: 'jim' }, { id: 'pam' }, { id: 'dwight' }] },
    { createdAt: T0 + 3, members: [{ id: 'ryan' }] }
  ];
  assert.deepEqual(M.seriesMemberIds(recs), ['jim', 'pam', 'dwight', 'ryan']);
  assert.deepEqual(M.seriesMemberIds([]), []);
});

// — what a member's start would run —

test('memberLaunchOf: the card\'s program and model, the account env that lists the agent, else the default one', () => {
  const accounts = [
    { id: 'main', engine: 'claude', default: true, agents: [], env: { CLAUDE_CONFIG_DIR: 'C:/c1' } },
    { id: 'acc2', engine: 'claude', agents: ['yasser'], env: { CLAUDE_CONFIG_DIR: 'C:/c2' } },
    { id: 'cx2', engine: 'codex', agents: ['pam'], env: { CODEX_HOME: 'C:/codex2' } }
  ];
  const yasser = H.memberLaunchOf('yasser', { agent: { provider: 'claude' }, card: { command: 'claude --model opus' }, accounts });
  assert.equal(yasser.provider, 'claude');
  assert.equal(yasser.bin, 'claude');
  assert.deepEqual(yasser.env, { CLAUDE_CONFIG_DIR: 'C:/c2' });
  const adel = H.memberLaunchOf('adel', { agent: { provider: 'claude' }, card: { command: 'claude' }, accounts });
  assert.deepEqual(adel.env, { CLAUDE_CONFIG_DIR: 'C:/c1' }, 'an agent no account lists spends from the default one');
  // OpenCode: the program by full path, the model from the card, else from the command line.
  const mariam = H.memberLaunchOf('mariam', {
    agent: { provider: 'opencode' }, card: { command: '"C:/Program Files/OpenCode/opencode.exe" --model opencode/old', model: 'opencode/tinsel-alpha-free' }, accounts
  });
  assert.equal(mariam.provider, 'opencode');
  assert.equal(mariam.bin, 'C:/Program Files/OpenCode/opencode.exe');
  assert.equal(mariam.model, 'opencode/tinsel-alpha-free', 'the saved model wins, as a start writes it into the line');
  const nour = H.memberLaunchOf('nour', { agent: { provider: 'opencode' }, card: { command: 'opencode --model opencode/flint-40b-free' }, accounts });
  assert.equal(nour.model, 'opencode/flint-40b-free');
  // Codex: the agent's own CODEX_HOME (what a start uses) wins over the account's.
  const pam = H.memberLaunchOf('pam', { agent: { provider: 'codex' }, card: { command: 'codex' }, accounts, codexHome: 'H:/hive/agents/pam/.codex' });
  assert.deepEqual(pam.env, { CODEX_HOME: 'H:/hive/agents/pam/.codex' });
  assert.deepEqual(H.memberLaunchOf('pam', { agent: { provider: 'codex' }, card: { command: 'codex' }, accounts }).env, { CODEX_HOME: 'C:/codex2' });
  // No card: the floor default for its engine, as a start without one builds it.
  const bare = H.memberLaunchOf('kevin', { agent: { provider: 'codex' }, card: undefined, accounts: [], defaultCommand: 'claude' });
  assert.equal(bare.provider, 'codex');
  assert.equal(bare.bin, 'codex');
  // No agent at all: nothing to check.
  assert.equal(H.memberLaunchOf('ghost', { agent: undefined, card: undefined, accounts }), null);
  // The engine's own program (bare or by full path) is checked.
  assert.equal(yasser.own, true);
  assert.equal(mariam.own, true);
  assert.equal(H.memberLaunchOf('x', { agent: { provider: 'claude' }, card: { command: 'C:/tools/claude.exe' }, accounts }).own, true);
});

test('memberLaunchOf: a launcher is never checked as the engine (npx, bunx, pnpm/yarn dlx, node with another script)', () => {
  const accounts = [
    { id: 'main', engine: 'claude', default: true, agents: [], env: { CLAUDE_CONFIG_DIR: 'C:/c1' } },
    { id: 'acc2', engine: 'claude', agents: ['yasser'], env: { CLAUDE_CONFIG_DIR: 'C:/c2' } }
  ];
  for (const [provider, command, bin] of [
    ['claude', 'npx -y @anthropic-ai/claude-code', 'npx'],
    ['claude', 'bunx @anthropic-ai/claude-code', 'bunx'],
    ['opencode', 'pnpm dlx opencode-ai --model opencode/x', 'pnpm'],
    ['codex', 'yarn dlx @openai/codex', 'yarn'],
    ['claude', 'node C:/tools/wrapper.js', 'node']
  ]) {
    const l = H.memberLaunchOf('kevin', { agent: { provider }, card: { command }, accounts });
    assert.equal(l.own, false, command);
    assert.equal(l.bin, bin, command);
  }
  // claude-account.cjs N: the real claude with the folder the launcher gives account N (<home>\.claude-N), whatever
  // the registry says and whichever limitAccounts entry lists the agent.
  const home = 'C:\\Users\\me';
  for (const provider of ['claude', 'custom']) {
    const l = H.memberLaunchOf('yasser', { agent: { provider }, card: { command: 'node C:\\h\\bin\\claude-account.cjs 2 --model claude-opus-5-5' }, accounts, home });
    assert.equal(l.provider, 'claude', provider);
    assert.equal(l.bin, 'claude');
    assert.equal(l.own, true);
    assert.deepEqual(l.env, { CLAUDE_CONFIG_DIR: path.join(home, '.claude-2') });
    assert.equal(l.model, 'claude-opus-5-5');
  }
  // Amr and Mona: account 1 through the launcher, listed in no limitAccounts entry: <home>\.claude-1, not ~/.claude.
  const amr = H.memberLaunchOf('amr', { agent: { provider: 'claude' }, card: { command: 'node C:\\h\\bin\\claude-account.cjs 1 --model claude-opus-5-5' }, accounts, home });
  assert.deepEqual(amr.env, { CLAUDE_CONFIG_DIR: path.join(home, '.claude-1') });
  assert.equal(amr.own, true);
  // Account 3 signs in with an API key helper (no login to read) and an unknown account never starts: not asked.
  for (const n of ['3', '7', '']) {
    const l = H.memberLaunchOf('amr', { agent: { provider: 'claude' }, card: { command: `node C:/h/bin/claude-account.cjs ${n}`.trim() }, accounts, home });
    assert.equal(l.own, false, `account "${n}"`);
  }
});

test('parseModelList: provider/model lines only, colours stripped; nothing usable is null', () => {
  const out = '\u001b[1mopencode/big-pickle\u001b[0m\r\nopencode/grok-code\nanthropic/claude-sonnet-4-5\n\nWarning: something\n';
  assert.deepEqual([...H.parseModelList(out)].sort(), ['anthropic/claude-sonnet-4-5', 'opencode/big-pickle', 'opencode/grok-code']);
  assert.equal(H.parseModelList(''), null);
  assert.equal(H.parseModelList('Error: no providers\n'), null);
});

// — the check, with injected runners —

/** A check over fixed launches; every runner counts its calls. */
function harness(launches, over = {}) {
  const calls = { signedIn: [], models: [], launches: [], resolve: [] };
  const clock = { now: T0 };
  const deps = {
    launches: (ids) => { calls.launches.push([...ids]); return Object.fromEntries(ids.map((id) => [id, launches[id] ? { own: true, ...launches[id] } : null])); },
    resolve: (bin) => { calls.resolve.push(bin); return bin.startsWith('missing') ? null : `/bin/${bin.replace(/^.*[\\/]/, '')}`; },
    childEnv: (extra) => ({ PATH: '/bin', ...extra }),
    cwd: () => '/home',
    signedIn: async (provider, binPath, env) => { calls.signedIn.push([provider, binPath, env.CLAUDE_CONFIG_DIR ?? env.CODEX_HOME ?? '']); return over.signIn?.(provider, env) ?? 'signed-in'; },
    models: async (binPath) => { calls.models.push(binPath); return over.models ? over.models(binPath) : new Set(['opencode/big-pickle', 'opencode/grok-code']); },
    now: () => clock.now,
    ...over.deps
  };
  return { check: H.createMemberHealth(deps), calls, clock };
}

const L = {
  yasser: { provider: 'claude', bin: 'claude', env: { CLAUDE_CONFIG_DIR: 'C:/c2' } },
  hany: { provider: 'claude', bin: 'claude', env: { CLAUDE_CONFIG_DIR: 'C:/c2' } },
  adel: { provider: 'claude', bin: 'claude', env: { CLAUDE_CONFIG_DIR: 'C:/c2' } },
  jim: { provider: 'claude', bin: 'claude', env: { CLAUDE_CONFIG_DIR: 'C:/c1' } },
  pam: { provider: 'codex', bin: 'codex', env: { CODEX_HOME: 'H:/pam' } },
  mariam: { provider: 'opencode', bin: 'opencode.exe', model: 'opencode/tinsel-alpha-free', env: {} },
  nour: { provider: 'opencode', bin: 'opencode.exe', model: 'opencode/flint-40b-free', env: {} },
  omar: { provider: 'opencode', bin: 'opencode.exe', model: 'opencode/big-pickle', env: {} },
  hoda2: { provider: 'antigravity', bin: 'missing-agy', env: {} },
  dwight: { provider: 'gemini', bin: 'gemini', env: {} }
};

test('memberHealth: signed out per account, a missing model, an engine not installed; the rest no problem', async () => {
  const { check, calls } = harness(L, { signIn: (_p, env) => (env.CLAUDE_CONFIG_DIR === 'C:/c2' ? 'signed-out' : 'signed-in') });
  const r = await check(['yasser', 'hany', 'adel', 'jim', 'pam', 'mariam', 'nour', 'omar', 'hoda2', 'dwight', 'ghost']);
  assert.deepEqual(r, {
    yasser: 'signed-out', hany: 'signed-out', adel: 'signed-out', jim: null, pam: null,
    mariam: 'model-missing', nour: 'model-missing', omar: null, hoda2: 'not-installed', dwight: null, ghost: null
  });
  // One status run per account, not per agent; one models run for the one OpenCode binary.
  assert.deepEqual(calls.signedIn.map((c) => c[2]).sort(), ['C:/c1', 'C:/c2', 'H:/pam']);
  assert.deepEqual(calls.models, ['/bin/opencode.exe']);
});

test('memberHealth: the agents and config are read once per call, and each program resolved once per call', async () => {
  const missing = { a: { provider: 'antigravity', bin: 'missing-agy', env: {} }, b: { provider: 'antigravity', bin: 'missing-agy', env: {} }, c: { provider: 'antigravity', bin: 'missing-agy', env: {} } };
  const { check, calls } = harness(missing);
  assert.deepEqual(await check(['a', 'b', 'c']), { a: 'not-installed', b: 'not-installed', c: 'not-installed' });
  assert.equal(calls.launches.length, 1);
  assert.deepEqual(calls.resolve, ['missing-agy']);
  await check(['a']);
  assert.deepEqual(calls.resolve, ['missing-agy', 'missing-agy'], 'not kept across calls: an install is seen');
});

test('memberHealth: a launcher is not asked for its sign in or its models, but a missing launcher is not installed', async () => {
  const { check, calls } = harness({
    viaNpx: { provider: 'claude', bin: 'npx', own: false, env: {} },
    viaPnpm: { provider: 'opencode', bin: 'pnpm', own: false, model: 'opencode/tinsel-alpha-free', env: {} },
    gone: { provider: 'claude', bin: 'missing-bunx', own: false, env: {} }
  }, { signIn: () => 'signed-out' });
  assert.deepEqual(await check(['viaNpx', 'viaPnpm', 'gone']), { viaNpx: null, viaPnpm: null, gone: 'not-installed' });
  assert.deepEqual(calls.signedIn, [], 'never `npx auth status`');
  assert.deepEqual(calls.models, []);
});

test('memberHealth: a model is missing only when the list has other models of its provider; never a local one', async () => {
  const { check } = harness({
    gone: { provider: 'opencode', bin: 'opencode', model: 'opencode/tinsel-alpha-free', env: {} },
    paid: { provider: 'opencode', bin: 'opencode', model: 'anthropic/claude-sonnet-4-5', env: {} },
    local: { provider: 'opencode', bin: 'opencode', model: 'local/qwen3-coder', env: {} },
    there: { provider: 'opencode', bin: 'opencode', model: 'opencode/big-pickle', env: {} }
  }, { models: () => new Set(['opencode/big-pickle', 'opencode/grok-code', 'local/other']) });
  assert.deepEqual(await check(['gone', 'paid', 'local', 'there']), { gone: 'model-missing', paid: null, local: null, there: null });
});

test('memberHealth: «cannot tell» is never a problem (unknown sign in, a failed models run)', async () => {
  const { check } = harness(L, { signIn: () => 'unknown', models: () => null });
  assert.deepEqual(await check(['yasser', 'mariam']), { yasser: null, mariam: null });
  const throwing = harness(L, { deps: { signedIn: async () => { throw new Error('boom'); }, models: async () => { throw new Error('boom'); } } });
  assert.deepEqual(await throwing.check(['yasser', 'mariam']), { yasser: null, mariam: null });
  // A model id with no provider part cannot be matched against the list: no problem.
  const loose = harness({ x: { provider: 'opencode', bin: 'opencode', model: 'tinsel', env: {} } });
  assert.deepEqual(await loose.check(['x']), { x: null });
});

test('memberHealth: the OpenCode model list is kept 10 minutes per binary; a failed run is not kept', async () => {
  let fail = true;
  const { check, calls, clock } = harness(L, { models: () => (fail ? null : new Set(['opencode/big-pickle'])) });
  assert.deepEqual(await check(['omar']), { omar: null }, 'failed: no problem');
  fail = false;
  assert.deepEqual(await check(['omar', 'mariam']), { omar: null, mariam: 'model-missing' });
  assert.equal(calls.models.length, 2, 'the failed run was not kept');
  clock.now += H.MODELS_TTL_MS - 1;
  await check(['mariam']);
  assert.equal(calls.models.length, 2, 'kept for 10 minutes');
  assert.equal(H.MODELS_TTL_MS, 10 * 60_000);
  clock.now += 2;
  await check(['mariam']);
  assert.equal(calls.models.length, 3, 'asked again after 10 minutes');
});

test('memberHealth: a check still running at the cap is no problem, and a late answer changes nothing returned', async () => {
  assert.equal(H.HEALTH_CAP_MS, 15_000);
  let release;
  const slow = new Promise((r) => { release = r; });
  const { check } = harness(L, {
    deps: { capMs: 30, signedIn: async (_p, _b, env) => (env.CLAUDE_CONFIG_DIR === 'C:/c2' ? slow : 'signed-out') }
  });
  const started = Date.now();
  const r = await check(['yasser', 'jim', 'hoda2']);
  assert.ok(Date.now() - started < 2000, 'the cap ends the wait');
  assert.deepEqual(r, { yasser: null, jim: 'signed-out', hoda2: 'not-installed' });
  release('signed-out');
  await new Promise((res) => setTimeout(res, 10));
  assert.equal(r.yasser, null, 'the returned answer is not changed afterwards');
});

test('memberHealth: no ids, no runs', async () => {
  const { check, calls } = harness(L);
  assert.deepEqual(await check([]), {});
  assert.deepEqual(calls.signedIn, []);
});

// — the store keeps what was found at start —

test('MeetingStore.start records the problems for its members; followsId with memberIds starts without some', async (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const { MeetingStore } = loadTs('src/main/meetingStore.ts');
  const { saveProject } = loadTs('src/main/projectsStore.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-meeting-health-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name] of [['jim', 'Jim'], ['pam', 'Pam'], ['dwight', 'Dwight']]) await hive.ensureAgent({ id, name, provider: 'claude', cwd: home });
  const saved = saveProject(hive, { name: 'Website', members: ['jim', 'pam', 'dwight'] });
  assert.ok(saved.ok, saved.error);
  const dir = path.join(home, 'userData', 'meetings');
  const clock = { now: Date.UTC(2026, 11, 12, 12, 0) };
  const makeStore = () => new MeetingStore({
    dir: () => dir, hive, now: () => clock.now, setTimer: () => ({}), clearTimer: () => {}, emit: () => {},
    runs: { enqueue() {}, cancel() {} }, saveResearch: () => null
  });
  const store = makeStore();
  const r = store.start({
    projectId: saved.project.id, question: 'Which cache?', memberIds: ['jim', 'pam', 'dwight'], roundMs: 5 * 60_000,
    problems: { jim: 'signed-out', pam: 'nonsense', ghost: 'not-installed' }
  });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.meeting.problems, { jim: 'signed-out' });
  assert.deepEqual(makeStore().get(r.meeting.id).problems, { jim: 'signed-out' }, 'kept on disk');
  assert.ok(store.end(r.meeting.id).ok);
  clock.now += 1000;
  // «ابدأ من غيرهم» in the group: only the members named (of the series' live members; never a guest).
  const next = store.start({ followsId: r.meeting.id, question: 'Next?', memberIds: ['pam', 'dwight', 'ghost'], problems: { jim: 'signed-out' } });
  assert.ok(next.ok, next.error);
  assert.deepEqual(next.meeting.members.map((m) => m.id), ['pam', 'dwight']);
  assert.equal(next.meeting.problems, undefined, 'a problem of a member left out is not kept');
  assert.ok(store.end(next.meeting.id).ok);
  clock.now += 1000;
  // «ابدأ بيهم كلهم»: every member, the problems kept.
  const all = store.start({ followsId: next.meeting.id, question: 'All?', problems: { pam: 'model-missing' } });
  assert.ok(all.ok, all.error);
  assert.deepEqual(all.meeting.members.map((m) => m.id), ['jim', 'pam', 'dwight'], 'the series\' members, not the last meeting\'s subset');
  assert.deepEqual(all.meeting.problems, { pam: 'model-missing' });
  // A broken problems field on disk is dropped on read; the record still loads.
  const file = path.join(dir, `${all.meeting.id}.json`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.problems = { pam: 'nope', ghost: 'signed-out' };
  fs.writeFileSync(file, JSON.stringify(raw), 'utf8');
  const back = makeStore().get(all.meeting.id);
  assert.ok(back);
  assert.equal(back.problems, undefined);
});

// — the renderer's pure parts —

test('problemsFound: only real problems of the ticked members, in member order', () => {
  const found = { yasser: 'signed-out', jim: null, mariam: 'model-missing', ghost: 'not-installed', x: 'weird' };
  assert.deepEqual(V.problemsFound(found, ['mariam', 'jim', 'yasser', 'x']), { mariam: 'model-missing', yasser: 'signed-out' });
  assert.deepEqual(Object.keys(V.problemsFound(found, ['mariam', 'jim', 'yasser'])), ['mariam', 'yasser']);
  assert.deepEqual(V.problemsFound(null, ['jim']), {});
  assert.deepEqual(V.problemsFound(undefined, ['jim']), {});
});

test('withoutProblems: «ابدأ من غيرهم» unticks the members with a problem', () => {
  assert.deepEqual(V.withoutProblems(['jim', 'yasser', 'pam', 'mariam'], { yasser: 'signed-out', mariam: 'model-missing' }), ['jim', 'pam']);
  assert.deepEqual(V.withoutProblems(['jim'], {}), ['jim']);
});

test('the reasons: the sheet\'s long words and the chip\'s short word, per kind', () => {
  assert.equal(V.problemReasonKey('signed-out'), 'mission.meeting.problem.signedOut');
  assert.equal(V.problemReasonKey('model-missing'), 'mission.meeting.problem.modelMissing');
  assert.equal(V.problemReasonKey('not-installed'), 'mission.meeting.problem.notInstalled');
  assert.equal(V.problemShortKey('signed-out'), 'chat.group.problem.signedOut');
  assert.equal(V.problemShortKey('model-missing'), 'chat.group.problem.modelMissing');
  assert.equal(V.problemShortKey('not-installed'), 'chat.group.problem.notInstalled');
});

test('memberChipText: a member with a recorded problem shows its short reason after the name; others the name', () => {
  const t = (key) => ({ 'chat.group.problem.signedOut': 'لوجين منتهي', 'chat.group.problem.notInstalled': 'مش متسطّب' }[key] ?? key);
  const rec = { members: MEMBERS, problems: { yasser: 'signed-out', 'hoda-2': 'not-installed' } };
  assert.equal(V.memberChipText(rec, 'yasser', t), 'Yasser · لوجين منتهي');
  assert.equal(V.memberChipText(rec, 'hoda-2', t), 'Hoda 2 · مش متسطّب');
  assert.equal(V.memberChipText(rec, 'mariam', t), 'Mariam');
  assert.equal(V.memberChipText({ members: MEMBERS }, 'yasser', t), 'Yasser', 'an old record has no problems');
  assert.equal(V.memberChipText(rec, 'ghost', t), 'ghost', 'an id no member has is itself');
  // A broken kind in a record is no reason.
  assert.equal(V.memberChipText({ members: MEMBERS, problems: { yasser: 'odd' } }, 'yasser', t), 'Yasser');
});

// — every locale —

const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'tr', 'zh-CN'];
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('every locale has the warning, its two buttons and both reasons per kind; the Arabic as given', () => {
  for (const loc of LOCALES) {
    const j = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`));
    const mm = j.mission.meeting;
    for (const k of ['problemsWarn', 'startWithout', 'startAll', 'checking']) assert.ok(typeof mm[k] === 'string' && mm[k].trim(), `${loc}: mission.meeting.${k}`);
    for (const k of ['signedOut', 'modelMissing', 'notInstalled']) {
      assert.ok(typeof mm.problem?.[k] === 'string' && mm.problem[k].trim(), `${loc}: mission.meeting.problem.${k}`);
      assert.ok(typeof j.chat.group.problem?.[k] === 'string' && j.chat.group.problem[k].trim(), `${loc}: chat.group.problem.${k}`);
    }
  }
  const ar = JSON.parse(read('src/renderer/src/i18n/locales/ar.json'));
  assert.equal(ar.mission.meeting.problem.signedOut, 'اللوجين منتهي — سجّل دخول تاني');
  assert.equal(ar.mission.meeting.problem.modelMissing, 'الموديل بتاعه مش موجود — غيّره');
  assert.equal(ar.mission.meeting.problem.notInstalled, 'المحرك مش متسطّب');
  assert.equal(ar.mission.meeting.startWithout, 'ابدأ من غيرهم');
  assert.equal(ar.mission.meeting.startAll, 'ابدأ بيهم كلهم');
  assert.equal(ar.chat.group.problem.signedOut, 'لوجين منتهي');
  assert.equal(ar.chat.group.problem.modelMissing, 'موديل مش موجود');
  assert.equal(ar.chat.group.problem.notInstalled, 'مش متسطّب');
});

// — the wiring —

test('meeting:health is handled in main, invoked from the preload, and both starts check before they start', () => {
  const ipc = read('src/main/ipc/meetingIpc.ts');
  assert.match(ipc, /ipcMain\.handle\('meeting:health'/);
  assert.match(ipc, /cleanProblems\(/, 'the start input\'s problems are checked in main');
  const part = read('src/preload/api/meeting.ts');
  assert.match(part, /meetingHealth: \(ids: string\[\]\)/);
  assert.match(part, /ipcRenderer\.invoke\('meeting:health', ids\)/);
  const index = read('src/main/index.ts');
  assert.match(index, /createMemberHealth\(\{/);
  const sheet = read('src/renderer/src/shell/MeetingSheet.tsx');
  assert.match(sheet, /checkMembers\(/);
  assert.match(sheet, /t\('mission\.meeting\.startWithout'\)/);
  assert.match(sheet, /t\('mission\.meeting\.startAll'\)/);
  assert.match(sheet, /problems/);
  // The chips take no press while the check runs, and an answer for members changed meanwhile is not used.
  assert.match(sheet, /<TeamChips agents=\{team\} members=\{members\} onToggle=\{toggle\} disabled=\{checking\} \/>/);
  assert.match(sheet, /if \(membersNow\.current\.join\('\\n'\) !== members\.join\('\\n'\)\) return;/);
  const conv = read('src/renderer/src/views/chat/GroupConversation.tsx');
  assert.match(conv, /checkMembers\(/);
  assert.match(conv, /memberChipText\(/, 'the chips show the recorded reason');
});
