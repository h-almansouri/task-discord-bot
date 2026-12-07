/**
 * The settings panel's screens and forms as plain data: how materials are
 * grouped, how a target is put into words, and that every screen and form the
 * real rulebook can produce stays inside Discord's limits — including on a
 * server configured to the hilt.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRulebook } from '../src/rulebook/load.mjs';
import { defaultConfig } from '../src/config/store.mjs';
import { resolveTarget, strandedAmong, bandCostRange } from '../src/tracker/thresholds.mjs';
import { cid, parse, PREFIX, EVERYONE, ID_LIMIT } from '../src/panel/ids.mjs';
import {
  UNTIERED, clip, tierSpan, bandsLine, groupsOf, blocksOf, blockLabel,
  automaticTarget, automaticHint, explain, sharedWith,
  tieredTravelers, sharedTiers, unreachedByDefaultBands,
} from '../src/panel/text.mjs';
import * as views from '../src/panel/views.mjs';
import * as forms from '../src/panel/forms.mjs';
import { checkMessage, checkModal } from '../test-support/limits.mjs';

const rulebook = await loadRulebook();
const NAMES = Object.keys(rulebook.travelers);

/** A screen as it would leave the bot: builders turned into the JSON Discord receives. */
const sent = (view) => ({ ...view, components: view.components.map((c) => c.toJSON()) });
const everyoneTracked = (extra = {}) => ({
  ...defaultConfig(),
  travelers: Object.fromEntries(NAMES.map((n) => [n, { tiers: [1, 10] }])),
  ...extra,
});

// --- ids -------------------------------------------------------------------

test('a custom id carries its action and arguments there and back', () => {
  const id = cid('thr', 'Rumbagh', 'Experimental Compounds', '1');
  assert.equal(id, 'set|thr|Rumbagh|Experimental Compounds|1');
  assert.deepEqual(parse(id), { prefix: PREFIX, action: 'thr', args: ['Rumbagh', 'Experimental Compounds', '1'] });
  assert.deepEqual(parse(cid('home')), { prefix: PREFIX, action: 'home', args: [] });
});

test('a name containing the separator survives the round trip', () => {
  // No traveler or family is named this way today, but the names are game data.
  for (const awkward of ['Fish | Chips', '100%', 'a%7Cb', '|', '%', '%25|%7C']) {
    const { args } = parse(cid('fam', 'Svim', awkward));
    assert.deepEqual(args, ['Svim', awkward], `"${awkward}" came back changed`);
  }
});

test('an id too long for Discord is refused when it is built, not when it is sent', () => {
  assert.throws(() => cid('thr', 'x'.repeat(ID_LIMIT)), RangeError);
  assert.doesNotThrow(() => cid('thr', 'x'.repeat(ID_LIMIT - 'set|thr|'.length)));
});

test('every id the real rulebook can produce fits Discord\'s limit', () => {
  let longest = '';
  for (const name of NAMES) {
    for (const group of groupsOf(rulebook.travelers[name])) {
      blocksOf(group).forEach((_, i) => {
        const id = cid('thr', name, group.id, String(i));
        if (id.length > longest.length) longest = id;
      });
    }
  }
  assert.ok(longest.length <= ID_LIMIT);
  assert.ok(longest.length > 20, 'expected to have measured something');
});

// --- grouping --------------------------------------------------------------

test('tiered families are groups of their own, tiers ascending', () => {
  const groups = groupsOf(rulebook.travelers.Rumbagh);
  assert.deepEqual(groups.map((g) => g.id), [
    'Brick', 'Cloth', 'Experimental Compounds', 'Ingot', 'Ink', 'Leather', 'Parchment', 'Plank',
  ]);
  for (const g of groups) {
    assert.equal(g.tiered, true);
    assert.deepEqual(g.materials.map((m) => m.tier), [...g.materials.map((m) => m.tier)].sort((a, b) => a - b));
  }
});

test('untiered materials are gathered into one group rather than a screen each', () => {
  // Ramparte's thirteen "families" hold one or two items apiece.
  const groups = groupsOf(rulebook.travelers.Ramparte);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, UNTIERED);
  assert.equal(groups[0].tiered, false);
  assert.equal(groups[0].materials.length, 15);
  const names = groups[0].materials.map((m) => m.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)), 'listed by name');
});

test('grouping reads the rulebook without reordering it', () => {
  const before = JSON.stringify(rulebook.travelers.Rumbagh.materials.map((m) => m.key));
  groupsOf(rulebook.travelers.Rumbagh).forEach((g) => blocksOf(g));
  assert.equal(JSON.stringify(rulebook.travelers.Rumbagh.materials.map((m) => m.key)), before);
});

test('every material lands in exactly one block of five or fewer', () => {
  for (const name of NAMES) {
    const traveler = rulebook.travelers[name];
    const placed = groupsOf(traveler).flatMap((g) => blocksOf(g)).flatMap((block) => {
      assert.ok(block.length >= 1 && block.length <= 5, `${name}: a block of ${block.length} will not fit a form`);
      return block.map((m) => m.key);
    });
    assert.equal(placed.length, traveler.materials.length, `${name}: some materials cannot be edited`);
    assert.equal(new Set(placed).size, placed.length, `${name}: a material appears in two blocks`);
  }
});

test('a family that stops early gets a short last block, by tier not by position', () => {
  // Ink stops at T8. Its second block is T6–T8, the same window every family uses.
  const ink = groupsOf(rulebook.travelers.Rumbagh).find((g) => g.id === 'Ink');
  assert.deepEqual(blocksOf(ink).map((b) => b.map((m) => m.tier)), [[1, 2, 3, 4, 5], [6, 7, 8]]);
  assert.equal(blockLabel(ink, 0), 'T1–T5');
  assert.equal(blockLabel(ink, 1), 'T6–T8');
  assert.equal(blockLabel(ink, 2), '', 'a block that is not there has no name');

  const salt = groupsOf(rulebook.travelers.Svim).find((g) => g.id === 'Salt');
  assert.equal(blockLabel(salt, 0), 'T1');
});

test('a family with a gap in its tiers is still cut at T5, not after its fifth material', () => {
  // Cutting by position would put T7 and T8 in the first block. The tracker
  // draws T1–T5 and T6–T10 as separate grids, and the forms should match it.
  const tiers = [1, 2, 3, 7, 8, 9, 10];
  const group = { id: 'x', tiered: true, materials: tiers.map((tier) => ({ key: `k${tier}`, name: `n${tier}`, tier })) };
  assert.deepEqual(blocksOf(group).map((b) => b.map((m) => m.tier)), [[1, 2, 3], [7, 8, 9, 10]]);
  assert.equal(blockLabel(group, 0), 'T1–T3');
  assert.equal(blockLabel(group, 1), 'T7–T10');

  const late = { id: 'y', tiered: true, materials: [6, 7, 9].map((tier) => ({ key: `k${tier}`, name: `n${tier}`, tier })) };
  assert.deepEqual(blocksOf(late).map((b) => b.map((m) => m.tier)), [[6, 7, 9]]);
  assert.equal(blockLabel(late, 0), 'T6–T9');
});

test('two materials on one tier cannot overfill a block', () => {
  const group = {
    id: 'x', tiered: true,
    materials: Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, name: `n${i}`, tier: 1 })),
  };
  assert.deepEqual(blocksOf(group).map((b) => b.length), [5, 2]);
});

test('untiered blocks are named by position in the list', () => {
  const [group] = groupsOf(rulebook.travelers.Ramparte);
  assert.deepEqual([0, 1, 2].map((i) => blockLabel(group, i)), ['1–5', '6–10', '11–15']);
  const odd = { id: UNTIERED, tiered: false, materials: Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, name: `n${i}`, tier: -1 })) };
  assert.equal(blockLabel(odd, 1), '6', 'a block of one is a single number, not a range');
});

// --- wording ---------------------------------------------------------------

test('small text helpers', () => {
  assert.equal(tierSpan([1, 4]), 'T1–T4');
  assert.equal(tierSpan([3, 3]), 'T3');
  assert.equal(bandsLine([{ tiers: [1, 4], turnIns: 250 }, { tiers: [5, 10], turnIns: 1500 }]), 'T1–T4: 250 · T5–T10: 1,500');
  assert.equal(bandsLine([]), null);
  assert.equal(bandsLine(undefined), null);
  assert.equal(clip('short', 10), 'short');
  assert.equal(clip('exactly ten', 11), 'exactly ten');
  assert.equal(clip('a longer piece of text', 10).length, 10);
  assert.ok(clip('a longer piece of text', 10).endsWith('…'));
});

const plank = rulebook.travelers.Rumbagh.materials.find((m) => m.family === 'Plank' && m.tier === 2);
const fur = rulebook.travelers.Ramparte.materials.find((m) => m.name === 'Jakyl Fur');
const why = (config, traveler, m) => explain(resolveTarget(config, traveler, m), m, traveler);

test('each of the six rules is explained in its own words', () => {
  const base = { ...defaultConfig(), turnIns: 5 };
  assert.equal(why(base, 'Rumbagh', plank), '5 turn-ins × 20');
  assert.equal(
    why({ ...base, tierBands: [{ tiers: [1, 4], turnIns: 250 }] }, 'Rumbagh', plank),
    'band T1–T4 · 250 turn-ins × 20',
  );
  assert.equal(why({ ...base, overrides: { Rumbagh: { turnIns: 8 } } }, 'Rumbagh', plank), 'Rumbagh\'s turn-ins · 8 turn-ins × 20');
  assert.equal(
    why({ ...base, overrides: { Rumbagh: { tierBands: [{ tiers: [2, 2], turnIns: 1000 }] } } }, 'Rumbagh', plank),
    'Rumbagh\'s band T2 · 1,000 turn-ins × 20',
  );
  assert.equal(why({ ...base, absolute: { [plank.key]: 7 } }, 'Rumbagh', plank), 'manual threshold');
  assert.equal(
    why({ ...base, overrides: { Rumbagh: { materials: { [plank.key]: { turnIns: 3 } } } } }, 'Rumbagh', plank),
    '3 turn-ins × 20, set for this material in the config file',
  );
});

test('varying-quantity materials are explained without turn-in maths', () => {
  const base = defaultConfig();
  assert.equal(why(base, 'Ramparte', fur), 'needs a number');
  assert.equal(why({ ...base, variableDefault: 25 }, 'Ramparte', fur), 'the varying-quantity default');
  assert.equal(why({ ...base, overrides: { Ramparte: { variableDefault: 5 } } }, 'Ramparte', fur), 'Ramparte\'s varying-quantity default');
});

test('the explanation always matches the rule that actually decided the target', () => {
  // Every basis resolveTarget can return must have words, or a new rule would
  // silently read as "needs a number".
  const config = {
    ...defaultConfig(),
    tierBands: [{ tiers: [1, 2], turnIns: 250 }],
    variableDefault: 9,
    overrides: {
      Rumbagh: { turnIns: 8, tierBands: [{ tiers: [3, 3], turnIns: 4 }] },
      Ramparte: { variableDefault: 5 },
    },
    absolute: { [plank.key]: 1 },
  };
  const bases = new Set();
  for (const name of NAMES) {
    for (const m of rulebook.travelers[name].materials) {
      const resolved = resolveTarget(config, name, m);
      bases.add(resolved.basis);
      const text = explain(resolved, m, name);
      assert.equal(text === 'needs a number', !resolved.configured, `${name} ${m.name}: "${text}" for basis ${resolved.basis}`);
      assert.doesNotMatch(text, /undefined|NaN|null/, `${name} ${m.name}`);
    }
  }
  for (const basis of ['absolute', 'band-traveler', 'traveler', 'band-global', 'global', 'variable-traveler', 'variable-global']) {
    assert.ok(bases.has(basis), `this test never exercised the "${basis}" rule`);
  }
});

test('the automatic target is what a material falls back to without its manual number', () => {
  const config = { ...defaultConfig(), turnIns: 5, absolute: { [plank.key]: 7 } };
  assert.equal(resolveTarget(config, 'Rumbagh', plank).target, 7);
  assert.equal(automaticTarget(config, 'Rumbagh', plank).target, 100);
  assert.deepEqual(config.absolute, { [plank.key]: 7 }, 'working it out must not clear anything');

  assert.equal(automaticHint(config, 'Rumbagh', plank), 'Blank = 100 · 5 turn-ins × 20');
  assert.match(automaticHint(config, 'Ramparte', fur), /^Nothing automatic · asked for at 1, 5, 10$/);
});

test('sharedWith names the other travelers who ask for the same items', () => {
  const of = (traveler, family) => rulebook.travelers[traveler].materials.filter((m) => m.family === family);
  assert.deepEqual(sharedWith(rulebook, 'Rumbagh', of('Rumbagh', 'Parchment')), ['Svim']);
  assert.deepEqual(sharedWith(rulebook, 'Svim', of('Svim', 'Parchment')), ['Rumbagh']);
  assert.deepEqual(sharedWith(rulebook, 'Brico', of('Brico', 'Timber')), ['Svim']);
  assert.deepEqual(sharedWith(rulebook, 'Rumbagh', of('Rumbagh', 'Plank')), []);
});

// --- tiers and bands across travelers --------------------------------------

test('tieredTravelers is the tracked travelers that have tiers at all', () => {
  const config = { ...defaultConfig(), travelers: { Alesi: {}, Ramparte: {}, Retired: {} } };
  // Ramparte's fifteen materials are all untiered; "Retired" is not in the rulebook.
  assert.deepEqual(tieredTravelers(config, rulebook), ['Alesi']);
  assert.deepEqual(tieredTravelers(defaultConfig(), rulebook), []);
});

test('sharedTiers is the range every tiered traveler agrees on, or nothing', () => {
  const tracked = (travelers) => ({ ...defaultConfig(), travelers });
  assert.deepEqual(sharedTiers(tracked({ Alesi: { tiers: [1, 5] }, Brico: { tiers: [1, 5] } }), rulebook), [1, 5]);
  assert.equal(sharedTiers(tracked({ Alesi: { tiers: [1, 5] }, Brico: { tiers: [1, 6] } }), rulebook), null);
  // Ramparte has no tiers, so whatever range it carries does not count.
  assert.deepEqual(sharedTiers(tracked({ Alesi: { tiers: [2, 4] }, Ramparte: { tiers: [1, 10] } }), rulebook), [2, 4]);
  assert.equal(sharedTiers(tracked({ Ramparte: { tiers: [1, 10] } }), rulebook), null, 'nobody with tiers, nothing shared');
  assert.equal(sharedTiers(tracked({ Alesi: {} }), rulebook), null, 'a traveler with no range saved shares none');
  assert.equal(sharedTiers(defaultConfig(), rulebook), null);

  const config = tracked({ Alesi: { tiers: [1, 5] } });
  sharedTiers(config, rulebook).push(99);
  assert.deepEqual(config.travelers.Alesi.tiers, [1, 5], 'the answer is a copy, not the saved range itself');
});

test('unreachedByDefaultBands is every tiered traveler with turn-ins of its own', () => {
  const config = {
    ...defaultConfig(),
    travelers: { Alesi: {}, Brico: {}, Svim: {}, Ramparte: {} },
    overrides: {
      Alesi: { turnIns: 25 },                                     // own turn-ins: default bands never asked
      Brico: { tierBands: [{ tiers: [1, 2], turnIns: 9 }] },      // own bands only: other tiers still reach the defaults
      Ramparte: { turnIns: 25 },                                  // no tiers, so bands are beside the point
      Heimlich: { turnIns: 25 },                                  // not tracked
    },
  };
  assert.deepEqual(unreachedByDefaultBands(config, rulebook), ['Alesi']);
});

test('what unreachedByDefaultBands says is what resolveTarget does', () => {
  // The warning exists to explain the resolution order, so it must agree with it.
  const config = {
    ...defaultConfig(),
    travelers: { Alesi: { tiers: [1, 10] }, Brico: { tiers: [1, 10] } },
    tierBands: [{ tiers: [1, 10], turnIns: 777 }],
    overrides: { Alesi: { turnIns: 25 } },
  };
  const unreached = new Set(unreachedByDefaultBands(config, rulebook));
  for (const name of ['Alesi', 'Brico']) {
    const usesDefaultBand = rulebook.travelers[name].materials
      .some((m) => resolveTarget(config, name, m).basis === 'band-global');
    assert.equal(usesDefaultBand, !unreached.has(name), `${name}: the warning and the maths disagree`);
  }
});

// --- helpers the panel shares with the commands ----------------------------

test('strandedAmong finds only watched materials among those just cleared', () => {
  const salt = rulebook.travelers.Svim.materials.find((m) => !m.fixed);
  const config = { ...defaultConfig(), travelers: { Svim: { tiers: [1, 10] }, Ramparte: { tiers: [1, 10] } } };

  assert.deepEqual(strandedAmong(config, rulebook, [salt.key, plank.key]).map((m) => m.name), ['Salt']);
  assert.deepEqual(strandedAmong(config, rulebook, []), [], 'Ramparte\'s drops were already waiting and are not blamed');
  assert.deepEqual(strandedAmong({ ...config, variableDefault: 0 }, rulebook, [salt.key]), [], 'a default covers it');
  assert.deepEqual(
    strandedAmong({ ...config, travelers: { Svim: { tiers: [1, 10], excluded: ['Salt'] } } }, rulebook, [salt.key]), [],
    'an ignored family is not on the tracker to begin with',
  );
  assert.deepEqual(strandedAmong({ ...config, travelers: {} }, rulebook, [salt.key]), [], 'nobody tracked, nobody stranded');
});

test('bandCostRange gives the cheapest and dearest amount a band comes to', () => {
  // 250 turn-ins is 250 Brick Slabs for Brico and 75,000 Plant Fiber for Alesi.
  assert.deepEqual(bandCostRange(rulebook, [1, 4], 250), { low: 250, high: 75000 });
  assert.deepEqual(bandCostRange(rulebook, [1, 4], 250, 'Alesi'), { low: 1250, high: 75000 });
  assert.deepEqual(bandCostRange(rulebook, [1, 4], 250, 'Brico'), { low: 250, high: 250 });
  assert.equal(bandCostRange(rulebook, [1, 10], 5, 'Ramparte'), null, 'no tiers, so a band covers nothing');
});

// --- every screen the rulebook can produce ---------------------------------

/** A server with as much set as a config can hold, and long names everywhere. */
function crowded() {
  const absolute = {};
  for (const name of NAMES) for (const m of rulebook.travelers[name].materials) absolute[m.key] = 999999999999;
  return {
    ...defaultConfig(),
    channelId: '111111111111111111',
    reminder: { roleId: '222222222222222222', hoursBefore: 168, channelId: '333333333333333333', announcedFor: null },
    storages: Array.from({ length: 30 }, (_, i) => ({
      source: { type: i % 2 ? 'claim' : 'player', id: String(5000 + i), name: `A_Rather*Long~Name Number ${i} `.repeat(3) },
      containers: Array.from({ length: 60 }, (_, j) => ({ id: `${i}-${j}`, name: `Container With A Long Name ${j}`, origin: 'house' })),
    })),
    travelers: Object.fromEntries(NAMES.map((n) => [n, {
      tiers: [1, 10], channelId: '444444444444444444', messageId: '555555555555555555',
      excluded: [rulebook.travelers[n].materials[0].family],
    }])),
    turnIns: 999,
    tierBands: Array.from({ length: 10 }, (_, i) => ({ tiers: [i + 1, 10], turnIns: 100000 })),
    variableDefault: 999999999,
    overrides: Object.fromEntries(NAMES.map((n) => [n, {
      turnIns: 999, variableDefault: 999999999,
      tierBands: Array.from({ length: 10 }, (_, i) => ({ tiers: [1, i + 1], turnIns: 100000 })),
    }])),
    absolute,
  };
}

const CONFIGS = [
  ['an empty server', defaultConfig()],
  ['everyone tracked on defaults', everyoneTracked()],
  ['a server with everything set', crowded()],
];
/** The longest note a handler writes: a reset, with its warning and its list. */
const LONG_NOTE = `Reset 280 manual thresholds.\n⚠️ Left without a target: ${'**Some Material**, '.repeat(10)}\n${'x'.repeat(2400)}`;

test('every screen stays inside Discord\'s limits, whatever is saved', () => {
  let screens = 0;
  for (const [label, config] of CONFIGS) {
    const check = (name, view) => {
      checkMessage(sent(view), `${name} for ${label}`);
      screens++;
    };
    check('home', views.homeView(config, rulebook, { note: 'Now tracking **Alesi**.' }));
    check('add travelers', views.addTravelersView(config, rulebook));
    check('defaults', views.defaultsView(config, rulebook, { note: LONG_NOTE }));
    check('default bands', views.bandsView(config, rulebook, EVERYONE, { note: 'Removed **T1–T4**.' }));
    check('storage', views.storageView(config, { note: 'Stopped tracking **Somebody**.' }));
    check('channels', views.channelsView(config, {
      note: 'The reminder now pings <@&222222222222222222>.',
      problems: { noChannel: true, unmentionable: true },
      timing: { unix: 1787841981, pingUnix: 1787755581, state: 'scheduled' },
    }));
    for (const storage of config.storages ?? []) {
      check('source', views.sourceView(config, views.sourceKey(storage.source)));
    }
    for (const name of Object.keys(config.travelers ?? {})) {
      check(`${name}`, views.travelerView(config, rulebook, name, { note: 'Now ignoring **A**, **B**.' }));
      check(`${name} channel`, views.travelerChannelView(config, name));
      check(`${name} bands`, views.bandsView(config, rulebook, name));
      for (const group of groupsOf(rulebook.travelers[name])) {
        check(`${name} ${group.label}`, views.familyView(config, rulebook, name, group.id, {
          note: Array.from({ length: 5 }, () => `⚠️ ${'A Material With A Long Name'}: "${'9'.repeat(20)}" is not a whole number, so it was left as it was.`).join('\n'),
        }));
      }
    }
  }
  assert.ok(screens >= 140, `only ${screens} screens were built`);
});

test('a pile of overlapping bands is summarised rather than listed pair by pair', () => {
  // Ten nested bands overlap in forty-five pairs, and a warning for each once
  // ran this screen past the text limit, so that it could not be opened at all.
  const config = {
    ...defaultConfig(),
    tierBands: Array.from({ length: 10 }, (_, i) => ({ tiers: [i + 1, 10], turnIns: 5 })),
  };
  const body = sent(views.bandsView(config, rulebook, EVERYONE));
  checkMessage(body);
  const text = JSON.stringify(body);
  assert.equal(text.match(/overlap\. Where two bands/g).length, 3, 'three pairs are spelled out');
  assert.match(text, /…and 42 more pairs of bands overlap in the same way/);
});

test('a single overlap is spelled out, with no summary line', () => {
  const config = { ...defaultConfig(), tierBands: [{ tiers: [1, 4], turnIns: 5 }, { tiers: [3, 6], turnIns: 9 }] };
  const text = JSON.stringify(sent(views.bandsView(config, rulebook, EVERYONE)));
  assert.match(text, /T1–T4 and T3–T6 overlap/);
  assert.doesNotMatch(text, /more pairs? of bands/);
});

test('every form stays inside Discord\'s limits, whatever is saved', () => {
  let built = 0;
  for (const [label, config] of CONFIGS) {
    const check = (name, modal) => {
      assert.ok(modal, `${name} for ${label} did not build`);
      checkModal(modal.toJSON(), `${name} for ${label}`);
      built++;
    };
    check('default turn-ins', forms.turnInsForm(config, EVERYONE));
    check('tiers for all', forms.allTiersForm(config, rulebook));
    check('default varying', forms.varyingForm(config, EVERYONE));
    check('band', forms.bandForm(EVERYONE));
    check('hours', forms.hoursForm(config));
    check('storage', forms.storageForm());
    for (const name of NAMES) {
      check(`${name} tiers`, forms.tiersForm(config, name));
      check(`${name} turn-ins`, forms.turnInsForm(config, name));
      check(`${name} varying`, forms.varyingForm(config, name));
      check(`${name} band`, forms.bandForm(name));
      for (const group of groupsOf(rulebook.travelers[name])) {
        blocksOf(group).forEach((block, index) => {
          const modal = forms.thresholdsForm(config, rulebook, name, group.id, index);
          check(`${name} ${group.label} block ${index}`, modal);
          assert.deepEqual(
            modal.toJSON().components.map((l) => l.component.custom_id), block.map((m) => m.key),
            'each field is keyed by the material it sets',
          );
        });
      }
    }
  }
  assert.ok(built > 200, `only ${built} forms were built`);
});

test('a thresholds form for something that is not there is not built at all', () => {
  const config = everyoneTracked();
  assert.equal(forms.thresholdsForm(config, rulebook, 'Rumbagh', 'No Such Family', 0), null);
  assert.equal(forms.thresholdsForm(config, rulebook, 'Rumbagh', 'Ink', 9), null);
  assert.equal(forms.thresholdsForm(config, rulebook, 'Nobody', 'Ink', 0), null);
});

test('a screen for something that has gone says so instead of failing', () => {
  const config = everyoneTracked();
  const text = (view) => JSON.stringify(sent(view));
  assert.match(text(views.familyView(config, rulebook, 'Rumbagh', 'No Such Family')), /not one Rumbagh asks for any more/);
  assert.match(text(views.sourceView(config, 'player:404')), /That source is not tracked any more/);
  assert.match(
    text(views.travelerView({ ...config, travelers: { Retired: { tiers: [1, 10] } } }, rulebook, 'Retired')),
    /not in the rulebook/,
  );
  for (const view of [
    views.familyView(config, rulebook, 'Rumbagh', 'No Such Family'),
    views.sourceView(config, 'player:404'),
    views.travelerView({ ...config, travelers: { Retired: { tiers: [1, 10] } } }, rulebook, 'Retired'),
    views.homeView({ ...config, travelers: { Retired: { tiers: [1, 10] } } }, rulebook),
  ]) checkMessage(sent(view));
});

test('the limit checks themselves refuse what Discord would', () => {
  // A check that never fails proves nothing, so show each one biting.
  const V2 = 1 << 15;
  const button = (custom_id, label = 'Go') => ({ type: 2, style: 2, custom_id, label });
  const row = (...components) => ({ type: 1, components });
  const text = (content) => ({ type: 10, content });
  const ok = { flags: V2, components: [{ type: 17, components: [text('hello'), row(button('a'))] }] };
  assert.doesNotThrow(() => checkMessage(ok));

  const broken = (body, pattern) => assert.throws(() => checkMessage(body), pattern);
  broken({ ...ok, flags: 0 }, /without setting the IS_COMPONENTS_V2 flag/);
  broken({ ...ok, content: 'hi' }, /content is not allowed/);
  broken({ flags: V2, components: [{ type: 17, components: [row(button('a'), button('a'))] }] }, /more than once/);
  broken({ flags: V2, components: [{ type: 17, components: [row(...'abcdef'.split('').map((c) => button(c)))] }] }, /1 to 5 components/);
  broken({ flags: V2, components: [{ type: 17, components: [text('x'.repeat(4001))] }] }, /over 4000/);
  broken({ flags: V2, components: [{ type: 17, components: [text('x'.repeat(2500)), text('y'.repeat(2500))] }] }, /characters of text, over 4000/);
  broken({ flags: V2, components: [{ type: 17, components: Array.from({ length: 40 }, () => text('x')) }] }, /41 components, over 40/);
  broken({ flags: V2, components: [{ type: 17, components: [row(button('x'.repeat(101)))] }] }, /custom id is 101 characters/);
  broken({ flags: V2, components: [{ type: 17, components: [row(button('a', 'L'.repeat(81)))] }] }, /button label is 81 characters/);
  broken({ flags: V2, components: [{ type: 17, components: [{ type: 9, components: [text('x')] }] }] }, /needs an accessory/);
  const select = (options, extra = {}) => row({ type: 3, custom_id: 's', options, ...extra });
  const opt = (value) => ({ label: value, value });
  broken({ flags: V2, components: [{ type: 17, components: [select([])] }] }, /no options/);
  broken({ flags: V2, components: [{ type: 17, components: [select([opt('a'), opt('a')])] }] }, /appears twice/);
  broken({ flags: V2, components: [{ type: 17, components: [select(Array.from({ length: 26 }, (_, i) => opt(`o${i}`)))] }] }, /26 options, over 25/);
  broken({ flags: V2, components: [{ type: 17, components: [select([opt('a')], { max_values: 2 })] }] }, /max_values 2 is over its 1 options/);
  broken({ flags: V2, components: [{ type: 17, components: [row(button('a'), { type: 3, custom_id: 's', options: [opt('a')] })] }] }, /a row to itself/);

  const field = (custom_id, extra = {}) => ({ type: 18, label: 'Field', component: { type: 4, style: 1, custom_id, ...extra } });
  const form = (components, extra = {}) => ({ custom_id: 'f', title: 'Form', components, ...extra });
  assert.doesNotThrow(() => checkModal(form([field('a')])));
  const badForm = (modal, pattern) => assert.throws(() => checkModal(modal), pattern);
  badForm(form(Array.from({ length: 6 }, (_, i) => field(`f${i}`))), /1 to 5 fields, not 6/);
  badForm(form([field('a')], { title: 'T'.repeat(46) }), /title is 46 characters/);
  badForm(form([field('a'), field('a')]), /appears twice/);
  badForm(form([field('a', { max_length: 3, value: '1234' })]), /pre-filled into a field that only allows/);
  badForm(form([{ ...field('a'), label: 'L'.repeat(46) }]), /field name is 46 characters/);
  badForm(form([{ ...field('a'), description: 'D'.repeat(101) }]), /field help is 101 characters/);
});
