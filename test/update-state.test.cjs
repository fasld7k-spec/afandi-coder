'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { parseVersion, isNewer, reduceStatus, describeUpdate, describeUpdateSettings } =
  loadTs('src/shared/updateState.ts');

test('parseVersion accepts v-prefixed and bare semver, rejects junk', () => {
  assert.deepEqual(parseVersion('0.3.6'), [0, 3, 6]);
  assert.deepEqual(parseVersion('v0.3.6'), [0, 3, 6]);
  assert.deepEqual(parseVersion('1.10.2-beta.1'), [1, 10, 2]);
  assert.equal(parseVersion('nightly'), null);
  assert.equal(parseVersion(''), null);
});

test('isNewer compares numerically, not lexically', () => {
  assert.equal(isNewer('0.3.6', '0.3.5'), true);
  assert.equal(isNewer('v0.3.6', '0.3.5'), true);
  // The one a string compare gets wrong: '0.3.10' < '0.3.9' lexically.
  assert.equal(isNewer('0.3.10', '0.3.9'), true);
  assert.equal(isNewer('0.3.5', '0.3.6'), false);
  assert.equal(isNewer('0.3.6', '0.3.6'), false);
  assert.equal(isNewer('garbage', '0.3.6'), false);
});

test('version notices keep the latest known release when a new check begins', () => {
  const available = { state: 'available', version: '0.3.7', url: 'https://example.invalid/release' };
  assert.deepEqual(reduceStatus(available, { state: 'checking' }), available);
  assert.deepEqual(reduceStatus(available, { state: 'not-available' }), available);
  assert.deepEqual(reduceStatus(available, { state: 'error', message: 'timeout' }), available);
  const newer = { ...available, version: '0.3.8' };
  assert.deepEqual(reduceStatus(available, newer), newer);
});

test('the legacy source-release presentation opens the release page', () => {
  const available = { state: 'available', version: '0.3.7', url: 'https://example.invalid/release' };
  assert.equal(describeUpdate(available, '0.3.6').action, 'open-release');
  assert.match(describeUpdate(available, '0.3.6').label, /0\.3\.7/);
  assert.equal(describeUpdateSettings(available, '0.3.6').button, 'Open release page');
  assert.equal(describeUpdateSettings({ state: 'checking' }, '0.3.6').button, null);
  assert.equal(describeUpdate({ state: 'checking' }, '0.3.6').busy, true);
});

test('the UI helpers retain the update error text', () => {
  const failure = { state: 'error', message: 'timeout or offline' };
  assert.match(describeUpdate(failure, '0.3.6').title, /timeout or offline/);
  assert.match(describeUpdateSettings(failure, '0.3.6').detail, /timeout or offline/);
});
