// f-list.net's image endpoints as they were seen to behave on 26 Dec 2026,
// refusals included.

const assert = require('node:assert/strict');
const { createApi } = require('../gallery.js');

class FakeFlist {
  // tabs: [[name, [imageId, ...]], ...], or a plain list of image ids
  // for a gallery without tabs.
  constructor(gallery) {
    this.nextId = 9000;
    this.calls = [];
    this.descriptions = {};
    this.failOn = {};
    const tabbed = Array.isArray(gallery[0]);
    this.tabs = tabbed ? gallery.map(([name], i) => ({ id: 100 + i, name })) : [];
    this.images = tabbed
      ? gallery.flatMap(([, ids], i) => ids.map((id) => ({ id, tab: 100 + i })))
      : gallery.map((id) => ({ id, tab: null }));
  }

  api() {
    return createApi({
      characterId: '1',
      csrfToken: 'token',
      request: async (endpoint, body) => {
        assert.equal(body.get('csrf_token'), 'token');
        this.calls.push(endpoint);
        const answer = this.failOn[endpoint]
          ? { error: this.failOn[endpoint] }
          : { error: '', ...this[endpoint](body) };
        return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(answer)) };
      },
    });
  }

  galleries() {
    return this.tabs.map((t, i) => ({
      gallery_id: t.id, name: t.name, sort_order: i,
      count: this.images.filter((x) => x.tab === t.id).length,
    }));
  }

  sorted() {
    if (this.tabs.length === 0) return this.images;
    return this.tabs.flatMap((t) => this.images.filter((i) => i.tab === t.id));
  }

  'image-list'() {
    return {
      images: this.sorted().map((i, n) => ({
        image_id: String(i.id), sort_order: String(n), gallery_id: i.tab,
      })),
      galleries: this.galleries(),
      max_tabs: 10,
    };
  }

  'image-add'(body) {
    assert.ok(body.get('image_file') instanceof File);
    const tab = body.get('gallery_id') ? Number(body.get('gallery_id')) : null;
    assert.equal(tab === null, this.tabs.length === 0, 'an upload names a tab when there are tabs');
    const id = String(this.nextId++);
    // New images go first, which is what misled extension 0.1.1.
    this.images.unshift({ id, tab });
    return { image: { image_id: Number(id), gallery_id: tab } };
  }

  'image-edit'(body) {
    this.descriptions[body.get('image_id')] = body.get('description');
  }

  'image-delete'(body) {
    const ids = body.getAll('image_ids[]');
    this.images = this.images.filter((i) => !ids.includes(i.id));
  }

  'image-move'(body) {
    const ids = body.getAll('image_ids[]');
    const moved = this.images.filter((i) => ids.includes(i.id));
    this.images = [...this.images.filter((i) => !ids.includes(i.id)), ...moved];
    moved.forEach((i) => { i.tab = Number(body.get('gallery_id')); });
    return { galleries: this.galleries() };
  }

  'image-sort'(body) {
    const tab = body.get('gallery_id') ? Number(body.get('gallery_id')) : null;
    if (tab !== null && !this.tabs.some((t) => t.id === tab)) return { error: "That tab doesn't exist." };
    if (tab === null && this.tabs.length > 0) return { error: "That tab doesn't exist." };
    // Images of another tab are ignored without a word.
    const wanted = body.getAll('image_ids[]')
      .map((id) => this.images.find((i) => i.id === id && i.tab === tab)).filter(Boolean);
    const others = this.images.filter((i) => !wanted.includes(i));
    this.images = [...wanted, ...others];
  }

  'gallery-add'(body) {
    const name = body.get('name');
    if (!name.trim() || name.length > 40) return { error: 'Tab names can be 1 to 40 characters.' };
    if (this.tabs.length >= 10) return { error: 'Too many tabs.' };
    if (this.tabs.length === 0) {
      assert.ok(body.get('first_name'), 'the first tab needs a name too');
      const first = { id: this.nextId++, name: body.get('first_name') };
      this.tabs.push(first);
      this.images.forEach((i) => { i.tab = first.id; });
    }
    this.tabs.push({ id: this.nextId++, name });
    return { galleries: this.galleries() };
  }

  'gallery-edit'(body) {
    this.tabs.find((t) => String(t.id) === body.get('gallery_id')).name = body.get('name');
    return { galleries: this.galleries() };
  }

  'gallery-sort'(body) {
    const ids = body.getAll('gallery_ids[]').map(Number);
    assert.deepEqual([...ids].sort(), this.tabs.map((t) => t.id).sort(), 'every tab is named');
    this.tabs = ids.map((id) => this.tabs.find((t) => t.id === id));
  }

  'gallery-delete'(body) {
    const id = Number(body.get('gallery_id'));
    const moveTo = body.get('move_to') ? Number(body.get('move_to')) : null;
    if (this.tabs.length > 1 && !this.tabs.some((t) => t.id === moveTo && t.id !== id)) {
      return { error: "Pick a tab to move this tab's images to." };
    }
    this.images.filter((i) => i.tab === id).forEach((i) => { i.tab = this.tabs.length > 1 ? moveTo : null; });
    this.tabs = this.tabs.filter((t) => t.id !== id);
    return { galleries: this.galleries() };
  }

  shape() {
    return this.tabs.length === 0
      ? this.images.map((i) => i.id)
      : this.tabs.map((t) => [t.name, this.images.filter((i) => i.tab === t.id).map((i) => i.id)]);
  }
}

module.exports = { FakeFlist };
