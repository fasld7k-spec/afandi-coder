'use strict';

/**
 * Opinion meeting, task 2: md-send's meeting flags (shared/mdSendScript.ts) and
 * the `meeting` field on hive mail (main/hive/router.ts normalize), 10 Dec 2026.
 *
 * `md-send --meeting <id>` with exactly one of --opinion, --votes <n,n|none>,
 * --recommendation tags a reply to a meeting; --to, --act and --subject then
 * default to god, inform and "Meeting <id>". normalize keeps the tag only when
 * cleanMeetingTag (shared/meeting.ts) accepts it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { MD_SEND_SCRIPT } = loadTs('src/shared/mdSendScript.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-md-send-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'coder-1', name: 'Jim', provider: 'claude', cwd: home });
  const agentDir = (id) => path.join(home, 'hive', 'agents', id);
  return { home, hive, agentDir };
}

function mdSend(t, agentDir, args, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-md-send-bin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'md-send.cjs');
  fs.writeFileSync(script, MD_SEND_SCRIPT, 'utf8');
  return spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, AGENT_DIR: agentDir },
    encoding: 'utf8',
    input
  });
}

const outboxDir = (agentDir) => path.join(agentDir, 'outbox');
const drafts = (agentDir) => (fs.existsSync(outboxDir(agentDir)) ? fs.readdirSync(outboxDir(agentDir)).filter((f) => !f.startsWith('.')) : []);
function takeOnly(agentDir) {
  const files = drafts(agentDir);
  assert.equal(files.length, 1);
  const file = path.join(outboxDir(agentDir), files[0]);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.unlinkSync(file);
  return parsed;
}

test('md-send --meeting --opinion writes the tag with defaults', async (t) => {
  const { hive, agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const r = mdSend(t, dir, ['--meeting', 'MT-AB12', '--opinion', '--body', 'Use a queue.']);
  assert.equal(r.status, 0, r.stderr);
  const files = drafts(dir);
  assert.equal(files.length, 1);
  const parsed = JSON.parse(fs.readFileSync(path.join(outboxDir(dir), files[0]), 'utf8'));
  assert.equal(parsed.to, 'god');
  assert.equal(parsed.act, 'inform');
  assert.equal(parsed.subject, 'Meeting MT-AB12');
  assert.equal(parsed.body, 'Use a queue.');
  assert.deepEqual(parsed.meeting, { id: 'MT-AB12', kind: 'opinion' });

  // The router carries the tag into god's inbox.
  assert.equal(hive.routeOnce(), 1);
  const got = hive.inbox('god-1');
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].meeting, { id: 'MT-AB12', kind: 'opinion' });

  // Given flags still win over the defaults; --recommendation is a kind too.
  const r2 = mdSend(t, dir, ['--meeting', 'MT-AB12', '--recommendation', '--to', 'human', '--act', 'propose', '--subject', 'my pick']);
  assert.equal(r2.status, 0, r2.stderr);
  const p2 = takeOnly(dir);
  assert.equal(p2.to, 'human');
  assert.equal(p2.act, 'propose');
  assert.equal(p2.subject, 'my pick');
  assert.deepEqual(p2.meeting, { id: 'MT-AB12', kind: 'recommendation' });
});

test('md-send --votes reads a list and none', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const r = mdSend(t, dir, ['--meeting', 'MT-AB12', '--votes', '3,1']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(takeOnly(dir).meeting, { id: 'MT-AB12', kind: 'votes', votes: [1, 3] });

  const none = mdSend(t, dir, ['--meeting', 'MT-AB12', '--votes', 'none']);
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(takeOnly(dir).meeting, { id: 'MT-AB12', kind: 'votes', votes: [] });

  const eq = mdSend(t, dir, ['--meeting=MT-AB12', '--votes=2, 2 ,5']);
  assert.equal(eq.status, 0, eq.stderr);
  assert.deepEqual(takeOnly(dir).meeting, { id: 'MT-AB12', kind: 'votes', votes: [2, 5] });
});

test('md-send refuses bad meeting flags', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  for (const args of [
    ['--opinion'],
    ['--to', 'god', '--act', 'inform', '--subject', 's', '--votes', '1'],
    ['--meeting', 'MT-AB12'],
    ['--meeting', 'MT-AB12', '--opinion', '--recommendation'],
    ['--meeting', 'MT-AB12', '--opinion', '--votes', '1'],
    ['--meeting', 'MT-AB12', '--opinion', '--opinion'],
    ['--meeting', 'MT-AB12', '--votes', 'a,b'],
    ['--meeting', 'MT-AB12', '--votes', '0'],
    ['--meeting', 'MT-AB12', '--votes', '1,,2'],
    ['--meeting', 'MT-AB12', '--votes', ''],
    ['--meeting', '../x', '--opinion'],
    ['--meeting', 'mt-ab12', '--opinion']
  ]) {
    const r = mdSend(t, dir, args);
    assert.equal(r.status, 2, `${args.join(' ')} should fail: ${r.stdout}`);
    assert.match(r.stderr, /^md-send: /);
  }
  assert.deepEqual(drafts(dir), []);
});

test('the usage text names the meeting flags on one line', async (t) => {
  const { agentDir } = await floor(t);
  const r = mdSend(t, agentDir('coder-1'), ['--help']);
  assert.equal(r.status, 0);
  const lines = r.stdout.split('\n').filter((l) => l.includes('--meeting'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /--opinion/);
  assert.match(lines[0], /--votes <n,n\|none>/);
  assert.match(lines[0], /--recommendation/);
});

test('normalize keeps a valid meeting tag and drops a bad one', async (t) => {
  const { hive } = await floor(t);
  assert.deepEqual(hive.normalize({ meeting: { id: 'MT-AB12', kind: 'opinion' } }, 'x').meeting, { id: 'MT-AB12', kind: 'opinion' });
  assert.deepEqual(hive.normalize({ meeting: { id: 'MT-AB12', kind: 'votes', votes: [3, 1, 3] } }, 'x').meeting, { id: 'MT-AB12', kind: 'votes', votes: [1, 3] });
  assert.deepEqual(hive.normalize({ meeting: { id: 'MT-AB12', kind: 'opinion', votes: [1] } }, 'x').meeting, { id: 'MT-AB12', kind: 'opinion' });
  for (const meeting of [
    { id: '../x', kind: 'opinion' },
    { id: 'MT-AB12', kind: 'shout' },
    { id: 'MT-AB12', kind: 'votes' },
    { id: 'MT-AB12', kind: 'votes', votes: [0] },
    'MT-AB12',
    null
  ]) {
    const msg = hive.normalize({ meeting }, 'x');
    assert.equal('meeting' in msg, false, `${JSON.stringify(meeting)} should be dropped`);
  }
  assert.equal('meeting' in hive.normalize({}, 'x'), false);
});

// — Secretary task 3 (11 Dec 2026): --research and --ask-secretary, the research flag and the `record` recipient. —

test('md-send --meeting --research reads the paper from stdin', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const r = mdSend(t, dir, ['--meeting', 'MT-AB12', '--research', '--body-file', '-'], '## Facts\nA queue.\n## Sources\n1. x\n');
  assert.equal(r.status, 0, r.stderr);
  const p = takeOnly(dir);
  assert.deepEqual(p.meeting, { id: 'MT-AB12', kind: 'research' });
  assert.equal(p.to, 'god');
  assert.equal(p.act, 'inform');
  assert.equal(p.subject, 'Meeting MT-AB12');
  assert.equal(p.body, '## Facts\nA queue.\n## Sources\n1. x\n');
  assert.equal('research' in p, false, 'a meeting paper is tagged by its meeting kind, not the save flag');
});

test('md-send --meeting --ask-secretary needs a question', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const r = mdSend(t, dir, ['--meeting', 'MT-AB12', '--ask-secretary', '--body', 'Who runs it in production?']);
  assert.equal(r.status, 0, r.stderr);
  const p = takeOnly(dir);
  assert.deepEqual(p.meeting, { id: 'MT-AB12', kind: 'ask-secretary' });
  assert.equal(p.to, 'god');
  assert.equal(p.act, 'inform');
  assert.equal(p.subject, 'Meeting MT-AB12');
  assert.equal(p.body, 'Who runs it in production?');

  // A question with quotes may come through --body-file too.
  const f = mdSend(t, dir, ['--meeting', 'MT-AB12', '--ask-secretary', '--body-file', '-'], 'Is "x" maintained?\n');
  assert.equal(f.status, 0, f.stderr);
  assert.equal(takeOnly(dir).body, 'Is "x" maintained?\n');

  for (const args of [
    ['--meeting', 'MT-AB12', '--ask-secretary'],
    ['--meeting', 'MT-AB12', '--ask-secretary', '--body', ''],
    ['--meeting', 'MT-AB12', '--ask-secretary', '--body', '   ']
  ]) {
    const bad = mdSend(t, dir, args);
    assert.equal(bad.status, 2, `${args.join(' ')} should fail: ${bad.stdout}`);
    assert.match(bad.stderr, /^md-send: --ask-secretary needs a question/);
  }
  const empty = mdSend(t, dir, ['--meeting', 'MT-AB12', '--ask-secretary', '--body-file', '-'], '  \n');
  assert.equal(empty.status, 2);
  assert.deepEqual(drafts(dir), []);
});

test('md-send refuses bad research and ask-secretary flags', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const cases = [
    [['--research', '--opinion'], /--opinion needs --meeting/],
    [['--meeting', 'MT-AB12', '--research', '--opinion'], /exactly one of/],
    [['--meeting', 'MT-AB12', '--research', '--ask-secretary', '--body', 'q'], /exactly one of/],
    [['--meeting', 'MT-AB12', '--research', '--research'], /--research given twice/],
    [['--ask-secretary', '--body', 'q'], /^md-send: --ask-secretary needs --meeting <id>\n/],
    [['--research', '--subject', 'x', '--body', 'y'], /--research needs --work/],
    [['--research', '--work', '  ', '--subject', 'x', '--body', 'y'], /--research needs --work/],
    [['--research', '--work', 'p1', '--body', 'y'], /--subject is required/]
  ];
  for (const [args, why] of cases) {
    const r = mdSend(t, dir, args);
    assert.equal(r.status, 2, `${args.join(' ')} should fail: ${r.stdout}`);
    assert.match(r.stderr, why, args.join(' '));
  }
  assert.deepEqual(drafts(dir), []);
});

test('md-send --research without a meeting saves to the record or is delivered', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const r = mdSend(t, dir, ['--research', '--work', 'p1', '--subject', 'x', '--body', 'y']);
  assert.equal(r.status, 0, r.stderr);
  const p = takeOnly(dir);
  assert.equal(p.to, 'record');
  assert.equal(p.research, true);
  assert.equal(p.work, 'p1');
  assert.equal(p.act, 'inform');
  assert.equal(p.subject, 'x');
  assert.equal(p.body, 'y');
  assert.equal('meeting' in p, false);

  const office = mdSend(t, dir, ['--research', '--work', 'office', '--subject', 'Queues compared', '--body-file', '-'], 'paper');
  assert.equal(office.status, 0, office.stderr);
  const o = takeOnly(dir);
  assert.equal(o.work, 'office');
  assert.equal(o.to, 'record');

  // With --to it goes as usual mail, still flagged.
  const sent = mdSend(t, dir, ['--research', '--work', 'p1', '--to', 'god', '--act', 'done', '--subject', 'x', '--body', 'y']);
  assert.equal(sent.status, 0, sent.stderr);
  const s = takeOnly(dir);
  assert.equal(s.to, 'god');
  assert.equal(s.act, 'done');
  assert.equal(s.research, true);
});

test('the usage text names the research forms', async (t) => {
  const { agentDir } = await floor(t);
  const r = mdSend(t, agentDir('coder-1'), ['--help']);
  assert.equal(r.status, 0);
  const meetingLine = r.stdout.split('\n').find((l) => l.includes('--meeting'));
  assert.match(meetingLine, /--research/);
  assert.match(meetingLine, /--ask-secretary/);
  assert.ok(r.stdout.split('\n').some((l) => !l.includes('--meeting') && /--research/.test(l) && /--work/.test(l) && /record/.test(l)));
  // The header comment lists them too.
  const header = MD_SEND_SCRIPT.slice(0, MD_SEND_SCRIPT.indexOf('*/'));
  assert.match(header, /--ask-secretary/);
  assert.match(header, /--research --work/);
});

test('normalize keeps research only when it is true', async (t) => {
  const { hive } = await floor(t);
  assert.equal(hive.normalize({ research: true }, 'x').research, true);
  for (const research of ['yes', 'true', 1, false, null, {}]) {
    assert.equal('research' in hive.normalize({ research }, 'x'), false, `${JSON.stringify(research)} should be dropped`);
  }
  assert.equal('research' in hive.normalize({}, 'x'), false);
  const rec = hive.normalize({ to: 'record', research: true }, 'x');
  assert.equal(rec.to, 'record');
  assert.equal(rec.research, true);
});

test('mail to record without the research flag is refused as an unknown recipient', async (t) => {
  const { hive, agentDir } = await floor(t);
  // Even an agent that happens to be called "record" never receives it.
  await hive.ensureAgent({ id: 'record', name: 'Rec', provider: 'claude', cwd: hive.root() });
  const dir = agentDir('coder-1');
  const r = mdSend(t, dir, ['--to', 'record', '--act', 'inform', '--subject', 'keep this', '--body', 'b']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('record').length, 0);
  const drops = hive.logTail(200).filter((e) => e.kind === 'drop' && e.reason === 'no-inbox');
  assert.equal(drops.length, 1);
  assert.equal(drops[0].to, 'record');
  const god = hive.inbox('god-1');
  assert.equal(god.length, 1);
  assert.match(god[0].subject, /^\[undeliverable — no agent "record"/);
  const msg = hive.logTail(200).find((e) => e.kind === 'message');
  assert.deepEqual(msg.delivered, []);
});
