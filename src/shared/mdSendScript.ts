/**
 * `md-send`, the command agents are taught for sending hive mail (9 Dec 2026).
 *
 * Agents used to write outbox JSON by hand and broke it: a Windows path's lone
 * backslashes, an unescaped quote. This script builds the message with
 * JSON.stringify, so every quote and backslash is escaped, and writes it
 * atomically into the caller's own outbox ($AGENT_DIR/outbox): first under a
 * name ending in `.tmp`, which the router skips, then renamed to `.json`, so
 * the router never reads half a file.
 *
 * Written to `<hive>/bin/md-send.cjs` at each bootstrap, with an `md-send`
 * launcher in the runtime folder already on every agent's PATH
 * (HiveManager.writeBrokerTools). It needs no broker and no network.
 *
 * Plain JS with no template literal inside, so it sits in String.raw as is.
 */
export const MD_SEND_SCRIPT = String.raw`#!/usr/bin/env node
'use strict';
/* md-send: send one hive message from your own outbox. Written by the app; rewritten at each start.
 *   md-send --to <id|god|human|broadcast> --act <act> --subject "..." [--body "..." | --body-file <file>]
 *           [--work <id>] [--conversation <c>] [--in-reply-to <id>] [--decision "..."] [--needs-human]
 *   md-send --meeting <MT-id> --opinion|--votes <n,n|none>|--recommendation|--research [--body ...]  (to god, inform, "Meeting <id>" by default)
 *   md-send --meeting <MT-id> --ask-secretary --body "<question>"   (a member's question to the secretary; --body-file works too)
 *   md-send --research --work <project id|office> --subject "..." --body-file -   (a research paper to save; no --to: saved, not delivered)
 */
const fs = require('node:fs');
const path = require('node:path');

const ACTS = ['request', 'inform', 'note', 'propose', 'query', 'agree', 'refuse', 'done'];
const FLAGS = {
  '--to': 'to', '--act': 'act', '--subject': 'subject', '--body': 'body', '--body-file': 'bodyFile',
  '--work': 'work', '--conversation': 'conversation', '--in-reply-to': 'inReplyTo', '--decision': 'decision',
  '--meeting': 'meeting', '--votes': 'votes'
};
/* Flags that take no value. --opinion, --recommendation, --research and --ask-secretary tag a reply to a meeting,
   like --votes; --research alone marks a research paper to save. */
const SWITCHES = {
  '--needs-human': 'needsHuman', '--opinion': 'opinion', '--recommendation': 'recommendation',
  '--research': 'research', '--ask-secretary': 'askSecretary'
};
/* The recipient of a research paper that is only saved (the app files it; nobody gets it). */
const RECORD = 'record';
/* The same check as isMeetingId in shared/meeting.ts. */
const MEETING_ID = /^MT-[0-9A-Z]{4,8}$/;
const USAGE = 'usage: md-send --to <agent id|god|human|broadcast> --act <' + ACTS.join('|') + '> --subject "one line"\n'
  + '               [--body "text" | --body-file <file, or - for stdin>] [--work <card or work id>]\n'
  + '               [--conversation <id>] [--in-reply-to <message id>] [--decision "one line for the project\'s decisions"] [--needs-human]\n'
  + '               [--meeting <MT-id> with one of --opinion | --votes <n,n|none> | --recommendation | --research | --ask-secretary (needs a question in --body); then --to god, --act inform, --subject "Meeting <id>" by default]\n'
  + '               [--research alone: a research paper to save, needs --work <project id|office>; with no --to it goes to the ' + RECORD + ' (saved, not delivered), --act inform by default]\n'
  + 'Writes valid JSON into $AGENT_DIR/outbox; the harness delivers it. Prefer --body-file for long or quoted text.\n';

function fail(text) {
  process.stderr.write('md-send: ' + text + '\n');
  process.exit(2);
}

function parse(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === '-h' || arg === '--help') { process.stdout.write(USAGE); process.exit(0); }
    if (Object.prototype.hasOwnProperty.call(SWITCHES, arg)) {
      if (out[SWITCHES[arg]] && arg !== '--needs-human') fail(arg + ' given twice');
      out[SWITCHES[arg]] = true;
      continue;
    }
    let value;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) { value = arg.slice(eq + 1); arg = arg.slice(0, eq); }
    const key = FLAGS[arg];
    if (!key) fail('unknown argument ' + JSON.stringify(arg) + '\n' + USAGE);
    if (value === undefined) {
      if (i + 1 >= argv.length) fail(arg + ' needs a value');
      value = argv[++i];
    }
    if (Object.prototype.hasOwnProperty.call(out, key)) fail(arg + ' given twice');
    out[key] = value;
  }
  return out;
}

function readBody(file) {
  try {
    const text = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(path.resolve(file), 'utf8');
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch (e) {
    return fail('cannot read --body-file ' + JSON.stringify(file) + ': ' + (e && e.message ? e.message : String(e)));
  }
}

/* "3,1" -> [1, 3]; "none" -> []. Positive whole numbers only, each once, in order. */
function parseVotes(text) {
  const t = String(text).trim();
  if (t.toLowerCase() === 'none') return [];
  const parts = t.split(',');
  const seen = {};
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (!/^[0-9]+$/.test(p) || Number(p) < 1) fail('--votes takes opinion numbers like 3,1 or the word none, not ' + JSON.stringify(text));
    const n = Number(p);
    if (!seen[n]) { seen[n] = true; out.push(n); }
  }
  return out.sort(function (x, y) { return x - y; });
}

/* --meeting <id> with exactly one of --opinion, --votes, --recommendation, --research, --ask-secretary: a reply to an
   opinion meeting. Only --research also means something without a meeting (a paper to save). */
function meetingTag(a) {
  const kinds = [];
  if (a.opinion) kinds.push('opinion');
  if (a.votes !== undefined) kinds.push('votes');
  if (a.recommendation) kinds.push('recommendation');
  if (a.research) kinds.push('research');
  if (a.askSecretary) kinds.push('ask-secretary');
  if (a.meeting === undefined) {
    const meetingOnly = kinds.filter(function (k) { return k !== 'research'; });
    if (meetingOnly.length) fail('--' + meetingOnly[0] + ' needs --meeting <id>');
    return undefined;
  }
  const id = String(a.meeting).trim();
  if (!MEETING_ID.test(id)) fail('--meeting takes a meeting id like MT-AB12, not ' + JSON.stringify(a.meeting));
  if (kinds.length !== 1) fail('--meeting needs exactly one of --opinion, --votes <n,n|none>, --recommendation, --research, --ask-secretary');
  const tag = { id: id, kind: kinds[0] };
  if (kinds[0] === 'votes') tag.votes = parseVotes(a.votes);
  return tag;
}

const a = parse(process.argv.slice(2));
const meeting = meetingTag(a);
/* --research with no meeting: a paper to save under its project (or the office), so --work names where. */
const saveResearch = !!a.research && !meeting;
if (saveResearch && !(a.work && a.work.trim())) fail('--research needs --work <project id, or office> when it is not for a meeting');
const agentDir = process.env.AGENT_DIR;
if (!agentDir) fail('AGENT_DIR is not set; run md-send from an agent terminal');
const to = (a.to || (meeting ? 'god' : saveResearch ? RECORD : '')).trim();
const act = (a.act || (meeting || saveResearch ? 'inform' : '')).trim();
const subject = (a.subject || (meeting ? 'Meeting ' + meeting.id : '')).replace(/\s+/g, ' ').trim();
if (!to) fail('--to is required\n' + USAGE);
if (ACTS.indexOf(act) < 0) fail('--act must be one of ' + ACTS.join(', '));
if (!subject) fail('--subject is required');
if (a.body !== undefined && a.bodyFile !== undefined) fail('give --body or --body-file, not both');
const body = a.bodyFile !== undefined ? readBody(a.bodyFile) : (a.body || '');
if (meeting && meeting.kind === 'ask-secretary' && !body.trim()) fail('--ask-secretary needs a question: --body "<question>" (or --body-file <file>)');
const decision = (a.decision || '').replace(/\s+/g, ' ').trim();

const msg = { to: to, act: act, subject: subject, body: body };
// The message's own decision field: the app appends it to the project's decisions.md.
if (decision) msg.decision = decision;
// --needs-human: this mail needs the person; a peer's copy then wakes god (peerThreads.ts).
if (a.needsHuman) msg.needs_human = true;
if (a.work && a.work.trim()) msg.work = a.work.trim();
if (a.conversation && a.conversation.trim()) msg.conversation = a.conversation.trim();
if (a.inReplyTo && a.inReplyTo.trim()) msg.in_reply_to = a.inReplyTo.trim();
// A research paper to save (the app files it under msg.work); to the record it is saved only, else delivered too.
if (saveResearch) msg.research = true;
// A reply to an opinion meeting: the app files it into the meeting (shared/meeting.ts cleanMeetingTag).
if (meeting) msg.meeting = meeting;

const outbox = path.join(agentDir, 'outbox');
const name = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '-' + Math.random().toString(36).slice(2, 8) + '.json';
const finalPath = path.join(outbox, name);
const tmpPath = finalPath + '.tmp';
try {
  fs.mkdirSync(outbox, { recursive: true });
  const fd = fs.openSync(tmpPath, 'wx');
  try {
    fs.writeSync(fd, JSON.stringify(msg, null, 2) + '\n');
    try { fs.fsyncSync(fd); } catch (e) { /* best effort */ }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, finalPath);
} catch (e) {
  try { fs.unlinkSync(tmpPath); } catch (e2) { /* nothing to remove */ }
  process.stderr.write('md-send: could not write the message: ' + (e && e.message ? e.message : String(e)) + '\n');
  process.exit(1);
}
process.stdout.write('md-send: queued ' + act + ' to ' + to + (msg.work ? ' (work ' + msg.work + ')' : '') + ' as outbox/' + name + '\n');
`;
