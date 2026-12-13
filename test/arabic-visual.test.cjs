'use strict';
/**
 * Arabic in the terminal (src/shared/arabicVisual.ts): joined letters, right to
 * left, same length, escapes untouched, and reversible for read-back.
 */

const assert = require('node:assert');
const av = require('./load-ts.cjs')('src/shared/arabicVisual.ts');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (err) { failures++; console.log(`  ✗ ${name}\n     ${err && err.message}`); }
}
const cp = (s) => Array.from(s).map((c) => c.codePointAt(0).toString(16));
const ESC = '\x1b';

test('joins letters and lays them out right to left', () => {
  // مرحبا: م initial, ر final, ح initial, ب medial, ا final; drawn reversed
  const v = av.toVisualArabic('مرحبا');
  assert.deepStrictEqual(cp(v), ['fe8e', 'fe92', 'fea3', 'feae', 'fee3']);
});

test('keeps the cell count, so cursor moves still line up', () => {
  for (const s of ['أهلاً! أنا Adel.', 'خلّصت 12 مهمة', 'سطر\r\nسطر تاني']) {
    assert.strictEqual(Array.from(av.toVisualArabic(s)).length, Array.from(s).length);
  }
});

test('leaves Latin text and escapes alone', () => {
  assert.strictEqual(av.toVisualArabic(`hello ${ESC}[31mred${ESC}[0m`), `hello ${ESC}[31mred${ESC}[0m`);
  const s = `${ESC}[1mمن${ESC}[0m done`;
  const v = av.toVisualArabic(s);
  assert.ok(v.startsWith(`${ESC}[1m`) && v.includes(`${ESC}[0m done`));
});

test('numbers and Latin words inside Arabic keep their own order', () => {
  const v = av.toVisualArabic('عندي 3.5 ملف API هنا');
  assert.ok(v.includes('3.5'), v);
  assert.ok(v.includes('API'), v);
  // the last Arabic word is drawn first
  assert.strictEqual(av.toLogicalArabic(v), 'عندي 3.5 ملف API هنا');
});

test('read-back gives the text as written', () => {
  for (const s of ['مرحبا يا عادل', 'أهلاً! أنا Adel. ما عندي شغل (لسه)', 'سؤال؟ نعم، تمام']) {
    assert.strictEqual(av.toLogicalArabic(av.toVisualArabic(s)), s);
  }
});

test('marks stay on their letter', () => {
  const v = av.toVisualArabic('خلّص');
  const chars = Array.from(v);
  const shadda = chars.indexOf('ّ');
  assert.ok(shadda > 0, 'shadda kept');
  assert.notStrictEqual(chars[shadda - 1].codePointAt(0), 0x0651);
});

test('text with no Arabic is returned as is', () => {
  const s = `plain ${ESC}]0;title\x07 text`;
  assert.strictEqual(av.toVisualArabic(s), s);
});

// Claude Code writes ESC[1C where a space goes; the sentence must still read
// right to left as a whole, not word by word.
const strip = (s) => s.replace(/\x1b\[[0-9;:]*[A-Za-z]/g, '');

test('a sentence spaced with cursor moves reads right to left as a whole', () => {
  const plain = av.toVisualArabic('قل لي وش المهمة');
  const moved = av.toVisualArabic(`قل${ESC}[1Cلي${ESC}[1Cوش${ESC}[1Cالمهمة`);
  assert.strictEqual(moved, plain);
  assert.strictEqual(av.toLogicalArabic(moved), 'قل لي وش المهمة');
});

test('a bold word inside the sentence keeps its colour and its place', () => {
  const v = av.toVisualArabic(`${ESC}[1mمهم${ESC}[22m${ESC}[1Cجدا`);
  assert.strictEqual(av.toLogicalArabic(strip(v)), 'مهم جدا');
  // drawn: «جدا» plain, then «مهم» bold on its left; it ends in the plain state
  const bold = v.indexOf(`${ESC}[0;1m`);
  assert.ok(bold > 0 && bold < v.indexOf('ﻣ'), JSON.stringify(v));
  assert.ok(v.endsWith(`${ESC}[0m`), JSON.stringify(v));
});

test('colours in force before a run survive it, however many came before', () => {
  const st = new av.ArabicStream();
  let s = `${ESC}[44m`;
  for (let i = 0; i < 40; i++) s += `${ESC}[31mx${ESC}[39m`;
  const v = st.push(`${s} عربي ${ESC}[1mكلمة${ESC}[22m after\n`);
  const resets = [...v.matchAll(/\x1b\[0[;0-9]*m/g)].map((m) => m[0]);
  assert.ok(resets.length > 0, JSON.stringify(v));
  for (const r of resets) assert.ok(r.includes('44'), JSON.stringify(v));
});

test('a colour split across two chunks is still followed', () => {
  const st = new av.ArabicStream();
  const out = st.push(`${ESC}[4`) + st.push('4mhello ') + st.push(`عربي ${ESC}[1mكلمة${ESC}[22m tail\n`);
  assert.ok(out.startsWith(`${ESC}[44mhello `), JSON.stringify(out));
  const resets = [...out.matchAll(/\x1b\[0[;0-9]*m/g)].map((m) => m[0]);
  for (const r of resets) assert.ok(r.includes('44'), JSON.stringify(out));
});

test('a line redrawn in place with no line end is not held past the cursor move', () => {
  const st = new av.ArabicStream();
  let drawn = '';
  for (let i = 0; i < 200; i++) drawn += st.push(`${ESC}[5;1Hمرحبا ${i}`);
  // every redraw but the latest has been drawn
  assert.ok(drawn.split(`${ESC}[5;1H`).length >= 200, String(drawn.length));
  assert.ok(st.holding);
  assert.ok(st.flush().length > 0);
});

test('a held line never grows past the cap', () => {
  const st = new av.ArabicStream();
  let drawn = '';
  for (let i = 0; i < 2000; i++) drawn += st.push('كلمة ');
  assert.ok(drawn.length > 0);
});

test('reset forgets held text and colours', () => {
  const st = new av.ArabicStream();
  st.push(`${ESC}[41mتم`);
  st.reset();
  assert.ok(!st.holding);
  const v = st.push(`عربي ${ESC}[1mكلمة${ESC}[22m\n`);
  assert.ok(!v.includes('41'), JSON.stringify(v));
});

test('ESC c resets the colours it follows', () => {
  const st = new av.ArabicStream();
  const v = st.push(`${ESC}[41mx${ESC}cعربي ${ESC}[1mكلمة${ESC}[22m\n`);
  const after = v.slice(v.indexOf(`${ESC}c`));
  assert.ok(!after.includes('41'), JSON.stringify(v));
});

test('a cursor move after the last Arabic word stays a move', () => {
  const v = av.toVisualArabic(`هلا${ESC}[68C${ESC}[K`);
  assert.ok(v.endsWith(`${ESC}[68C${ESC}[K`), JSON.stringify(v));
});

test('a line that comes in two chunks is drawn once, whole', () => {
  const st = new av.ArabicStream();
  const a = st.push('\r\nقل لي');
  assert.strictEqual(a, '\r\n');
  assert.ok(st.holding);
  const b = st.push(' وش المهمة\r\n');
  assert.strictEqual(av.toLogicalArabic(b.replace(/\r\n$/, '')), 'قل لي وش المهمة');
  assert.strictEqual(st.flush(), '');
});

test('a line end inside a title string does not split it', () => {
  const st = new av.ArabicStream();
  const s = `${ESC}]0;سطر\nثاني\x07`;
  assert.strictEqual(st.push(s) + st.flush(), s);
});

test('a title string cut across two chunks is left as it is', () => {
  const st = new av.ArabicStream();
  const out = st.push(`${ESC}]0;title `) + st.push(`مرحبا${ESC}\\`) + st.flush();
  assert.strictEqual(out, `${ESC}]0;title مرحبا${ESC}\\`);
});

test('a flush never writes half an escape, so its colour is still followed', () => {
  const st = new av.ArabicStream();
  const a = st.push(`x${ESC}[3`);
  assert.ok(!st.holding, 'half an escape is not a held line');
  const out = a + st.flush() + st.push(`1mab ${ESC}[1mكلمة${ESC}[22m عربي\n`);
  assert.ok(out.includes(`${ESC}[31m`), JSON.stringify(out));
  for (const m of out.matchAll(/\x1b\[0[;0-9]*m/g)) assert.ok(m[0].includes('31'), JSON.stringify(out));
});

test('a long cursor jump inside Arabic stays a jump and ends the run', () => {
  const v = av.toVisualArabic(`عربي${ESC}[200Cكلمة`);
  assert.ok(v.includes(`${ESC}[200C`), JSON.stringify(v));
  assert.strictEqual(Array.from(strip(v)).length, 8);
});

test('the underline style survives a run', () => {
  const v = av.toVisualArabic(`${ESC}[4:3mx عربي ${ESC}[1mكلمة${ESC}[22m\n`);
  for (const m of v.matchAll(/\x1b\[0[;0-9]*m((?:\x1b\[[0-9:]+m)*)/g)) assert.ok(m[1].includes('4:3'), JSON.stringify(v));
});

test('read-back leaves a line written as it came (Arabic mode) alone', () => {
  assert.strictEqual(av.toLogicalArabic('مرحبا يا عادل'), 'مرحبا يا عادل');
});

test('brackets round Arabic are drawn as a pair and read back as written', () => {
  const cases = { '(لسه)': '(ﻪﺴﻟ)', 'see (عربي) here': 'see (ﻲﺑﺮﻋ) here', '[عربي]': '[ﻲﺑﺮﻋ]', '(لسه).': '.(ﻪﺴﻟ)', '«مرحبا»': '«ﺎﺒﺣﺮﻣ»' };
  for (const [s, shown] of Object.entries(cases)) {
    const v = av.toVisualArabic(s);
    assert.strictEqual(v, shown, s);
    assert.strictEqual(av.toLogicalArabic(v), s, s);
  }
});

test('an escape left open by a process that exited is dropped', () => {
  const st = new av.ArabicStream();
  assert.strictEqual(st.push('done\x1b['), 'done');
  st.dropOpenEscape();
  assert.strictEqual(st.push('hello\r\n'), 'hello\r\n');
});

test('every split of a chunked frame draws what the whole frame draws', () => {
  const frame = `${ESC}[2K${ESC}[1G${ESC}[38;2;0;0;0m● ${ESC}[1mمرحبا${ESC}[22m${ESC}[1Cيا${ESC}[1Cعادل (لسه).${ESC}[m\r\n${ESC}]8;;https://x.y${ESC}\\رابط${ESC}]8;;${ESC}\\${ESC}[5;3Hتم${ESC}[K\r\n`;
  const whole = av.toVisualArabic(frame);
  const cps = Array.from(frame);
  for (let k = 1; k < cps.length; k++) {
    const st = new av.ArabicStream();
    const out = st.push(cps.slice(0, k).join('')) + st.push(cps.slice(k).join('')) + st.flush();
    assert.strictEqual(out, whole, `split at ${k}`);
  }
});

test('an opening bracket at the end of a chunk still pairs with the Arabic after it', () => {
  for (const [a, b] of [['Run (', 'لسه) done'], [`${ESC}[1m(`, 'كلمة)']]) {
    const st = new av.ArabicStream();
    const out = st.push(a) + st.push(b) + st.flush();
    assert.strictEqual(out, av.toVisualArabic(a + b), JSON.stringify(out));
  }
  const st = new av.ArabicStream();
  assert.strictEqual(st.push('f(') + st.flush(), 'f(');
});

test('a word gap made by a cursor move is not underlined', () => {
  const v = av.toVisualArabic(`${ESC}[4mكلمة${ESC}[1Cأخرى${ESC}[24m`);
  // the gap space is drawn in a state with no underline, the words with it
  const gap = v.indexOf(' ');
  const before = v.slice(0, gap);
  const lastCode = before.slice(before.lastIndexOf(`${ESC}[`));
  assert.ok(!/[;[]4[;m]/.test(lastCode), JSON.stringify(v));
  assert.strictEqual(av.toLogicalArabic(strip(v)), 'كلمة أخرى');
});

test('Claude Code lays the line out itself: only the letters are joined', () => {
  // Claude Code's own bytes for «جاهز. الأرضية فيها 20 وكيل.» (recorded 8 Dec 2026):
  // already right to left, words split by cursor moves.
  const raw = `●${ESC}[m${ESC}[1C.ليكو${ESC}[1C20${ESC}[1Cاهيف${ESC}[1Cةيضرألا${ESC}[1C.زهاج`;
  const st = new av.ArabicStream();
  st.preordered = true;
  const v = st.push(raw) + st.flush();
  const shown = v.replace(/\x1b\[1C/g, ' ').replace(/\x1b\[[0-9;]*m/g, '');
  assert.strictEqual(shown, '● .ﻞﻴﻛﻭ 20 ﺎﻬﻴﻓ ﺔﻴﺿﺭﺄﻟﺍ .ﺰﻫﺎﺟ', JSON.stringify(shown));
  assert.strictEqual(av.toLogicalArabic(shown), '● جاهز. الأرضية فيها 20 وكيل.');
});

test('Arabic mode: Claude Code\'s reversed line comes back in reading order, unshaped', () => {
  const raw = `●${ESC}[m${ESC}[1C.ليكو${ESC}[1C20${ESC}[1Cاهيف${ESC}[1Cةيضرألا${ESC}[1C.زهاج`;
  const st = new av.ArabicStream();
  st.preordered = true;
  st.toReading = true;
  const v = st.push(raw) + st.flush();
  const shown = v.replace(/\x1b\[1C/g, ' ').replace(/\x1b\[[0-9;]*m/g, '');
  assert.strictEqual(shown, '● جاهز. الأرضية فيها 20 وكيل.', JSON.stringify(shown));
  assert.ok(!/[ﭐ-﻿]/.test(v), 'no presentation forms in Arabic mode');
});

if (failures) { console.log(`\n${failures} failing`); process.exit(1); }
