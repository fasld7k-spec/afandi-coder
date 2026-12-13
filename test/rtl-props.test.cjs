'use strict';

// The Mission Control shell is written direction-free from the start.
//
// The new folders (src/renderer/src/shell, inbox, views) use logical CSS only:
// insetInlineStart / insetInlineEnd, marginInline*, paddingInline*,
// borderInline*, textAlign: 'start' / 'end'. A physical side (left / right)
// is what breaks Arabic: the panel stays on the wrong edge when the row
// mirrors. This scans those folders for the physical forms in .ts, .tsx and
// .css and fails on any it finds.
//
// A line that truly means a physical side (a drag delta in screen pixels, a
// canvas coordinate) may carry the escape comment `// rtl-ok` (or
// `/* rtl-ok */` in CSS) on the same line. Comment lines are not scanned.
// Folders that do not exist yet are skipped, so this passes before the shell
// lands and guards it from the first file on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RENDERER = path.resolve(__dirname, '..', 'src', 'renderer', 'src');
const FOLDERS = ['shell', 'inbox', 'views'];

/** Each physical-side pattern with the logical form to use instead. */
const RULES = [
  { re: /\b(?:margin|padding)(?:Left|Right)\b/, use: 'marginInlineStart / paddingInlineEnd …' },
  { re: /\bborder(?:Left|Right)/, use: 'borderInlineStart / borderInlineEnd …' },
  { re: /\b(?:margin|padding|border)-(?:left|right)\b/, use: 'margin-inline-start / padding-inline-end / border-inline-start …' },
  { re: /(?<![\w$'"-])(?:left|right)\s*:/, use: 'insetInlineStart / insetInlineEnd (inset-inline-start in CSS)' },
  { re: /\btextAlign\s*:\s*['"](?:left|right)['"]/, use: "textAlign: 'start' / 'end'" },
  { re: /\btext-align\s*:\s*(?:left|right)\b/, use: 'text-align: start / end' },
  { re: /\bto (?:left|right)\b/, use: 'a gradient flipped by direction, or `to inline-end` via a variable' }
];

const ESCAPE = /rtl-ok/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

/** The violations in one file's text: { line, text, use }. */
function violations(src) {
  const out = [];
  src.split(/\r?\n/).forEach((text, i) => {
    if (COMMENT_LINE.test(text) || ESCAPE.test(text)) return;
    for (const rule of RULES) {
      if (rule.re.test(text)) {
        out.push({ line: i + 1, text: text.trim(), use: rule.use });
        break;
      }
    }
  });
  return out;
}

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(?:tsx?|css)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

test('the scanner flags physical sides and passes logical ones', () => {
  const bad = [
    "style={{ marginLeft: 8 }}",
    "style={{ paddingRight: 4 }}",
    "borderLeft: '1px solid var(--mc-line)'",
    "borderRightColor: 'red'",
    "left: 0,",
    "{ right: 12 }",
    "textAlign: 'left'",
    'textAlign: "right"',
    'background: linear-gradient(to right, a, b)',
    '.x { margin-left: 4px; }',
    '.x { left: 0; }',
    '.x { text-align: right; }',
    '.x { border-right: 1px solid; }'
  ];
  for (const line of bad) assert.equal(violations(line).length, 1, `should flag: ${line}`);
  const good = [
    'style={{ marginInlineStart: 8, paddingInlineEnd: 4 }}',
    "borderInlineStart: '1px solid var(--mc-line)'",
    'insetInlineStart: 0,',
    "textAlign: 'start'",
    '.x { inset-inline-start: 0; margin-inline-end: 4px; text-align: end; }',
    "const side = rtl ? 'left' : 'right';",
    'const leftover = 3;',
    'style={{ left: x }} // rtl-ok: canvas pixels',
    '// marginLeft used to be here',
    ' * left: is physical'
  ];
  for (const line of good) assert.deepEqual(violations(line), [], `should pass: ${line}`);
});

test('the Mission Control folders use logical CSS only', () => {
  const found = [];
  for (const folder of FOLDERS) {
    const dir = path.join(RENDERER, folder);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const file of sourceFiles(dir)) {
      const rel = path.relative(RENDERER, file).split(path.sep).join('/');
      for (const v of violations(fs.readFileSync(file, 'utf8'))) {
        found.push(`${rel}:${v.line}  ${v.text}\n      use ${v.use}`);
      }
    }
  }
  assert.deepEqual(found, [], `physical CSS in the shell (add \`// rtl-ok\` only for real screen coordinates):\n  ${found.join('\n  ')}`);
});
