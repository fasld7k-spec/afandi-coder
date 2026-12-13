'use strict';

// hasArabic decides when the chat pane gives a block its own (right to left)
// direction, whatever the UI language.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { hasArabic } = loadTs('src/shared/arabicText.ts');

test('Arabic letters are found, with or without tashkeel', () => {
  assert.equal(hasArabic('مرحبا'), true);
  assert.equal(hasArabic('مُحَمَّدٌ'), true);
  assert.equal(hasArabic('README.md تم تعديله'), true);
});

test('presentation forms and Persian letters count', () => {
  assert.equal(hasArabic('ﺍ'), true); // ALEF isolated form
  assert.equal(hasArabic('ﻻ'), true); // LAM-ALEF ligature
  assert.equal(hasArabic('گچپژ'), true);   // Persian letters
});

test('English, ASCII digits and empty text are not Arabic', () => {
  assert.equal(hasArabic('hello world'), false);
  assert.equal(hasArabic('0123456789'), false);
  assert.equal(hasArabic(''), false);
  assert.equal(hasArabic('café — « naïve »'), false);
});
