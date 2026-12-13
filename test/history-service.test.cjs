'use strict';

// HistoryService feeds the chat pane: it finds an agent's Claude transcript
// from its id alone and pages it. These pin the Arabic round trip, the follow
// read, and the guard that refuses a hook path outside Claude's own folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HistoryService } = loadTs('src/main/historyService.ts');
const { projectDir } = loadTs('src/main/transcript.ts');

const ARABIC = 'تمّ الأمرُ بنجاحٍ، والملفُّ README.md جاهزٌ.';
const SID = 'abc123-session';

const line = (rec) => JSON.stringify(rec) + '\n';
const reply = (text) => line({ type: 'assistant', timestamp: '2026-12-08T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text }] } });

/** A throwaway home (os.homedir() reads USERPROFILE on Windows, HOME elsewhere)
 *  and CLAUDE_CONFIG_DIR, so no case touches the real ~/.claude. */
function withHome(run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-history-'));
  const homeEnv = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const prev = { home: process.env[homeEnv], cfg: process.env.CLAUDE_CONFIG_DIR };
  process.env[homeEnv] = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, 'cfg');
  try {
    return run(home);
  } finally {
    if (prev.home === undefined) delete process.env[homeEnv]; else process.env[homeEnv] = prev.home;
    if (prev.cfg === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev.cfg;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function service(facts, hookPath) {
  return new HistoryService({
    agent: (id) => (id === 'a1' ? facts : null),
    transcriptPath: () => hookPath,
    codexHomeFor: () => null,
    geminiHome: () => os.tmpdir()
  });
}

test('page() returns the Arabic reply from the session file', () => {
  withHome((home) => {
    const cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    const dir = projectDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${SID}.jsonl`), reply(ARABIC), 'utf8');

    const page = service({ provider: 'claude', cwd, sessionId: SID }).page({ agentId: 'a1' });
    assert.equal(page.ok, true);
    assert.equal(page.provider, 'claude');
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].kind, 'assistant');
    assert.equal(page.items[0].text, ARABIC);
  });
});

test('a follow read returns only what was appended', () => {
  withHome((home) => {
    const cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    const dir = projectDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${SID}.jsonl`);
    fs.writeFileSync(file, reply('الأول'), 'utf8');

    const svc = service({ provider: 'claude', cwd, sessionId: SID });
    const first = svc.page({ agentId: 'a1' });
    assert.equal(first.ok, true);
    fs.appendFileSync(file, reply('الثاني'), 'utf8');
    const next = svc.page({ agentId: 'a1', after: first.end });
    assert.equal(next.ok, true);
    assert.deepEqual(next.items.map((i) => i.text), ['الثاني']);
  });
});

test('a hook path inside CLAUDE_CONFIG_DIR/projects is used', () => {
  withHome((home) => {
    const dir = path.join(home, 'cfg', 'projects', 'x');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'hooked.jsonl');
    fs.writeFileSync(file, reply(ARABIC), 'utf8');
    const page = service({ provider: 'claude' }, file).page({ agentId: 'a1' });
    assert.equal(page.ok, true);
    assert.equal(page.items[0].text, ARABIC);
  });
});

test('a hook path outside Claude\'s projects folders is refused', () => {
  withHome((home) => {
    const elsewhere = path.join(home, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    const file = path.join(elsewhere, 'planted.jsonl');
    fs.writeFileSync(file, reply('should not be read'), 'utf8');
    const page = service({ provider: 'claude' }, file).page({ agentId: 'a1' });
    assert.deepEqual(page, { ok: false, reason: 'no-transcript' });
  });
});

test('an engine with no reader says so', () => {
  const page = service({ provider: 'opencode' }).page({ agentId: 'a1' });
  assert.deepEqual(page, { ok: false, reason: 'unsupported-provider' });
});
