// Reads an Upload source's character.json.
//
// Loaded as a content script before content.js, which uses
// `FlistWbSource`; the tests load it with require().

(() => {
  'use strict';

  // What F-list's own form offers for a custom kink. It has no
  // "undecided": a select set to anything else submits nothing, so the
  // list arrives one choice short and F-list refuses all of it.
  const CUSTOM_KINK_CHOICES = ['fave', 'yes', 'maybe', 'no'];

  // Custom kinks without a choice stay in Workbench, as standard kinks
  // without one do. `undecidedCustomKinks` holds their names.
  function readSource(text) {
    const data = JSON.parse(text);
    if (!Array.isArray(data?.customKinks)) return data;
    const decided = (k) => CUSTOM_KINK_CHOICES.includes(k?.choice);
    return {
      ...data,
      customKinks: data.customKinks.filter(decided),
      undecidedCustomKinks: data.customKinks.filter((k) => !decided(k)).map((k) => k?.name || ''),
    };
  }

  const exported = { readSource };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else globalThis.FlistWbSource = exported;
})();
