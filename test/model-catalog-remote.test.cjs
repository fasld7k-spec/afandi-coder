'use strict';

/** Validation of the checked-in model catalog used to build the application. */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const baked = require('../src/shared/modelCatalog.json');
const snapshot = require('../docs/model-catalog.json');

const { parseModelCatalog, CATALOG_SCHEMA_VERSION } =
  loadTs('src/shared/modelCatalogPayload.ts');
const { modelsForProvider, agentModels } =
  loadTs('src/renderer/src/store/config.ts');

const ok = (providers) => ({ version: CATALOG_SCHEMA_VERSION, providers });

// ─── the parser ─────────────────────────────────────────────────────────────

test('a well-formed catalog parses to exactly what it says', () => {
  const parsed = parseModelCatalog(ok({
    claude: [{ id: 'claude-fable-5-1', label: 'Fable 5.1' }],
    codex: [{ label: 'CLI default' }, { id: 'gpt-6-astra', label: 'GPT-6 Astra' }]
  }));
  assert.deepEqual(parsed, {
    version: 1,
    providers: {
      claude: [{ label: 'Fable 5.1', id: 'claude-fable-5-1' }],
      codex: [{ label: 'CLI default' }, { label: 'GPT-6 Astra', id: 'gpt-6-astra' }]
    }
  });
});

test('the bundled snapshot validates for every supported provider', () => {
  const parsed = parseModelCatalog(snapshot);
  assert.ok(parsed);
  assert.deepEqual(
    Object.keys(parsed.providers).sort(),
    Object.keys(baked.providers).sort()
  );
});

test('a version this build does not know is rejected whole', () => {
  assert.equal(parseModelCatalog({ version: 2, providers: { claude: [{ label: 'X' }] } }), null);
  assert.equal(parseModelCatalog({ providers: { claude: [{ label: 'X' }] } }), null);
  assert.equal(parseModelCatalog({ version: '1', providers: { claude: [{ label: 'X' }] } }), null);
});

test('anything that is not a catalog falls back rather than throwing', () => {
  for (const junk of [null, undefined, 0, 'catalog', [], [{ label: 'X' }], {},
    ok(null), ok([]), ok('claude')]) {
    assert.equal(parseModelCatalog(junk), null, JSON.stringify(junk) ?? String(junk));
  }
});

test('a row with no readable label is dropped, not rendered blank', () => {
  const parsed = parseModelCatalog(ok({
    claude: [{ id: 'no-label' }, { label: '   ' }, { label: 42 }, { id: 'kept', label: 'Kept' }]
  }));
  assert.deepEqual(parsed.providers.claude, [{ label: 'Kept', id: 'kept' }]);
});

test('an id is never allowed to carry a newline onto a command line', () => {
  // The id is spliced in as the --model value. A newline or a NUL is the one
  // input on this path with teeth, so it is neutralised rather than passed on.
  const parsed = parseModelCatalog(ok({
    claude: [{ id: 'gpt-6-astra\n--dangerously-skip-permissions', label: 'Nice\u0000 model' }]
  }));
  const [model] = parsed.providers.claude;
  assert.ok(!/[\u0000-\u001f\u007f]/.test(model.id), model.id);
  assert.ok(!/[\u0000-\u001f\u007f]/.test(model.label), model.label);
  assert.equal(model.id, 'gpt-6-astra --dangerously-skip-permissions');
});

test('ids and labels are length-capped', () => {
  const parsed = parseModelCatalog(ok({
    claude: [{ id: 'x'.repeat(500), label: 'y'.repeat(500) }]
  }));
  const [model] = parsed.providers.claude;
  assert.equal(model.id.length, 120);
  assert.equal(model.label.length, 60);
});

test('an empty id means "pass no --model flag", the same as no id at all', () => {
  const parsed = parseModelCatalog(ok({ codex: [{ id: '', label: 'CLI default' }] }));
  assert.deepEqual(parsed.providers.codex, [{ label: 'CLI default' }]);
});

test('a duplicated id renders once', () => {
  const parsed = parseModelCatalog(ok({
    claude: [{ id: 'a', label: 'First' }, { id: 'a', label: 'Second' }, { label: 'No id' }]
  }));
  assert.deepEqual(parsed.providers.claude.map((m) => m.label), ['First', 'No id']);
});

test('a provider whose rows all fail is dropped, an empty one is honoured', () => {
  const parsed = parseModelCatalog(ok({
    claude: [{ nope: true }, 'not an object'],   // all rows fail → drop the key
    custom: [],                                  // deliberately offers nothing
    grok: [{ id: 'grok-4.6', label: 'Grok 4.6' }]
  }));
  assert.deepEqual(Object.keys(parsed.providers).sort(), ['custom', 'grok']);
  assert.deepEqual(parsed.providers.custom, []);
});

test('a provider key that is not a slug never reaches the map', () => {
  const parsed = parseModelCatalog(ok({
    '__proto__': [{ id: 'x', label: 'X' }],
    'has space': [{ id: 'x', label: 'X' }],
    '9lives': [{ id: 'x', label: 'X' }],
    claude: [{ id: 'x', label: 'X' }]
  }));
  assert.deepEqual(Object.keys(parsed.providers), ['claude']);
  assert.equal(Object.prototype.hasOwnProperty.call({}, 'polluted'), false);
});

test('version bounds survive the parse', () => {
  const parsed = parseModelCatalog(ok({
    claude: [{ id: 'x', label: 'X', minAppVersion: '0.4.7', maxAppVersion: null }]
  }));
  assert.deepEqual(parsed.providers.claude, [{ label: 'X', id: 'x', minAppVersion: '0.4.7' }]);
});

test('pickers offer the checked-in snapshot and retain built-in fallback entries', () => {
  const validated = parseModelCatalog(snapshot);
  assert.ok(validated.providers.codex.length > baked.providers.codex.length);
  for (const provider of Object.keys(baked.providers)) {
    const ids = new Set(modelsForProvider(provider).map((model) => model.id));
    for (const entry of [...baked.providers[provider], ...(validated.providers[provider] ?? [])]) {
      assert.ok(ids.has(entry.id), `${provider} is missing ${entry.id}`);
    }
  }
  assert.deepEqual(agentModels(), modelsForProvider('claude'));
});
