import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultConfig, setStorageContainers, findStorage, countContainers, setTravelerTiers,
  setDefaultChannel, setTravelerChannel, clearManualThresholds,
  loadGuildConfig, saveGuildConfig, updateGuildConfig, deleteGuildConfig,
} from '../src/config/store.mjs';

const SOURCE = { type: 'player', id: '1369094286781181638', name: 'Velcruza' };
const CONTAINERS = [
  { id: '111', name: 'Logs', origin: 'house' },
  { id: '222', name: 'Metal', origin: 'house' },
];

test('defaultConfig carries the documented shape', () => {
  const c = defaultConfig();
  assert.deepEqual(c.storages, []);
  assert.equal(c.turnIns, 5);
  assert.equal(c.reminder.hoursBefore, 24);
  assert.equal(c.channelId, null);
});

test('setStorageContainers adds a source', () => {
  const c = setStorageContainers(defaultConfig(), SOURCE, CONTAINERS);
  assert.equal(c.storages.length, 1);
  assert.equal(c.storages[0].source.name, 'Velcruza');
  assert.equal(c.storages[0].containers.length, 2);
});

test('setStorageContainers replaces rather than duplicating the same source', () => {
  let c = setStorageContainers(defaultConfig(), SOURCE, CONTAINERS);
  c = setStorageContainers(c, SOURCE, [CONTAINERS[0]]);
  assert.equal(c.storages.length, 1);
  assert.equal(c.storages[0].containers.length, 1);
});

test('selecting nothing drops the source instead of leaving a stub', () => {
  let c = setStorageContainers(defaultConfig(), SOURCE, CONTAINERS);
  c = setStorageContainers(c, SOURCE, []);
  assert.equal(c.storages.length, 0);
});

test('a player and a claim sharing an id are kept distinct', () => {
  const claim = { type: 'claim', id: SOURCE.id, name: 'Coincidence' };
  let c = setStorageContainers(defaultConfig(), SOURCE, CONTAINERS);
  c = setStorageContainers(c, claim, [{ id: '999', name: 'Bank', origin: 'claim' }]);
  assert.equal(c.storages.length, 2);
});

test('setStorageContainers stores only the fields config needs', () => {
  const fat = [{ id: '111', name: 'Logs', origin: 'house', pockets: [1, 2, 3], houseName: 'x' }];
  const c = setStorageContainers(defaultConfig(), SOURCE, fat);
  assert.deepEqual(c.storages[0].containers[0], { id: '111', name: 'Logs', origin: 'house' });
});

test('findStorage and countContainers agree with what was set', () => {
  const c = setStorageContainers(defaultConfig(), SOURCE, CONTAINERS);
  assert.equal(findStorage(c, SOURCE)?.containers.length, 2);
  assert.equal(findStorage(c, { type: 'claim', id: SOURCE.id }), undefined);
  assert.equal(countContainers(c), 2);
});

test('regression: changing tiers must not discard the rest of a traveler', () => {
  // Replacing the entry rather than merging silently dropped the traveler's
  // channel, the message being edited in place, and every ignored family.
  const before = {
    ...defaultConfig(),
    travelers: {
      Alesi: {
        tiers: [1, 10],
        channelId: '111',
        messageId: '222',
        excluded: ['Experimental Compounds'],
      },
    },
  };
  const after = setTravelerTiers(before, 'Alesi', [1, 5]);
  assert.deepEqual(after.travelers.Alesi.tiers, [1, 5]);
  assert.equal(after.travelers.Alesi.channelId, '111', 'the channel was lost');
  assert.equal(after.travelers.Alesi.messageId, '222', 'the message id was lost');
  assert.deepEqual(after.travelers.Alesi.excluded, ['Experimental Compounds'], 'exclusions were lost');
});

test('setTravelerTiers adds a traveler that was not there', () => {
  const after = setTravelerTiers(defaultConfig(), 'Svim', [1, 3]);
  assert.deepEqual(after.travelers.Svim, { tiers: [1, 3] });
});

test('setTravelerTiers leaves other travelers untouched', () => {
  const before = {
    ...defaultConfig(),
    travelers: { Alesi: { tiers: [1, 10] }, Svim: { tiers: [1, 3], channelId: '9' } },
  };
  const after = setTravelerTiers(before, 'Alesi', [1, 5]);
  assert.deepEqual(after.travelers.Svim, { tiers: [1, 3], channelId: '9' });
});

// --- resetting manual thresholds -------------------------------------------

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
  const { config } = clearManualThresholds(TUNED);
  const { absolute: _before, ...restBefore } = TUNED;
  const { absolute: _after, ...restAfter } = config;
  assert.deepEqual(restAfter, restBefore);
});

test('clearManualThresholds does not modify the config it was given', () => {
  const snapshot = structuredClone(TUNED);
  clearManualThresholds(TUNED);
  assert.deepEqual(TUNED, snapshot);
});

test('clearManualThresholds with nothing set clears nothing', () => {
  const { config, cleared } = clearManualThresholds(defaultConfig());
  assert.deepEqual(cleared, []);
  assert.deepEqual(config, defaultConfig());

  // An older config file may predate the field entirely.
  const { absolute: _dropped, ...legacy } = defaultConfig();
  assert.deepEqual(clearManualThresholds(legacy).cleared, []);
});

// --- channel moves ---------------------------------------------------------

const CHANNELS = {
  ...defaultConfig(),
  channelId: 'main',
  travelers: {
    Alesi: { tiers: [1, 5], messageId: 'a1' },                       // follows default
    Svim: { tiers: [1, 3], channelId: 'svim-chan', messageId: 's1' }, // own channel
    Ramparte: {},                                                     // no message yet
  },
};

test('re-running /setup channel with the same channel strands nothing', () => {
  const { config, orphans } = setDefaultChannel(CHANNELS, 'main');
  assert.deepEqual(orphans, []);
  assert.equal(config.travelers.Alesi.messageId, 'a1', 'the live message id was dropped');
});

test('moving the default channel orphans only the followers, and reports them', () => {
  const { config, orphans } = setDefaultChannel(CHANNELS, 'new-chan');
  assert.equal(config.channelId, 'new-chan');
  assert.equal(config.travelers.Alesi.messageId, null);
  assert.deepEqual(orphans, [{ channelId: 'main', messageId: 'a1' }]);
  assert.equal(config.travelers.Svim.messageId, 's1', 'a traveler with its own channel was disturbed');
  assert.equal(config.travelers.Svim.channelId, 'svim-chan');
});

test('giving a traveler its own channel equal to where it already posts keeps the message', () => {
  const { config, orphans } = setTravelerChannel(CHANNELS, 'Alesi', 'main');
  assert.deepEqual(orphans, []);
  assert.equal(config.travelers.Alesi.channelId, 'main');
  assert.equal(config.travelers.Alesi.messageId, 'a1');
});

test('moving a traveler to a genuinely different channel orphans its message', () => {
  const { config, orphans } = setTravelerChannel(CHANNELS, 'Svim', 'other');
  assert.deepEqual(orphans, [{ channelId: 'svim-chan', messageId: 's1' }]);
  assert.equal(config.travelers.Svim.messageId, null);
  assert.equal(config.travelers.Svim.channelId, 'other');
});

test('moving a traveler with no message yet reports no orphans', () => {
  const { orphans } = setTravelerChannel(CHANNELS, 'Ramparte', 'ramp-chan');
  assert.deepEqual(orphans, []);
});

test('config round-trips through disk', async (t) => {
  const guildId = `test-${process.pid}`;
  t.after(() => deleteGuildConfig(guildId));

  assert.deepEqual((await loadGuildConfig(guildId)).storages, [], 'unknown guild should read as default');

  await saveGuildConfig(guildId, setStorageContainers(defaultConfig(), SOURCE, CONTAINERS));
  const loaded = await loadGuildConfig(guildId);
  assert.equal(loaded.storages[0].source.name, 'Velcruza');
  assert.equal(countContainers(loaded), 2);
});

test('concurrent updates are serialised, not lost', async (t) => {
  const guildId = `test-concurrent-${process.pid}`;
  t.after(() => deleteGuildConfig(guildId));

  // Fired together, as two Discord component interactions easily could be.
  await Promise.all([
    updateGuildConfig(guildId, (c) => setStorageContainers(c, SOURCE, CONTAINERS)),
    updateGuildConfig(guildId, (c) => setStorageContainers(
      c, { type: 'claim', id: '864691128488445884', name: 'Mystic Embassy' },
      [{ id: '333', name: 'Alesi Tasks', origin: 'claim' }],
    )),
  ]);

  const loaded = await loadGuildConfig(guildId);
  assert.equal(loaded.storages.length, 2, 'one update overwrote the other');
  assert.equal(countContainers(loaded), 3);
});

test('a partial config file is filled in with defaults', async (t) => {
  const guildId = `test-partial-${process.pid}`;
  t.after(() => deleteGuildConfig(guildId));

  await saveGuildConfig(guildId, { storages: [] });
  const loaded = await loadGuildConfig(guildId);
  assert.equal(loaded.turnIns, 5);
  assert.equal(loaded.reminder.hoursBefore, 24);
});
