// Run with: node --test

const test = require('node:test');
const assert = require('node:assert/strict');
const { planGallery, describeTabs, applyGallery } = require('../gallery.js');
const { FakeFlist } = require('./fakeFlist.js');

// A source as character.json has it. tabs: [[id, name, [imageId, ...]], ...]
function tabbedSource(tabs, extra = {}) {
  return {
    galleries: tabs.map(([gallery_id, name]) => ({ gallery_id, name })),
    list: tabs.flatMap(([gallery_id, , ids]) =>
      ids.map((id) => ({ filename: `images/${id}.png`, description: '', gallery_id }))),
    missing: [],
    ...extra,
  };
}

function plainSource(ids, extra = {}) {
  return {
    list: ids.map((id) => ({ filename: `images/${id}.png`, description: '' })),
    missing: [],
    ...extra,
  };
}

const ALL = { images: true, imageTabs: true, imageOrder: true };
const loadFile = async (entry) => new File(['x'], entry.filename.split('/').pop(), { type: 'image/png' });
const run = (flist, images, choose = ALL, more = {}) =>
  applyGallery({ api: flist.api(), images, choose, loadFile, ...more });

test('deletes, uploads and orders a gallery without tabs', async () => {
  const flist = new FakeFlist(['1', '2', '3']);
  const result = await run(flist, plainSource(['3', 'local-a', '1']));
  assert.deepEqual(flist.shape(), ['3', '9000', '1']);
  assert.equal(result.deleted, 1);
  assert.equal(result.uploaded, 1);
  assert.deepEqual(result.problems, []);
});

test('a description goes to the image it belongs to', async () => {
  const flist = new FakeFlist(['1']);
  const source = plainSource(['1', 'local-a', 'local-b']);
  source.list[1].description = 'first';
  source.list[2].description = 'second';
  await run(flist, source);
  assert.deepEqual(flist.shape(), ['1', '9000', '9001']);
  assert.deepEqual(flist.descriptions, { 9000: 'first', 9001: 'second' });
});

test('uploads keep their place when the order box is off because the order already matches', async () => {
  const flist = new FakeFlist(['1', '2']);
  await run(flist, plainSource(['1', 'local-a', '2']), { images: true, imageOrder: false });
  assert.deepEqual(flist.shape(), ['1', '9000', '2']);
});

test('leaves a different order alone when the order box is off', async () => {
  const flist = new FakeFlist(['1', '2']);
  await run(flist, plainSource(['2', '1']), { images: true, imageOrder: false });
  assert.deepEqual(flist.shape(), ['1', '2']);
});

test('an incomplete source never deletes', async () => {
  const flist = new FakeFlist(['1', '2']);
  const result = await run(flist, plainSource(['1'], { missing: ['2'] }));
  assert.deepEqual(flist.shape(), ['1', '2']);
  assert.equal(result.deletesSkipped, 1);
});

test('unknown tabs leave the tabs on F-list alone', async () => {
  for (const galleries of [undefined, null]) {
    const flist = new FakeFlist([['A', ['1', '2']], ['B', ['3']]]);
    const source = plainSource(['3', '2', '1', 'local-a'], { galleries });
    assert.equal(planGallery(source, await flist.api().list()).tabs.changed, false);
    await run(flist, source);
    assert.deepEqual(flist.shape(), [['A', ['2', '1', '9000']], ['B', ['3']]]);
  }
});

test('a source without tabs turns them off and keeps every image', async () => {
  const flist = new FakeFlist([['A', ['1']], ['B', []], ['C', ['2', '3']]]);
  await run(flist, plainSource(['3', '1', '2'], { galleries: [] }));
  assert.deepEqual(flist.shape(), ['3', '1', '2']);
});

test('makes tabs on a profile that has none', async () => {
  const flist = new FakeFlist(['1', '2', '3']);
  await run(flist, tabbedSource([
    ['local-x', 'X', ['3']], ['local-y', 'Y', ['1', 'local-a']], ['local-z', 'Z', ['2']],
  ]));
  // The three tabs took ids 9000 to 9002.
  assert.deepEqual(flist.shape(), [['X', ['3']], ['Y', ['1', '9003']], ['Z', ['2']]]);
});

test('makes a single tab, though F-list always makes two at first', async () => {
  const flist = new FakeFlist(['1', '2']);
  await run(flist, tabbedSource([['local-x', 'Only', ['2', '1']]]));
  assert.deepEqual(flist.shape(), [['Only', ['2', '1']]]);
});

test('matches by id before name, renames, reorders, moves and removes', async () => {
  const flist = new FakeFlist([['A', ['1', '2']], ['B', ['3']], ['Old', ['4']]]);
  const source = tabbedSource([['101', 'A', ['3', '1']], ['100', 'New name', ['2', '4']]]);
  const plan = planGallery(source, await flist.api().list());
  assert.equal(describeTabs(plan.tabs),
    '2 renamed, 1 removed (their images stay), tab order changed, 2 images moved');
  await run(flist, source);
  assert.deepEqual(flist.shape(), [['A', ['3', '1']], ['New name', ['2', '4']]]);
  assert.deepEqual(flist.tabs.map((t) => t.id), [101, 100]);
});

test('matches tabs of another character by name, each only once', async () => {
  const flist = new FakeFlist([['Same', ['1']], ['Same', ['2']]]);
  await run(flist, tabbedSource([['local-a', 'Same', ['1']], ['local-b', 'Same', ['2']]]));
  assert.deepEqual(flist.tabs.map((t) => t.id), [100, 101]);
  assert.deepEqual(flist.shape(), [['Same', ['1']], ['Same', ['2']]]);
});

test('replaces ten tabs by ten others without passing the limit', async () => {
  const names = [...'abcdefghij'];
  const flist = new FakeFlist(names.map((n, i) => [n, [String(i + 1)]]));
  await run(flist, tabbedSource(names.map((n, i) => [`local-${n}`, n.toUpperCase(), [String(i + 1)]])));
  assert.deepEqual(flist.shape(), names.map((n, i) => [n.toUpperCase(), [String(i + 1)]]));
});

test('refuses more tabs than F-list allows before it changes anything', async () => {
  const flist = new FakeFlist(['1']);
  const source = tabbedSource([...'abcdefghijk'].map((n) => [`local-${n}`, n, []]));
  await assert.rejects(run(flist, source), /11 image tabs, but F-list allows 10/);
  assert.deepEqual(flist.calls, ['image-list']);
});

test('tab changes alone never delete or upload an image', async () => {
  const flist = new FakeFlist([['A', ['1']], ['Gone', ['2']]]);
  await run(flist, tabbedSource([['100', 'A', ['1', 'local-a']]]), { imageTabs: true });
  assert.deepEqual(flist.shape(), [['A', ['1', '2']]]);
});

test('images in no tab keep the tabs from being uploaded, and nothing else', async () => {
  for (const gallery_id of [null, 'nowhere']) {
    const flist = new FakeFlist(['1', '2']);
    const source = tabbedSource([['local-x', 'X', ['1', 'local-a']]]);
    source.list.push({ filename: 'images/2.png', gallery_id });
    const plan = planGallery(source, await flist.api().list());
    assert.match(describeTabs(plan.tabs), /^1 image is in no tab yet/);
    assert.equal(plan.tabs.changed, false);
    flist.calls = [];
    await assert.rejects(run(flist, source), /in no tab yet/);
    assert.deepEqual(flist.calls, ['image-list']);
    await run(flist, source, { images: true, imageOrder: true });
    assert.deepEqual(flist.shape(), ['1', '9000', '2']);
  }
});

test('running it again changes nothing', async () => {
  const flist = new FakeFlist([['A', ['1', '2']], ['B', ['3']]]);
  const source = tabbedSource([['100', 'A2', ['3', '2']], ['local-n', 'N', ['1']]]);
  await run(flist, source);
  flist.calls = [];
  await run(flist, source);
  assert.deepEqual([...new Set(flist.calls)], ['image-list']);
});

test('reports an image that fails and goes on with the rest', async () => {
  const flist = new FakeFlist(['1']);
  const result = await run(flist, plainSource(['1', 'local-a', 'local-b']), ALL, {
    loadFile: async (e) => (e.filename.includes('local-a') ? null : loadFile(e)),
  });
  assert.equal(result.uploaded, 1);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /local-a\.png: its file is not in the source/);
});

test('a refused tab change stops before any image is touched', async () => {
  const flist = new FakeFlist(['1', '2']);
  flist.failOn['gallery-add'] = 'No.';
  await assert.rejects(run(flist, tabbedSource([['local-x', 'X', ['1', 'local-a']]])), /No\./);
  assert.deepEqual(flist.shape(), ['1', '2']);
});

test('stops between images when cancelled', async () => {
  const flist = new FakeFlist([]);
  let uploads = 0;
  const result = await run(flist, plainSource(['local-a', 'local-b']), ALL, {
    loadFile: async (e) => { uploads++; return loadFile(e); },
    cancelled: () => uploads > 0,
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.uploaded, 1);
});

test('a second import recognises what the first one uploaded', async () => {
  const flist = new FakeFlist(['1']);
  // Ids of images F-list no longer has, as after changing a whole gallery.
  const source = tabbedSource([['local-x', 'Royal', ['70', '71']]]);
  source.list.push({ filename: 'images/local-a.png', gallery_id: null });
  const known = {};
  const more = { known, remember: async (from, to) => { known[from] = to; } };
  const first = await run(flist, source, { images: true, imageOrder: true }, more);
  assert.match(first.tabsProblem, /1 image is in no tab yet/);
  assert.deepEqual(known, { 70: '9000', 71: '9001', 'local-a': '9002' });

  source.list[2].gallery_id = 'local-x';
  const plan = planGallery(source, await flist.api().list(), known);
  assert.deepEqual([plan.uploads.length, plan.deletes.length], [0, 0]);
  const second = await run(flist, source, ALL, more);
  assert.deepEqual([second.uploaded, second.deleted, second.tabsProblem], [0, 0, null]);
  assert.deepEqual(flist.shape(), [['Royal', ['9000', '9001', '9002']]]);
});

test('a remembered image that is gone from F-list is uploaded again', async () => {
  const flist = new FakeFlist(['1']);
  const plan = planGallery(plainSource(['1', '70']), await flist.api().list(), { 70: '9000' });
  assert.deepEqual(plan.uploads.map((i) => i.id), ['70']);
});

test('two source images never become the same one on F-list', async () => {
  const flist = new FakeFlist(['9000']);
  const known = { 70: '9000', 71: '9000' };
  const plan = planGallery(plainSource(['70', '71']), await flist.api().list(), known);
  assert.deepEqual(plan.source.list.map((i) => i.id), ['9000', '71']);
});
