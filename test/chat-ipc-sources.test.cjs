'use strict';

// The chat view's wiring (main/ipc/chatIpc.ts, preload/api/chat.ts): the recorder hears the hooks and
// both submit doors, and the renderer reaches the chat through six names on window.cth.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('the preload part names the six chat calls and is merged into window.cth', () => {
  const part = read('src/preload/api/chat.ts');
  for (const name of ['chatContacts', 'chatList', 'chatDetails', 'chatMarkRead', 'chatNoteSend', 'onChatChanged']) {
    assert.match(part, new RegExp(`\\b${name}:`), `${name} is in the chat part`);
  }
  assert.match(part, /ipcRenderer\.on\('chat:changed'/);
  assert.match(part, /removeListener\('chat:changed'/);
  const index = read('src/preload/index.ts');
  assert.match(index, /import \{ chatApi \} from '\.\/api\/chat';/);
  assert.match(index.slice(index.indexOf('mergeApi(')), /\bchatApi\b/);
});

test('main registers the chat IPC and tells the recorder every hook', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /registerChatIpc\(/);
  // I5: off the hook's critical path, and a failure stays here.
  // R2b: from the facts observer, which carries the hook's session id.
  assert.match(index, /hookServer\.setFactsObserver\(\(facts\) => \{[\s\S]*?setImmediate\(\(\) => \{\s*try \{ chatRecorder\.onHook\(facts\.agentId, facts\.event, facts\.source, facts\.sessionId\); \} catch \(e\) \{ noteFailure\('chat\.onHook', e\); \}/);
  assert.equal(index.match(/chatRecorder\.onHook\(/g).length, 1, 'told once per hook');
  assert.match(index, /new ChatLogStore\(\(\) => join\(app\.getPath\('userData'\), 'chat'\)\)/);
});

test('C1: every submit is noted where all doors pass (PtySubmitter), never twice', () => {
  // The doors pass who typed it and the mail a wake carries; they no longer note it themselves.
  for (const f of ['src/main/hiveServices.ts', 'src/main/ipc/ptyIpc.ts', 'src/main/autoRecoverWiring.ts']) {
    assert.doesNotMatch(read(f), /chatRecorder\.noteTyped\(/, `${f} leaves the note to the submitter`);
  }
  assert.match(read('src/main/hiveServices.ts'), /ptySubmitter\.submit\(\{[^}]*\bmail\b/);
  assert.match(read('src/main/ipc/ptyIpc.ts'), /\.\.\.chatWho/);
  // The submitter tells its noteTyped dep at the first byte of a typed (not press only) submit.
  const sub = read('src/main/ptySubmit.ts');
  assert.match(sub, /noteTyped\?: \(req: PtySubmitRequest, typed: string\) => void;/);
  assert.match(sub, /if \(!req\.pressOnly\) \{ try \{ this\.deps\.noteTyped\?\.\(original, req\.text\); \} catch/);
  // Main wires it to the recorder, classified from the text as sent, guarded.
  const index = read('src/main/index.ts');
  assert.match(index, /noteTyped: \(req, typed\) => \{\s*try \{[^}]*chatRecorder\.noteTyped\(req\.agentId, typed, classifyTyped\(req\.text, \{ person: req\.person === true, mail: req\.mail \?\? \[\], groupId: req\.groupId, sendId: req\.sendId \}\)\)/);
  assert.match(index, /noteFailure\('chat\.noteTyped', e\)/);
});

test('mail to human from an agent becomes its chat entry: hive.onRouted → mailSender → noteMail, guarded', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /import \{ ChatRecorder, mailSender \} from '\.\/chatRecorder';/);
  assert.match(index, /hive\.onRouted = \(msg\) => \{\s*if \(msg\.to !== 'human'\) return;\s*try \{\s*const from = mailSender\(msg\.from, hive\.registry\(\)\);\s*if \(from\) chatRecorder\.noteMail\(from, msg\);\s*\} catch \(e\) \{ noteFailure\('chat\.noteMail', e\); \}/);
});

test('I6: the recorder\'s timer and the doors\' chat work can never throw', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /later: \(fn, ms\) => \{ setTimeout\(\(\) => \{ try \{ fn\(\); \} catch \(e\) \{ noteFailure\('chat\.later', e\); \} \}, ms\)/);
  assert.match(read('src/main/ipc/ptyIpc.ts'), /noteFailure\('chat\.mail', e\)/);
});

test('I4: a torn down terminal ends its open turn; the contacts carry the first output', () => {
  const teardown = read('src/main/workerTeardown.ts');
  assert.match(teardown, /try \{ mainDeps\.chatRecorder\.endTurn\(agentId\); \} catch \(e\) \{ noteFailure\('chat\.endTurn', e\); \}/);
  assert.match(teardown, /'chatRecorder'/);
  const ipc = read('src/main/ipc/chatIpc.ts');
  assert.match(ipc, /firstOutputAt: deps\.chatRecorder\.firstOutputAt\(agentId\)/);
  assert.match(read('src/preload/api/chat.ts'), /firstOutputAt: number \| null/);
});

test('every chat handler checks the agent id', () => {
  const ipc = read('src/main/ipc/chatIpc.ts');
  for (const channel of ['chat:list', 'chat:details', 'chat:markRead', 'chat:noteSend', 'chat:steer']) {
    const at = ipc.indexOf(`'${channel}'`);
    assert.ok(at >= 0, `${channel} is handled`);
    const body = ipc.slice(at, ipc.indexOf('ipcMain.handle', at + 1) === -1 ? undefined : ipc.indexOf('ipcMain.handle', at + 1));
    assert.match(body, /safeAgentId\(/, `${channel} checks the agent id`);
  }
  assert.match(ipc, /'chat:contacts'/);
});
