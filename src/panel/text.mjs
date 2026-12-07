/**
 * How the settings panel groups materials and puts targets into words.
 *
 * Kept apart from the screens so the wording and the grouping can be tested as
 * plain data, without building a Discord message.
 */
import { resolveTarget } from '../tracker/thresholds.mjs';
import { withCommas } from '../format.mjs';

/** Group id for a traveler's untiered materials, which belong to no family grid. */
export const UNTIERED = '~';

/** A form holds five fields, and the tracker shows five tiers to a block. */
export const BLOCK_SIZE = 5;

/** Cut text to a limit, marking the cut. */
export function clip(text, max) {
  const s = String(text);
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** T1–T4, or T3 for a single tier. */
export function tierSpan([min, max]) {
  return min === max ? `T${min}` : `T${min}–T${max}`;
}

/** "T1–T4: 250 · T5–T10: 500", or null when there are none. */
export function bandsLine(bands) {
  if (!bands?.length) return null;
  return bands.map((b) => `${tierSpan(b.tiers)}: ${withCommas(b.turnIns)}`).join(' · ');
}

/** Tracked travelers that have tiers at all — everyone but Ramparte, today. */
export function tieredTravelers(config, rulebook) {
  return Object.keys(config.travelers ?? {})
    .filter((name) => rulebook.travelers?.[name]?.materials.some((m) => m.tier >= 1));
}

/**
 * The tier range every tracked traveler with tiers shares, or null when they
 * differ or there are none to compare.
 */
export function sharedTiers(config, rulebook) {
  const ranges = tieredTravelers(config, rulebook).map((name) => config.travelers[name]?.tiers);
  const [first] = ranges;
  if (!Array.isArray(first) || first.length !== 2) return null;
  const same = ranges.every((r) => Array.isArray(r) && r[0] === first[0] && r[1] === first[1]);
  return same ? [...first] : null;
}

/**
 * Travelers the default bands never reach.
 *
 * Anything set for one traveler is consulted before anything set for everyone
 * (DESIGN.md §5), so a traveler with a turn-in count of its own uses that for
 * every tier its own bands do not cover — and the default bands are never
 * asked. On a real server all six travelers had such a count, the same number
 * as the default, and two default bands sat there applying to nobody.
 */
export function unreachedByDefaultBands(config, rulebook) {
  return tieredTravelers(config, rulebook)
    .filter((name) => Number.isFinite(config.overrides?.[name]?.turnIns));
}

/**
 * A traveler's materials as the groups the panel edits thresholds in.
 *
 * Each tiered family is a group, tiers ascending. Untiered materials — all
 * fifteen of Ramparte's — are gathered into one group instead: his thirteen
 * "families" hold one or two items each, and paging through thirteen screens of
 * one row would be miserable.
 */
export function groupsOf(traveler) {
  const families = new Map();
  const untiered = [];
  for (const m of traveler?.materials ?? []) {
    if (!(m.tier >= 1)) {
      untiered.push(m);
      continue;
    }
    const family = m.family ?? m.tag ?? 'Other';
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(m);
  }

  const groups = [...families.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([family, materials]) => ({
      id: family,
      label: family,
      tiered: true,
      materials: materials.sort((a, b) => a.tier - b.tier),
    }));

  if (untiered.length) {
    groups.push({
      id: UNTIERED,
      label: 'Untiered materials',
      tiered: false,
      materials: untiered.sort((a, b) => a.name.localeCompare(b.name)),
    });
  }
  return groups;
}

/**
 * A group's materials in blocks of at most five — one form's worth.
 *
 * Tiered families are cut by tier window (1–5, 6–10) rather than by position,
 * so a block means the same tiers for every family: Ink stops at T8, and its
 * second block is T6–T8, not whatever happened to come sixth.
 */
export function blocksOf(group) {
  const chunk = (list) => {
    const out = [];
    for (let i = 0; i < list.length; i += BLOCK_SIZE) out.push(list.slice(i, i + BLOCK_SIZE));
    return out;
  };
  if (!group.tiered) return chunk(group.materials);

  const windows = new Map();
  for (const m of group.materials) {
    const index = Math.floor((m.tier - 1) / BLOCK_SIZE);
    if (!windows.has(index)) windows.set(index, []);
    windows.get(index).push(m);
  }
  // Two materials on one tier would overfill a window; chunk again to be safe.
  return [...windows.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, list]) => chunk(list));
}

/** What a block covers: "T1–T5" for tiers, "6–10" for positions in an untiered list. */
export function blockLabel(group, index) {
  const blocks = blocksOf(group);
  const block = blocks[index];
  if (!block?.length) return '';
  if (group.tiered) return tierSpan([block[0].tier, block.at(-1).tier]);

  const start = blocks.slice(0, index).reduce((n, b) => n + b.length, 0) + 1;
  const end = start + block.length - 1;
  return start === end ? String(start) : `${start}–${end}`;
}

/** What a material's target would be with no per-material number in the way. */
export function automaticTarget(config, travelerName, material) {
  return resolveTarget({ ...config, absolute: {} }, travelerName, material);
}

/**
 * Where a target comes from, in words.
 *
 * Six rules decide a target and the first match wins, which nobody can be
 * expected to run in their head. Saying which rule won is the difference
 * between "why is this 5,000?" and seeing that a band put it there.
 */
export function explain(resolved, material, travelerName) {
  const maths = () => `${withCommas(resolved.turnIns)} turn-ins × ${withCommas(material.perTurnIn)}`;
  switch (resolved.basis) {
    case 'absolute': return 'manual threshold';
    case 'material': return `${maths()}, set for this material in the config file`;
    case 'band-traveler': return `${travelerName}'s band ${tierSpan(resolved.band)} · ${maths()}`;
    case 'traveler': return `${travelerName}'s turn-ins · ${maths()}`;
    case 'band-global': return `band ${tierSpan(resolved.band)} · ${maths()}`;
    case 'global': return maths();
    case 'variable-traveler': return `${travelerName}'s varying-quantity default`;
    case 'variable-global': return 'the varying-quantity default';
    default: return 'needs a number';
  }
}

/** A material's line under a form field: what it gets if the field is left blank. */
export function automaticHint(config, travelerName, material) {
  const auto = automaticTarget(config, travelerName, material);
  if (!auto.configured) {
    return clip(`Nothing automatic · asked for at ${material.quantities.join(', ')}`, 100);
  }
  return clip(`Blank = ${withCommas(auto.target)} · ${explain(auto, material, travelerName)}`, 100);
}

/**
 * Other travelers who ask for any of these same items.
 *
 * A per-material number is stored against the item, not the traveler, so
 * setting Parchment under Rumbagh sets it for Svim too. Worth saying on the
 * screen where it happens.
 */
export function sharedWith(rulebook, travelerName, materials) {
  const keys = new Set(materials.map((m) => m.key));
  return Object.entries(rulebook.travelers ?? {})
    .filter(([name, t]) => name !== travelerName && t.materials.some((m) => keys.has(m.key)))
    .map(([name]) => name)
    .sort();
}
