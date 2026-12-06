import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const PATH = new URL('../../data/rulebook.json', import.meta.url);

/**
 * Load the committed rulebook. The bot never fetches this at runtime —
 * regenerate it with `npm run rulebook` (DESIGN.md §3).
 */
export async function loadRulebook() {
  try {
    return JSON.parse(await readFile(PATH, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(
        `No rulebook at ${fileURLToPath(PATH)}.\nRun: npm run rulebook`,
      );
    }
    throw err;
  }
}

/** Case-insensitive traveler lookup. */
export function findTraveler(rulebook, name) {
  const wanted = String(name).toLowerCase();
  const hit = Object.entries(rulebook.travelers)
    .find(([n]) => n.toLowerCase() === wanted);
  return hit ? { name: hit[0], ...hit[1] } : null;
}

/**
 * A material by its key, or null — for naming it, not for its numbers.
 *
 * Thirty materials are asked for by two travelers, and ten of those at different
 * quantities: Parchment is 10 a turn-in for Rumbagh and 20 for Svim. The name is
 * the same wherever an item appears, but `perTurnIn` only means something
 * alongside the traveler it was read from, and this returns whichever came first.
 */
export function findMaterial(rulebook, key) {
  for (const traveler of Object.values(rulebook.travelers)) {
    const material = traveler.materials.find((m) => m.key === key);
    if (material) return material;
  }
  return null;
}

/** Group a traveler's materials by tag, tiers ascending within each group. */
export function groupByTag(materials) {
  const groups = new Map();
  for (const m of materials) {
    const tag = m.tag ?? 'Other';
    const list = groups.get(tag) ?? [];
    groups.set(tag, list);
    list.push(m);
  }
  for (const list of groups.values()) list.sort((a, b) => (a.tier ?? 0) - (b.tier ?? 0));
  return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
}
