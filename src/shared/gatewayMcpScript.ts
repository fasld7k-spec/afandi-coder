/**
 * The `afandi` MCP server (design 2026-12-11-office-gateway-design.md): how any Claude Code session on
 * this computer reaches the office. A stdio MCP server, plain JS with no npm import, written to disk at each
 * app start (gatewayRegister.ts) and run on the app's own executable with ELECTRON_RUN_AS_NODE=1, so it needs no
 * Node install. `__AFANDI_VERSION__` is replaced by the app version when written.
 *
 * Each tool call reads the discovery file fresh (AFANDI_GATEWAY_FILE, else
 * %USERPROFILE%\.config\afandi-coder\gateway.json), so an app restart needs no Claude Code restart. A missing
 * file, a dead pid or a refused port all read as "the office is closed". The token goes only in the
 * X-MD-Gateway-Token header, never into a result. An office agent (AGENT_DIR or MD_BROKER_TOKEN in its
 * environment) gets no tools: the office's own agents never call the gateway.
 *
 * Plain JS with no template literal inside, so it sits in String.raw as is.
 */
export const GATEWAY_MCP_SCRIPT = String.raw`#!/usr/bin/env node
'use strict';
/* afandi: the office gateway's MCP server. Written by Afandi Coder; rewritten at each start. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const VERSION = '__AFANDI_VERSION__';
const VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const NEWEST = VERSIONS[VERSIONS.length - 1];
const CLOSED = 'المكتب مقفول (Afandi Coder is not running). Open the app and try again.';
const POLL_S = 120;
const ID_RE = /^GW-[A-Z2-7]{6}$/;
const IN_OFFICE = !!(process.env.AGENT_DIR || process.env.MD_BROKER_TOKEN);

const INSTRUCTIONS = IN_OFFICE
  ? 'This is the office gateway of Afandi Coder. You are one of the office agents, so it offers you no tools: the office gateway is for Claude Code sessions outside the office.'
  : 'The owner\'s office (Afandi Coder) is open: Eng. Sayed (id god) manages a team of AI employees who can take work from this session. Call office_team first to see everyone (asleep ones too; a request starts them). With office_ask, send work that needs splitting across people to god, and a task of any size to any employee. The employee works directly in this session\'s folder and edits its files (no commit or push unless you ask), then replies by mail with what changed and what is left; an employee marked mail-only answers with the code in the mail for you to apply. An employee marked paid spends a paid API key. Ask only for real work.';

const ID_PROP = { type: 'string', description: 'The request id, like GW-ABC234.' };
const WAIT_PROP = { type: 'integer', minimum: 0, maximum: 600, description: 'Seconds to wait for a reply or a final status (0 to 600). Default 0.' };
const TOOLS = [
  { name: 'office_team', description: 'Everyone in the office (Eng. Sayed and every employee): engine, idle, working or asleep (a request starts a sleeping one), whether it spends a paid API key, and whether it edits your folder or answers by mail only.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'office_ask',
    description: 'Give the office a task: to god (the manager) for work that needs splitting across people, or to any employee id for a task of any size (code, a fix, a review, research). The employee works directly in this session\'s folder and edits its files (a mail-only employee sends the code in the mail instead); the answer comes back as mail text saying what changed and what is left.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'god (the manager) or an employee id from office_team.' },
        request: { type: 'string', description: 'What you need, in full: the context, the question or task, and what a good answer looks like.' },
        title: { type: 'string', description: 'A short subject line. Default: the first line of the request.' },
        wait_seconds: WAIT_PROP
      },
      required: ['to', 'request']
    }
  },
  { name: 'office_wait', description: 'Wait for a reply or a final status on a request sent earlier.', inputSchema: { type: 'object', properties: { id: ID_PROP, wait_seconds: WAIT_PROP }, required: ['id'] } },
  { name: 'office_result', description: 'The status of a request and every reply so far, without waiting.', inputSchema: { type: 'object', properties: { id: ID_PROP }, required: ['id'] } },
  { name: 'office_reply', description: 'Answer a question an employee asked back, or send a follow-up on the same request.', inputSchema: { type: 'object', properties: { id: ID_PROP, text: { type: 'string', description: 'Your answer or follow-up.' } }, required: ['id', 'text'] } },
  { name: 'office_list', description: 'The most recent requests this computer sent the office, newest first.', inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200, description: 'How many. Default 20.' } } } },
  { name: 'office_cancel', description: 'Close a request you no longer need.', inputSchema: { type: 'object', properties: { id: ID_PROP }, required: ['id'] } }
];

function discoveryFile() {
  const set = (process.env.AFANDI_GATEWAY_FILE || '').trim();
  return set || path.join(os.homedir(), '.config', 'afandi-coder', 'gateway.json');
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

/* The running office, or null when it is closed. */
function office() {
  let info;
  try { info = JSON.parse(fs.readFileSync(discoveryFile(), 'utf8')); } catch (e) { return null; }
  if (!info || typeof info.url !== 'string' || typeof info.token !== 'string' || !alive(info.pid)) return null;
  let u;
  try { u = new URL(info.url); } catch (e) { return null; }
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
  return { host: u.hostname, port: Number(u.port), token: info.token };
}

class Closed extends Error {}
class Refused extends Error {}

/* One gateway call: resolves { status, body }; Closed when the office is not there. */
function call(method, route, body) {
  const o = office();
  if (!o) return Promise.reject(new Closed());
  return new Promise(function (resolve, reject) {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const headers = { 'x-md-gateway-token': o.token, host: o.host + ':' + o.port };
    if (data !== undefined) { headers['content-type'] = 'application/json'; headers['content-length'] = Buffer.byteLength(data); }
    const req = http.request({ host: o.host, port: o.port, method: method, path: route, headers: headers }, function (res) {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { text += c; });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode || 0, body: json });
      });
      res.on('error', function () { reject(new Closed()); });
    });
    req.setTimeout((POLL_S + 10) * 1000, function () { req.destroy(new Error('timeout')); });
    req.on('error', function (e) { reject(e && (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET') ? new Closed() : e); });
    if (data !== undefined) req.write(data);
    req.end();
  });
}

/* A gateway answer, or a Refused with the gateway's own words. */
async function must(method, route, body) {
  const r = await call(method, route, body);
  if (r.status >= 200 && r.status < 300) return r.body || {};
  const why = r.body && typeof r.body.error === 'string' ? r.body.error : 'The office gateway answered ' + r.status + '.';
  throw new Refused(why);
}

const FINAL = ['answered', 'refused', 'cancelled', 'expired'];

function show(rec) {
  const lines = ['Request ' + rec.id + ' to ' + (rec.to || '?') + ': ' + rec.status];
  if (rec.title) lines.push('Title: ' + rec.title);
  const replies = Array.isArray(rec.replies) ? rec.replies : [];
  if (!replies.length) lines.push(rec.status === 'turn-ended' ? 'The agent finished a turn without replying yet; it may have delegated. Wait more or send a follow-up with office_reply.' : 'No reply yet.');
  for (let i = 0; i < replies.length; i++) {
    const r = replies[i];
    lines.push('--- ' + r.from + ' (' + r.act + ', ' + r.at + ') ---');
    if (r.subject) lines.push(r.subject);
    lines.push(r.body || '');
  }
  if (rec.status === 'question') lines.push('', 'The agent asked a question: answer with office_reply.');
  return lines.join('\n');
}

/* Poll a request until a reply count change or a final status, or the wait is spent. */
async function waitFor(id, seconds, seenReplies) {
  let left = Math.max(0, Math.min(600, Math.floor(Number(seconds) || 0)));
  let rec = await must('GET', '/gateway/ask/' + id);
  const start = seenReplies === undefined ? (Array.isArray(rec.replies) ? rec.replies.length : 0) : seenReplies;
  while (left > 0 && FINAL.indexOf(rec.status) < 0 && (Array.isArray(rec.replies) ? rec.replies.length : 0) <= start) {
    const step = Math.min(POLL_S, left);
    const t0 = Date.now();
    rec = await must('GET', '/gateway/ask/' + id + '?wait=' + step);
    left -= Math.max(1, Math.round((Date.now() - t0) / 1000));
  }
  return rec;
}

function needId(args) {
  const id = String((args && args.id) || '').trim();
  if (!ID_RE.test(id)) throw new Refused('The id must look like GW-ABC234.');
  return id;
}

async function runTool(name, args) {
  args = args || {};
  if (name === 'office_team') {
    const r = await must('GET', '/gateway/team');
    const team = Array.isArray(r.team) ? r.team : [];
    if (!team.length) return 'No one in the office can take a request right now.';
    return team.map(function (a) {
      const notes = [a.state];
      if (a.paid === true) notes.push('paid API key');
      else if (a.paid === 'unknown') notes.push('may use a paid API key');
      if (a.edits === 'mail-only') notes.push('mail-only: answers with the code in the mail');
      return '- ' + a.name + ' (id ' + (a.isManager ? 'god, the manager' : a.id) + ', ' + a.engine + (a.role ? ', ' + a.role : '') + '): ' + notes.join(', ');
    }).join('\n');
  }
  if (name === 'office_ask') {
    const to = String(args.to || '').trim();
    const request = typeof args.request === 'string' ? args.request : '';
    if (!to) throw new Refused('Say who to ask: god, or an employee id from office_team.');
    if (!request.trim()) throw new Refused('The request is empty.');
    const cwd = process.cwd();
    const body = { to: to, text: request, session: path.basename(cwd), cwd: cwd };
    if (typeof args.title === 'string' && args.title.trim()) body.title = args.title.trim();
    const sent = await must('POST', '/gateway/ask', body);
    const rec = await waitFor(sent.id, args.wait_seconds, 0);
    return show(rec);
  }
  if (name === 'office_wait') return show(await waitFor(needId(args), args.wait_seconds));
  if (name === 'office_result') return show(await must('GET', '/gateway/ask/' + needId(args)));
  if (name === 'office_reply') {
    const id = needId(args);
    const text = typeof args.text === 'string' ? args.text : '';
    if (!text.trim()) throw new Refused('The text is empty.');
    const r = await must('POST', '/gateway/ask/' + id + '/reply', { text: text });
    return 'Sent to ' + r.to + ' on request ' + id + '. Wait for the answer with office_wait.';
  }
  if (name === 'office_list') {
    const n = Math.max(1, Math.min(200, Math.floor(Number(args.limit) || 20)));
    const r = await must('GET', '/gateway/asks?limit=' + n);
    const asks = Array.isArray(r.asks) ? r.asks : [];
    const lost = Array.isArray(r.unmatched) ? r.unmatched : [];
    const lines = asks.length
      ? asks.map(function (a) { return '- ' + a.id + ' to ' + a.to + ': ' + a.status + ' (' + a.replyCount + ' repl' + (a.replyCount === 1 ? 'y' : 'ies') + ') ' + a.title; })
      : ['No requests yet.'];
    if (lost.length) {
      lines.push('', 'Replies that matched no request (sent to the gateway without their request id):');
      for (let i = 0; i < lost.length; i++) {
        const u = lost[i];
        lines.push('--- ' + u.from + ' (' + u.act + ', ' + u.at + ') ---', u.subject || '', u.body || '');
      }
    }
    return lines.join('\n');
  }
  if (name === 'office_cancel') {
    const id = needId(args);
    const r = await must('POST', '/gateway/ask/' + id + '/cancel', {});
    return 'Request ' + id + ': ' + (r.status || 'cancelled');
  }
  throw new Refused('No tool called ' + name + '.');
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
function result(id, value) { send({ jsonrpc: '2.0', id: id, result: value }); }
function rpcError(id, code, message) { send({ jsonrpc: '2.0', id: id, error: { code: code, message: message } }); }
function toolText(text, isError) { return isError ? { content: [{ type: 'text', text: text }], isError: true } : { content: [{ type: 'text', text: text }] }; }

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const id = msg.id;
  const isRequest = id !== undefined && id !== null;
  const method = msg.method;
  if (typeof method !== 'string') return;
  if (method === 'initialize') {
    const asked = msg.params && msg.params.protocolVersion;
    return result(id, {
      protocolVersion: VERSIONS.indexOf(asked) >= 0 ? asked : NEWEST,
      capabilities: { tools: {} },
      serverInfo: { name: 'afandi', version: VERSION },
      instructions: INSTRUCTIONS
    });
  }
  if (!isRequest) return;
  if (method === 'ping') return result(id, {});
  if (method === 'tools/list') return result(id, { tools: IN_OFFICE ? [] : TOOLS });
  if (method === 'tools/call') {
    const p = msg.params || {};
    if (IN_OFFICE) return result(id, toolText('Office agents do not use the office gateway.', true));
    try {
      return result(id, toolText(await runTool(String(p.name || ''), p.arguments), false));
    } catch (e) {
      if (e instanceof Closed) return result(id, toolText(CLOSED, true));
      if (e instanceof Refused) return result(id, toolText(e.message, true));
      return result(id, toolText('The office gateway call failed: ' + (e && e.message ? e.message : String(e)), true));
    }
  }
  return rpcError(id, -32601, 'Method not found: ' + method);
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', function (chunk) {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { rpcError(null, -32700, 'Parse error'); continue; }
    handle(msg).catch(function () { /* each call answers its own errors */ });
  }
});
process.stdin.on('end', function () { process.exit(0); });
`;
