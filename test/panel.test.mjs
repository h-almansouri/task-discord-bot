/**
 * The settings panel, driven the way a person would drive it.
 *
 * Every test here opens the panel with /settings and then clicks, picks and
 * types through a real discord.js client that has no connection (see
 * test-support/discord.mjs). Each thing the bot sends back is checked against
 * Discord's documented limits as it goes, so a test that passes has also shown
 * that nothing along its path would have been refused.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRulebook } from '../src/rulebook/load.mjs';
import { loadGuildConfig } from '../src/config/store.mjs';
import { ACTIONS } from '../src/panel/handlers.mjs';
import { parse, PREFIX } from '../src/panel/ids.mjs';
import { createWorld, offline, bitjita, IDS } from '../test-support/discord.mjs';

const rulebook = await loadRulebook();

const material = (traveler, name) => {
  const m = rulebook.travelers[traveler].materials.find((x) => x.name === name);
  assert.ok(m, `${traveler} has no material called ${name} — has the rulebook changed?`);
  return m;
};
const SALT = material('Svim', 'Salt');
const PLANK = [1, 2, 3, 4, 5].map((tier) => rulebook.travelers.Rumbagh.materials
  .find((m) => m.family === 'Plank' && m.tier === tier));
const JUNK = material('Ramparte', 'Glittering Junk');
const JAKYL_FUR = material('Ramparte', 'Jakyl Fur');

const PLAYER = 'player:1369094286781181638';
const STORAGES = [
  {
    source: { type: 'player', id: '1369094286781181638', name: 'Velcruza' },
    containers: [{ id: '11', name: 'Logs', origin: 'house' }, { id: '12', name: 'Metal', origin: 'house' }],
  },
  {
    source: { type: 'claim', id: '864691128488445884', name: 'Mystic_Embassy*' },
    containers: [{ id: '21', name: 'Alesi Tasks', origin: 'claim' }],
  },
];

/** A server that has been in use for a while: a bit of everything set. */
const LIVED_IN = {
  channelId: IDS.channel,
  storages: STORAGES,
  travelers: {
    Rumbagh: { tiers: [1, 7], channelId: IDS.other },
    Svim: { tiers: [1, 10], excluded: ['Salt'] },
    Ramparte: { tiers: [1, 10] },
  },
  turnIns: 5,
  tierBands: [{ tiers: [1, 4], turnIns: 250 }, { tiers: [5, 10], turnIns: 500 }],
  variableDefault: null,
  overrides: {
    Rumbagh: { turnIns: 8 },
    Ramparte: { tierBands: [{ tiers: [1, 10], turnIns: 1 }], variableDefault: 1 },
  },
  absolute: { [SALT.key]: 25000, [PLANK[1].key]: 7500, [JUNK.key]: 1 },
  reminder: { roleId: IDS.role, hoursBefore: 24, channelId: null, announcedFor: null },
};

/** A server with the panel already open. */
async function opened(t, config = LIVED_IN, extra = {}) {
  offline(t);
  const w = await createWorld(t, { rulebook, config, ...extra });
  await w.panel.open();
  return w;
}
const saved = (w) => loadGuildConfig(w.guildId);
const trackerMessages = (w, channelId) => [...(w.posted.get(channelId)?.values() ?? [])];

// --- every screen, every button --------------------------------------------

/** Everything a person could do on the screen that is showing. */
function actionsOn(panel, guildId) {
  const sample = (list) => (list.length <= 3 ? list : [list[0], list[Math.floor(list.length / 2)], list.at(-1)]);
  const actions = [];
  for (const c of panel.all) {
    if (!c.custom_id) continue;
    if (c.type === 2) {
      if (!c.disabled) actions.push({ kind: 'click', id: c.custom_id });
    } else if (c.type === 3) {
      const values = c.options.map((o) => o.value);
      if ((c.max_values ?? 1) > 1) {
        // A tick-list: nothing ticked, everything ticked, and one in between.
        if ((c.min_values ?? 1) === 0) actions.push({ kind: 'choose', id: c.custom_id, values: [] });
        actions.push({ kind: 'choose', id: c.custom_id, values });
        actions.push({ kind: 'choose', id: c.custom_id, values: values.slice(0, 1) });
      } else {
        for (const v of sample(values)) actions.push({ kind: 'choose', id: c.custom_id, values: [v] });
      }
    } else if (c.type === 8) {
      for (const id of [IDS.other, IDS.locked]) actions.push({ kind: 'choose', id: c.custom_id, values: [id] });
    } else if (c.type === 6) {
      for (const id of [IDS.role, IDS.quietRole, guildId]) actions.push({ kind: 'choose', id: c.custom_id, values: [id] });
    }
  }
  return actions;
}

/** Ways to fill in a form: as it came, sensibly, with nonsense, and emptied. */
function submissions(form) {
  const fields = form.components.map((l) => l.component);
  // Discord would not accept less than a field's minimum, so stretch to it.
  const fit = (f, text) => (text ? text.padEnd(f.min_length ?? 0, text) : text);
  const fill = (text) => Object.fromEntries(fields.map((f) => [f.custom_id, fit(f, text)]));
  const blankable = fields.every((f) => f.required === false);
  return [
    Object.fromEntries(fields.map((f) => [f.custom_id, f.value ?? fit(f, '2')])),
    fill('3'),
    fill('xx'),
    ...(blankable ? [fill('')] : []),
  ];
}

test('every screen can be reached, every control answers, and nothing sent breaks a limit', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  const key = () => `${panel.title} :: ${[...panel.ids].sort().join(' ')}`;
  const perform = (step) => (
    step.kind === 'click' ? panel.click(step.id, { sideAllowed: true })
      : step.kind === 'choose' ? panel.choose(step.id, step.values, { sideAllowed: true })
        : panel.submit(step.values, { sideAllowed: true }));
  // Each step starts from the same saved config, so what one click does cannot
  // change what the next one finds.
  const goto = async (path) => {
    await w.reset();
    await panel.open();
    for (const step of path) await perform(step);
  };

  const seen = new Map();
  const forms = new Set();
  const queue = [[]];
  let actions = 0;

  while (queue.length) {
    const path = queue.shift();
    await goto(path);
    const here = key();
    if (seen.has(here)) continue;
    seen.set(here, { title: panel.title, ids: [...panel.ids] });

    for (const action of actionsOn(panel, w.guildId)) {
      await goto(path);
      const result = await perform(action);
      actions++;

      if (result.kind === 'form') {
        forms.add(panel.form.custom_id);
        for (const values of submissions(panel.form)) {
          await goto(path);
          await perform(action);
          const after = await perform({ kind: 'submit', values });
          actions++;
          if (after.kind === 'screen' && !seen.has(key())) queue.push([...path, action, { kind: 'submit', values }]);
        }
      } else if (result.kind === 'screen' && !seen.has(key())) {
        queue.push([...path, action]);
      }
    }
  }

  const titles = [...new Set([...seen.values()].map((s) => s.title))];
  for (const expected of [
    'Supply tracker settings', 'Add travelers', 'Rumbagh', 'Svim', 'Ramparte', 'Rumbagh · channel',
    'Rumbagh · Plank', 'Ramparte · Untiered materials', 'Defaults', 'Tier bands — defaults',
    'Tier bands — Ramparte', 'Channel and reminder', 'Storage', 'Velcruza *(player)*',
    'Stop tracking Rumbagh?', 'Stop tracking Velcruza?', 'Reset every manual threshold?',
  ]) {
    assert.ok(titles.includes(expected), `never reached the "${expected}" screen — reached: ${titles.join(' | ')}`);
  }

  // No button that leads nowhere: every id on every screen is one a handler answers to.
  const waysBack = new Set(['home', 'trav', 'defaults', 'stor', 'srcpage']);
  for (const { title, ids } of seen.values()) {
    for (const id of ids) {
      const { prefix, action } = parse(id);
      assert.equal(prefix, PREFIX, `${title}: "${id}" would be routed to something other than the panel`);
      assert.ok(ACTIONS.components.includes(action), `${title}: nothing answers to "${id}"`);
    }
    // And no screen is a dead end.
    if (title !== 'Supply tracker settings') {
      assert.ok(ids.some((id) => waysBack.has(parse(id).action)), `${title}: no way back from this screen`);
    }
  }
  for (const id of forms) {
    assert.ok(ACTIONS.modals.includes(parse(id).action), `nothing answers to the form "${id}"`);
  }
  // Every action a handler exists for should have been reachable from somewhere.
  const reached = new Set([...seen.values()].flatMap((s) => s.ids).map((id) => parse(id).action));
  assert.deepEqual(ACTIONS.components.filter((a) => !reached.has(a)), [], 'handlers no screen leads to');
  assert.deepEqual(
    ACTIONS.modals.filter((a) => ![...forms].some((id) => parse(id).action === a)), [],
    'form handlers no screen opens',
  );

  assert.ok(seen.size >= 30, `only ${seen.size} distinct screens were reached`);
  assert.ok(actions >= 200, `only ${actions} controls were exercised`);
  t.diagnostic(`${seen.size} screens, ${forms.size} forms, ${actions} clicks, picks and submissions`);
});

// --- home ------------------------------------------------------------------

test('/settings on a new server says what is still to set up', async (t) => {
  const { panel } = await opened(t, {});
  assert.equal(panel.title, 'Supply tracker settings');
  assert.match(panel.text, /Still to set up/);
  assert.match(panel.text, /1\. Pick the containers that hold your supplies/);
  assert.match(panel.text, /2\. Choose who to keep stocked/);
  assert.match(panel.text, /3\. Choose where the tracker posts/);
  assert.equal(panel.find('set|open'), null, 'there is no traveler to open yet, so no menu');
  assert.equal(panel.find('set|redraw').disabled, true, 'nothing to redraw yet');
  assert.equal(panel.find('set|addpage').disabled, false);
});

test('/settings on a server in use shows where things stand, with no checklist', async (t) => {
  const { panel } = await opened(t);
  assert.doesNotMatch(panel.text, /Still to set up/);
  assert.match(panel.text, /3 travelers · 3 containers · tracker in <#900000000000000010>/);
  assert.match(panel.text, /3 containers from 2 sources/);
  assert.match(panel.text, /5 turn-ins · bands T1–T4: 250 · T5–T10: 500/);
  assert.match(panel.text, /no varying-quantity default · 3 manual thresholds/);
  assert.match(panel.text, /pings <@&900000000000000020> 24h before the reroll/);

  const travelers = panel.find('set|open').options;
  assert.deepEqual(travelers.map((o) => o.value), ['Rumbagh', 'Svim', 'Ramparte']);
  assert.match(travelers[0].description, /^T1–T7 · \d+ watched$/);
  assert.match(travelers[2].description, /^15 watched$/, 'Ramparte has no tiers to show');
});

test('the panel never pings anyone, though it names roles and channels', async (t) => {
  const { panel } = await opened(t);
  assert.deepEqual(panel.screen.allowed_mentions, { parse: [] });
  await panel.click('set|chan');
  assert.deepEqual(panel.screen.allowed_mentions, { parse: [] });
});

// --- travelers -------------------------------------------------------------

test('adding travelers tracks them at every tier and says what still needs a number', async (t) => {
  const w = await opened(t, { channelId: IDS.channel });
  const { panel } = w;
  await panel.click('set|addpage');
  assert.deepEqual(
    panel.find('set|add').options.map((o) => o.value),
    ['Alesi', 'Brico', 'Heimlich', 'Ramparte', 'Rumbagh', 'Svim'],
  );

  await panel.choose('set|add', ['Alesi', 'Svim']);
  assert.deepEqual((await saved(w)).travelers, { Alesi: { tiers: [1, 10] }, Svim: { tiers: [1, 10] } });
  assert.equal(panel.title, 'Supply tracker settings');
  assert.match(panel.text, /Now tracking \*\*Alesi\*\*, \*\*Svim\*\*\./);
  assert.match(panel.text, /⚠️ Svim asks for Salt at varying amounts, so it needs a number before it is tracked/);
  assert.doesNotMatch(panel.text, /⚠️ Alesi/, 'Alesi has nothing that needs a number');

  await panel.click('set|addpage');
  assert.deepEqual(panel.find('set|add').options.map((o) => o.value), ['Brico', 'Heimlich', 'Ramparte', 'Rumbagh']);
});

test('once every traveler is tracked there is nothing left to add', async (t) => {
  const travelers = Object.fromEntries(Object.keys(rulebook.travelers).map((n) => [n, { tiers: [1, 10] }]));
  const { panel } = await opened(t, { travelers });
  assert.equal(panel.find('set|addpage').disabled, true);
});

test('changing tiers keeps the traveler\'s channel, message and ignored families', async (t) => {
  // Replacing the entry instead of merging into it once discarded all three.
  const w = await opened(t, {
    travelers: { Rumbagh: { tiers: [1, 7], channelId: IDS.other, messageId: '555', excluded: ['Ink'] } },
  });
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');
  await panel.click('set|tiers|Rumbagh');
  assert.deepEqual(panel.form.components.map((l) => l.component.value), ['1', '7'], 'the form opens on the current range');

  await panel.submit({ min: '2', max: '6' });
  assert.deepEqual((await saved(w)).travelers.Rumbagh, {
    tiers: [2, 6], channelId: IDS.other, messageId: '555', excluded: ['Ink'],
  });
  assert.equal(panel.title, 'Rumbagh');
  assert.match(panel.text, /^Now watching \*\*T2–T6\*\*\./);
});

test('a tier range that makes no sense changes nothing and says why', async (t) => {
  const w = await opened(t, { travelers: { Rumbagh: { tiers: [1, 7] } } });
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');

  for (const [min, max, why] of [
    ['7', '3', /Tier range 7–3 is backwards/],
    ['0', '5', /whole numbers from 1 to 10/],
    ['1', '11', /whole numbers from 1 to 10/],
    ['x', '5', /whole numbers from 1 to 10/],
  ]) {
    await panel.click('set|tiers|Rumbagh');
    await panel.submit({ min, max });
    assert.match(panel.text, why, `${min}–${max}`);
    assert.match(panel.text, /Nothing was changed/);
    assert.deepEqual((await saved(w)).travelers.Rumbagh.tiers, [1, 7], `${min}–${max} was saved`);
  }
});

test('one tier range can be set for every traveler at once', async (t) => {
  // "Stop showing me T6 and up" is the same wish for all of them, and used to
  // mean opening each traveler in turn.
  const w = await opened(t);
  const { panel } = w;
  await panel.click('set|alltiers');
  assert.equal(panel.form.title, 'Tiers for every traveler');
  // Rumbagh is on T1–T7 and Svim on T1–T10: no one number would be true of both.
  assert.deepEqual(panel.form.components.map((l) => l.component.value), [undefined, undefined]);
  assert.match(panel.form.components[0].description, /travelers differ at the moment/);

  await panel.submit({ min: '1', max: '5' });
  const after = (await saved(w)).travelers;
  assert.deepEqual(after.Rumbagh, { tiers: [1, 5], channelId: IDS.other }, 'its own channel must survive');
  assert.deepEqual(after.Svim, { tiers: [1, 5], excluded: ['Salt'] }, 'its ignored family must survive');
  assert.deepEqual(after.Ramparte, { tiers: [1, 10] }, 'Ramparte has no tiers and is left alone');
  assert.equal(panel.title, 'Supply tracker settings');
  assert.match(panel.text, /^Now watching \*\*T1–T5\*\* for \*\*Rumbagh\*\*, \*\*Svim\*\*\./);
  assert.match(panel.find('set|open').options[0].description, /^T1–T5 · /);

  // Now that they agree, the form opens on what is set.
  await panel.click('set|alltiers');
  assert.deepEqual(panel.form.components.map((l) => l.component.value), ['1', '5']);
  assert.equal(panel.form.components[0].description, 'A whole number from 1 to 10');
});

test('a tier range for everyone that makes no sense changes nothing', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  for (const [min, max, why] of [
    ['6', '2', /Tier range 6–2 is backwards/],
    ['0', '5', /whole numbers from 1 to 10/],
    ['1', '12', /whole numbers from 1 to 10/],
    ['a', '5', /whole numbers from 1 to 10/],
  ]) {
    await panel.click('set|alltiers');
    await panel.submit({ min, max });
    assert.match(panel.text, why, `${min}–${max}`);
    assert.deepEqual((await saved(w)).travelers, LIVED_IN.travelers, `${min}–${max} was saved`);
  }
});

test('with nobody who has tiers, there is no range to set for all', async (t) => {
  const { panel } = await opened(t, { travelers: { Ramparte: { tiers: [1, 10] } } });
  assert.equal(panel.find('set|alltiers').disabled, true);
});

test('a traveler added later starts at the range the others share', async (t) => {
  // Someone who has narrowed everyone to T1–T5 does not want the next one arriving at T10.
  const w = await opened(t, {
    travelers: { Alesi: { tiers: [1, 5] }, Brico: { tiers: [1, 5] }, Ramparte: { tiers: [1, 10] } },
  });
  const { panel } = w;
  await panel.click('set|addpage');
  assert.match(panel.text, /Each starts at T1–T5, like the travelers you already track/);
  await panel.choose('set|add', ['Svim']);
  assert.deepEqual((await saved(w)).travelers.Svim, { tiers: [1, 5] });
});

test('where the others differ, a traveler added later starts at every tier', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.click('set|addpage');
  assert.match(panel.text, /Each starts at every tier/);
  await panel.choose('set|add', ['Alesi']);
  assert.deepEqual((await saved(w)).travelers.Alesi, { tiers: [1, 10] });
});

test('a traveler with no tiers is not offered a tier range', async (t) => {
  // All fifteen of Ramparte's materials are untiered and always included.
  const { panel } = await opened(t);
  await panel.choose('set|open', 'Ramparte');
  assert.equal(panel.find('set|tiers|Ramparte'), null);
  await panel.click('set|home');
  await panel.choose('set|open', 'Svim');
  assert.ok(panel.find('set|tiers|Svim'));
});

test('unticking a family ignores it, and ticking it again brings it back', async (t) => {
  const w = await opened(t, { travelers: { Rumbagh: { tiers: [1, 10] } } });
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');

  const menu = () => panel.find('set|fams|Rumbagh');
  const all = menu().options.map((o) => o.value);
  assert.ok(menu().options.every((o) => o.default), 'everything starts watched');

  await panel.choose('set|fams|Rumbagh', all.filter((f) => f !== 'Ink' && f !== 'Brick'));
  assert.deepEqual((await saved(w)).travelers.Rumbagh.excluded, ['Brick', 'Ink']);
  assert.match(panel.text, /^Now ignoring \*\*Brick\*\*, \*\*Ink\*\*/);
  assert.deepEqual(menu().options.filter((o) => !o.default).map((o) => o.value), ['Brick', 'Ink']);
  assert.match(panel.text, /60 of 78 materials watched/, 'Brick is ten materials and Ink eight');

  await panel.choose('set|fams|Rumbagh', all.filter((f) => f !== 'Ink'));
  assert.deepEqual((await saved(w)).travelers.Rumbagh.excluded, ['Ink']);
  assert.match(panel.text, /^Watching \*\*Brick\*\* again\./);

  await panel.choose('set|fams|Rumbagh', all.filter((f) => f !== 'Ink'));
  assert.match(panel.text, /^Nothing changed\./);

  await panel.choose('set|fams|Rumbagh', []);
  assert.equal((await saved(w)).travelers.Rumbagh.excluded.length, all.length, 'unticking everything ignores everything');
  assert.match(panel.text, /0 of 78 materials watched/);
});

test('stopping a traveler asks first, then removes it and its message but keeps its settings', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.click('set|redraw');
  assert.equal(trackerMessages(w, IDS.other).length, 1, 'Rumbagh should have drawn in its own channel');

  await panel.choose('set|open', 'Rumbagh');
  await panel.click('set|rm|Rumbagh');
  assert.equal(panel.title, 'Stop tracking Rumbagh?');
  await panel.click('set|trav|Rumbagh');
  assert.ok((await saved(w)).travelers.Rumbagh, 'Cancel must not remove anything');
  assert.equal(panel.title, 'Rumbagh');

  await panel.click('set|rm|Rumbagh');
  await panel.click('set|rmyes|Rumbagh');
  const after = await saved(w);
  assert.deepEqual(Object.keys(after.travelers), ['Svim', 'Ramparte']);
  assert.deepEqual(after.overrides.Rumbagh, { turnIns: 8 }, 'its own turn-ins are worth having back if it returns');
  assert.equal(trackerMessages(w, IDS.other).length, 0, 'its tracker message should be gone');
  assert.equal(panel.title, 'Supply tracker settings');
  assert.match(panel.text, /^Stopped tracking \*\*Rumbagh\*\*\. Its message has been deleted\./);
});

// --- turn-ins and the varying default --------------------------------------

test('turn-ins can be set for everyone, set for one traveler, and handed back', async (t) => {
  const w = await opened(t, { travelers: { Svim: { tiers: [1, 10] } }, turnIns: 5 });
  const { panel } = w;

  await panel.click('set|defaults');
  await panel.click('set|turnins|*');
  assert.equal(panel.form.components[0].component.value, '5');
  await panel.submit({ count: '12' });
  assert.equal((await saved(w)).turnIns, 12);
  assert.match(panel.text, /^The default is now \*\*12\*\* turn-ins/);

  await panel.click('set|home');
  await panel.choose('set|open', 'Svim');
  assert.match(panel.text, /\*\*Turn-ins\*\*\n12 — the default/);
  await panel.click('set|turnins|Svim');
  assert.equal(panel.form.components[0].component.value, undefined, 'nothing of its own to pre-fill');
  assert.equal(panel.form.components[0].component.required, false, 'blank has to be allowed: it means the default');
  await panel.submit({ count: '3' });
  assert.deepEqual((await saved(w)).overrides, { Svim: { turnIns: 3 } });
  assert.match(panel.text, /\*\*Turn-ins\*\*\n3 — its own/);

  await panel.click('set|turnins|Svim');
  assert.equal(panel.form.components[0].component.value, '3');
  await panel.submit({ count: '' });
  assert.deepEqual((await saved(w)).overrides, {}, 'handing it back should leave no trace');
  assert.match(panel.text, /^\*\*Svim\*\* is back on the default turn-ins \(12\)\./);
  assert.match(panel.text, /\*\*Turn-ins\*\*\n12 — the default/);
});

test('turn-ins outside 1 to 999 are refused', async (t) => {
  const w = await opened(t, { travelers: { Svim: { tiers: [1, 10] } }, turnIns: 5 });
  const { panel } = w;
  await panel.click('set|defaults');
  for (const count of ['0', 'ten']) {
    await panel.click('set|turnins|*');
    await panel.submit({ count });
    assert.match(panel.text, /^⚠️ Turn-ins are a whole number from 1 to 999\. Nothing was changed\./);
    assert.equal((await saved(w)).turnIns, 5);
  }
});

test('the varying-quantity default can be set and taken away again at both levels', async (t) => {
  const w = await opened(t, { travelers: { Ramparte: { tiers: [1, 10] } } });
  const { panel } = w;

  await panel.choose('set|open', 'Ramparte');
  assert.match(panel.text, /⚠️ Needs a number: /, 'seven combat drops have nothing to fall back on yet');
  await panel.click('set|home');

  await panel.click('set|defaults');
  await panel.click('set|vary|*');
  await panel.submit({ amount: '25' });
  assert.equal((await saved(w)).variableDefault, 25);
  assert.match(panel.text, /^Varying-quantity materials now target \*\*25\*\* each by default\./);

  await panel.click('set|home');
  await panel.choose('set|open', 'Ramparte');
  assert.doesNotMatch(panel.text, /Needs a number/);
  assert.match(panel.text, /\*\*Varying-quantity default\*\*\n25 of each — the default/);

  // Zero is a real value — "never flag these" — and must not read as unset.
  await panel.click('set|vary|Ramparte');
  await panel.submit({ amount: '0' });
  assert.deepEqual((await saved(w)).overrides, { Ramparte: { variableDefault: 0 } });
  assert.match(panel.text, /\*\*Varying-quantity default\*\*\n0 of each — its own/);

  await panel.click('set|vary|Ramparte');
  assert.equal(panel.form.components[0].component.value, '0', 'a zero should be pre-filled, not shown as blank');
  await panel.submit({ amount: '' });
  assert.deepEqual((await saved(w)).overrides, {});
  assert.match(panel.text, /^\*\*Ramparte\*\* is back on the default for varying-quantity materials \(25\)\./);

  await panel.click('set|home');
  await panel.click('set|defaults');
  await panel.click('set|vary|*');
  await panel.submit({ amount: '' });
  assert.equal((await saved(w)).variableDefault, null);
  assert.match(panel.text, /^There is no varying-quantity default any more/);
});

test('a traveler with nothing asked for at varying amounts is not offered that default', async (t) => {
  const { panel } = await opened(t, { travelers: { Alesi: { tiers: [1, 10] }, Svim: { tiers: [1, 10] } } });
  await panel.choose('set|open', 'Alesi');
  assert.equal(panel.find('set|vary|Alesi'), null);
  await panel.click('set|home');
  await panel.choose('set|open', 'Svim');
  assert.ok(panel.find('set|vary|Svim'), 'Svim has Salt');
});

// --- tier bands ------------------------------------------------------------

test('bands can be added, replaced, removed one at a time and cleared', async (t) => {
  const w = await opened(t, { travelers: { Alesi: { tiers: [1, 10] } } });
  const { panel } = w;
  await panel.click('set|defaults');
  await panel.click('set|bands|*');
  assert.equal(panel.title, 'Tier bands — defaults');
  assert.match(panel.text, /No bands yet/);
  assert.equal(panel.find('set|banddel|*'), null, 'nothing to remove, so no menu');
  assert.equal(panel.find('set|bandclear|*').disabled, true);

  const add = async (min, max, turnins) => {
    await panel.click('set|bandadd|*');
    await panel.submit({ min, max, turnins });
  };

  await add('1', '4', '250');
  assert.deepEqual((await saved(w)).tierBands, [{ tiers: [1, 4], turnIns: 250 }]);
  // A band is turn-ins, not an amount: 250 of them is 250 Brick Slabs and 75,000 Plant Fiber.
  assert.match(panel.text, /^\*\*T1–T4\*\* now targets \*\*250\*\* turn-ins — 250 to 75,000 of each material/);

  await add('5', '6', '500');
  await add('1', '4', '300');
  assert.deepEqual(
    (await saved(w)).tierBands,
    [{ tiers: [1, 4], turnIns: 300 }, { tiers: [5, 6], turnIns: 500 }],
    'a band for the same range replaces the old one rather than sitting beside it',
  );

  await panel.choose('set|banddel|*', '1-4');
  assert.deepEqual((await saved(w)).tierBands, [{ tiers: [5, 6], turnIns: 500 }]);
  assert.match(panel.text, /^Removed \*\*T1–T4\*\* \(300 turn-ins\)\./);

  await panel.click('set|bandclear|*');
  assert.deepEqual((await saved(w)).tierBands, []);
  assert.match(panel.text, /^Cleared 1 band — T5–T6: 500\./);
});

test('a band that makes no sense is refused', async (t) => {
  const w = await opened(t, {});
  const { panel } = w;
  await panel.click('set|defaults');
  await panel.click('set|bands|*');
  for (const [min, max, turnins, why] of [
    ['5', '2', '10', /Tier range 5–2 is backwards/],
    ['0', '4', '10', /Tiers are whole numbers from 1 to 10/],
    ['1', '4', '0', /Turn-ins are a whole number from 1 to 100,000/],
    ['1', '4', 'many', /Turn-ins are a whole number from 1 to 100,000/],
  ]) {
    await panel.click('set|bandadd|*');
    await panel.submit({ min, max, turnins });
    assert.match(panel.text, why);
    assert.deepEqual((await saved(w)).tierBands, []);
  }
});

test('a traveler\'s own bands sit apart from the defaults, and overlaps are called out', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.choose('set|open', 'Svim');
  assert.match(panel.text, /\*\*Tier bands\*\*\nT1–T4: 250 · T5–T10: 500 — the defaults/);

  await panel.click('set|bands|Svim');
  assert.equal(panel.title, 'Tier bands — Svim');
  for (const [min, max, turnins] of [['1', '4', '2'], ['3', '6', '9']]) {
    await panel.click('set|bandadd|Svim');
    await panel.submit({ min, max, turnins });
  }
  const after = await saved(w);
  assert.deepEqual(after.overrides.Svim.tierBands, [{ tiers: [1, 4], turnIns: 2 }, { tiers: [3, 6], turnIns: 9 }]);
  assert.deepEqual(after.tierBands, LIVED_IN.tierBands, 'the defaults must not move');
  assert.match(panel.text, /⚠️ T1–T4 and T3–T6 overlap\. Where two bands cover the same tier the one listed first wins, so T1–T4 does\./);

  await panel.click('set|trav|Svim');
  assert.match(panel.text, /\*\*Tier bands\*\*\nT1–T4: 2 · T3–T6: 9 — its own/);
});

test('default bands that a traveler\'s own turn-ins override are not shown as in use', async (t) => {
  // Anything set for one traveler is consulted before anything set for
  // everyone, so a traveler with turn-ins of its own never reaches the default
  // bands. Its page used to list them as "the defaults" all the same.
  const w = await opened(t);
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');
  assert.match(panel.text, /\*\*Turn-ins\*\*\n8 — its own/);
  assert.match(
    panel.text,
    /\*\*Tier bands\*\*\n\*The default bands \(T1–T4: 250 · T5–T10: 500\) are not used: Rumbagh's own turn-ins come first\. Blank its turn-ins to use them\.\*/,
  );
  assert.doesNotMatch(panel.text, /— the defaults/);

  // Hand the turn-ins back, as the page suggests, and the bands apply after all.
  await panel.click('set|turnins|Rumbagh');
  await panel.submit({ count: '' });
  assert.match(panel.text, /\*\*Tier bands\*\*\nT1–T4: 250 · T5–T10: 500 — the defaults/);
  await panel.choose('set|famopen|Rumbagh', 'Plank');
  assert.match(panel.text, /\*\*T1\*\* Rough Plank — \*\*5,000\*\* · band T1–T4 · 250 turn-ins × 20/);
});

test('the default bands screen names the travelers its bands do not reach', async (t) => {
  const { panel } = await opened(t);
  await panel.click('set|defaults');
  await panel.click('set|bands|*');
  assert.match(
    panel.text,
    /⚠️ These do not reach \*\*Rumbagh\*\*: it has a turn-in count of its own, and that is used first\. Blank \*\*Turn-ins\*\* on a traveler's page/,
  );
  assert.doesNotMatch(panel.text, /do not reach [^:]*Svim/, 'Svim has no turn-ins of its own and does use them');

  // The warning is about the default bands, so it has no place on a traveler's
  // own bands screen: bands set there do apply to that traveler.
  await panel.click('set|defaults');
  await panel.click('set|home');
  await panel.choose('set|open', 'Rumbagh');
  await panel.click('set|bands|Rumbagh');
  assert.equal(panel.title, 'Tier bands — Rumbagh');
  assert.doesNotMatch(panel.text, /not reach/);
});

test('a server where every traveler has its own turn-ins is told its bands reach nobody', async (t) => {
  // The live case this was written for: six travelers each on "25 — its own",
  // the same number as the default, and two default bands applying to none of them.
  const names = ['Alesi', 'Brico', 'Heimlich', 'Rumbagh', 'Svim', 'Ramparte'];
  const { panel } = await opened(t, {
    travelers: Object.fromEntries(names.map((n) => [n, { tiers: [1, 6] }])),
    turnIns: 25,
    tierBands: [{ tiers: [1, 7], turnIns: 100 }, { tiers: [1, 6], turnIns: 25 }],
    overrides: Object.fromEntries(names.map((n) => [n, { turnIns: 25 }])),
  });
  await panel.click('set|defaults');
  await panel.click('set|bands|*');
  assert.match(
    panel.text,
    /⚠️ These do not reach \*\*Alesi\*\*, \*\*Brico\*\*, \*\*Heimlich\*\*, \*\*Rumbagh\*\*, \*\*Svim\*\*: each has a turn-in count of its own/,
  );
  assert.doesNotMatch(panel.text, /do not reach [^:]*Ramparte/, 'Ramparte has no tiers for a band to apply to');
  // And the two bands it does have overlap, which the same screen says.
  assert.match(panel.text, /⚠️ T1–T7 and T1–T6 overlap\..*so T1–T7 does\./);
});

test('before any band exists, the screen already says one would not reach everyone', async (t) => {
  const { panel } = await opened(t, { travelers: { Alesi: { tiers: [1, 10] } }, overrides: { Alesi: { turnIns: 9 } } });
  await panel.click('set|defaults');
  await panel.click('set|bands|*');
  assert.match(panel.text, /⚠️ A band added here would not reach \*\*Alesi\*\*: it has a turn-in count of its own/);
});

test('the bands screens say that a band does not hide tiers, and what does', async (t) => {
  // A band reads as "the tiers I care about", and gets set in the hope the rest go away.
  const { panel } = await opened(t);
  await panel.click('set|defaults');
  await panel.click('set|bands|*');
  assert.match(panel.text, /A band changes how much to keep, not which tiers are watched/);
  assert.match(panel.text, /use \*\*Tiers for all\*\* on the first screen, or a traveler's own \*\*Tiers\*\*/);

  await panel.click('set|defaults');
  await panel.click('set|home');
  await panel.choose('set|open', 'Svim');
  await panel.click('set|bands|Svim');
  assert.match(panel.text, /to stop watching tiers, change Svim's \*\*Tiers\*\*/);
});

test('bands on a traveler with no tiers are shown for what they are: doing nothing', async (t) => {
  // Bands were set for Ramparte on a real server and silently had no effect.
  const { panel } = await opened(t);
  await panel.choose('set|open', 'Ramparte');
  assert.match(panel.text, /T1–T10: 1 — its own\n\*These do nothing: none of Ramparte's materials have a tier\.\*/);
  await panel.click('set|bands|Ramparte');
  assert.match(panel.text, /⚠️ None of Ramparte's materials have a tier, so bands do nothing for it\./);
});

// --- thresholds ------------------------------------------------------------

test('a family page shows each target and the rule that produced it', async (t) => {
  const { panel } = await opened(t);
  await panel.choose('set|open', 'Rumbagh');
  await panel.choose('set|famopen|Rumbagh', 'Plank');
  assert.equal(panel.title, 'Rumbagh · Plank');

  // Rumbagh has its own turn-in count, which outranks the default bands.
  assert.match(panel.text, /\*\*T1\*\* Rough Plank — \*\*160\*\* · Rumbagh's turn-ins · 8 turn-ins × 20/);
  assert.match(panel.text, /\*\*T2\*\* Simple Plank — \*\*7,500\*\* · manual threshold \(automatic would be 160\)/);
  assert.match(panel.text, /\*\*T8\*\* Pristine Plank — .* · \*outside the watched tiers\*/);
  assert.doesNotMatch(panel.text, /\*\*T7\*\* .*outside the watched tiers/);
  assert.deepEqual(
    panel.all.filter((c) => c.type === 2).map((b) => b.label),
    ['Edit T1–T5', 'Edit T6–T10', 'Back'],
  );
});

test('the default bands show through for a traveler with no turn-ins of its own', async (t) => {
  const { panel } = await opened(t);
  await panel.choose('set|open', 'Svim');
  await panel.choose('set|famopen|Svim', 'Fish Oil');
  assert.match(panel.text, /\*\*T1\*\* .* — \*\*1,250\*\* · band T1–T4 · 250 turn-ins × 5/);
  assert.match(panel.text, /\*\*T5\*\* .* — \*\*2,500\*\* · band T5–T10 · 500 turn-ins × 5/);
});

test('a family\'s thresholds are set, changed and cleared five at a time', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');
  await panel.choose('set|famopen|Rumbagh', 'Plank');
  await panel.click('set|thr|Rumbagh|Plank|0');

  const fields = panel.form.components;
  assert.deepEqual(fields.map((l) => l.label), [
    'T1 · Rough Plank', 'T2 · Simple Plank', 'T3 · Sturdy Plank', 'T4 · Fine Plank', 'T5 · Exquisite Plank',
  ]);
  assert.deepEqual(fields.map((l) => l.component.value), [undefined, '7500', undefined, undefined, undefined]);
  assert.equal(fields[0].description, 'Blank = 160 · Rumbagh\'s turn-ins · 8 turn-ins × 20');
  assert.ok(fields.every((l) => l.component.required === false), 'blank has to be allowed: it means automatic');

  // Set one, clear one, zero one, fumble one, leave one alone.
  await panel.submit({
    [PLANK[0].key]: '1,000', [PLANK[1].key]: '', [PLANK[2].key]: '0', [PLANK[3].key]: 'lots',
  });
  assert.deepEqual((await saved(w)).absolute, {
    [SALT.key]: 25000, [JUNK.key]: 1, [PLANK[0].key]: 1000, [PLANK[2].key]: 0,
  });
  assert.equal(panel.title, 'Rumbagh · Plank');
  assert.match(panel.text, /^Rough Plank: set to 1,000\nSimple Plank: back to automatic \(was 7,500\)\nSturdy Plank: set to 0\n⚠️ Fine Plank: "lots" is not a whole number, so it was left as it was\./);
  assert.match(panel.text, /\*\*T1\*\* Rough Plank — \*\*1,000\*\* · manual threshold/);
  assert.match(panel.text, /\*\*T2\*\* Simple Plank — \*\*160\*\* · Rumbagh's turn-ins/);
  assert.match(panel.text, /\*\*T3\*\* Sturdy Plank — \*\*0\*\* · manual threshold/);

  // Opened again and sent back untouched, the form must not claim it did anything.
  await panel.click('set|thr|Rumbagh|Plank|0');
  assert.deepEqual(panel.form.components.map((l) => l.component.value), ['1000', undefined, '0', undefined, undefined]);
  await panel.submit();
  assert.match(panel.text, /^Nothing changed\./);

  await panel.click('set|thr|Rumbagh|Plank|0');
  await panel.submit({ [PLANK[0].key]: '2000' });
  assert.match(panel.text, /^Rough Plank: 1,000 → 2,000/);
});

test('the second block of a family edits the higher tiers and leaves the first alone', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');
  await panel.choose('set|famopen|Rumbagh', 'Ink');
  // Ink stops at T8, so its second block is three tiers, not five.
  assert.deepEqual(panel.all.filter((c) => c.type === 2).map((b) => b.label), ['Edit T1–T5', 'Edit T6–T8', 'Back']);

  await panel.click('set|thr|Rumbagh|Ink|1');
  assert.equal(panel.form.title, 'Rumbagh · Ink · T6–T8');
  const [t6] = panel.form.components.map((l) => l.component.custom_id);
  await panel.submit({ [t6]: '40' });
  assert.deepEqual((await saved(w)).absolute, { ...LIVED_IN.absolute, [t6]: 40 });
});

test('thresholds on an item two travelers share say who else they apply to', async (t) => {
  // A manual threshold is stored against the item, so it cannot be Rumbagh's alone.
  const { panel } = await opened(t);
  await panel.choose('set|open', 'Rumbagh');
  await panel.choose('set|famopen|Rumbagh', 'Parchment');
  assert.match(panel.text, /⚠️ Svim asks for these same items, and a manual threshold is kept per item/);

  await panel.click('set|trav|Rumbagh');
  await panel.choose('set|famopen|Rumbagh', 'Plank');
  assert.doesNotMatch(panel.text, /asks? for these same items/, 'nobody else asks for Plank');
});

test('untiered materials are edited as one numbered list', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.choose('set|open', 'Ramparte');
  assert.deepEqual(panel.find('set|famopen|Ramparte').options.map((o) => o.label), ['Untiered materials']);

  await panel.choose('set|famopen|Ramparte', '~');
  assert.equal(panel.title, 'Ramparte · Untiered materials');
  assert.match(panel.text, /\*\*1\.\*\* Alpha Jakyl Fur — \*\*15\*\* · 5 turn-ins × 3/);
  assert.match(panel.text, /\*\*12\.\*\* Jakyl Fur — \*\*1\*\* · Ramparte's varying-quantity default/);
  assert.match(panel.text, /Glittering Junk — \*\*1\*\* · manual threshold \(automatic would be 50\)/);
  assert.deepEqual(
    panel.all.filter((c) => c.type === 2).map((b) => b.label),
    ['Edit 1–5', 'Edit 6–10', 'Edit 11–15', 'Back'],
  );

  await panel.click('set|thr|Ramparte|~|2');
  assert.equal(panel.form.title, 'Ramparte · Untiered materials · 11–15');
  assert.ok(panel.form.components.some((l) => l.label === 'Jakyl Fur'));
  await panel.submit({ [JAKYL_FUR.key]: '9' });
  assert.equal((await saved(w)).absolute[JAKYL_FUR.key], 9);
  assert.match(panel.text, /Jakyl Fur — \*\*9\*\* · manual threshold \(automatic would be 1\)/);
});

test('a material with nothing to fall back on says so, on the page and in the form', async (t) => {
  const w = await opened(t, { travelers: { Svim: { tiers: [1, 10] } }, absolute: { [SALT.key]: 500 } });
  const { panel } = w;
  await panel.choose('set|open', 'Svim');
  await panel.choose('set|famopen|Svim', 'Salt');
  assert.match(panel.text, /\*\*T1\*\* Salt — \*\*500\*\* · manual threshold \(nothing automatic to fall back on\)/);

  await panel.click('set|thr|Svim|Salt|0');
  assert.match(panel.form.components[0].description, /^Nothing automatic · asked for at 10, 15, 20/);
  await panel.submit({ [SALT.key]: '' });
  assert.deepEqual((await saved(w)).absolute, {});
  assert.match(panel.text, /\*\*T1\*\* Salt — \*no target\* · needs a number, asked for at 10, 15, 20/);

  await panel.click('set|trav|Svim');
  assert.match(panel.text, /⚠️ Needs a number: Salt/);
});

test('a threshold saved by a slash command still opens in the form, however big', async (t) => {
  // /config threshold takes numbers far longer than the form's twelve characters,
  // and Discord refuses a form whose pre-filled text is longer than its field.
  const huge = 9007199254740991;
  const w = await opened(t, { travelers: { Svim: { tiers: [1, 10] } }, absolute: { [SALT.key]: huge } });
  const { panel } = w;
  await panel.choose('set|open', 'Svim');
  await panel.choose('set|famopen|Svim', 'Salt');
  await panel.click('set|thr|Svim|Salt|0');
  assert.equal(panel.form.components[0].component.value, String(huge));
  await panel.submit();
  assert.match(panel.text, /^Nothing changed\./);
});

// --- reset -----------------------------------------------------------------

test('resetting every threshold asks first, lists what will go, and can be backed out of', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.click('set|defaults');
  assert.match(panel.text, /\*\*Manual thresholds\*\*\n3 set/);

  await panel.click('set|reset');
  assert.equal(panel.title, 'Reset every manual threshold?');
  assert.match(panel.text, /3 manual thresholds will be removed/);
  for (const line of ['Salt: 25000', 'Simple Plank: 7500', 'Glittering Junk: 1']) {
    assert.ok(panel.text.split('\n').includes(line), `the question should list "${line}"`);
  }
  assert.doesNotMatch(panel.text, /⚠️/, 'Salt is ignored here and Ramparte has a default, so nothing would be stranded');
  assert.equal(panel.find('set|resetyes').label, 'Reset all 3');

  await panel.click('set|defaults');
  assert.deepEqual((await saved(w)).absolute, LIVED_IN.absolute, 'Cancel must not reset anything');

  await panel.click('set|reset');
  await panel.click('set|resetyes');
  const after = await saved(w);
  assert.deepEqual(after.absolute, {});
  // Bands, turn-ins and overrides are rules, not per-material numbers; a reset leaves them be.
  for (const kept of ['tierBands', 'overrides', 'turnIns', 'travelers', 'storages', 'reminder', 'channelId']) {
    assert.deepEqual(after[kept], LIVED_IN[kept], `the reset disturbed ${kept}`);
  }

  assert.equal(panel.title, 'Defaults');
  assert.match(panel.text, /^Reset 3 manual thresholds\.\nRemoved, in case you want any back:\nSalt: 25000\nSimple Plank: 7500\nGlittering Junk: 1/);
  assert.equal(panel.find('set|reset').disabled, true, 'with none left there is nothing to reset');
});

test('the reset warns, before and after, about a material it leaves with no target', async (t) => {
  const w = await opened(t, { travelers: { Svim: { tiers: [1, 10] } }, absolute: { [SALT.key]: 500 } });
  const { panel } = w;
  await panel.click('set|defaults');
  await panel.click('set|reset');
  assert.match(panel.text, /⚠️ \*\*Salt\*\* would be left with no target, because no varying-quantity default covers/);

  await panel.click('set|resetyes');
  assert.match(panel.text, /⚠️ Left without a target, so no longer tracked: \*\*Salt\*\*\./);
  assert.deepEqual((await saved(w)).absolute, {});
});

test('a reset fits on screen however many thresholds there were', async (t) => {
  const keys = [...new Set(Object.values(rulebook.travelers).flatMap((tr) => tr.materials.map((m) => m.key)))];
  const travelers = Object.fromEntries(Object.keys(rulebook.travelers).map((n) => [n, { tiers: [1, 10] }]));
  const w = await opened(t, { travelers, absolute: Object.fromEntries(keys.map((k, i) => [k, 1000 + i])) });
  const { panel } = w;
  await panel.click('set|defaults');
  await panel.click('set|reset');
  assert.match(panel.text, new RegExp(`${keys.length} manual thresholds will be removed`));
  assert.match(panel.text, /\n…and \d+ more$/m, 'the list has to stop somewhere');

  await panel.click('set|resetyes');
  assert.deepEqual((await saved(w)).absolute, {}, 'the reset itself must not be partial');
  assert.match(panel.text, new RegExp(`^Reset ${keys.length} manual thresholds\\.`));
  assert.match(panel.text, /⚠️ Left without a target, so no longer tracked: /);
});

// --- channels --------------------------------------------------------------

test('choosing a default channel moves the tracker and deletes what it leaves behind', async (t) => {
  const w = await opened(t, { channelId: IDS.channel, travelers: { Alesi: { tiers: [1, 10] } } });
  const { panel } = w;
  await panel.click('set|redraw');
  assert.match(panel.text, /^Redrew 1 message — 50 materials below target\./);
  const [first] = trackerMessages(w, IDS.channel);
  assert.equal((await saved(w)).travelers.Alesi.messageId, first.id);

  await panel.click('set|chan');
  await panel.choose('set|defchan', IDS.other);
  const after = await saved(w);
  assert.equal(after.channelId, IDS.other);
  // A stranded tracker keeps its last numbers forever, which reads as wrong data.
  assert.equal(trackerMessages(w, IDS.channel).length, 0, 'the old message was left behind');
  const [moved] = trackerMessages(w, IDS.other);
  assert.ok(moved, 'the tracker was not redrawn in its new channel');
  assert.equal(after.travelers.Alesi.messageId, moved.id);
  assert.equal(panel.title, 'Channel and reminder');
  assert.match(panel.text, /^The tracker now posts in <#900000000000000011>, unless a traveler has a channel of its own\./);
});

test('moving the tracker needs Manage Server, as /setup channel does', async (t) => {
  // /setup is the one command gated by default; the panel must not be a way around it.
  const config = { channelId: IDS.channel, travelers: { Alesi: { tiers: [1, 10], channelId: IDS.other } } };
  const w = await opened(t, config, { canManage: false });
  const { panel } = w;

  await panel.click('set|chan');
  await panel.choose('set|defchan', IDS.other);
  assert.match(panel.text, /^⚠️ Moving the tracker needs the \*\*Manage Server\*\* permission/);

  await panel.click('set|home');
  await panel.choose('set|open', 'Alesi');
  await panel.click('set|tchan|Alesi');
  await panel.choose('set|tchanset|Alesi', IDS.channel);
  assert.match(panel.text, /^⚠️ Moving the tracker needs the \*\*Manage Server\*\* permission/);
  await panel.click('set|tchanclear|Alesi');
  assert.match(panel.text, /^⚠️ Moving the tracker needs the \*\*Manage Server\*\* permission/);

  const after = await saved(w);
  assert.equal(after.channelId, IDS.channel);
  assert.equal(after.travelers.Alesi.channelId, IDS.other);
});

test('everything but moving the tracker works without Manage Server', async (t) => {
  // The commands behind these are open to everyone, and the panel matches them.
  const w = await opened(t, { travelers: { Alesi: { tiers: [1, 10] } } }, { canManage: false });
  const { panel } = w;
  await panel.click('set|defaults');
  await panel.click('set|turnins|*');
  await panel.submit({ count: '9' });
  assert.equal((await saved(w)).turnIns, 9);
});

test('a channel the bot cannot post in is refused, naming what is missing', async (t) => {
  const w = await opened(t, { channelId: IDS.channel, travelers: { Alesi: { tiers: [1, 10] } } });
  const { panel } = w;
  await panel.click('set|chan');
  await panel.choose('set|defchan', IDS.locked);
  assert.match(panel.text, /^⚠️ I can't post in <#900000000000000012>\. Missing: \*\*Send Messages\*\*\./);
  assert.equal((await saved(w)).channelId, IDS.channel);
});

test('a traveler can be given its own channel and handed back to the default', async (t) => {
  const w = await opened(t, { channelId: IDS.channel, travelers: { Alesi: { tiers: [1, 10] } } });
  const { panel } = w;
  await panel.click('set|redraw');
  await panel.choose('set|open', 'Alesi');
  assert.match(panel.text, /\*\*Posts in\*\*\n<#900000000000000010> — the default channel/);

  await panel.click('set|tchan|Alesi');
  assert.equal(panel.title, 'Alesi · channel');
  assert.equal(panel.find('set|tchanclear|Alesi').disabled, true, 'it is already on the default');
  await panel.choose('set|tchanset|Alesi', IDS.other);
  assert.equal((await saved(w)).travelers.Alesi.channelId, IDS.other);
  assert.equal(trackerMessages(w, IDS.channel).length, 0);
  assert.equal(trackerMessages(w, IDS.other).length, 1);
  assert.equal(panel.title, 'Alesi');
  assert.match(panel.text, /^\*\*Alesi\*\* now posts in <#900000000000000011>\./);
  assert.match(panel.text, /\*\*Posts in\*\*\n<#900000000000000011> — its own channel/);

  await panel.click('set|tchan|Alesi');
  await panel.click('set|tchanclear|Alesi');
  const after = await saved(w);
  assert.equal(after.travelers.Alesi.channelId, undefined, 'handing it back should leave no channel of its own');
  assert.equal(trackerMessages(w, IDS.other).length, 0);
  assert.equal(trackerMessages(w, IDS.channel).length, 1);
  assert.match(panel.text, /^\*\*Alesi\*\* is back in the default channel, <#900000000000000010>\./);
});

// --- reminder --------------------------------------------------------------

test('the reminder is set up with pickers, and warns when it would reach nobody', async (t) => {
  const w = await opened(t, { channelId: IDS.channel });
  const { panel } = w;
  await panel.click('set|chan');
  assert.match(panel.text, /\*\*Reroll reminder\*\*\nOff\./);
  assert.equal(panel.find('set|remoff').disabled, true);

  await panel.choose('set|remrole', IDS.role);
  assert.deepEqual((await saved(w)).reminder, { roleId: IDS.role, hoursBefore: 24, channelId: null, announcedFor: null });
  assert.match(panel.text, /Pings <@&900000000000000020> 24h before the weekly task reroll, in the tracker channel\./);
  assert.doesNotMatch(panel.text, /⚠️/);

  // A role nobody can mention posts fine and notifies no one.
  await panel.choose('set|remrole', IDS.quietRole);
  assert.match(panel.text, /⚠️ <@&900000000000000021> isn't mentionable, so the ping won't notify anyone/);

  // @everyone's id is the server's id; as a role mention it renders and never notifies.
  await panel.choose('set|remrole', w.guildId);
  assert.match(panel.text, /^⚠️ Pick a specific role rather than @everyone/);
  assert.equal((await saved(w)).reminder.roleId, IDS.quietRole, '@everyone must not be saved');

  await panel.choose('set|remchan', IDS.other);
  assert.equal((await saved(w)).reminder.channelId, IDS.other);
  assert.match(panel.text, /before the weekly task reroll, in <#900000000000000011>\./);

  await panel.click('set|remchanclear');
  assert.equal((await saved(w)).reminder.channelId, null);
  assert.match(panel.text, /in the tracker channel\./);
  assert.equal(panel.find('set|remchanclear').disabled, true);

  await panel.click('set|remhours');
  assert.equal(panel.form.components[0].component.value, '24');
  await panel.submit({ hours: '6' });
  assert.equal((await saved(w)).reminder.hoursBefore, 6);
  assert.equal(panel.find('set|remhours').label, 'Hours ahead: 6');

  for (const hours of ['0', '200', 'abc']) {
    await panel.click('set|remhours');
    await panel.submit({ hours });
    assert.match(panel.text, /^⚠️ Hours ahead is a whole number from 1 to 168/);
    assert.equal((await saved(w)).reminder.hoursBefore, 6);
  }

  await panel.click('set|remoff');
  const after = (await saved(w)).reminder;
  assert.equal(after.roleId, null);
  assert.equal(after.hoursBefore, 6, 'turning it off should keep the timing for next time');
  assert.match(panel.text, /^The reroll reminder is off\./);
});

test('with no channel anywhere the reminder says it has nowhere to ping', async (t) => {
  const w = await opened(t, {});
  const { panel } = w;
  await panel.click('set|chan');
  await panel.choose('set|remrole', IDS.role);
  assert.match(panel.text, /⚠️ There is no channel to ping in yet/);
});

// --- storage ---------------------------------------------------------------

test('storage lists what counts as stock, and removes a source only after asking', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.click('set|stor');
  assert.match(panel.text, /\*\*1\. Velcruza\*\* \*\(player\)\* — 2 containers\nLogs, Metal/);
  // Names come from the game and are other people's; they must not be read as formatting.
  assert.match(panel.text, /Mystic\\_Embassy\\\*/);
  assert.deepEqual(
    panel.find('set|src').options.map((o) => [o.label, o.description]),
    [['Velcruza', 'player · 2 containers'], ['Mystic_Embassy*', 'claim · 1 container']],
  );

  await panel.choose('set|src', PLAYER);
  assert.equal(panel.title, 'Velcruza *(player)*');
  await panel.click(`set|srcrm|${PLAYER}`);
  assert.equal(panel.title, 'Stop tracking Velcruza?');
  await panel.click(`set|srcpage|${PLAYER}`);
  assert.equal((await saved(w)).storages.length, 2, 'Cancel must not remove anything');

  await panel.click(`set|srcrm|${PLAYER}`);
  await panel.click(`set|srcrmyes|${PLAYER}`);
  assert.deepEqual((await saved(w)).storages.map((s) => s.source.name), ['Mystic_Embassy*']);
  assert.equal(panel.title, 'Storage');
  assert.match(panel.text, /^Stopped tracking \*\*Velcruza\*\* \(2 containers\)\./);
});

test('adding storage hands over to the container picker, in a message of its own', async (t) => {
  // The picker is built from embeds, and the panel's message cannot become one.
  const w = await opened(t);
  const { panel } = w;
  await panel.click('set|stor');
  await panel.click('set|storadd');
  assert.equal(panel.form.title, 'Add storage');

  const added = await panel.submit({ name: 'Velcruza' }, { sideAllowed: true });
  assert.equal(added.kind, 'side');
  assert.match(added.body.content, /Could not reach bitjita/, 'offline here, so the lookup should fail politely');
  assert.equal(panel.title, 'Storage', 'the panel itself stays where it was');

  await panel.choose('set|src', PLAYER);
  const edited = await panel.click(`set|srcedit|${PLAYER}`, { sideAllowed: true });
  assert.equal(edited.kind, 'side');
  assert.equal(panel.title, 'Velcruza *(player)*');
});

// --- a panel left open -----------------------------------------------------

test('a panel left open still answers after what it shows has gone', async (t) => {
  const w = await opened(t);
  const { panel } = w;
  await panel.choose('set|open', 'Rumbagh');

  // Someone else removes Rumbagh while this panel is still showing its page.
  await w.say('traveler', 'remove', { name: 'Rumbagh' });

  await panel.click('set|tiers|Rumbagh');
  assert.equal(panel.form, null, 'a form for a traveler that is gone should not open');
  assert.equal(panel.title, 'Supply tracker settings');
  assert.match(panel.text, /^\*\*Rumbagh\*\* is not tracked any more\./);
});

test('a button from an older version of the panel shows the current one', async (t) => {
  // A panel can sit open across a deploy and keep a button this version dropped.
  const w = await opened(t);
  const { panel } = w;
  panel.screen.components[0].components.push({
    type: 1, components: [{ type: 2, style: 2, label: 'Something retired', custom_id: 'set|retired|thing' }],
  });
  await panel.click('set|retired|thing');
  assert.equal(panel.title, 'Supply tracker settings');
  assert.match(panel.text, /^That button was from an older version of this panel/);
});

// --- the slash commands, after moving onto the shared edits ----------------

test('the slash commands still do what they did', async (t) => {
  offline(t);
  const w = await createWorld(t, {
    rulebook, config: { channelId: IDS.channel, travelers: { Rumbagh: { tiers: [1, 10] }, Alesi: { tiers: [1, 5] } } },
  });

  assert.match((await w.say('config', 'turnins', { count: 9 })).text, /^Default is now \*\*9\*\* turn-ins/);
  assert.match((await w.say('config', 'turnins', { count: 3, traveler: 'Alesi' })).text, /^\*\*Alesi\*\* now targets \*\*3\*\* turn-ins/);
  assert.match(
    (await w.say('config', 'band', { tier_min: 1, tier_max: 4, turnins: 250 })).text,
    /^Tiers 1–4 now target \*\*250\*\* turn-ins by default\. For T1–T4 that is 250 to 75,000 of each material/,
  );
  assert.match((await w.say('config', 'band', { tier_min: 5, tier_max: 2, turnins: 9 })).text, /backwards/);
  await w.say('config', 'band', { tier_min: 1, tier_max: 2, turnins: 7, traveler: 'Alesi' });
  assert.match((await w.say('config', 'variable', { amount: 25 })).text, /^Varying-quantity materials now target \*\*25\*\* each by default/);
  assert.match((await w.say('config', 'threshold', { material: SALT.key, amount: 500 })).text, /^\*\*Salt\*\* target set to \*\*500\*\*\./);
  assert.match((await w.say('traveler', 'ignore', { traveler: 'Rumbagh', family: 'Ink' })).text, /^Ignoring \*\*Ink\*\* for Rumbagh/);
  assert.match((await w.say('config', 'reminder', { role: IDS.role, hours: 12 })).text, /^Reroll reminder set: <@&900000000000000020>, \*\*12h\*\* ahead/);

  let c = await saved(w);
  assert.equal(c.turnIns, 9);
  assert.deepEqual(c.tierBands, [{ tiers: [1, 4], turnIns: 250 }]);
  assert.deepEqual(c.overrides, { Alesi: { turnIns: 3, tierBands: [{ tiers: [1, 2], turnIns: 7 }] } });
  assert.equal(c.variableDefault, 25);
  assert.deepEqual(c.absolute, { [SALT.key]: 500 });
  assert.deepEqual(c.travelers.Rumbagh.excluded, ['Ink']);
  assert.deepEqual(c.reminder, { roleId: IDS.role, hoursBefore: 12, channelId: null, announcedFor: null });

  assert.match((await w.say('config', 'bands-clear', { traveler: 'Alesi' })).text, /^Cleared \*\*Alesi\*\*'s tier bands/);
  assert.match((await w.say('config', 'bands-clear')).text, /^Cleared the default tier bands/);
  assert.match((await w.say('traveler', 'unignore', { traveler: 'Rumbagh', family: 'Ink' })).text, /^Watching \*\*Ink\*\* for Rumbagh again/);
  assert.match((await w.say('config', 'reminder-off')).text, /^Reroll reminder off/);
  assert.match((await w.say('traveler', 'remove', { name: 'Alesi' })).text, /^Stopped tracking \*\*Alesi\*\*/);
  assert.match((await w.say('config', 'thresholds-clear')).text, /^Reset \*\*1\*\* manual threshold\./);

  c = await saved(w);
  assert.deepEqual(c.tierBands, []);
  assert.deepEqual(c.overrides, { Alesi: { turnIns: 3 } }, 'clearing one traveler\'s bands keeps its turn-ins');
  assert.deepEqual(c.travelers.Rumbagh.excluded, []);
  assert.equal(c.reminder.roleId, null);
  assert.deepEqual(Object.keys(c.travelers), ['Rumbagh']);
  assert.deepEqual(c.absolute, {});

  const show = await w.say('config', 'show');
  assert.equal(show.replies[0].embeds[0].title, 'Settings');
});

test('/setup channel still moves the tracker and tidies up behind it', async (t) => {
  offline(t);
  const w = await createWorld(t, { rulebook, config: { channelId: IDS.channel, travelers: { Alesi: { tiers: [1, 10] } } } });
  await w.say('refresh');
  assert.equal(trackerMessages(w, IDS.channel).length, 1);

  const moved = await w.say('setup', 'channel', { channel: IDS.other });
  assert.match(moved.text, /^Tracker will post in <#900000000000000011> unless a traveler has its own/);
  assert.equal((await saved(w)).channelId, IDS.other);
  assert.equal(trackerMessages(w, IDS.channel).length, 0, 'the stranded message should have been deleted');
  assert.equal(trackerMessages(w, IDS.other).length, 1);

  const refused = await w.say('setup', 'channel', { channel: IDS.locked });
  assert.match(refused.text, /^I can't post in <#900000000000000012>\. Missing: \*\*Send Messages\*\*\./);
  assert.equal((await saved(w)).channelId, IDS.other);
});

test('/traveler add still walks through the numbers a traveler needs', async (t) => {
  // The prompt, its menu and its form are older code, but they now go through
  // the shared dispatcher and save through the shared edits.
  offline(t);
  const w = await createWorld(t, { rulebook, config: { travelers: {} } });
  const { panel } = w;

  const plain = await w.say('traveler', 'add', { name: 'Alesi', tier_min: 1, tier_max: 5 });
  assert.match(plain.text, /^Tracking \*\*Alesi\*\* at tiers 1–5 — 25 materials, all ready\./);

  const prompted = await w.say('traveler', 'add', { name: 'Svim' });
  const prompt = prompted.replies[0];
  assert.match(prompt.embeds[0].title, /^Svim — 1 material\(s\) need a number$/);
  panel.adopt(prompt);

  await panel.choose('tv|pickmat|Svim', SALT.key);
  assert.equal(panel.form.title, 'Target for Salt');

  // Anything that is not plainly a whole number is refused rather than coerced:
  // Number('1e3') is 1000, and that is not what someone who typed it meant.
  const refused = await panel.submit({ amount: '1e3' }, { sideAllowed: true });
  assert.match(refused.body.content, /^"1e3" is not a whole number/);
  assert.deepEqual((await saved(w)).absolute, {});

  panel.adopt(prompt);
  await panel.choose('tv|pickmat|Svim', SALT.key);
  await panel.submit({ amount: '2,500' });
  assert.deepEqual((await saved(w)).absolute, { [SALT.key]: 2500 });
  assert.match(panel.screen.content, /^\*\*Salt\*\* set to \*\*2500\*\*\. All of Svim's materials are configured\./);

  const listed = await w.say('traveler', 'list');
  assert.match(listed.replies[0].embeds[0].description, /\*\*Alesi\*\* — tiers 1–5 · 25 materials/);
  assert.doesNotMatch(listed.replies[0].embeds[0].description, /awaiting a threshold/);
});

const CLAIM_ID = '864691128488445884';
/** bitjita, for a search that matches one claim holding two buildings. */
const ONE_CLAIM = {
  '/api/players': { players: [] },
  '/api/claims': { claims: [{ entityId: CLAIM_ID, name: 'Mystic Embassy', regionName: 'Region 7' }] },
  [`/api/claims/${CLAIM_ID}/inventories`]: {
    buildings: [
      { entityId: '7001', buildingName: 'Rough Barter Stall', buildingNickname: 'Alesi Tasks', inventory: [] },
      { entityId: '7002', buildingName: 'Rough Storage', inventory: [] },
    ],
  },
};

/** Follow the container picker — whichever way it was opened — through to Save. */
async function pickEverything(panel, picker) {
  panel.adopt(picker);
  assert.equal(picker.embeds[0].title, 'Tracking Mystic Embassy');
  const session = panel.ids.find((id) => id.startsWith('st|grp|')).split('|')[2];

  await panel.choose(`st|grp|${session}`, 'claim');
  await panel.choose(`st|pick|${session}|0`, ['7001', '7002']);
  await panel.click(`st|back|${session}`);
  assert.match(panel.screen.embeds[0].footer.text, /^2 container\(s\) selected/);
  await panel.click(`st|save|${session}`);
  assert.match(panel.screen.content, /^Now tracking \*\*2\*\* container\(s\) from \*\*Mystic Embassy\*\*/);
}

const EXPECTED_STORAGE = [{
  source: { type: 'claim', id: CLAIM_ID, name: 'Mystic Embassy' },
  containers: [
    { id: '7001', name: 'Alesi Tasks', origin: 'claim' },
    { id: '7002', name: 'Rough Storage', origin: 'claim' },
  ],
}];

test('adding storage from the panel leads through the picker to tracked containers', async (t) => {
  const w = await createWorld(t, { rulebook, config: {} });
  const asked = bitjita(t, ONE_CLAIM);
  const { panel } = w;
  await panel.open();
  await panel.click('set|stor');
  assert.match(panel.text, /Nothing picked yet/);

  await panel.click('set|storadd');
  const added = await panel.submit({ name: 'Mystic Embassy' }, { sideAllowed: true });
  assert.equal(added.kind, 'side', 'the picker should arrive as a message of its own');
  assert.deepEqual(asked, ['/api/players', '/api/claims', `/api/claims/${CLAIM_ID}/inventories`]);

  await pickEverything(panel, added.body);
  assert.deepEqual((await saved(w)).storages, EXPECTED_STORAGE);

  // Back in the panel, the next click shows what was just saved.
  await panel.open();
  assert.match(panel.text, /2 containers from 1 source/);
});

test('changing a source\'s containers from the panel reopens the picker with them ticked', async (t) => {
  const w = await createWorld(t, { rulebook, config: { storages: [{ ...EXPECTED_STORAGE[0], containers: [EXPECTED_STORAGE[0].containers[0]] }] } });
  bitjita(t, ONE_CLAIM);
  const { panel } = w;
  await panel.open();
  await panel.click('set|stor');
  await panel.choose('set|src', `claim:${CLAIM_ID}`);
  const edited = await panel.click(`set|srcedit|claim:${CLAIM_ID}`, { sideAllowed: true });
  assert.match(edited.body.embeds[0].footer.text, /^1 container\(s\) selected/, 'what is already tracked starts ticked');

  await pickEverything(panel, edited.body);
  assert.deepEqual((await saved(w)).storages, EXPECTED_STORAGE);
});

test('/storage add still defers, looks the name up and opens the picker', async (t) => {
  const w = await createWorld(t, { rulebook, config: {} });
  bitjita(t, ONE_CLAIM);
  const { sent, replies } = await w.say('storage', 'add', { name: 'Mystic Embassy' });

  // The lookup can outlast Discord's three seconds, so the command must
  // acknowledge first and fill the answer in afterwards.
  const first = sent.find((r) => r.route.endsWith('/callback')).body;
  assert.equal(first.type, 5, 'expected a deferred reply');
  assert.equal(first.data.flags & 64, 64, 'the picker should be private');

  await pickEverything(w.panel, replies.at(-1));
  assert.deepEqual((await saved(w)).storages, EXPECTED_STORAGE);
});

test('/storage add says so when bitjita cannot be reached', async (t) => {
  offline(t);
  const w = await createWorld(t, { rulebook, config: {} });
  const { text } = await w.say('storage', 'add', { name: 'Velcruza' });
  assert.match(text, /Could not reach bitjita/);
  assert.doesNotMatch(text, /Nothing called/, 'an outage must not read as a misspelt name');
});

test('/storage add still says when a name matches nothing', async (t) => {
  const w = await createWorld(t, { rulebook, config: {} });
  bitjita(t, { '/api/players': { players: [] }, '/api/claims': { claims: [] } });
  const { text } = await w.say('storage', 'add', { name: 'Nobody At All' });
  assert.match(text, /Nothing called "Nobody At All" — no player or claim matched\./);
});

test('one of the two searches failing is survivable', async (t) => {
  // Only the claim search answers; the player search is a server error.
  const w = await createWorld(t, { rulebook, config: {} });
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/players') return { status: 500, ok: false, json: async () => null };
    const body = ONE_CLAIM[pathname];
    return { status: body ? 200 : 404, ok: Boolean(body), json: async () => body ?? null };
  };
  const { replies } = await w.say('storage', 'add', { name: 'Mystic Embassy' });
  assert.equal(replies.at(-1).embeds[0].title, 'Tracking Mystic Embassy');
});

test('/traveler update, /storage list and remove, and /ping still answer', async (t) => {
  offline(t);
  const w = await createWorld(t, { rulebook, config: LIVED_IN });

  const updated = await w.say('traveler', 'update', { name: 'Rumbagh', tier_max: 3 });
  assert.match(updated.text, /^Updated \(kept channel <#900000000000000011>\) \*\*Rumbagh\*\* at tiers 1–3/);
  assert.deepEqual((await saved(w)).travelers.Rumbagh, { tiers: [1, 3], channelId: IDS.other });

  const list = await w.say('storage', 'list');
  assert.match(list.replies[0].embeds[0].description, /\*\*1\. Velcruza\*\* \*\(player\)\* — 2 container\(s\)/);

  assert.match((await w.say('storage', 'remove', { number: 1 })).text, /^Stopped tracking \*\*Velcruza\*\* \(2 container\(s\)\)\./);
  assert.equal((await saved(w)).storages.length, 1);

  assert.match((await w.say('ping')).text, /^Pong/);
});
