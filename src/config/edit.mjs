/**
 * Every change the bot can make to a guild's targets and travelers, as plain
 * functions from one config to the next.
 *
 * Slash commands and the settings panel both call these, so the two can never
 * disagree about what a setting does. Nothing here touches disk or Discord —
 * callers hand the result to updateGuildConfig.
 *
 * Storage, tier-range and channel edits predate this file and live in store.mjs.
 */

/**
 * Change one traveler's overrides, dropping the entry once nothing is left in
 * it. An override that has been handed back to the default should leave no
 * trace, or `/config show` goes on listing a traveler with nothing to say.
 */
function withOverride(config, traveler, change) {
  const next = change({ ...config.overrides?.[traveler] });
  const overrides = { ...config.overrides };
  if (Object.keys(next).length) overrides[traveler] = next;
  else delete overrides[traveler];
  return { ...config, overrides };
}

// --- turn-ins --------------------------------------------------------------

/** How many turn-ins to keep stocked — for everyone, or for one traveler. */
export function setTurnIns(config, count, traveler = null) {
  return traveler
    ? withOverride(config, traveler, (o) => ({ ...o, turnIns: count }))
    : { ...config, turnIns: count };
}

/** Hand a traveler back to the default turn-in count. */
export function clearTravelerTurnIns(config, traveler) {
  return withOverride(config, traveler, ({ turnIns: _dropped, ...rest }) => rest);
}

// --- tier bands ------------------------------------------------------------

const sameRange = (band, tiers) => band?.tiers?.[0] === tiers[0] && band?.tiers?.[1] === tiers[1];

/** The bands that apply to everyone, or one traveler's own. Always an array. */
export function bandsOf(config, traveler = null) {
  const bands = traveler ? config.overrides?.[traveler]?.tierBands : config.tierBands;
  return Array.isArray(bands) ? bands : [];
}

/**
 * Add a band, replacing any band covering exactly the same range, and keep the
 * list sorted by where each band starts.
 */
export function setBand(config, tiers, turnIns, traveler = null) {
  const bands = [...bandsOf(config, traveler).filter((b) => !sameRange(b, tiers)), { tiers, turnIns }]
    .sort((a, b) => a.tiers[0] - b.tiers[0]);
  return traveler
    ? withOverride(config, traveler, (o) => ({ ...o, tierBands: bands }))
    : { ...config, tierBands: bands };
}

/** Remove the one band covering exactly this range. Reports it, or null if there was none. */
export function removeBand(config, tiers, traveler = null) {
  const before = bandsOf(config, traveler);
  const removed = before.find((b) => sameRange(b, tiers)) ?? null;
  if (!removed) return { config, removed };

  const bands = before.filter((b) => !sameRange(b, tiers));
  return {
    removed,
    config: traveler
      ? withOverride(config, traveler, ({ tierBands: _dropped, ...rest }) => (
        bands.length ? { ...rest, tierBands: bands } : rest))
      : { ...config, tierBands: bands },
  };
}

/** Remove every band at one level, falling back to the plain turn-in count. */
export function clearBands(config, traveler = null) {
  return traveler
    ? withOverride(config, traveler, ({ tierBands: _dropped, ...rest }) => rest)
    : { ...config, tierBands: [] };
}

/**
 * Pairs of bands whose ranges overlap.
 *
 * Nothing stops two bands covering the same tier, and where they do the first
 * one wins once they are sorted by where they start — bandFor sorts by start
 * and takes the first match, and the sort keeps the saved order between two
 * that start together. Each pair comes back winner first. That rule is
 * invisible unless someone is told, so callers surface these.
 */
export function overlappingBands(bands) {
  const sorted = [...(bands ?? [])]
    .filter((b) => Array.isArray(b?.tiers) && b.tiers.length === 2)
    .sort((a, b) => a.tiers[0] - b.tiers[0]);
  const pairs = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[j].tiers[0] <= sorted[i].tiers[1]) pairs.push([sorted[i], sorted[j]]);
    }
  }
  return pairs;
}

// --- varying-quantity default ----------------------------------------------

/** Blanket target for materials asked for at varying amounts. Zero is a real value. */
export function setVariableDefault(config, amount, traveler = null) {
  return traveler
    ? withOverride(config, traveler, (o) => ({ ...o, variableDefault: amount }))
    : { ...config, variableDefault: amount };
}

/**
 * Take the blanket target away again. For one traveler that hands it back to
 * the default for everyone; for everyone it means "ask me" rather than guess.
 */
export function clearVariableDefault(config, traveler = null) {
  return traveler
    ? withOverride(config, traveler, ({ variableDefault: _dropped, ...rest }) => rest)
    : { ...config, variableDefault: null };
}

// --- per-material thresholds -----------------------------------------------

/**
 * Set or clear several per-material numbers in one go.
 *
 * `changes` maps a material key to a whole number, or to null to clear that
 * material back to the next rule down. Only what actually changed is reported,
 * so a form submitted untouched says nothing happened rather than listing five
 * numbers that were already there.
 */
export function setThresholds(config, changes) {
  const absolute = { ...config.absolute };
  const changed = [];
  for (const [key, to] of Object.entries(changes)) {
    const had = Object.hasOwn(absolute, key);
    const from = had ? absolute[key] : null;
    if (to === null) {
      if (!had) continue;
      delete absolute[key];
    } else {
      if (from === to) continue;
      absolute[key] = to;
    }
    changed.push({ key, from, to });
  }
  return { config: { ...config, absolute }, changed };
}

/**
 * Drop every per-material number, so each material falls back to the next rule
 * down — a tier band, a turn-in count, or the varying-quantity default.
 *
 * What was removed is reported as `cleared` rather than discarded: these are
 * numbers someone typed in one at a time, and the caller echoes them back so a
 * reset that turns out to be a mistake can still be undone by hand.
 *
 * Only `absolute` is touched. Bands, turn-in counts and the varying-quantity
 * defaults are rules rather than per-material numbers, and stay as they are.
 */
export function clearManualThresholds(config) {
  return {
    config: { ...config, absolute: {} },
    cleared: Object.entries(config.absolute ?? {}).map(([key, amount]) => ({ key, amount })),
  };
}

// --- travelers -------------------------------------------------------------

/** Replace the families a traveler ignores. */
export function setExcludedFamilies(config, traveler, excluded) {
  return {
    ...config,
    travelers: {
      ...config.travelers,
      [traveler]: { ...config.travelers?.[traveler], excluded },
    },
  };
}

/**
 * Stop tracking a traveler.
 *
 * Its overrides are left alone on purpose: turn-ins and bands set for a
 * traveler are worth having back if it is tracked again later.
 */
export function removeTraveler(config, name) {
  const travelers = { ...config.travelers };
  delete travelers[name];
  return { ...config, travelers };
}

// --- reminder --------------------------------------------------------------

/** Change some of the reminder's settings, keeping the rest. */
export function patchReminder(config, patch) {
  return { ...config, reminder: { ...config.reminder, ...patch } };
}
