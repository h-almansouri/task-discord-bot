import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig } from '../src/config/store.mjs';
import {
  setTurnIns, clearTravelerTurnIns, bandsOf, setBand, removeBand, clearBands, overlappingBands,
  setVariableDefault, clearVariableDefault, setThresholds, clearManualThresholds,
  setExcludedFamilies, removeTraveler, patchReminder,
} from '../src/config/edit.mjs';
import { resolveTarget } from '../src/tracker/thresholds.mjs';
import { parseWhole, plural, withCommas, fitLines } from '../src/format.mjs';

const grain = (tier) => ({
  key: `item:grain${tier}`, name: `T${tier} Embergrain`, tier, tag: 'Grain',
  fixed: true, perTurnIn: 200, quantities: [200],
});
const fur = {
  key: 'item:fur', name: 'Jakyl Fur', tier: -1, tag: 'Hide',
  fixed: false, perTurnIn: null, quantities: [1, 5, 10],
};

/** Every edit must leave the config it was given exactly as it found it. */
function unchangedBy(config, edit) {
  const snapshot = structuredClone(config);
  const result = edit(config);
  assert.deepEqual(config, snapshot, 'the edit modified the config it was handed');
  return result;
}

// --- turn-ins --------------------------------------------------------------

test('setTurnIns sets the default, or one traveler\'s own', () => {
  const base = { ...defaultConfig(), turnIns: 5 };
  assert.equal(unchangedBy(base, (c) => setTurnIns(c, 9)).turnIns, 9);

  const own = unchangedBy(base, (c) => setTurnIns(c, 9, 'Alesi'));
  assert.equal(own.turnIns, 5, 'the default must not move when one traveler is set');
  assert.deepEqual(own.overrides, { Alesi: { turnIns: 9 } });
});

test('setting one override keeps a traveler\'s others', () => {
  const base = { ...defaultConfig(), overrides: { Alesi: { variableDefault: 3, tierBands: [{ tiers: [1, 2], turnIns: 4 }] } } };
  const after = setTurnIns(base, 9, 'Alesi');
  assert.deepEqual(after.overrides.Alesi, {
    variableDefault: 3, tierBands: [{ tiers: [1, 2], turnIns: 4 }], turnIns: 9,
  });
});

test('clearTravelerTurnIns hands a traveler back to the default', () => {
  const base = { ...defaultConfig(), turnIns: 5, overrides: { Alesi: { turnIns: 9, variableDefault: 3 } } };
  const after = unchangedBy(base, (c) => clearTravelerTurnIns(c, 'Alesi'));
  assert.deepEqual(after.overrides, { Alesi: { variableDefault: 3 } });
  assert.equal(resolveTarget(after, 'Alesi', grain(1)).basis, 'global');
});

test('an override emptied of its last setting leaves no trace', () => {
  // Otherwise /config show goes on listing a traveler with nothing to say.
  const base = { ...defaultConfig(), overrides: { Alesi: { turnIns: 9 }, Svim: { turnIns: 2 } } };
  assert.deepEqual(clearTravelerTurnIns(base, 'Alesi').overrides, { Svim: { turnIns: 2 } });
  assert.deepEqual(clearTravelerTurnIns(defaultConfig(), 'Alesi').overrides, {}, 'clearing what was never set is harmless');
});

// --- tier bands ------------------------------------------------------------

test('setBand adds bands and keeps them sorted by where they start', () => {
  let c = setBand(defaultConfig(), [5, 6], 500);
  c = unchangedBy(c, (x) => setBand(x, [1, 4], 250));
  assert.deepEqual(c.tierBands, [{ tiers: [1, 4], turnIns: 250 }, { tiers: [5, 6], turnIns: 500 }]);
});

test('setBand replaces a band covering exactly the same range', () => {
  let c = setBand(defaultConfig(), [1, 4], 250);
  c = setBand(c, [1, 4], 300);
  assert.deepEqual(c.tierBands, [{ tiers: [1, 4], turnIns: 300 }]);
});

test('setBand for one traveler leaves the default bands alone', () => {
  const base = setBand(defaultConfig(), [1, 4], 250);
  const after = unchangedBy(base, (c) => setBand(c, [1, 4], 2, 'Alesi'));
  assert.deepEqual(after.tierBands, [{ tiers: [1, 4], turnIns: 250 }]);
  assert.deepEqual(bandsOf(after, 'Alesi'), [{ tiers: [1, 4], turnIns: 2 }]);
  assert.deepEqual(bandsOf(after, 'Svim'), [], 'a traveler with none of its own reads as an empty list');
});

test('removeBand takes out one band and reports it', () => {
  let c = setBand(defaultConfig(), [1, 4], 250);
  c = setBand(c, [5, 6], 500);
  const { config, removed } = unchangedBy(c, (x) => removeBand(x, [1, 4]));
  assert.deepEqual(removed, { tiers: [1, 4], turnIns: 250 });
  assert.deepEqual(config.tierBands, [{ tiers: [5, 6], turnIns: 500 }]);
});

test('removeBand on a range that has no band changes nothing', () => {
  const base = setBand(defaultConfig(), [1, 4], 250);
  const { config, removed } = removeBand(base, [1, 5]);
  assert.equal(removed, null);
  assert.deepEqual(config, base);
});

test('removing a traveler\'s last band tidies its override away', () => {
  const base = setBand(defaultConfig(), [1, 4], 2, 'Alesi');
  assert.deepEqual(removeBand(base, [1, 4], 'Alesi').config.overrides, {});

  const withMore = setTurnIns(base, 9, 'Alesi');
  assert.deepEqual(removeBand(withMore, [1, 4], 'Alesi').config.overrides, { Alesi: { turnIns: 9 } });
});

test('clearBands empties one level and not the other', () => {
  let c = setBand(defaultConfig(), [1, 4], 250);
  c = setBand(c, [1, 4], 2, 'Alesi');

  const noDefaults = unchangedBy(c, (x) => clearBands(x));
  assert.deepEqual(noDefaults.tierBands, []);
  assert.deepEqual(bandsOf(noDefaults, 'Alesi'), [{ tiers: [1, 4], turnIns: 2 }]);

  const noOwn = clearBands(c, 'Alesi');
  assert.deepEqual(noOwn.tierBands, [{ tiers: [1, 4], turnIns: 250 }]);
  assert.deepEqual(noOwn.overrides, {});
});

test('overlappingBands finds bands that share a tier', () => {
  assert.deepEqual(overlappingBands([{ tiers: [1, 4], turnIns: 1 }, { tiers: [5, 6], turnIns: 2 }]), []);

  const a = { tiers: [1, 4], turnIns: 250 };
  const b = { tiers: [3, 6], turnIns: 500 };
  assert.deepEqual(overlappingBands([b, a]), [[a, b]], 'pairs are reported lower-start first');
  assert.deepEqual(overlappingBands([{ tiers: [1, 10], turnIns: 1 }, { tiers: [1, 1], turnIns: 1 }]).length, 1);
  assert.deepEqual(overlappingBands(undefined), []);
});

test('where bands overlap, the one reported first is the one that wins', () => {
  // overlappingBands exists to explain bandFor's rule, so the two must agree.
  const config = { ...defaultConfig(), tierBands: [{ tiers: [3, 6], turnIns: 500 }, { tiers: [1, 4], turnIns: 250 }] };
  const [[winner]] = overlappingBands(config.tierBands);
  assert.equal(resolveTarget(config, 'Alesi', grain(3)).turnIns, winner.turnIns);
});

// --- varying-quantity default ----------------------------------------------

test('setVariableDefault accepts zero as a real value', () => {
  const after = unchangedBy(defaultConfig(), (c) => setVariableDefault(c, 0));
  assert.equal(after.variableDefault, 0);
  assert.equal(resolveTarget(after, 'Ramparte', fur).configured, true);
});

test('clearVariableDefault goes back to asking rather than guessing', () => {
  const base = setVariableDefault(setVariableDefault(defaultConfig(), 25), 5, 'Ramparte');

  const noOwn = unchangedBy(base, (c) => clearVariableDefault(c, 'Ramparte'));
  assert.deepEqual(noOwn.overrides, {});
  assert.equal(resolveTarget(noOwn, 'Ramparte', fur).target, 25, 'the traveler falls back to the default');

  const none = clearVariableDefault(noOwn);
  assert.equal(none.variableDefault, null);
  assert.equal(resolveTarget(none, 'Ramparte', fur).configured, false);
});

// --- per-material thresholds -----------------------------------------------

test('setThresholds sets, changes and clears in one go', () => {
  const base = { ...defaultConfig(), absolute: { a: 10, b: 20, c: 30 } };
  const { config, changed } = unchangedBy(base, (c) => setThresholds(c, { a: 11, b: null, d: 0 }));
  assert.deepEqual(config.absolute, { a: 11, c: 30, d: 0 });
  assert.deepEqual(changed, [
    { key: 'a', from: 10, to: 11 },
    { key: 'b', from: 20, to: null },
    { key: 'd', from: null, to: 0 },
  ]);
});

test('setThresholds reports nothing for values that were already so', () => {
  // A form opened and submitted untouched must not claim it changed five things.
  const base = { ...defaultConfig(), absolute: { a: 10, z: 0 } };
  const { config, changed } = setThresholds(base, { a: 10, z: 0, missing: null });
  assert.deepEqual(changed, []);
  assert.deepEqual(config.absolute, { a: 10, z: 0 });
});

test('clearing a threshold drops the material to the next rule down', () => {
  const base = { ...defaultConfig(), turnIns: 5, absolute: { 'item:grain1': 42 } };
  assert.equal(resolveTarget(base, 'Alesi', grain(1)).target, 42);
  const { config } = setThresholds(base, { 'item:grain1': null });
  assert.equal(resolveTarget(config, 'Alesi', grain(1)).target, 1000);
});

test('a threshold of zero is kept, not mistaken for cleared', () => {
  const { config } = setThresholds(defaultConfig(), { 'item:grain1': 0 });
  assert.equal(resolveTarget(config, 'Alesi', grain(1)).basis, 'absolute');
  assert.equal(resolveTarget(config, 'Alesi', grain(1)).target, 0);
});

const TUNED = {
  ...defaultConfig(),
  channelId: 'main',
  travelers: { Svim: { tiers: [1, 3], excluded: ['Salt'] } },
  turnIns: 8,
  tierBands: [{ tiers: [1, 4], turnIns: 250 }],
  variableDefault: 25,
  overrides: { Ramparte: { variableDefault: 5, turnIns: 2 } },
  absolute: { 'item:1110015': 500, 'item:grain1': 0 },
};

test('clearManualThresholds removes every per-material number', () => {
  const { config } = clearManualThresholds(TUNED);
  assert.deepEqual(config.absolute, {});
});

test('clearManualThresholds reports what it removed, zeroes included', () => {
  // A threshold of 0 means "never flag this", so it is as real as any other
  // and must not be dropped from the record for being falsy.
  const { cleared } = clearManualThresholds(TUNED);
  assert.deepEqual(cleared, [
    { key: 'item:1110015', amount: 500 },
    { key: 'item:grain1', amount: 0 },
  ]);
});

test('clearManualThresholds leaves every other setting alone', () => {
  // Bands, turn-ins and the varying defaults are rules, not per-material
  // numbers. A reset that took them too would wipe the whole setup.
  const { config } = unchangedBy(TUNED, (c) => clearManualThresholds(c));
  const { absolute: _before, ...restBefore } = TUNED;
  const { absolute: _after, ...restAfter } = config;
  assert.deepEqual(restAfter, restBefore);
});

test('clearManualThresholds with nothing set clears nothing', () => {
  const { config, cleared } = clearManualThresholds(defaultConfig());
  assert.deepEqual(cleared, []);
  assert.deepEqual(config, defaultConfig());

  // An older config file may predate the field entirely.
  const { absolute: _dropped, ...legacy } = defaultConfig();
  assert.deepEqual(clearManualThresholds(legacy).cleared, []);
});

// --- travelers and reminder ------------------------------------------------

test('setExcludedFamilies replaces the list and keeps the rest of the traveler', () => {
  const base = { ...defaultConfig(), travelers: { Alesi: { tiers: [1, 5], channelId: 'c', messageId: 'm', excluded: ['Grain'] } } };
  const after = unchangedBy(base, (c) => setExcludedFamilies(c, 'Alesi', ['Baitfish']));
  assert.deepEqual(after.travelers.Alesi, { tiers: [1, 5], channelId: 'c', messageId: 'm', excluded: ['Baitfish'] });
});

test('removeTraveler stops tracking it but keeps what was set for it', () => {
  // Turn-ins and bands set for a traveler are worth having back if it returns.
  const base = { ...defaultConfig(), travelers: { Alesi: { tiers: [1, 5] }, Svim: { tiers: [1, 3] } }, overrides: { Alesi: { turnIns: 9 } } };
  const after = unchangedBy(base, (c) => removeTraveler(c, 'Alesi'));
  assert.deepEqual(after.travelers, { Svim: { tiers: [1, 3] } });
  assert.deepEqual(after.overrides, { Alesi: { turnIns: 9 } });
});

test('patchReminder changes what it is given and keeps the rest', () => {
  const base = { ...defaultConfig(), reminder: { roleId: 'r', hoursBefore: 12, channelId: 'c', announcedFor: '123' } };
  const after = unchangedBy(base, (c) => patchReminder(c, { roleId: null }));
  assert.deepEqual(after.reminder, { roleId: null, hoursBefore: 12, channelId: 'c', announcedFor: '123' });
});

// --- text helpers ----------------------------------------------------------

test('parseWhole reads how people write numbers', () => {
  assert.equal(parseWhole('250'), 250);
  assert.equal(parseWhole(' 25,000 '), 25000);
  assert.equal(parseWhole('1 000 000'), 1000000);
  assert.equal(parseWhole('0'), 0);
  assert.equal(parseWhole('007'), 7);
});

test('parseWhole refuses anything that is not plainly a whole number', () => {
  // Number('') is 0 and Number('1e3') is 1000; neither is what was meant.
  for (const bad of ['', '   ', '-5', '1.5', '1e3', '0x10', 'abc', '12abc', '+5', null, undefined, '99999999999999999999']) {
    assert.equal(parseWhole(bad), null, `${JSON.stringify(bad)} should not parse`);
  }
});

test('plural and withCommas say numbers the way a person would', () => {
  assert.equal(plural(1, 'traveler'), '1 traveler');
  assert.equal(plural(0, 'traveler'), '0 travelers');
  assert.equal(plural(2, 'family', 'families'), '2 families');
  assert.equal(withCommas(75000), '75,000');
  assert.equal(withCommas(5), '5');
});

test('fitLines lists everything when there is room', () => {
  assert.equal(fitLines(['a', 'b', 'c'], 100), '\na\nb\nc');
  assert.equal(fitLines([], 100), '');
});

test('fitLines never overruns its room, wherever the cut falls', () => {
  // The "…and N more" line is written after the list stops, so the list has to
  // stop early enough to leave room for it. Try every room size across a
  // stretch several lines wide, so no position gets by on luck.
  const lines = Array.from({ length: 40 }, (_, i) => `line number ${String(i).padStart(2, '0')}`);
  const full = fitLines(lines, Infinity).length;
  for (let room = 0; room <= full + 5; room++) {
    const out = fitLines(lines, room);
    const listed = out.split('\n').filter((l) => l.startsWith('line number')).length;
    const hidden = Number(out.match(/\n…and (\d+) more$/)?.[1] ?? 0);
    assert.equal(listed + hidden, lines.length, `room ${room}: the counts do not add up`);
    // With no room at all the closing note alone is still written — the caller
    // is told how many were left out rather than nothing.
    if (listed > 0) assert.ok(out.length <= room, `room ${room}: wrote ${out.length} characters`);
  }
});
