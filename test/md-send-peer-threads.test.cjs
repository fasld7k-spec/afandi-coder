'use strict';

/**
 * md-send (shared/mdSendScript.ts) and direct coder/reviewer threads
 * (main/hive/peerThreads.ts, router.routeMessage), 9 Dec 2026.
 *
 * Agents hand-wrote outbox JSON and broke it with Windows backslashes; md-send
 * builds it with JSON.stringify and writes it atomically (`.tmp`, then rename).
 * Review loops went coder → god → reviewer → god → coder; a card's coder and
 * reviewer now mail each other directly, god gets a non-waking "[cc]" note, and
 * past PEER_ROUND_CAP messages on one card their mail goes to god instead.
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
const { PEER_ROUND_CAP } = loadTs('src/main/hive/peerThreads.ts');
const { wakesReceiver } = loadTs('src/shared/hiveNudge.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-send-peer-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'coder-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'rev-1', name: 'Pam', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'other-1', name: 'Stanley', provider: 'claude', cwd: home });
  const agentDir = (id) => path.join(home, 'hive', 'agents', id);
  return { home, hive, agentDir };
}

function mdSend(t, agentDir, args, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-send-bin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'md-send.cjs');
  fs.writeFileSync(script, MD_SEND_SCRIPT, 'utf8');
  return spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, AGENT_DIR: agentDir },
    encoding: 'utf8',
    input
  });
}

const drafts = (agentDir) => fs.readdirSync(path.join(agentDir, 'outbox')).filter((f) => !f.startsWith('.'));
const send = (agentDir, name, msg) => fs.writeFileSync(path.join(agentDir, 'outbox', name), JSON.stringify(msg), 'utf8');

test('md-send writes valid JSON with Windows paths and quotes, and the router delivers it', async (t) => {
  const { hive, agentDir } = await floor(t);
  const body = 'Fixed D:\\sayed afandy\\new\\tabs.ts and C:\\temp\\x.json; he said "done".\nLine two.';
  const bodyFile = path.join(agentDir('coder-1'), 'body.txt');
  fs.writeFileSync(bodyFile, '\ufeff' + body, 'utf8');
  const r = mdSend(t, agentDir('coder-1'), [
    '--to', 'god', '--act', 'inform', '--subject', 'paths  "quoted"', '--body-file', bodyFile,
    '--work', 'V53-1', '--conversation', 'conv-a', '--in-reply-to', 'm-1', '--decision', 'keep D:\\old'
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /queued inform to god \(work V53-1\)/);
  const files = drafts(agentDir('coder-1'));
  assert.equal(files.length, 1);
  assert.match(files[0], /\.json$/);
  const raw = fs.readFileSync(path.join(agentDir('coder-1'), 'outbox', files[0]), 'utf8');
  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed, {
    to: 'god', act: 'inform', subject: 'paths "quoted"', body,
    decision: 'keep D:\\old', work: 'V53-1', conversation: 'conv-a', in_reply_to: 'm-1'
  });

  assert.equal(hive.routeOnce(), 1);
  const got = hive.inbox('god-1');
  assert.equal(got.length, 1);
  assert.equal(got[0].body, body);
  assert.equal(got[0].decision, 'keep D:\\old');
  assert.equal(got[0].from, 'coder-1');
  assert.equal(got[0].work, 'V53-1');
  assert.equal(got[0].in_reply_to, 'm-1');
});

test('md-send reads the body from stdin and refuses bad input without writing', async (t) => {
  const { agentDir } = await floor(t);
  const dir = agentDir('coder-1');
  const ok = mdSend(t, dir, ['--to=rev-1', '--act=request', '--subject=review', '--body-file', '-'], 'from stdin \\ here');
  assert.equal(ok.status, 0, ok.stderr);
  const [file] = drafts(dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'outbox', file), 'utf8')).body, 'from stdin \\ here');
  fs.unlinkSync(path.join(dir, 'outbox', file));

  for (const args of [
    ['--act', 'inform', '--subject', 's'],
    ['--to', 'god', '--act', 'shout', '--subject', 's'],
    ['--to', 'god', '--act', 'inform'],
    ['--to', 'god', '--act', 'inform', '--subject', 's', '--body', 'a', '--body-file', 'b'],
    ['--to', 'god', '--act', 'inform', '--subject', 's', '--bogus', 'x']
  ]) {
    const r = mdSend(t, dir, args);
    assert.equal(r.status, 2, `${args.join(' ')} should fail: ${r.stdout}`);
    assert.match(r.stderr, /^md-send: /);
  }
  assert.deepEqual(drafts(dir), []);
});

test('the router leaves a .tmp draft alone until it is renamed', async (t) => {
  const { hive, agentDir } = await floor(t);
  const outbox = path.join(agentDir('coder-1'), 'outbox');
  fs.writeFileSync(path.join(outbox, 'half.json.tmp'), '{"to":"god","act":"inf', 'utf8');
  fs.writeFileSync(path.join(outbox, 'half.tmp'), '{"to":"god"', 'utf8');
  assert.equal(hive.routeOnce(), 0);
  assert.equal(fs.existsSync(path.join(outbox, 'half.json.tmp')), true);
  assert.equal(fs.existsSync(path.join(outbox, '.sent', 'bad-half.json.tmp')), false);
  assert.equal(hive.logTail(500).some((e) => e.kind === 'drop'), false);
  fs.writeFileSync(path.join(outbox, 'half.json.tmp'), JSON.stringify({ to: 'god', act: 'inform', subject: 'whole' }), 'utf8');
  fs.renameSync(path.join(outbox, 'half.json.tmp'), path.join(outbox, 'half.json'));
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('god-1')[0].subject, 'whole');
});

async function reviewFloor(t) {
  const f = await floor(t);
  f.hive.addTask({ id: 'card-a', title: 'Fix tabs', status: 'doing', dependsOn: [], priority: 1, createdAt: new Date().toISOString(), assignee: 'coder-1', coder: 'coder-1', reviewer: 'rev-1' });
  const card = f.hive.tasks().tasks.find((c) => c.title === 'Fix tabs');
  assert.ok(card, 'the card is on the board');
  return { ...f, key: card.id, alias: card.alias };
}

test('coder and reviewer mail each other directly; god gets a non-waking [cc] note', async (t) => {
  const { hive, agentDir, key } = await reviewFloor(t);
  send(agentDir('coder-1'), 'a.json', { to: 'rev-1', act: 'request', subject: 'please review', body: 'diff in D:/x', work: key });
  assert.equal(hive.routeOnce(), 1);
  const rev = hive.inbox('rev-1');
  assert.equal(rev.length, 1);
  assert.equal(rev[0].subject, 'please review');
  assert.equal(rev[0].act, 'request');
  const god = hive.inbox('god-1');
  assert.equal(god.length, 1);
  assert.equal(god[0].subject, '[cc] please review');
  assert.equal(god[0].act, 'note');
  assert.equal(god[0].requires_reply, false);
  assert.equal(god[0].from, 'coder-1');
  assert.equal(god[0].id, `${rev[0].id}-cc`);
  assert.equal(wakesReceiver(god[0]), false, 'a fresh [cc] note does not wake god');
  const cc = hive.logTail(500).filter((e) => e.kind === 'peer-cc');
  assert.equal(cc.length, 1);
  assert.equal(cc[0].work, key);

  // The reply the other way is a peer message too.
  send(agentDir('rev-1'), 'b.json', { to: 'coder-1', act: 'inform', subject: 'two findings', work: key });
  hive.routeOnce();
  assert.equal(hive.inbox('coder-1').length, 1);
  assert.equal(hive.inbox('god-1').filter((m) => m.subject === '[cc] two findings').length, 1);
});

test('no cc for mail without the card key, for a third agent, or for a card with no pair', async (t) => {
  const { hive, agentDir, key } = await reviewFloor(t);
  hive.addTask({ id: 'card-b', title: 'Solo', status: 'doing', dependsOn: [], priority: 1, createdAt: new Date().toISOString(), coder: 'coder-1' });
  const solo = hive.tasks().tasks.find((c) => c.title === 'Solo').id;
  send(agentDir('coder-1'), '1.json', { to: 'rev-1', act: 'inform', subject: 'no work' });
  send(agentDir('coder-1'), '2.json', { to: 'rev-1', act: 'inform', subject: 'other work', work: 'PR-9' });
  send(agentDir('other-1'), '3.json', { to: 'rev-1', act: 'inform', subject: 'not the pair', work: key });
  send(agentDir('coder-1'), '4.json', { to: 'rev-1', act: 'inform', subject: 'solo card', work: solo });
  assert.equal(hive.routeOnce(), 4);
  assert.equal(hive.inbox('rev-1').length, 4);
  assert.deepEqual(hive.inbox('god-1'), []);
});

test('the card alias also names the thread', async (t) => {
  const { hive, agentDir, key, alias } = await reviewFloor(t);
  if (!alias || alias === key) return; // keyed under its own id: nothing to test
  send(agentDir('coder-1'), 'a.json', { to: 'rev-1', act: 'request', subject: 'by alias', work: alias });
  hive.routeOnce();
  assert.equal(hive.inbox('god-1')[0].subject, '[cc] by alias');
});

test(`after ${PEER_ROUND_CAP} messages on one card the pair's mail goes to god; god's mail resets it`, async (t) => {
  const { hive, agentDir, key } = await reviewFloor(t);
  for (let i = 1; i <= PEER_ROUND_CAP; i++) {
    const from = i % 2 ? 'coder-1' : 'rev-1';
    const to = i % 2 ? 'rev-1' : 'coder-1';
    send(agentDir(from), `r${i}.json`, { to, act: 'inform', subject: `round ${i}`, work: key });
    hive.routeOnce();
  }
  assert.equal(hive.inbox('rev-1').length + hive.inbox('coder-1').length, PEER_ROUND_CAP);
  assert.equal(hive.inbox('god-1').filter((m) => m.subject.startsWith('[cc]')).length, PEER_ROUND_CAP);

  send(agentDir('coder-1'), 'over.json', { to: 'rev-1', act: 'request', subject: 'again?', work: key });
  hive.routeOnce();
  assert.equal(hive.inbox('rev-1').some((m) => m.subject.includes('again?')), false, 'the peer does not get it');
  const held = hive.inbox('god-1').filter((m) => m.subject.startsWith('[round cap'));
  assert.equal(held.length, 1);
  assert.match(held[0].subject, new RegExp(`^\\[round cap: coder-1 and rev-1 passed ${PEER_ROUND_CAP} messages on ${key}; this was for rev-1, step in\\] again\\?$`));
  assert.equal(held[0].act, 'request', 'it still asks god for an answer');
  assert.equal(wakesReceiver(held[0]), true);
  const capLog = hive.logTail(500).filter((e) => e.kind === 'peer-round-cap');
  assert.equal(capLog.length, 1);
  assert.equal(capLog[0].round, PEER_ROUND_CAP + 1);

  // God steps in on the card: the pair may go on.
  send(agentDir('god-1'), 'g.json', { to: 'coder-1', act: 'inform', subject: 'settled: do X', work: key });
  hive.routeOnce();
  send(agentDir('coder-1'), 'after.json', { to: 'rev-1', act: 'request', subject: 'X done, review', work: key });
  hive.routeOnce();
  assert.equal(hive.inbox('rev-1').some((m) => m.subject === 'X done, review'), true);
});

test('the protocol and the prompts teach md-send and peer threads', () => {
  const { PROTOCOL_MD } = loadTs('src/main/hive/docs.ts');
  assert.match(PROTOCOL_MD, /\*\*Use `md-send`\*\*/);
  assert.match(PROTOCOL_MD, /## Reviews: coder and reviewer talk directly/);
  assert.match(PROTOCOL_MD, /`\[cc\]`/);
  const prompt = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive/agentPrompt.ts'), 'utf8');
  assert.match(prompt, /Set "coder" and "reviewer" \(agent ids\) on the card/);
  assert.match(prompt, /3\. To message an agent, run \\`md-send/);
  const shims = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive/runtimeShims.ts'), 'utf8');
  assert.match(shims, /\['md-send', MD_SEND_SCRIPT\]/);
});
