// Run with: node --test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readSource } = require('../source.js');

const kink = (name, choice) => ({ id: null, name, description: 'Invented.', choice });
const read = (data) => readSource(JSON.stringify(data));

test('custom kinks without a choice are left out and named', () => {
  const data = read({
    customKinks: [kink('A', 'fave'), kink('B', 'undecided'), kink('C', 'no'), kink('D', ''), kink('E')],
  });
  assert.deepEqual(data.customKinks.map((k) => k.name), ['A', 'C']);
  assert.deepEqual(data.undecidedCustomKinks, ['B', 'D', 'E']);
});

test('every choice F-list offers is kept, in order', () => {
  const customKinks = ['no', 'maybe', 'yes', 'fave'].map((c) => kink(c, c));
  const data = read({ customKinks });
  assert.deepEqual(data.customKinks, customKinks);
  assert.deepEqual(data.undecidedCustomKinks, []);
});

test('the rest of the source is untouched', () => {
  const rest = { character: { name: 'Test Char' }, kinks: { 71: 'undecided' } };
  assert.deepEqual(read(rest), rest);
});

test('every script the manifest loads is in the release ZIP', () => {
  const root = path.join(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
  for (const js of manifest.content_scripts.flatMap((s) => s.js)) {
    if (!js.includes('/')) assert.ok(workflow.includes(`            ${js} \\`), `${js} is not packaged`);
  }
});
