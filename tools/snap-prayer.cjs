#!/usr/bin/env node
/**
 * snap-screens: screenshots of the Mission Control shell for design review.
 *
 *   npm run build            (once; this script runs the BUILT app in out/)
 *   npm run snap -- <outDir> [options]
 *   node tools/snap-screens.cjs <outDir> [options]
 *
 * It starts the app from out/ with a throwaway user data folder and a tiny
 * demo hive (3 agents, 4 cards one of them holding an open question for the
 * person, 1 project), config.layout = 'mission', no orchestrator (MD_NO_GOD),
 * and drives the window over the Chrome DevTools Protocol
 * (--remote-debugging-port, dev builds only). For every view
 * (floor, board, inbox, chat, projects, fleet, journal, palette, settings) and every
 * language x theme (ar/en x light/dark) it writes <view>-<lang>-<theme>.png
 * into <outDir>, plus manifest.json with what worked and what did not.
 *
 * No new dependencies: the electron binary in node_modules, and `ws` (already
 * in node_modules through other packages) or Node's global WebSocket.
 *
 * Nothing it makes outlives the run unless --keep is given: the temp folder
 * (user data + demo hive) is deleted and the electron tree is killed.
 * No agent terminal is started: the demo agents are roster entries with no
 * terminal (the floor's own "synthetic" agents), and the orchestrator is off.
 *
 * Options (see tools/snap-screens.md for the headless notes):
 *   --views a,b,c     subset of floor,board,inbox,chat,projects,fleet,journal,machines,palette,settings
 *                     (chat opens the manager's conversation; a demo chat log is seeded for every seat)
 *   --langs ar,en     languages (any code the app offers)
 *   --themes light,dark
 *   --size 1440x900   viewport in CSS px (device scale factor 1)
 *   --scale 1         device scale factor
 *   --settle 3500     ms to wait after each load before the capture
 *   --timeout 120000  ms to wait for the first window
 *   --port 9333       remote debugging port
 *   --digits latin|arabic   config.digits for the run
 *   --headless        flags for a host with no GPU / no signed in desktop
 *   --offscreen       experimental: force webPreferences.offscreen on every window
 *   --keep            keep the temp folder (path printed) for inspection
 *   --verbose         print the app's own console output
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const ALL_VIEWS = ['floor', 'board', 'inbox', 'chat', 'projects', 'fleet', 'journal', 'machines', 'palette', 'settings'];
/** Views that are an overlay over another view, and the view under it. */
const OVERLAY_BASE = { palette: 'floor', settings: 'floor' };
/** The conversation the chat view opens: the manager's seat (src/main/managerSwap.ts GOD_SEAT). */
const CHAT_OPEN = 'god';

// ─── arguments ──────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = {
    out: null,
    views: ALL_VIEWS.slice(),
    langs: ['ar', 'en'],
    themes: ['light', 'dark'],
    width: 1440,
    height: 900,
    scale: 1,
    settle: 3500,
    timeout: 120000,
    port: 9333,
    digits: null,
    headless: false,
    offscreen: false,
    keep: false,
    verbose: false
  };
  const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const name = a.startsWith('--') ? (eq > 0 ? a.slice(2, eq) : a.slice(2)) : null;
    const value = () => (eq > 0 ? a.slice(eq + 1) : argv[++i]);
    if (!name) { if (!opts.out) opts.out = a; else throw new Error(`unexpected argument: ${a}`); continue; }
    switch (name) {
      case 'views': opts.views = list(value()); break;
      case 'langs': opts.langs = list(value()); break;
      case 'themes': opts.themes = list(value()); break;
      case 'size': {
        const m = /^(\d+)x(\d+)$/.exec(String(value()));
        if (!m) throw new Error('--size wants WIDTHxHEIGHT, e.g. 1440x900');
        opts.width = Number(m[1]); opts.height = Number(m[2]);
        break;
      }
      case 'scale': opts.scale = Number(value()) || 1; break;
      case 'settle': opts.settle = Number(value()) || 0; break;
      case 'timeout': opts.timeout = Number(value()) || opts.timeout; break;
      case 'port': opts.port = Number(value()) || opts.port; break;
      case 'digits': {
        const d = String(value());
        if (d !== 'latin' && d !== 'arabic') throw new Error('--digits wants latin or arabic');
        opts.digits = d;
        break;
      }
      case 'headless': opts.headless = true; break;
      case 'offscreen': opts.offscreen = true; break;
      case 'keep': opts.keep = true; break;
      case 'verbose': opts.verbose = true; break;
      case 'help': opts.help = true; break;
      default: throw new Error(`unknown option --${name}`);
    }
  }
  for (const v of opts.views) if (!ALL_VIEWS.includes(v)) throw new Error(`unknown view "${v}" (known: ${ALL_VIEWS.join(', ')})`);
  for (const t of opts.themes) if (t !== 'light' && t !== 'dark') throw new Error(`unknown theme "${t}"`);
  return opts;
}

// ─── small helpers ──────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[snap]', ...a);

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${ms} ms: ${what}`)), ms); })
  ]);
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('http timeout')));
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
}

// ─── the demo hive ──────────────────────────────────────────────────────────

/** Writes the user data folder (config.json) and a harness home with a hive. */
function makeDemo(tmp, opts) {
  const userData = path.join(tmp, 'userData');
  const home = path.join(tmp, 'home');
  const hive = path.join(home, 'hive');
  const workspace = path.join(tmp, 'workspace');
  for (const d of [userData, hive, workspace]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'README.md'), '# Demo workspace\n\nMade by tools/snap-screens.cjs.\n', 'utf8');

  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const H = 3600000;

  // src/main/config.ts HarnessConfig; readConfig fills every missing key.
  const config = {
    onboardingComplete: true,
    audience: 'technical',
    harnessHome: home,
    recentHives: [home],
    openLastHiveOnLaunch: true,
    registeredRepos: [workspace],
    layout: 'mission',
    semanticMemory: false,
    notifications: false,
    reflectEnabled: false,
    multiWindow: false,
    missions: [],
    // prayer check: the adhan plays (its path is exercised) but silently on the PC running the check
    prayer: { volume: 0 }
  };
  if (opts.digits) config.digits = opts.digits;
  if (opts.headless) config.graphicsMode = 'cpu';
  writeJson(path.join(userData, 'config.json'), config);

  const agents = [
    { id: 'a-mona', name: 'Mona', character: 'pam', accent: 'mint', role: 'Frontend: the landing page and its Arabic layout', status: 'working', action: 'editing hero.tsx' },
    { id: 'a-karim', name: 'Karim', character: 'jim', accent: 'sky', role: 'Backend: the sign-up API and its tests', status: 'waiting', action: 'waiting for an answer' },
    { id: 'a-salma', name: 'Salma', character: 'angela', accent: 'lilac', role: 'Reviewer: reads every change before it lands', status: 'idle', action: '' },
    { id: 'a-omar', name: 'Omar', character: 'kevin', accent: 'mint', role: 'Data: the reports', status: 'working', action: 'editing report.sql' },
    { id: 'a-hoda', name: 'Hoda', character: 'phyllis', accent: 'sky', role: 'Docs: the help pages', status: 'idle', action: '' },
    { id: 'a-tarek', name: 'Tarek', character: 'stanley', accent: 'lilac', role: 'QA: the test runs', status: 'working', action: 'running tests' }
  ];

  // The manager's seat (GOD_SEAT): a registry and roster row only. The run
  // starts with MD_NO_GOD, so no session is booted for it; the chat pins it on top.
  const god = { id: 'god', name: 'Sayed', character: 'michael', accent: 'lemon', role: 'Manager: splits the work and checks it', status: 'idle', action: '', isGod: true };

  // src/main/hive/types.ts Registry.
  writeJson(path.join(hive, 'registry.json'), {
    godId: god.id,
    archivedMeaning: 'person',
    agents: Object.fromEntries([god, ...agents].map((a) => [a.id, {
      id: a.id, name: a.name, provider: 'claude', role: a.role, cwd: a.isGod ? home : workspace, cwdValid: true,
      status: a.status === 'working' ? 'working' : 'idle', lastSeen: now - 60000,
      character: a.character, accent: a.accent, ...(a.isGod ? { isGod: true } : {})
    }]))
  });

  writeChatLogs(userData, now);

  // src/main/hive/types.ts HiveTask; the app keys the ids on first read.
  writeJson(path.join(hive, 'tasks.json'), {
    tasks: [
      { id: 'demo-1', title: 'Landing page hero in Arabic and English', description: 'RTL first, then mirror for English.', assignee: 'a-mona', status: 'doing', dependsOn: [], priority: 1, createdAt: iso(5 * H) },
      { id: 'demo-2', title: 'Sign-up API: rate limit per address', assignee: 'a-karim', status: 'blocked', dependsOn: [], priority: 1, createdAt: iso(4 * H),
        humanQA: [{
          q: 'How many sign-up tries per hour should one address get?',
          askedAt: iso(0.5 * H), from: 'a-karim',
          options: [{ label: '5 per hour', detail: 'Strict; stops most abuse.' }, { label: '20 per hour', detail: 'Friendlier for shared offices.' }],
          recommended: 0
        }] },
      { id: 'demo-3', title: 'مراجعة نص صفحة الأسعار', assignee: 'a-salma', status: 'todo', dependsOn: ['demo-1'], priority: 2, createdAt: iso(3 * H) },
      { id: 'demo-4', title: 'Set up the staging deploy', assignee: 'a-karim', status: 'done', dependsOn: [], priority: 2, createdAt: iso(26 * H), result: 'Staging deploys on every merge to main.' }
    ]
  });

  // src/shared/projects.ts ProjectsFile.
  writeJson(path.join(hive, 'projects.json'), {
    projects: [{
      id: 'p-relaunch', name: 'Website relaunch', goal: 'Ship the new bilingual site with sign-up by the end of the month.',
      cwd: workspace, members: agents.map((a) => a.id), color: 'sky', createdAt: iso(48 * H), updatedAt: iso(H)
    }]
  });

  fs.writeFileSync(path.join(hive, 'log.jsonl'), [
    { ts: now - 3 * H, kind: 'spawn', agentId: 'a-mona' },
    { ts: now - 2 * H, kind: 'task-done', agentId: 'a-karim', taskId: 'demo-4' }
  ].map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

  // src/main/roster.ts RosterSnapshot. Agents with no ptyId are kept as they
  // are by reconcileWithLivePtys (synthetic agents), so nothing is spawned.
  writeJson(path.join(home, 'roster.json'), {
    version: 1,
    savedAt: new Date(now).toISOString(),
    agents: [god, ...agents].map((a) => ({
      id: a.id, name: a.name, character: a.character, accent: a.accent, description: a.role,
      project: a.isGod ? 'hive' : path.basename(workspace), tmuxTarget: '', cwd: a.isGod ? home : workspace,
      status: a.status, action: a.action, progress: a.status === 'working' ? 0.4 : 0,
      provider: 'claude', command: 'claude', model: 'claude-opus-5-5', ...(a.isGod ? { isGod: true } : {})
    })),
    archived: [],
    restorable: [],
    queues: {},
    selectedId: null
  });

  return { userData, home, hive, workspace };
}

/**
 * The chat view's logs (src/main/chatLogStore.ts): `<userData>/chat/<agentId>.jsonl`,
 * one ChatEntry (src/shared/chatLog.ts) per line, and read.json (last-read times).
 * Yesterday and today, so the day lines show. Karim's newest finish is left
 * unread (his badge); the other seats are read up to their newest entry.
 */
function writeChatLogs(userData, now) {
  const M = 60000;
  const H = 60 * M;
  const d = new Date(now);
  // 09:00 today, or a little over an hour ago when it is not 10:00 yet, so "today" stays today.
  const morning = Math.min(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9).getTime(), now - 65 * M);
  const yesterday = morning - 20 * H;
  const facts = (edits, commands, reads, other = 0) => ({ edits, commands, reads, other });
  const logs = {
    god: [
      { kind: 'owner', id: 'g1', at: yesterday, text: 'Plan the relaunch for this week: landing page, sign-up, review.', sendId: 'snap-send-1' },
      { kind: 'finish', id: 'g2', at: yesterday + 6 * M, words: 'Split it into three cards: Mona takes the hero, Karim the sign-up API, Salma reviews both before they land.', tools: facts(0, 2, 4, 3) },
      { kind: 'system', id: 'g3', at: morning - 10 * M, what: 'compacted' },
      { kind: 'start', id: 'g4', at: morning, origin: { kind: 'mail', from: 'a-karim', subject: 'Rate limit: 5 or 20 an hour?' } },
      { kind: 'finish', id: 'g5', at: morning + 3 * M, words: 'Asked you on the board: Karim needs the sign-up rate limit. I recommend 5 an hour.', tools: facts(0, 1, 2, 1) },
      { kind: 'owner', id: 'g6', at: now - 50 * M, text: 'Take 5 an hour. And tell Mona the Arabic hero comes first.', sendId: 'snap-send-2' },
      { kind: 'finish', id: 'g7', at: now - 44 * M, words: '**Done** · told Karim 5 an hour; Mona starts with the Arabic hero.', tools: facts(0, 2, 1, 2) },
      { kind: 'owner', id: 'g8', at: now - 3 * M, text: 'خلّي سلمى تراجع صفحة الأسعار النهارده', sendId: 'snap-send-3' }
    ],
    'a-mona': [
      { kind: 'start', id: 'm1', at: morning + 20 * M, origin: { kind: 'order', from: 'god', subject: 'Landing page hero: Arabic first' } },
      { kind: 'finish', id: 'm2', at: morning + 95 * M, words: 'The Arabic hero is in: headline, the sign-up button and the mirrored layout. English next.', tools: facts(4, 3, 9) }
    ],
    'a-karim': [
      { kind: 'start', id: 'k1', at: morning + 15 * M, origin: { kind: 'card', ticket: 'MD-2', title: 'Sign-up API: rate limit per address' } },
      { kind: 'finish', id: 'k2', at: morning + 40 * M, words: 'Rate limit is 5 an hour per address, with a test for the 6th try.', tools: facts(2, 4, 3) },
      { kind: 'start', id: 'k3', at: now - 30 * M, origin: { kind: 'order', from: 'god', subject: 'Staging: deploy the sign-up API' } },
      { kind: 'finish', id: 'k4', at: now - 12 * M, words: 'Deployed to staging. The sign-up form answers in 120 ms; the logs are clean.', tools: facts(0, 5, 1) }
    ],
    'a-salma': [
      { kind: 'system', id: 's1', at: yesterday + 2 * H, what: 'new-session' },
      { kind: 'start', id: 's2', at: yesterday + 3 * H, origin: { kind: 'mail', from: 'a-mona', subject: 'Review the hero copy' } },
      { kind: 'finish', id: 's3', at: yesterday + 4 * H, words: 'Two notes on the hero copy, sent back to Mona. The rest reads well.', tools: facts(0, 0, 6) }
    ]
  };
  const dir = path.join(userData, 'chat');
  fs.mkdirSync(dir, { recursive: true });
  const read = {};
  for (const [id, entries] of Object.entries(logs)) {
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    read[id] = id === 'a-karim' ? entries[1].at : entries[entries.length - 1].at;
  }
  fs.writeFileSync(path.join(dir, 'read.json'), JSON.stringify(read), 'utf8');
}

/** The renderer's sent log (localStorage cth.sentLog, shared/inboxThread.ts SentEntry)
 *  for the manager's seeded owner messages: delivered, delivered, then just sent (one tick). */
function chatSentLog(now) {
  const M = 60000;
  return {
    god: [
      { id: 'snap-send-1', text: 'Plan the relaunch for this week: landing page, sign-up, review.', ts: now - 30 * 60 * M, status: 'delivered', leftAt: now - 30 * 60 * M },
      { id: 'snap-send-2', text: 'Take 5 an hour. And tell Mona the Arabic hero comes first.', ts: now - 50 * M, status: 'delivered', leftAt: now - 50 * M },
      { id: 'snap-send-3', text: 'خلّي سلمى تراجع صفحة الأسعار النهارده', ts: now - 3 * M, status: 'sent', settledAt: now - 3 * M, leftAt: now - 3 * M }
    ]
  };
}

/** --offscreen: a --require hook that gives every BrowserWindow
 *  webPreferences.offscreen = true (the app's own window code is unchanged). */
function writeOffscreenHook(tmp) {
  const file = path.join(tmp, 'offscreen-hook.cjs');
  fs.writeFileSync(file, `'use strict';
const Module = require('module');
const origLoad = Module._load;
let patched = null;
Module._load = function (request) {
  const mod = origLoad.apply(this, arguments);
  if (request !== 'electron' || !mod || typeof mod !== 'object' || !mod.BrowserWindow) return mod;
  if (!patched) {
    const Base = mod.BrowserWindow;
    class SnapOffscreenWindow extends Base {
      constructor(opts) {
        const o = Object.assign({}, opts || {});
        o.webPreferences = Object.assign({}, o.webPreferences || {}, { offscreen: true });
        super(o);
        try { this.webContents.setFrameRate(30); } catch (e) { /* older electron */ }
      }
    }
    patched = new Proxy(mod, { get(t, k) { return k === 'BrowserWindow' ? SnapOffscreenWindow : Reflect.get(t, k); } });
    console.log('[snap] offscreen hook active');
  }
  return patched;
};
`, 'utf8');
  return file;
}

// ─── a minimal CDP client ───────────────────────────────────────────────────

function openSocket(url) {
  let WS = null;
  try { WS = require(path.join(REPO, 'node_modules', 'ws')); } catch { WS = null; }
  return new Promise((resolve, reject) => {
    if (WS) {
      const s = new WS(url, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
      s.once('open', () => resolve({
        send: (t) => s.send(t),
        onMessage: (cb) => s.on('message', (d) => cb(String(d))),
        onClose: (cb) => s.on('close', cb),
        close: () => { try { s.close(); } catch { /* gone */ } }
      }));
      s.once('error', reject);
    } else if (typeof WebSocket === 'function') {
      const s = new WebSocket(url);
      s.onopen = () => resolve({
        send: (t) => s.send(t),
        onMessage: (cb) => { s.onmessage = (e) => cb(String(e.data)); },
        onClose: (cb) => { s.onclose = cb; },
        close: () => { try { s.close(); } catch { /* gone */ } }
      });
      s.onerror = () => reject(new Error('WebSocket error'));
    } else {
      reject(new Error('no WebSocket: neither node_modules/ws nor a global WebSocket (Node 22+) is available'));
    }
  });
}

async function connectCdp(wsUrl) {
  const sock = await openSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  sock.onMessage((text) => {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    }
  });
  sock.onClose(() => { for (const p of pending.values()) p.reject(new Error('CDP socket closed')); pending.clear(); });
  const send = (method, params = {}, ms = 30000) => withTimeout(new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, method });
    sock.send(JSON.stringify({ id, method, params }));
  }), ms, method);
  const evaluate = async (expression, ms) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, ms);
    if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.text || 'exception'}`);
    return r.result ? r.result.value : undefined;
  };
  return { send, evaluate, close: () => sock.close() };
}

/** The renderer page target (index.html), once the window has loaded it. */
async function findPage(port, deadline) {
  for (;;) {
    try {
      const list = await getJson(`http://127.0.0.1:${port}/json/list`);
      const page = list.find((t) => t.type === 'page' && /renderer[\\/]index\.html/.test(t.url || ''))
        || list.find((t) => t.type === 'page' && /^file:/.test(t.url || ''));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error(`no app window on port ${port} (did the app start? try --verbose)`);
    await sleep(500);
  }
}

// ─── driving the page ───────────────────────────────────────────────────────

const READY_EXPR = `(() => {
  const shell = document.querySelector('.mc-shell');
  if (!shell) return false;
  const splash = document.getElementById('cth-splash');
  if (!splash) return true;
  const cs = getComputedStyle(splash);
  return splash.offsetParent === null || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0;
})()`;

async function waitReady(cdp, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    try { if (await cdp.evaluate(READY_EXPR, 5000)) return; } catch { /* mid navigation */ }
    if (Date.now() > deadline) throw new Error('the mission shell did not appear (.mc-shell); is config.layout honoured?');
    await sleep(400);
  }
}

/** Seeds this origin's localStorage, then reloads so the store and i18n boot with it. */
async function loadState(cdp, { lang, theme, view }, opts) {
  const nav = { view, railCollapsed: false, inboxCollapsed: 'auto' };
  if (view === 'chat') nav.agentId = CHAT_OPEN;
  await cdp.evaluate(`(() => {
    localStorage.setItem('cth.language', ${JSON.stringify(lang)});
    localStorage.setItem('cth.theme', ${JSON.stringify(theme)});
    localStorage.setItem('cth.nav', ${JSON.stringify(JSON.stringify(nav))});
    localStorage.setItem('cth.sentLog', ${JSON.stringify(JSON.stringify(chatSentLog(Date.now())))});
    return true;
  })()`);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }).catch(() => {});
  await cdp.send('Page.reload', { ignoreCache: false });
  await sleep(500);
  await waitReady(cdp, 60000);
  await sleep(opts.settle);
}

async function key(cdp, { key: k, code, vk, modifiers = 0 }) {
  const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

/** Closes whatever opened on its own at boot (the morning brief, a release note). */
async function dismissBootSheets(cdp) {
  for (let i = 0; i < 2; i++) {
    await key(cdp, { key: 'Escape', code: 'Escape', vk: 27 }).catch(() => {});
    await sleep(250);
  }
}

const DIALOGS_EXPR = `document.querySelectorAll('[role="dialog"], [aria-modal="true"]').length`;

async function openPalette(cdp) {
  const before = await cdp.evaluate(DIALOGS_EXPR).catch(() => 0);
  await cdp.evaluate('document.body && document.body.focus && document.body.focus(), true').catch(() => {});
  await key(cdp, { key: 'k', code: 'KeyK', vk: 75, modifiers: 2 /* Ctrl */ });
  await sleep(800);
  const after = await cdp.evaluate(DIALOGS_EXPR).catch(() => 0);
  if (after > before) return 'cdp-key';
  // A window that has no OS focus may not route trusted keys: the page's own listener takes a synthetic one too.
  await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true })), true`);
  await sleep(800);
  return 'synthetic-key';
}

async function openSettings(cdp) {
  // App.tsx's one door into Settings; the mission overlay listens to the same event.
  await cdp.evaluate(`window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: {} })), true`);
  await sleep(1200);
  return 'cth:open-settings';
}

async function capture(cdp, file) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }, 45000);
  const buf = Buffer.from(r.data, 'base64');
  if (buf.length < 2000) throw new Error(`capture is ${buf.length} bytes: probably blank (window not painting)`);
  fs.writeFileSync(file, buf);
  return buf.length;
}

// ─── main: the prayer check ─────────────────────────────────────────────────
// Boots the sealed app on the demo hive, fires «جرّب الآن» from the page (window.cth.prayerTryNow), then
// captures the floor at each stage of the prayer, the mosque overlay during and after it, and Settings «الصلاة»
// in Arabic and English. The adhan path runs at volume 0 (config.prayer), so the PC stays quiet.

const ADHAN_MS = { fajr: 195199, other: 122008 };
const GOING_MS = 25000;

/** Click a point of the floor given in map px (the canvas fits OFFICE_FLOOR = x 16..672, y 12..416). */
async function clickMap(cdp, mx, my) {
  const rect = await cdp.evaluate(`(() => {
    const cs = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 300);
    cs.sort((a, b) => b.width * b.height - a.width * a.height);
    const r = cs[0]; return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  })()`);
  if (!rect) throw new Error('no floor canvas');
  const x = rect.x + ((mx - 16) / 656) * rect.w;
  const y = rect.y + ((my - 12) / 404) * rect.h;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

async function main() {
  const out = path.resolve(process.argv[2] || 'prayer-snaps');
  const W = 1920, H = 1080;
  const entry = path.join(REPO, 'out', 'main', 'index.js');
  if (!fs.existsSync(entry)) { console.error('[snap] out/main/index.js is missing: run `npm run build` first'); process.exit(2); }
  const electronBin = require('electron');
  fs.mkdirSync(out, { recursive: true });
  const opts = { digits: null, headless: false, settle: 3500, verbose: false };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-prayer-'));
  const demo = makeDemo(tmp, opts);
  log(`temp folder ${tmp}`);
  const env = { ...process.env, MD_USER_DATA: demo.userData, MD_NO_GOD: '1' };
  delete env.ELECTRON_RENDERER_URL; delete env.ELECTRON_RUN_AS_NODE; delete env.MD_PRAYER_TEST_AT;
  const port = 9334;
  const child = spawn(electronBin, [REPO, `--remote-debugging-port=${port}`, '--remote-allow-origins=*', '--no-god',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion', '--force-device-scale-factor=1'],
  { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const tail = [];
  const keep = (d) => { tail.push(String(d)); if (tail.length > 80) tail.shift(); };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  let cdp = null;
  const shots = [];
  const shot = async (name) => {
    const file = path.join(out, `${name}.png`);
    try { await capture(cdp, file); shots.push(name); log(`ok   ${name}`); } catch (e) { log(`FAIL ${name}: ${e.message}`); }
  };
  try {
    const page = await findPage(port, Date.now() + 120000);
    cdp = await connectCdp(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await waitReady(cdp, 120000);
    await loadState(cdp, { lang: 'ar', theme: 'light', view: 'floor' }, opts);
    await dismissBootSheets(cdp);
    await sleep(4000);
    await shot('00-floor-before');

    const start = await cdp.evaluate('window.cth.prayerTryNow()');
    if (!start) throw new Error('prayerTryNow returned nothing');
    log(`prayer: ${start.prayer} friday=${start.friday} rakaat=${start.rakaat}`);
    const t0 = Date.now();
    const at = (ms) => sleep(Math.max(0, t0 + ms - Date.now()));
    const adhan = start.adhan ? (start.prayer === 'fajr' ? ADHAN_MS.fajr : ADHAN_MS.other) : 90000;
    const khutbah = start.khutbah ? 45000 : 0;
    const P = adhan + GOING_MS + khutbah;           // the first takbir
    await at(6000); await shot('01-adhan-banner');
    await cdp.evaluate(`JSON.stringify([...document.querySelectorAll('audio')].length)`).catch(() => null);
    await at(adhan + 8000); await shot('02-going');
    await at(adhan + 22000); await shot('03-rows-standing');
    if (khutbah) { await at(adhan + GOING_MS + 15000); await shot('03b-khutbah'); }
    await at(P + 7000); await shot('04-ruku');
    await at(P + 12500); await shot('05-sujud');
    await at(P + 15000); await shot('06-jalsa');
    // the mosque, from the banner's button
    await cdp.evaluate(`(() => { const b = document.querySelector('[data-prayer-banner] button'); if (b) b.click(); return !!b; })()`);
    await at(P + 26000); await shot('07-mosque-during');
    await at(P + 30000); await shot('07b-mosque-during');
    await key(cdp, { key: 'Escape', code: 'Escape', vk: 27 });
    const prayerMs = start.rakaat * 19000 + (start.rakaat > 2 ? 6000 : 0) + 11000;
    await at(P + prayerMs - 2000); await shot('08-salam');
    await at(P + prayerMs + 8000); await shot('09-returning');
    await at(P + prayerMs + GOING_MS + 8000); await shot('10-after');
    // the mosque outside prayer, from a click on the musalla
    await clickMap(cdp, 34 * 16 + 40, 6 * 16);
    await sleep(2500); await shot('11-mosque-quiet');
    await key(cdp, { key: 'Escape', code: 'Escape', vk: 27 });
    await sleep(800);
    await cdp.evaluate(`window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: { section: 'Prayer' } })), true`);
    await sleep(2000); await shot('12-settings-ar');
    await loadState(cdp, { lang: 'en', theme: 'dark', view: 'floor' }, opts);
    await dismissBootSheets(cdp);
    await cdp.evaluate(`window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: { section: 'Prayer' } })), true`);
    await sleep(2000); await shot('13-settings-en-dark');
  } catch (e) {
    console.error(`[snap] ${e.message}`);
    console.error('[snap] last app output:\n' + tail.join('').split(/\r?\n/).slice(-40).join('\n'));
  } finally {
    try { if (cdp) cdp.close(); } catch { /* gone */ }
    killTree(child);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* left in temp */ }
  }
  log(`${shots.length} screenshots in ${out}`);
  process.exit(shots.length ? 0 : 1);
}

main().catch((e) => { console.error('[snap]', e && e.stack || e); process.exit(1); });
