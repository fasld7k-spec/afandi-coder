'use strict';

// The digits preference (src/renderer/src/design/digits.ts, Mission Control
// redesign 2026-12, blueprint 6.14): ٣٤ or 34 for the numbers a caller passes
// in, and nothing else.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const d = loadTs('src/renderer/src/design/digits.ts');

test('latin, or no preference, writes the number as it is', () => {
  assert.equal(d.fmtNum(34, 'latin'), '34');
  assert.equal(d.fmtNum(0, 'latin'), '0');
  assert.equal(d.fmtNum(1.5, undefined), '1.5');
  assert.equal(d.fmtNum('12', null), '12');
});

test('arabic turns every digit into Arabic-Indic', () => {
  assert.equal(d.fmtNum(0, 'arabic'), '٠');
  assert.equal(d.fmtNum(34, 'arabic'), '٣٤');
  assert.equal(d.fmtNum(1234567890, 'arabic'), '١٢٣٤٥٦٧٨٩٠');
  assert.equal(d.fmtNum(-7, 'arabic'), '-٧');
});

test('a number keeps its fraction with the Arabic decimal separator', () => {
  assert.equal(d.fmtNum(2.5, 'arabic'), '٢٫٥');
});

test('a string is a number already written out: only its digits change', () => {
  assert.equal(d.fmtNum('3/5', 'arabic'), '٣/٥');
  assert.equal(d.fmtNum('1.2k', 'arabic'), '١.٢k');
  assert.equal(d.fmtNum('', 'arabic'), '');
});

test('NaN and Infinity are left as JavaScript writes them', () => {
  assert.equal(d.fmtNum(Number.NaN, 'arabic'), 'NaN');
  assert.equal(d.fmtNum(Number.POSITIVE_INFINITY, 'arabic'), 'Infinity');
});

test('the preference normalises to latin unless it says arabic', () => {
  assert.equal(d.normalizeDigits('arabic'), 'arabic');
  assert.equal(d.normalizeDigits('latin'), 'latin');
  assert.equal(d.normalizeDigits(undefined), 'latin');
  assert.equal(d.normalizeDigits('ARABIC'), 'latin');
  assert.equal(d.normalizeDensity('compact'), 'compact');
  assert.equal(d.normalizeDensity('x'), 'comfortable');
  assert.equal(d.normalizeArabicSize(2), 2);
  assert.equal(d.normalizeArabicSize('2'), 2);
  assert.equal(d.normalizeArabicSize(3), 1);
});

test('the live preference follows setDigitsPreference and applyAppearance', () => {
  assert.equal(d.digitsPreference(), 'latin');
  d.setDigitsPreference('arabic');
  assert.equal(d.digitsPreference(), 'arabic');
  // No document under node: applyAppearance still sets the digits.
  d.applyAppearance({ digits: 'latin' });
  assert.equal(d.digitsPreference(), 'latin');
  d.applyAppearance(null);
  assert.equal(d.digitsPreference(), 'latin');
});
