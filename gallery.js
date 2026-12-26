// The character's gallery on F-list: reading it, working out what an
// Upload would change, and changing it.
//
// Talks to the JSON endpoints F-list's own edit page uses. The page's
// functions are no stable way in: the Gallery tabs release (23 Dec 2026)
// removed window.deleteImage and window.moveImageToFrontBack. Every call
// here takes effect at once; F-list's Save button has no part in it.
//
// Loaded as a content script before content.js, which uses
// `FlistWbGallery`; the tests load it with require().

(() => {
  'use strict';

  const DEFAULT_MAX_TABS = 10;

  // ---- F-list's endpoints ----------------------------------------------

  // `request(endpoint, FormData) -> Response` is what the tests replace.
  function createApi({ characterId, csrfToken, request }) {
    const send = request || ((endpoint, body) =>
      fetch(`https://www.f-list.net/json/${endpoint}.json`, {
        method: 'POST', body, credentials: 'include',
      }));

    async function call(endpoint, fields) {
      const body = new FormData();
      body.set('csrf_token', csrfToken);
      for (const [key, value] of Object.entries(fields)) {
        if (Array.isArray(value)) value.forEach((v) => body.append(`${key}[]`, String(v)));
        else if (value instanceof Blob) body.set(key, value);
        else body.set(key, String(value));
      }
      const res = await send(endpoint, body);
      let answer = null;
      try { answer = await res.json(); } catch { /* reported below */ }
      if (answer && answer.error) throw new Error(String(answer.error));
      if (!res.ok || !answer) throw new Error(`F-list did not answer as expected (HTTP ${res.status})`);
      return answer;
    }

    const character = { character_id: characterId };
    return {
      list: async () => normaliseGallery(await call('image-list', character)),
      addImage: async (file, galleryId) => {
        const answer = await call('image-add', {
          ...character,
          ...(galleryId ? { gallery_id: galleryId } : {}),
          image_file: file,
        });
        if (!answer.image?.image_id) throw new Error('F-list did not name the new image');
        return String(answer.image.image_id);
      },
      describeImage: (id, description) => call('image-edit', { image_id: id, description }),
      deleteImages: (ids) => call('image-delete', { image_ids: ids }),
      moveImages: (ids, galleryId) => call('image-move', { image_ids: ids, gallery_id: galleryId }),
      sortImages: (ids, galleryId) =>
        call('image-sort', { ...character, gallery_id: galleryId || '', image_ids: ids }),
      // `firstName` names the tab that takes the images there are; F-list
      // wants it only for a gallery that has no tabs yet.
      addTab: (name, firstName) =>
        call('gallery-add', { ...character, name, ...(firstName ? { first_name: firstName } : {}) }),
      renameTab: (id, name) => call('gallery-edit', { gallery_id: id, name }),
      sortTabs: (ids) => call('gallery-sort', { ...character, gallery_ids: ids }),
      // F-list wants `moveTo` for every tab but the last, empty ones too.
      deleteTab: (id, moveTo) =>
        call('gallery-delete', { gallery_id: id, ...(moveTo ? { move_to: moveTo } : {}) }),
    };
  }

  // F-list mixes numbers and strings for ids and positions.
  function normaliseGallery(answer) {
    const tabs = (answer.galleries || [])
      .map((g) => ({ id: String(g.gallery_id), name: String(g.name), order: Number(g.sort_order) }))
      .sort((a, b) => a.order - b.order)
      .map(({ id, name }) => ({ id, name }));
    const tabRank = new Map(tabs.map((t, i) => [t.id, i]));
    const images = (answer.images || [])
      .map((i) => ({
        id: String(i.image_id),
        tab: i.gallery_id == null ? null : String(i.gallery_id),
        order: Number(i.sort_order),
      }))
      .sort((a, b) =>
        (tabRank.get(a.tab) ?? 0) - (tabRank.get(b.tab) ?? 0) || a.order - b.order)
      .map(({ id, tab }) => ({ id, tab }));
    return { images, tabs, maxTabs: Number(answer.max_tabs) || DEFAULT_MAX_TABS };
  }

  // ---- the Upload source -------------------------------------------------

  // The app's zips name an image only by its file, `images/<id>.<ext>`;
  // the legacy userscript's may carry the id itself.
  function entryImageId(entry) {
    if (!entry || typeof entry !== 'object') return '';
    if (entry.image_id) return String(entry.image_id);
    if (entry.id) return String(entry.id);
    const base = typeof entry.filename === 'string' ? entry.filename.split('/').pop() : '';
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
  }

  // `character.json`'s `images`. `tabs` is null when the source does not
  // know its Gallery tabs, which is not the same as having none (ADR 0006
  // in flist-workbench).
  function readSource(images) {
    const tabs = Array.isArray(images?.galleries)
      ? images.galleries.map((g) => ({ key: String(g.gallery_id), name: String(g.name) }))
      : null;
    const keys = new Set((tabs || []).map((t) => t.key));
    const list = (images?.list || []).map((entry) => {
      const key = entry.gallery_id == null ? null : String(entry.gallery_id);
      return {
        id: entryImageId(entry),
        filename: entry.filename,
        description: entry.description || '',
        // Null in a source with tabs: the user has not put it in one yet.
        tab: keys.has(key) ? key : null,
      };
    });
    return { list, tabs, incomplete: (images?.missing || []).length > 0 };
  }

  // ---- what an Upload would change ----------------------------------------

  // Pair the source's tabs with the profile's: by F-list's id, then by
  // name. Two tabs may share a name, so each is paired at most once.
  function matchTabs(sourceTabs, profileTabs) {
    const free = new Map(profileTabs.map((t) => [t.id, t]));
    const paired = new Map();
    for (const tab of sourceTabs) {
      if (free.has(tab.key)) {
        paired.set(tab.key, free.get(tab.key));
        free.delete(tab.key);
      }
    }
    for (const tab of sourceTabs) {
      if (paired.has(tab.key)) continue;
      const sameName = [...free.values()].find((t) => t.name === tab.name);
      if (!sameName) continue;
      paired.set(tab.key, sameName);
      free.delete(sameName.id);
    }
    return { paired, surplus: [...free.values()] };
  }

  function planTabs(source, profile) {
    const plan = {
      mode: 'unknown', problem: null, changed: false, paired: new Map(), surplus: [],
      added: 0, renamed: 0, removed: 0, reordered: false, moved: 0,
    };
    if (source.tabs === null) return plan;
    if (source.tabs.length === 0) {
      return { ...plan, mode: 'none', changed: profile.tabs.length > 0, removed: profile.tabs.length };
    }
    plan.mode = 'tabs';
    if (source.tabs.length > profile.maxTabs) {
      plan.problem = `${source.tabs.length} image tabs, but F-list allows ${profile.maxTabs}`;
      return plan;
    }
    // F-list has every image in a tab. Which one is the user's to say.
    const loose = source.list.filter((i) => i.tab === null).length;
    if (loose > 0) {
      plan.problem = `${loose} image${loose === 1 ? ' is' : 's are'} in no tab yet. `
        + 'Move them into one in Workbench first; until then the tabs on F-list stay as they are';
      return plan;
    }
    const { paired, surplus } = matchTabs(source.tabs, profile.tabs);
    plan.paired = paired;
    plan.surplus = surplus;
    plan.added = source.tabs.length - paired.size;
    plan.renamed = source.tabs.filter((t) => paired.has(t.key) && paired.get(t.key).name !== t.name).length;
    plan.removed = surplus.length;
    const wanted = source.tabs.filter((t) => paired.has(t.key)).map((t) => paired.get(t.key).id);
    const kept = profile.tabs.map((t) => t.id).filter((id) => wanted.includes(id));
    plan.reordered = wanted.join() !== kept.join();
    const target = new Map(source.list.map((i) => [i.id, i.tab]));
    plan.moved = profile.images.filter(
      (i) => target.has(i.id) && paired.get(target.get(i.id))?.id !== i.tab
    ).length;
    plan.changed = !!(plan.added || plan.renamed || plan.removed || plan.reordered || plan.moved);
    return plan;
  }

  // How many images both sides hold sit in another place among those they
  // share a tab with. Moving to another tab is counted as moved, not here.
  function countReordered(source, profile, tabsPlan) {
    const rank = new Map(source.list.map((i, index) => [i.id, index]));
    const target = new Map(source.list.map((i) => [i.id, i.tab]));
    const groups = new Map();
    for (const image of profile.images) {
      if (!rank.has(image.id)) continue;
      const key = `${image.tab}|${tabsPlan.mode === 'tabs' ? target.get(image.id) : ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(image.id);
    }
    let count = 0;
    for (const ids of groups.values()) {
      const wanted = [...ids].sort((a, b) => rank.get(a) - rank.get(b));
      count += ids.filter((id, i) => id !== wanted[i]).length;
    }
    return count;
  }

  // F-list gives an uploaded image an id of its own, and the source goes
  // on naming the old one until Workbench pulls the saved profile. `known`
  // says which id each earlier upload got, so that a second import
  // recognises those images instead of replacing them.
  function recogniseUploads(source, onProfile, known) {
    const taken = new Set(source.list.map((i) => i.id));
    for (const entry of source.list) {
      const now = known[entry.id];
      if (!now || onProfile.has(entry.id) || !onProfile.has(now) || taken.has(now)) continue;
      entry.id = now;
      taken.add(now);
    }
  }

  function planGallery(images, profile, known = {}) {
    const source = readSource(images);
    const onProfile = new Set(profile.images.map((i) => i.id));
    recogniseUploads(source, onProfile, known);
    const inSource = new Set(source.list.map((i) => i.id).filter(Boolean));
    const surplus = profile.images.filter((i) => !inSource.has(i.id)).map((i) => i.id);
    const tabs = planTabs(source, profile);
    return {
      source,
      tabs,
      // An image missing from an incomplete source is one the app could
      // not vouch for, not one the user took off the profile.
      deletes: source.incomplete ? [] : surplus,
      deletesSkipped: source.incomplete ? surplus.length : 0,
      uploads: source.list.filter((i) => !i.id || !onProfile.has(i.id)),
      reordered: countReordered(source, profile, tabs),
    };
  }

  function describeTabs(tabs) {
    if (tabs.problem) return tabs.problem;
    if (tabs.mode === 'unknown') return 'not recorded in this source, so the tabs on F-list stay as they are';
    if (!tabs.changed) return 'tabs already match';
    if (tabs.mode === 'none') return 'tabs will be turned off; the images stay, in one list';
    const parts = [];
    if (tabs.added) parts.push(`${tabs.added} new`);
    if (tabs.renamed) parts.push(`${tabs.renamed} renamed`);
    if (tabs.removed) parts.push(`${tabs.removed} removed (their images stay)`);
    if (tabs.reordered) parts.push('tab order changed');
    if (tabs.moved) parts.push(`${tabs.moved} image${tabs.moved === 1 ? '' : 's'} moved`);
    return parts.join(', ');
  }

  // ---- changing it ----------------------------------------------------------

  // Bring the profile's tabs in line with the source's. Returns the
  // profile's tab id for each of the source's tabs. No image is deleted:
  // F-list moves a deleted tab's images to the tab named with it.
  async function applyTabs(api, source, profile, tabsPlan) {
    const ids = new Map([...tabsPlan.paired].map(([key, tab]) => [key, tab.id]));
    let present = profile.tabs.map((t) => t.id);
    const surplus = tabsPlan.surplus.map((t) => t.id);

    const remove = async (id, moveTo) => {
      await api.deleteTab(id, moveTo);
      present = present.filter((p) => p !== id);
    };
    // F-list's answer lists every tab; the new ones are those not seen yet.
    const add = async (name, firstName) => {
      const answer = await api.addTab(name, firstName);
      const all = normaliseGallery(answer).tabs.map((t) => t.id);
      const fresh = all.filter((id) => !present.includes(id));
      present = all;
      return fresh;
    };

    let missing = source.tabs.filter((t) => !ids.has(t.key));
    if (present.length === 0) {
      // The first call always makes two tabs.
      const [first, second] = source.tabs;
      const fresh = await add((second || first).name, first.name);
      ids.set(first.key, fresh[0]);
      if (second) ids.set(second.key, fresh[1]);
      else await remove(fresh[1], fresh[0]);
      missing = source.tabs.slice(2);
    }
    for (const tab of missing) {
      if (present.length >= profile.maxTabs) {
        // Full, so a surplus tab makes room. There is one, since the
        // source has no more tabs than fit.
        const id = surplus.pop();
        await remove(id, present.find((p) => p !== id));
      }
      const [fresh] = await add(tab.name);
      ids.set(tab.key, fresh);
    }
    const first = ids.get(source.tabs[0].key);
    for (const id of surplus) await remove(id, first);

    for (const tab of source.tabs) {
      const was = tabsPlan.paired.get(tab.key);
      if (was && was.name !== tab.name) await api.renameTab(was.id, tab.name);
    }
    const wanted = source.tabs.map((t) => ids.get(t.key));
    if (wanted.join() !== present.join()) await api.sortTabs(wanted);
    return ids;
  }

  async function turnOffTabs(api, profile) {
    const [first, ...others] = profile.tabs.map((t) => t.id);
    for (const id of others) await api.deleteTab(id, first);
    await api.deleteTab(first);
  }

  // The images of one tab as the source orders them; images the source
  // does not hold keep their order behind those.
  function orderedIds(present, rank) {
    const known = present.filter((id) => rank.has(id)).sort((a, b) => rank.get(a) - rank.get(b));
    return [...known, ...present.filter((id) => !rank.has(id))];
  }

  // Apply the chosen parts of the source to the profile.
  //
  // choose:   { images, imageOrder, imageTabs } booleans
  // loadFile: (source entry) -> File, or null when the source has none
  // progress: (text, ratio 0..1)
  // cancelled: () -> boolean
  // known:     { source id: id F-list gave it } from earlier uploads
  // remember:  (source id, id F-list gave it), awaited after each upload
  //
  // Plans again from a fresh list, so what the page showed earlier cannot
  // mislead it. Running it twice does no harm: it goes by what differs.
  async function applyGallery({
    api, images, choose, loadFile, progress = () => {}, cancelled = () => false,
    known = {}, remember = async () => {},
  }) {
    let profile = await api.list();
    const plan = planGallery(images, profile, known);
    const { source } = plan;
    const useTabs = !!choose.imageTabs && plan.tabs.mode !== 'unknown';
    const reordered = useTabs
      ? plan.reordered
      : countReordered(source, profile, { mode: 'unknown' });
    const result = {
      cancelled: false, deleted: 0, uploaded: 0, moved: 0, sorted: false, tabsChanged: false,
      deletesSkipped: choose.images ? plan.deletesSkipped : 0, problems: [],
      tabsProblem: plan.tabs.problem,
    };
    const stop = () => {
      if (cancelled()) result.cancelled = true;
      return result.cancelled;
    };
    if (useTabs && plan.tabs.problem) throw new Error(plan.tabs.problem);

    // Tabs come first: a refusal there must not leave images half done.
    let tabIds = new Map();
    if (stop()) return result;
    if (useTabs) {
      progress('Updating image tabs', 0);
      if (plan.tabs.mode === 'tabs') tabIds = await applyTabs(api, source, profile, plan.tabs);
      else if (profile.tabs.length > 0) await turnOffTabs(api, profile);
      result.tabsChanged = plan.tabs.changed;
      profile = await api.list();
    }
    const tabFor = (entry) => tabIds.get(entry.tab) || profile.tabs[0]?.id || null;

    // The profile's id of each source image, for those it has.
    const onProfile = new Set(profile.images.map((i) => i.id));
    const placed = new Map(
      source.list.filter((e) => e.id && onProfile.has(e.id)).map((e) => [e, e.id])
    );

    if (choose.images) {
      if (stop()) return result;
      if (plan.deletes.length > 0) {
        progress(`Deleting ${plan.deletes.length} image(s)`, 0.05);
        await api.deleteImages(plan.deletes);
        result.deleted = plan.deletes.length;
      }
      for (const [index, entry] of plan.uploads.entries()) {
        if (stop()) return result;
        progress(`Uploading image ${index + 1}/${plan.uploads.length}`,
          0.1 + 0.8 * (index / plan.uploads.length));
        const name = String(entry.filename || entry.id || 'image').split('/').pop();
        let id = null;
        try {
          const file = await loadFile(entry);
          if (!file) throw new Error('its file is not in the source');
          id = await api.addImage(file, tabFor(entry));
          placed.set(entry, id);
          result.uploaded++;
          if (entry.id) await remember(entry.id, id);
          if (entry.description) await api.describeImage(id, entry.description);
        } catch (e) {
          result.problems.push(`${name}${id ? ' (description)' : ''}: ${e.message || e}`);
        }
      }
    }

    if (stop()) return result;
    progress('Placing images', 0.92);
    profile = await api.list();
    if (useTabs && plan.tabs.mode === 'tabs') {
      const tabOf = new Map(profile.images.map((i) => [i.id, i.tab]));
      const moves = new Map();
      for (const [entry, id] of placed) {
        const target = tabFor(entry);
        if (!tabOf.has(id) || tabOf.get(id) === target) continue;
        if (!moves.has(target)) moves.set(target, []);
        moves.get(target).push(id);
      }
      for (const [target, ids] of moves) {
        await api.moveImages(ids, target);
        result.moved += ids.length;
      }
      if (moves.size > 0) profile = await api.list();
    }

    // Without the order box the profile keeps its own order. When that
    // already agrees with the source, sorting only puts the images just
    // added or moved where they belong.
    if (choose.imageOrder || reordered === 0) {
      const rank = new Map(
        source.list.map((e, i) => [placed.get(e), i]).filter(([id]) => id)
      );
      const groups = profile.tabs.length ? profile.tabs.map((t) => t.id) : [null];
      for (const tab of groups) {
        if (stop()) return result;
        const present = profile.images.filter((i) => i.tab === tab).map((i) => i.id);
        const wanted = orderedIds(present, rank);
        if (wanted.join() === present.join()) continue;
        await api.sortImages(wanted, tab);
        result.sorted = true;
      }
    }
    progress('Images done', 1);
    return result;
  }

  const exported = {
    createApi, normaliseGallery, planGallery, describeTabs, applyGallery,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else globalThis.FlistWbGallery = exported;
})();
