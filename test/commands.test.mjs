import test from 'node:test';
import assert from 'node:assert/strict';
import { ApplicationIntegrationType, InteractionContextType, MessageFlags } from 'discord.js';
import { loadRulebook, findTraveler, findMaterial, groupByTag } from '../src/rulebook/load.mjs';
import { buildCommands } from '../src/commands/index.mjs';
import { configCommands } from '../src/commands/config.mjs';
import {
  defaultConfig, loadGuildConfig, saveGuildConfig, deleteGuildConfig, listGuildConfigs,
} from '../src/config/store.mjs';

// Runs against the committed rulebook, so it also guards that file's shape.
const rulebook = await loadRulebook();

test('the committed rulebook has the expected content', () => {
  assert.equal(rulebook.counts.tasks, 321);
  assert.equal(rulebook.counts.tasksUnmapped, 0);
  assert.equal(rulebook.counts.travelers, 6);
  assert.ok(rulebook.travelers.Alesi, 'Alesi should be present');
});

test('Alesi has 5 material families across 10 tiers', () => {
  const groups = groupByTag(rulebook.travelers.Alesi.materials);
  assert.equal(groups.length, 5);
  for (const [, mats] of groups) assert.equal(mats.length, 10);
  assert.deepEqual(
    groups.map(([tag]) => tag).sort(),
    ['Baitfish', 'Grain', 'Healing Potion', 'Plant Fiber', 'Vegetable'],
  );
});

test('Baitfish groups items that share no common substring', () => {
  const groups = new Map(groupByTag(rulebook.travelers.Alesi.materials));
  const names = groups.get('Baitfish').map((m) => m.name);
  assert.ok(names.includes('Briny Guppi'));
  assert.ok(names.includes('Azure Minni'));
  assert.ok(names.includes('Divine Tetra'));
});

test('exactly 8 materials across all travelers need a manual threshold', () => {
  const variable = Object.values(rulebook.travelers)
    .flatMap((t) => t.materials.filter((m) => !m.fixed));
  assert.equal(variable.length, 8);
});

test('Svim\'s Salt is the one variable material outside Ramparte', () => {
  const salt = rulebook.travelers.Svim.materials.find((m) => !m.fixed);
  assert.equal(salt.name, 'Salt');
  assert.ok(salt.quantities.length > 1);
  assert.equal(salt.perTurnIn, null);
});

test('findTraveler is case-insensitive', () => {
  assert.equal(findTraveler(rulebook, 'alesi')?.name, 'Alesi');
  assert.equal(findTraveler(rulebook, 'ALESI')?.name, 'Alesi');
  assert.equal(findTraveler(rulebook, 'nobody'), null);
});

test('findMaterial names a material from its key alone', () => {
  const salt = rulebook.travelers.Svim.materials.find((m) => !m.fixed);
  assert.equal(findMaterial(rulebook, salt.key)?.name, 'Salt');
  assert.equal(findMaterial(rulebook, 'item:no-such-thing'), null);
});

test('a material two travelers share keeps one name, whoever asks', () => {
  // findMaterial returns whichever traveler's entry it meets first, which is
  // only safe for naming if the name never depends on the traveler.
  const names = new Map();
  let shared = 0;
  for (const traveler of Object.values(rulebook.travelers)) {
    for (const m of traveler.materials) {
      if (names.has(m.key)) {
        shared++;
        assert.equal(m.name, names.get(m.key), `${m.key} is named differently per traveler`);
      }
      names.set(m.key, m.name);
    }
  }
  assert.ok(shared > 0, 'expected shared materials to check — has the rulebook changed shape?');
});

test('every command passes discord.js validation', () => {
  const commands = buildCommands(rulebook);
  assert.ok(commands.length >= 3);
  for (const c of commands) {
    const json = c.data.toJSON();          // throws if the builder is invalid
    assert.match(json.name, /^[\w-]{1,32}$/);
    assert.ok(json.description.length > 0 && json.description.length <= 100);
    assert.equal(typeof c.run, 'function');
  }
});

test('every command is usable in servers only', () => {
  // Registration is global, where the defaults would also offer commands in DMs
  // and to user installs. /setup and /refresh assume a guild and do not check.
  for (const c of buildCommands(rulebook)) {
    const json = c.data.toJSON();
    assert.deepEqual(json.contexts, [InteractionContextType.Guild], `/${json.name} can run outside a server`);
    assert.deepEqual(
      json.integration_types, [ApplicationIntegrationType.GuildInstall],
      `/${json.name} can be installed to a user account`,
    );
  }
});

/** Every option carrying choices, at any nesting depth. */
function allChoiceOptions(json) {
  const found = [];
  const walk = (options, path) => {
    for (const o of options ?? []) {
      const here = `${path} ${o.name}`;
      if (o.choices) found.push({ path: here, choices: o.choices });
      walk(o.options, here);
    }
  };
  walk(json.options, `/${json.name}`);
  return found;
}

test('no choice list anywhere exceeds Discord\'s 25-option cap', () => {
  const lists = buildCommands(rulebook).flatMap((c) => allChoiceOptions(c.data.toJSON()));
  assert.ok(lists.length > 0, 'expected at least one choice list to check');
  for (const { path, choices } of lists) {
    assert.ok(choices.length <= 25, `${path} has ${choices.length} choices, over the cap`);
  }
});

test('every /traveler traveler picker uses autocomplete, not fixed choices', () => {
  // The useful list differs per guild — untracked for add, tracked for the rest —
  // and registered choices are identical for every server.
  const traveler = buildCommands(rulebook).find((c) => c.data.name === 'traveler');
  assert.equal(allChoiceOptions(traveler.data.toJSON()).length, 0, 'no fixed choices should remain');

  for (const sub of traveler.data.toJSON().options) {
    const picker = sub.options?.find((o) => o.name === 'name' || o.name === 'traveler');
    if (!picker) continue;
    assert.equal(picker.autocomplete, true, `/traveler ${sub.name} should autocomplete`);
  }
  assert.equal(typeof traveler.autocomplete, 'function', 'the command needs an autocomplete handler');
});

test('the expected commands are registered', () => {
  const names = buildCommands(rulebook).map((c) => c.data.name).sort();
  assert.deepEqual(names, ['config', 'ping', 'refresh', 'settings', 'setup', 'storage', 'traveler']);
});

test('/traveler exposes add and update as separate subcommands', () => {
  const traveler = buildCommands(rulebook).find((c) => c.data.name === 'traveler');
  const subs = traveler.data.toJSON().options.map((o) => o.name).sort();
  assert.deepEqual(subs, ['add', 'ignore', 'list', 'remove', 'unignore', 'update']);
});

test('/config carries the reminder subcommands', () => {
  const config = buildCommands(rulebook).find((c) => c.data.name === 'config');
  const subs = config.data.toJSON().options.map((o) => o.name);
  assert.ok(subs.includes('reminder'), 'reminder is missing');
  assert.ok(subs.includes('reminder-off'), 'reminder-off is missing');
});

// --- /config thresholds-clear ----------------------------------------------
//
// Driven through the command's own run() with a stand-in interaction, so the
// reply and what lands on disk are both the real thing rather than a model of it.

/** Discord's cap on message content. */
const CONTENT_LIMIT = 2000;

const SALT = rulebook.travelers.Svim.materials.find((m) => !m.fixed);
const GUPPI = rulebook.travelers.Alesi.materials.find((m) => m.fixed);
const DROP = rulebook.travelers.Ramparte.materials.find((m) => !m.fixed);

/** Run /config thresholds-clear against a saved config; resolves to the one reply. */
async function clearThresholds(t, config, { book = rulebook, save = true } = {}) {
  const guildId = `test-clear-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  t.after(() => deleteGuildConfig(guildId));
  if (save) await saveGuildConfig(guildId, { ...defaultConfig(), ...config });

  const replies = [];
  const command = configCommands(book).find((c) => c.data.name === 'config');
  await command.run({
    guildId,
    inGuild: () => true,
    options: { getSubcommand: () => 'thresholds-clear' },
    reply: async (payload) => { replies.push(payload); },
  });

  assert.equal(replies.length, 1, 'exactly one reply is expected');
  return { guildId, ...replies[0] };
}

test('/config thresholds-clear takes no options', () => {
  const config = buildCommands(rulebook).find((c) => c.data.name === 'config');
  const sub = config.data.toJSON().options.find((o) => o.name === 'thresholds-clear');
  assert.ok(sub, 'thresholds-clear is missing');
  assert.deepEqual(sub.options ?? [], [], 'resetting everything should need nothing typed');
});

test('/config thresholds-clear empties the manual thresholds and nothing else', async (t) => {
  const { guildId, content, flags } = await clearThresholds(t, {
    channelId: 'main',
    travelers: { Alesi: { tiers: [1, 5], messageId: 'm1' }, Svim: { tiers: [1, 10] } },
    turnIns: 8,
    tierBands: [{ tiers: [1, 4], turnIns: 250 }],
    variableDefault: 25,
    overrides: { Alesi: { turnIns: 3 } },
    absolute: { [SALT.key]: 500, [GUPPI.key]: 0 },
  });

  const after = await loadGuildConfig(guildId);
  assert.deepEqual(after.absolute, {});
  assert.equal(after.turnIns, 8);
  assert.equal(after.variableDefault, 25);
  assert.deepEqual(after.tierBands, [{ tiers: [1, 4], turnIns: 250 }]);
  assert.deepEqual(after.overrides, { Alesi: { turnIns: 3 } });
  assert.deepEqual(after.travelers, { Alesi: { tiers: [1, 5], messageId: 'm1' }, Svim: { tiers: [1, 10] } });

  assert.equal(flags, MessageFlags.Ephemeral, 'the reply should be private to whoever ran it');
  assert.match(content, /^Reset \*\*2\*\* manual thresholds\. /);
});

test('/config thresholds-clear lists what it removed, so a mistake can be undone', async (t) => {
  const { content } = await clearThresholds(t, {
    travelers: { Alesi: { tiers: [1, 10] }, Svim: { tiers: [1, 10] } },
    variableDefault: 25,
    absolute: { [SALT.key]: 500, [GUPPI.key]: 0 },
  });
  const lines = content.split('\n');
  assert.ok(lines.includes('Salt: 500'), content);
  assert.ok(lines.includes(`${GUPPI.name}: 0`), 'a threshold of zero is still a threshold');
});

test('/config thresholds-clear says one threshold in the singular', async (t) => {
  const { content } = await clearThresholds(t, { absolute: { [GUPPI.key]: 40 } });
  assert.match(content, /^Reset \*\*1\*\* manual threshold\. /);
});

test('/config thresholds-clear warns when a material is left with no target', async (t) => {
  // Salt is asked for at varying amounts, so with no default set there is
  // nothing for it to fall back to and the tracker quietly stops watching it.
  const { content } = await clearThresholds(t, {
    travelers: { Alesi: { tiers: [1, 10] }, Svim: { tiers: [1, 10] } },
    absolute: { [SALT.key]: 500, [GUPPI.key]: 40 },
  });
  const warning = content.split('\n').find((l) => l.startsWith('⚠️'));
  assert.ok(warning, `no warning in: ${content}`);
  assert.match(warning, /no longer tracked: \*\*Salt\*\*\./);
  assert.ok(!warning.includes(GUPPI.name), 'a fixed-quantity material falls back to turn-ins and is fine');
});

test('/config thresholds-clear only warns about what the reset itself stranded', async (t) => {
  // Ramparte's other drops never had a number. They were awaiting a threshold
  // before the reset and still are, so pinning them on it would be wrong.
  const { content } = await clearThresholds(t, {
    travelers: { Ramparte: { tiers: [1, 10] } },
    absolute: { [DROP.key]: 5 },
  });
  const others = rulebook.travelers.Ramparte.materials.filter((m) => !m.fixed && m.key !== DROP.key);
  assert.ok(others.length > 0, 'expected Ramparte to have other varying materials');

  const warning = content.split('\n').find((l) => l.startsWith('⚠️'));
  assert.ok(warning?.includes(`no longer tracked: **${DROP.name}**.`), content);
  for (const m of others) assert.ok(!warning.includes(m.name), `${m.name} was blamed on the reset`);
});

test('/config thresholds-clear stays quiet when a default covers the material', async (t) => {
  const global = await clearThresholds(t, {
    travelers: { Svim: { tiers: [1, 10] } }, variableDefault: 0, absolute: { [SALT.key]: 500 },
  });
  assert.ok(!global.content.includes('⚠️'), 'a default of zero is still a default');

  const perTraveler = await clearThresholds(t, {
    travelers: { Svim: { tiers: [1, 10] } },
    overrides: { Svim: { variableDefault: 30 } },
    absolute: { [SALT.key]: 500 },
  });
  assert.ok(!perTraveler.content.includes('⚠️'));
});

test('/config thresholds-clear does not warn about materials nobody is watching', async (t) => {
  // Ramparte is not tracked here and Salt's family is ignored, so neither was
  // on the tracker to begin with — warning about them would be noise.
  const { content } = await clearThresholds(t, {
    travelers: { Svim: { tiers: [1, 10], excluded: [SALT.family ?? SALT.tag] } },
    absolute: { [SALT.key]: 500, [DROP.key]: 5 },
  });
  assert.match(content, /^Reset \*\*2\*\* manual thresholds\. /);
  assert.ok(!content.includes('⚠️'), content);
});

test('/config thresholds-clear with nothing set says so and writes nothing', async (t) => {
  const never = await clearThresholds(t, {}, { save: false });
  assert.match(never.content, /nothing to reset/);
  assert.equal(never.flags, MessageFlags.Ephemeral);
  assert.ok(
    !(await listGuildConfigs()).includes(never.guildId),
    'a no-op created a config file for a server that never set anything up',
  );

  const emptied = await clearThresholds(t, { turnIns: 8, absolute: {} });
  assert.match(emptied.content, /nothing to reset/);
  assert.equal((await loadGuildConfig(emptied.guildId)).turnIns, 8);
});

test('/config thresholds-clear names a material the rulebook no longer has by its key', async (t) => {
  // A game patch can retire an item while its threshold is still in config.
  const { content } = await clearThresholds(t, { absolute: { 'item:retired': 7 } });
  assert.ok(content.split('\n').includes('item:retired: 7'), content);
});

test('/config thresholds-clear fits one message however many thresholds there were', async (t) => {
  // Every material in the game carrying a manual number is the worst real case.
  const keys = [...new Set(
    Object.values(rulebook.travelers).flatMap((traveler) => traveler.materials.map((m) => m.key)),
  )];
  const travelers = Object.fromEntries(Object.keys(rulebook.travelers).map((n) => [n, { tiers: [1, 10] }]));
  const { guildId, content } = await clearThresholds(t, {
    travelers,
    absolute: Object.fromEntries(keys.map((key, i) => [key, 1000 + i])),
  });

  assert.ok(content.length <= CONTENT_LIMIT, `the reply was ${content.length} characters`);
  assert.match(content, new RegExp(`^Reset \\*\\*${keys.length}\\*\\* manual thresholds\\. `));
  assert.deepEqual((await loadGuildConfig(guildId)).absolute, {}, 'the reset itself must not be partial');

  const listed = content.split('\n').filter((l) => /: \d+$/.test(l)).length;
  const hidden = Number(content.match(/\n…and (\d+) more$/)?.[1]);
  assert.equal(listed + hidden, keys.length, 'listed and unlisted should add up to everything removed');
  assert.ok(content.length > CONTENT_LIMIT - 60, 'the list stopped while there was still room for more');
});

test('/config thresholds-clear never overruns the limit, wherever the cut falls', async (t) => {
  // The "…and N more" line is written after the list stops, so the list has to
  // stop early enough to leave room for it. Whether a careless cut overruns
  // depends on where it lands, so slide it one character at a time across a
  // whole line's width — some position is the unlucky one.
  const filler = Array.from({ length: 200 }, (_, i) => [`item:pad${String(i).padStart(4, '0')}`, 1]);
  const lineWidth = `${filler[0][0]}: 1\n`.length;

  for (let shift = 1; shift <= lineWidth; shift++) {
    const absolute = Object.fromEntries([['k'.repeat(shift), 1], ...filler]);
    const { content } = await clearThresholds(t, { absolute });
    assert.ok(content.length <= CONTENT_LIMIT, `shifted by ${shift}, the reply was ${content.length} characters`);

    const listed = content.split('\n').filter((l) => /: \d+$/.test(l)).length;
    const hidden = Number(content.match(/\n…and (\d+) more$/)?.[1]);
    assert.equal(listed + hidden, filler.length + 1, `shifted by ${shift}, the counts do not add up`);
  }
});

test('/config thresholds-clear caps the warning too, if a patch adds many varying materials', async (t) => {
  // Today only eight materials can be stranded. The warning is written before
  // the list and is not trimmed to fit, so it needs a bound of its own.
  const materials = Array.from({ length: 150 }, (_, i) => ({
    key: `item:vary${i}`, name: `Imaginary Varying Material Number ${i}`, tier: -1,
    tag: `Family ${i}`, family: `Family ${i}`, fixed: false, perTurnIn: null, quantities: [1, 5],
  }));
  const { content } = await clearThresholds(t, {
    travelers: { Hoarder: { tiers: [1, 10] } },
    absolute: Object.fromEntries(materials.map((m) => [m.key, 5])),
  }, { book: { travelers: { Hoarder: { materials } } } });

  assert.ok(content.length <= CONTENT_LIMIT, `the reply was ${content.length} characters`);
  const warning = content.split('\n').find((l) => l.startsWith('⚠️'));
  assert.match(warning, /\*\*Imaginary Varying Material Number 9\*\* and 140 more\./);
});
