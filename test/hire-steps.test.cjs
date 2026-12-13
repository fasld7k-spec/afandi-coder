'use strict';

// The hire sheet's steps (shell/hireSteps.ts, blueprint 3.13): which step
// each missing field lives on, when Next and the step rail let the person
// on, the twin's name, and the project a new hire joins.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const h = loadTs('src/renderer/src/shell/hireSteps.ts');

const FULL = { name: 'Jim', cwd: 'C:/work/app', command: 'claude' };
const EMPTY = { name: '', cwd: '', command: '' };

test('hire has three steps, edit two (no folder step)', () => {
  assert.deepEqual([...h.stepsFor('hire')], ['who', 'where', 'what']);
  assert.deepEqual([...h.stepsFor('edit')], ['who', 'what']);
  assert.equal(h.isHireStep('where'), true);
  assert.equal(h.isHireStep('advanced'), false);
});

test('problems come in the classic order: name, folder, command', () => {
  assert.deepEqual(h.hireProblems(EMPTY), ['name', 'folder', 'command']);
  assert.deepEqual(h.hireProblems(FULL), []);
  assert.equal(h.firstProblem({ ...FULL, name: '   ' }), 'name');
  assert.equal(h.firstProblem({ ...FULL, cwd: '' }), 'folder');
  assert.equal(h.firstProblem({ ...FULL, command: ' ' }), 'command');
  assert.equal(h.firstProblem(FULL), null);
});

test('the folder check matches the classic modal (empty only)', () => {
  assert.equal(h.firstProblem({ ...FULL, cwd: ' ' }), null);
});

test('edit mode checks only the command', () => {
  assert.deepEqual(h.hireProblems({ name: '', cwd: '', command: 'codex' }, 'edit'), []);
  assert.deepEqual(h.hireProblems({ name: '', cwd: '', command: '' }, 'edit'), ['command']);
});

test('each problem maps to its step and its error key', () => {
  assert.equal(h.PROBLEM_STEP.name, 'who');
  assert.equal(h.PROBLEM_STEP.folder, 'where');
  assert.equal(h.PROBLEM_STEP.command, 'what');
  assert.equal(h.PROBLEM_KEY.name, 'addAgent.errName');
  assert.equal(h.PROBLEM_KEY.folder, 'addAgent.errFolder');
  assert.equal(h.PROBLEM_KEY.command, 'addAgent.errCommand');
  assert.equal(h.stepToFix({ ...FULL, cwd: '' }), 'where');
  assert.equal(h.stepToFix(FULL), null);
});

test('a step can be left only when its own fields are filled', () => {
  assert.equal(h.canLeave('who', { ...EMPTY, name: 'Ada' }), true);
  assert.equal(h.canLeave('who', EMPTY), false);
  assert.equal(h.canLeave('where', { ...EMPTY, cwd: '/x' }), true);
  assert.equal(h.canLeave('where', { ...FULL, cwd: '' }), false);
  assert.equal(h.canLeave('what', { ...EMPTY, command: 'agy' }), true);
  assert.deepEqual(h.stepProblems('who', EMPTY), ['name']);
  assert.deepEqual(h.stepProblems('what', EMPTY), ['command']);
});

test('next / previous / last follow the mode', () => {
  assert.equal(h.nextStep('who'), 'where');
  assert.equal(h.nextStep('where'), 'what');
  assert.equal(h.nextStep('what'), null);
  assert.equal(h.prevStep('who'), null);
  assert.equal(h.prevStep('what'), 'where');
  assert.equal(h.nextStep('who', 'edit'), 'what');
  assert.equal(h.prevStep('what', 'edit'), 'who');
  assert.equal(h.isLastStep('what'), true);
  assert.equal(h.isLastStep('where'), false);
  assert.equal(h.stepIndex('where'), 1);
  assert.equal(h.stepIndex('where', 'edit'), -1);
});

test('the step rail goes back freely and forward only past filled steps', () => {
  assert.equal(h.canJumpTo('who', 'what', EMPTY), true);
  assert.equal(h.canJumpTo('what', 'who', EMPTY), false);
  assert.equal(h.canJumpTo('where', 'who', { ...EMPTY, name: 'Ada' }), true);
  assert.equal(h.canJumpTo('what', 'who', { ...EMPTY, name: 'Ada' }), false);
  assert.equal(h.canJumpTo('what', 'who', { ...EMPTY, name: 'Ada', cwd: '/x' }), true);
  // Edit has no folder step: the target is never reachable.
  assert.equal(h.canJumpTo('where', 'who', FULL, 'edit'), false);
  assert.equal(h.canJumpTo('what', 'who', { ...EMPTY, name: '' }, 'edit'), true);
});

test('a twin gets the next free number', () => {
  assert.equal(h.twinName('Jim', []), 'Jim 2');
  assert.equal(h.twinName('Jim', ['jim 2']), 'Jim 3');
  assert.equal(h.twinName('Jim 2', ['Jim', 'Jim 2']), 'Jim 3');
  assert.equal(h.twinName('  علي ', ['علي 2']), 'علي 3');
  assert.equal(h.twinName('', []), 'Agent 2');
});

const PROJECTS = [
  { id: 'p1', cwd: 'C:/a', members: ['x'] },
  { id: 'p2', members: ['y', 'z'] },
  { id: 'p3', cwd: 'C:/c', members: ['w'], archived: true }
];

test('the default project: named, else the lens, else the twin\'s team', () => {
  assert.equal(h.defaultHireProject(PROJECTS, { preferId: 'p2', lensId: 'p1' }), 'p2');
  assert.equal(h.defaultHireProject(PROJECTS, { preferId: 'gone', lensId: 'p1' }), 'p1');
  assert.equal(h.defaultHireProject(PROJECTS, { cloneOfId: 'z' }), 'p2');
  assert.equal(h.defaultHireProject(PROJECTS, {}), null);
  // Archived projects are never picked.
  assert.equal(h.defaultHireProject(PROJECTS, { lensId: 'p3' }), null);
  assert.equal(h.defaultHireProject(PROJECTS, { cloneOfId: 'w' }), null);
});

test('a project sets the folder only when it has one', () => {
  assert.equal(h.cwdForProject(PROJECTS, 'p1', 'C:/old'), 'C:/a');
  assert.equal(h.cwdForProject(PROJECTS, 'p2', 'C:/old'), 'C:/old');
  assert.equal(h.cwdForProject(PROJECTS, null, 'C:/old'), 'C:/old');
  assert.equal(h.cwdForProject(PROJECTS, 'nope', ''), '');
});

test('the new agent joins the team once', () => {
  assert.deepEqual(h.withMember(['a', 'b'], 'c'), ['a', 'b', 'c']);
  assert.deepEqual(h.withMember(['a', 'c'], 'c'), ['a', 'c']);
  assert.deepEqual(h.withMember(['a', 'a', ''], 'b'), ['a', 'b']);
});
