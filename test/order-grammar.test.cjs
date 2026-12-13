'use strict';

// The order line's grammar (shell/orderGrammar.ts, blueprint 3.11): who an
// order goes to, its intent, the project it carries, commands, warnings, and
// which tickets an order became.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const g = loadTs('src/renderer/src/shell/orderGrammar.ts');

const AGENTS = [
  { id: 'god', name: 'Eng. Sayed' },
  { id: 'a1', name: 'علي', managed: true },
  { id: 'a2', name: 'Karim Adel', managed: true },
  { id: 'a3', name: 'Zoé', managed: false },
  { id: 'a4', name: 'مُصْطَفَى' },
  { id: 'a5', name: 'أسامة' }
];
const PROJECTS = [
  { id: 'p1', name: 'موقع حصّتي' },
  { id: 'p2', name: 'Billing' }
];

function ctx(extra) {
  return { agents: AGENTS, projects: PROJECTS, godId: 'god', ...extra };
}
const codes = (r) => r.warnings.map((w) => w.code);

/* ---- normalising ---------------------------------------------------------- */

test('normalizeName folds case, diacritics and Arabic letter forms', () => {
  assert.equal(g.normalizeName('Zoé'), 'zoe');
  assert.equal(g.normalizeName('ZOE'), 'zoe');
  assert.equal(g.normalizeName('مُصْطَفَى'), 'مصطفي');
  assert.equal(g.normalizeName('أسامة'), 'اسامه');
  assert.equal(g.normalizeName('إسلام'), 'اسلام');
  assert.equal(g.normalizeName('آمال'), 'امال');
  assert.equal(g.normalizeName('ٱلنور'), 'النور');
  assert.equal(g.normalizeName('وظّف'), 'وظف');
  assert.equal(g.normalizeName('موقع_حصّتي'), 'موقع حصتي');
  assert.equal(g.normalizeName('  a \t b  '), 'a b');
  assert.equal(g.normalizeName('مـــحمد'), 'محمد', 'tatweel is dropped');
});

/* ---- plain text ----------------------------------------------------------- */

test('plain text goes to god as a request', () => {
  const r = g.parseOrder('review the build please', ctx());
  assert.deepEqual(r.target, { kind: 'god' });
  assert.equal(r.intent, 'request');
  assert.equal(r.body, 'review the build please');
  assert.equal(r.projectId, undefined);
  assert.equal(r.command, undefined);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.explicitTarget, false);
});

test('empty and whitespace text gives an empty body to god', () => {
  for (const s of ['', '   ', '\n\n']) {
    const r = g.parseOrder(s, ctx());
    assert.deepEqual(r.target, { kind: 'god' });
    assert.equal(r.body, '');
  }
});

test('multi-line text keeps its inner newlines', () => {
  const r = g.parseOrder('  line one\nline two  ', ctx());
  assert.equal(r.body, 'line one\nline two');
});

test('a mid-text @ or # does not route', () => {
  const r = g.parseOrder('tell @علي about #Billing', ctx());
  assert.deepEqual(r.target, { kind: 'god' });
  assert.equal(r.projectId, undefined);
  assert.equal(r.body, 'tell @علي about #Billing');
});

/* ---- @agent --------------------------------------------------------------- */

test('@name (Arabic) goes to that agent, name stripped from the body', () => {
  const r = g.parseOrder('@علي راجع الـ build', ctx());
  assert.deepEqual(r.target, { kind: 'agent', id: 'a1' });
  assert.equal(r.body, 'راجع الـ build');
  assert.equal(r.explicitTarget, true);
});

test('@name matches across case, diacritics and letter forms', () => {
  assert.deepEqual(g.parseOrder('@zoe hi', ctx()).target, { kind: 'agent', id: 'a3' });
  assert.deepEqual(g.parseOrder('@ZOÉ hi', ctx()).target, { kind: 'agent', id: 'a3' });
  assert.deepEqual(g.parseOrder('@مصطفي hi', ctx()).target, { kind: 'agent', id: 'a4' });
  assert.deepEqual(g.parseOrder('@مصطفى hi', ctx()).target, { kind: 'agent', id: 'a4' });
  assert.deepEqual(g.parseOrder('@اسامه hi', ctx()).target, { kind: 'agent', id: 'a5' });
  assert.deepEqual(g.parseOrder('@إسامة hi', ctx()).target, { kind: 'agent', id: 'a5' });
});

test('@ a multi-word name, with spaces or underscores', () => {
  const a = g.parseOrder('@Karim Adel fix the tests', ctx());
  assert.deepEqual(a.target, { kind: 'agent', id: 'a2' });
  assert.equal(a.body, 'fix the tests');
  const b = g.parseOrder('@karim_adel fix the tests', ctx());
  assert.deepEqual(b.target, { kind: 'agent', id: 'a2' });
  assert.equal(b.body, 'fix the tests');
});

test('@name followed by punctuation', () => {
  const a = g.parseOrder('@علي، راجع', ctx());
  assert.deepEqual(a.target, { kind: 'agent', id: 'a1' });
  assert.equal(a.body, 'راجع');
  const b = g.parseOrder('@Karim Adel: go', ctx());
  assert.deepEqual(b.target, { kind: 'agent', id: 'a2' });
  assert.equal(b.body, 'go');
});

test('a name that keeps its own dot still matches', () => {
  const r = g.parseOrder('@Eng. Sayed plan the week', ctx());
  assert.deepEqual(r.target, { kind: 'god' }, 'naming god routes to god');
  assert.equal(r.body, 'plan the week');
  assert.equal(r.explicitTarget, true);
});

test('@id also works', () => {
  assert.deepEqual(g.parseOrder('@a3 hi', ctx()).target, { kind: 'agent', id: 'a3' });
  assert.deepEqual(g.parseOrder('@god hi', ctx()).target, { kind: 'god' });
});

test('@name with nothing after gives an empty body', () => {
  const r = g.parseOrder('@علي', ctx());
  assert.deepEqual(r.target, { kind: 'agent', id: 'a1' });
  assert.equal(r.body, '');
});

test('an unknown @name falls back to god with a warning', () => {
  const r = g.parseOrder('@Nobody do it', ctx());
  assert.deepEqual(r.target, { kind: 'unknownAgent', name: 'Nobody' });
  assert.deepEqual(r.warnings, [{ code: 'unknownAgent', name: 'Nobody' }]);
  assert.equal(r.body, 'do it');
});

test('a lone @ or "@ " is plain text', () => {
  assert.deepEqual(g.parseOrder('@', ctx()).target, { kind: 'god' });
  const r = g.parseOrder('@ hello', ctx());
  assert.deepEqual(r.target, { kind: 'god' });
  assert.equal(r.body, '@ hello');
});

test('a direct order to an agent Sayed manages carries a warning', () => {
  const r = g.parseOrder('@علي go', ctx());
  assert.deepEqual(codes(r), ['managed']);
  assert.deepEqual(r.warnings[0], { code: 'managed', id: 'a1' });
  assert.deepEqual(codes(g.parseOrder('@zoe go', ctx())), [], 'an agent on hold is not managed');
});

test('a second leading @name only warns', () => {
  const r = g.parseOrder('@zoe @علي both of you', ctx());
  assert.deepEqual(r.target, { kind: 'agent', id: 'a3' });
  assert.equal(r.body, '@علي both of you');
  assert.deepEqual(codes(r), ['extraMention']);
});

/* ---- #project ------------------------------------------------------------- */

test('#project attaches the project id and leaves god as target', () => {
  const r = g.parseOrder('#Billing ship the invoice page', ctx());
  assert.equal(r.projectId, 'p2');
  assert.deepEqual(r.target, { kind: 'god' });
  assert.equal(r.body, 'ship the invoice page');
});

test('#project with Arabic, underscores and shadda', () => {
  const a = g.parseOrder('#موقع_حصّتي صفحة الأسعار', ctx());
  assert.equal(a.projectId, 'p1');
  assert.equal(a.body, 'صفحة الأسعار');
  const b = g.parseOrder('#موقع حصتي صفحة الأسعار', ctx());
  assert.equal(b.projectId, 'p1');
  assert.equal(b.body, 'صفحة الأسعار');
});

test('@agent and #project combine in either order', () => {
  const a = g.parseOrder('@zoe #billing fix it', ctx());
  assert.deepEqual(a.target, { kind: 'agent', id: 'a3' });
  assert.equal(a.projectId, 'p2');
  assert.equal(a.body, 'fix it');
  const b = g.parseOrder('#billing @zoe fix it', ctx());
  assert.deepEqual(b.target, { kind: 'agent', id: 'a3' });
  assert.equal(b.projectId, 'p2');
  assert.equal(b.body, 'fix it');
});

test('an unknown #project warns and is dropped from the body', () => {
  const r = g.parseOrder('#Nowhere build it', ctx());
  assert.equal(r.projectId, undefined);
  assert.deepEqual(r.warnings, [{ code: 'unknownProject', name: 'Nowhere' }]);
  assert.equal(r.body, 'build it');
  assert.deepEqual(r.target, { kind: 'god' });
});

test('the lens project applies when the text names none; #project wins', () => {
  assert.equal(g.parseOrder('do it', ctx({ lensProjectId: 'p1' })).projectId, 'p1');
  assert.equal(g.parseOrder('#billing do it', ctx({ lensProjectId: 'p1' })).projectId, 'p2');
});

/* ---- intent chips ---------------------------------------------------------- */

test('intent chips override the default', () => {
  assert.equal(g.parseOrder('why is CI red', ctx({ intent: 'query' })).intent, 'query');
  assert.equal(g.parseOrder('FYI I merged it', ctx({ intent: 'inform' })).intent, 'inform');
  assert.equal(g.parseOrder('do it', ctx({ intent: 'request' })).intent, 'request');
  assert.equal(g.parseOrder('@علي why?', ctx({ intent: 'query' })).intent, 'query');
});

/* ---- workspace default ---------------------------------------------------- */

test('in a workspace the open agent is the default target', () => {
  const r = g.parseOrder('keep going', ctx({ selectedAgentId: 'a2' }));
  assert.deepEqual(r.target, { kind: 'agent', id: 'a2' });
  assert.equal(r.explicitTarget, false);
  assert.deepEqual(codes(r), ['managed']);
});

test('in a workspace, @name and #project override the default', () => {
  assert.deepEqual(g.parseOrder('@zoe go', ctx({ selectedAgentId: 'a2' })).target, { kind: 'agent', id: 'a3' });
  assert.deepEqual(g.parseOrder('#billing go', ctx({ selectedAgentId: 'a2' })).target, { kind: 'god' });
  assert.deepEqual(g.parseOrder('@Nobody go', ctx({ selectedAgentId: 'a2' })).target, { kind: 'unknownAgent', name: 'Nobody' });
});

test("god's own workspace sends to god; an unknown selection falls back to god", () => {
  assert.deepEqual(g.parseOrder('plan', ctx({ selectedAgentId: 'god' })).target, { kind: 'god' });
  assert.deepEqual(g.parseOrder('plan', ctx({ selectedAgentId: 'gone' })).target, { kind: 'god' });
});

/* ---- commands ------------------------------------------------------------- */

test('/command in English and Arabic', () => {
  const pairs = [
    ['/meeting', 'meeting'], ['/اجتماع', 'meeting'],
    ['/hire', 'hire'], ['/وظف', 'hire'], ['/وظّف', 'hire'],
    ['/board', 'board'], ['/اللوحة', 'board'],
    ['/inbox', 'inbox'], ['/الوارد', 'inbox'],
    ['/floor', 'floor'], ['/fleet', 'fleet'], ['/knowledge', 'knowledge'],
    ['/journal', 'journal'], ['/projects', 'projects'], ['/المشاريع', 'projects'],
    ['/settings', 'settings'], ['/الإعدادات', 'settings'],
    ['/MEETING', 'meeting']
  ];
  for (const [text, name] of pairs) {
    const r = g.parseOrder(text, ctx());
    assert.ok(r.command, `${text} is a command`);
    assert.equal(r.command.name, name, text);
    assert.equal(r.command.args, '');
    assert.deepEqual(r.warnings, [], text);
  }
});

test('command args and a #project after the command', () => {
  const a = g.parseOrder('/meeting #billing weekly sync', ctx());
  assert.equal(a.command.name, 'meeting');
  assert.equal(a.projectId, 'p2');
  assert.equal(a.command.args, 'weekly sync');
  const b = g.parseOrder('  /hire a designer', ctx());
  assert.equal(b.command.name, 'hire');
  assert.equal(b.command.args, 'a designer');
});

test('a command ignores the workspace default and @/# prefixes are not commands', () => {
  const r = g.parseOrder('/board', ctx({ selectedAgentId: 'a2' }));
  assert.equal(r.command.name, 'board');
  assert.deepEqual(r.warnings, []);
});

test('an unknown /command goes to god as text, with a warning', () => {
  const r = g.parseOrder('/usr/bin is missing', ctx({ selectedAgentId: 'a2' }));
  assert.equal(r.command, undefined);
  assert.deepEqual(r.target, { kind: 'god' });
  assert.equal(r.body, '/usr/bin is missing');
  assert.deepEqual(r.warnings, [{ code: 'unknownCommand', name: 'usr/bin' }]);
});

test('// escapes a leading slash', () => {
  const r = g.parseOrder('//meeting is a command', ctx());
  assert.equal(r.command, undefined);
  assert.equal(r.body, '/meeting is a command');
  assert.deepEqual(r.target, { kind: 'god' });
});

test('commandFor and VIEW_COMMANDS', () => {
  assert.equal(g.commandFor('اجتماع'), 'meeting');
  assert.equal(g.commandFor('nope'), null);
  assert.ok(g.VIEW_COMMANDS.has('board'));
  assert.ok(!g.VIEW_COMMANDS.has('meeting'));
});

/* ---- receipts ------------------------------------------------------------- */

const T0 = Date.parse('2026-12-08T10:00:00.000Z');
const iso = (min) => new Date(T0 + min * 60_000).toISOString();

test('ticketsForOrders: cards made after a god order, until the next god order', () => {
  const orders = [
    { id: 'o1', at: iso(0), target: { kind: 'god' } },
    { id: 'o2', at: iso(10), target: { kind: 'god' } }
  ];
  const tasks = [
    { id: 'T-0', createdAt: iso(-1), status: 'todo' },
    { id: 'T-1', createdAt: iso(1), status: 'doing' },
    { id: 'T-2', createdAt: iso(5), status: 'done' },
    { id: 'T-3', createdAt: iso(11), status: 'todo' },
    { id: 'T-4', createdAt: iso(60), status: 'todo' }
  ];
  const m = g.ticketsForOrders(orders, tasks);
  assert.deepEqual(m.get('o1').map((t) => t.id), ['T-1', 'T-2']);
  assert.deepEqual(m.get('o2').map((t) => t.id), ['T-3'], 'T-4 is outside the window');
});

test('ticketsForOrders: direct orders take their agent\'s cards first; recorded ids win', () => {
  const orders = [
    { id: 'g', at: iso(0), target: { kind: 'god' } },
    { id: 'd', at: iso(1), target: { kind: 'agent', id: 'a1' } },
    { id: 'r', at: iso(2), target: { kind: 'god' }, taskIds: ['T-9'] }
  ];
  const tasks = [
    { id: 'T-1', createdAt: iso(1.5), assignee: 'a1', status: 'doing' },
    { id: 'T-2', createdAt: iso(1.6), assignee: 'a2', status: 'todo' },
    { id: 'T-9', createdAt: iso(30), status: 'blocked' }
  ];
  const m = g.ticketsForOrders(orders, tasks);
  assert.deepEqual(m.get('d').map((t) => t.id), ['T-1']);
  assert.deepEqual(m.get('g').map((t) => t.id), ['T-2'], 'god order window ends at the next god order');
  assert.deepEqual(m.get('r').map((t) => t.id), ['T-9']);
});

test('ticketsForOrders caps the cards and tolerates bad dates', () => {
  const orders = [{ id: 'o', at: iso(0), target: { kind: 'god' } }, { id: 'bad', at: 'nope', target: { kind: 'god' } }];
  const tasks = [1, 2, 3, 4, 5].map((n) => ({ id: `T-${n}`, createdAt: iso(n), status: 'todo' }))
    .concat([{ id: 'T-x', createdAt: 'garbage', status: 'todo' }]);
  const m = g.ticketsForOrders(orders, tasks);
  assert.equal(m.get('o').length, g.RECEIPT_MAX_TICKETS);
  assert.equal(m.has('bad'), false);
});
