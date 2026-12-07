/**
 * What happens when something on the settings panel is clicked, picked or
 * submitted.
 *
 * Every handler has the same shape: read the saved config, make at most one
 * change through the shared edit functions, and redraw a screen from the
 * result. Nothing is remembered between clicks (see ids.mjs), so a handler can
 * never act on a stale idea of what is saved — at worst it finds that the thing
 * it was asked about has gone, and says so.
 */
import { MessageFlags, PermissionFlagsBits, escapeMarkdown } from 'discord.js';
import {
  loadGuildConfig, updateGuildConfig, setTravelerTiers, setDefaultChannel, setTravelerChannel,
  clearTravelerChannel, setStorageContainers,
} from '../config/store.mjs';
import * as edit from '../config/edit.mjs';
import { findMaterial } from '../rulebook/load.mjs';
import {
  runOnce, invalidate, removeTravelerMessage, applyChannelChange, missingPostPermissions,
} from '../tracker/poll.mjs';
import {
  unconfiguredMaterials, strandedAmong, bandCostRange, familiesOf,
} from '../tracker/thresholds.mjs';
import { sanitizeHours } from '../reminder/rotation.mjs';
import { reminderProblems, reminderTiming } from '../reminder/status.mjs';
import { startAdd, beginPicker } from '../commands/storage.mjs';
import { parseWhole, plural, withCommas, fitLines } from '../format.mjs';
import { cid, parse, EVERYONE } from './ids.mjs';
import * as views from './views.mjs';
import * as forms from './forms.mjs';
import {
  clip, tierSpan, bandsLine, groupsOf, blocksOf, tieredTravelers, sharedTiers,
} from './text.mjs';

/** Room for a list inside a note, leaving the screen beneath it its share of 4,000. */
const NOTE_LIST_ROOM = 2200;

// --- shared plumbing -------------------------------------------------------

/**
 * Draw a screen on the panel's own message, whichever way this interaction
 * allows: straight away for a click, or as an edit when the click was
 * acknowledged first because the work behind it is slow.
 */
function show(interaction, view) {
  if (interaction.deferred || interaction.replied) return interaction.editReply(view);
  // A form not opened from a message has no message to redraw.
  if (interaction.isModalSubmit?.() && !interaction.isFromMessage?.()) {
    return interaction.reply({ ...view, flags: view.flags | MessageFlags.Ephemeral });
  }
  return interaction.update(view);
}

/** What was typed into a form field, or '' if the field is not there. */
const typed = (interaction, id) => String(interaction.fields.fields.get(id)?.value ?? '');

const bold = (names) => names.map((n) => `**${n}**`).join(', ');
const travelerOf = (scope) => (scope === EVERYONE ? null : scope);

/** `/setup channel` needs Manage Server, so moving the tracker from here does too. */
function cannotMoveTracker(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return null;
  return '⚠️ Moving the tracker needs the **Manage Server** permission, the same as `/setup channel`.';
}

/** The channel just picked in a channel select, as something permissions can be read from. */
async function pickedChannel(interaction) {
  const id = interaction.values?.[0];
  if (!id || !interaction.guild) return null;
  return interaction.guild.channels.cache.get(id)
    ?? await interaction.guild.channels.fetch(id).catch(() => null);
}

/** Redraw the tracker now, and put anything worth knowing into a sentence. */
async function redrawSentence(interaction, { rulebook }) {
  try {
    const r = await runOnce(interaction.client, interaction.guildId, { rulebook, force: true });
    if (r.status === 'no-travelers') return ' No travelers are tracked yet, so there is nothing to draw.';
    if (r.status === 'no-channel') return ' There is no channel to draw in yet.';
    if (r.problems?.length) return ` Some travelers couldn't be drawn: ${r.problems.join('; ')}.`;
    return '';
  } catch (err) {
    console.error('[settings] redraw failed:', err);
    return ' That is saved, but the tracker could not be redrawn just now — it will catch up on its next pass.';
  }
}

// --- screens ---------------------------------------------------------------

async function home(interaction, { rulebook }, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  await show(interaction, views.homeView(config, rulebook, { note }));
}

async function travelerPage(interaction, ctx, name, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  if (!config.travelers?.[name]) {
    await home(interaction, ctx, `**${name}** is not tracked any more.`, config);
    return;
  }
  await show(interaction, views.travelerView(config, ctx.rulebook, name, { note }));
}

async function familyPage(interaction, ctx, name, groupId, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  if (!config.travelers?.[name]) {
    await home(interaction, ctx, `**${name}** is not tracked any more.`, config);
    return;
  }
  await show(interaction, views.familyView(config, ctx.rulebook, name, groupId, { note }));
}

async function defaultsPage(interaction, { rulebook }, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  await show(interaction, views.defaultsView(config, rulebook, { note }));
}

async function bandsPage(interaction, ctx, scope, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  if (scope !== EVERYONE && !config.travelers?.[scope]) {
    await home(interaction, ctx, `**${scope}** is not tracked any more.`, config);
    return;
  }
  await show(interaction, views.bandsView(config, ctx.rulebook, scope, { note }));
}

async function channelsPage(interaction, ctx, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  await show(interaction, views.channelsView(config, {
    note,
    problems: reminderProblems(interaction.guild, config),
    timing: reminderTiming(config),
  }));
}

async function travelerChannelPage(interaction, ctx, name, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  if (!config.travelers?.[name]) {
    await home(interaction, ctx, `**${name}** is not tracked any more.`, config);
    return;
  }
  await show(interaction, views.travelerChannelView(config, name, { note }));
}

async function storagePage(interaction, ctx, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  await show(interaction, views.storageView(config, { note }));
}

async function sourcePage(interaction, ctx, key, note = null, config = null) {
  config ??= await loadGuildConfig(interaction.guildId);
  await show(interaction, views.sourceView(config, key, { note }));
}

/** Back to wherever a setting lives: the defaults screen, or one traveler's. */
function scopePage(interaction, ctx, scope, note, config) {
  return scope === EVERYONE
    ? defaultsPage(interaction, ctx, note, config)
    : travelerPage(interaction, ctx, scope, note, config);
}

// --- travelers -------------------------------------------------------------

async function addTravelers(interaction, ctx) {
  const { rulebook } = ctx;
  const wanted = interaction.values.filter((name) => rulebook.travelers[name]);

  let added = [];
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    added = [];
    // Where the travelers already tracked agree on a range, a newcomer starts
    // there too; otherwise at every tier.
    const start = sharedTiers(c, rulebook) ?? [1, 10];
    let next = c;
    for (const name of wanted) {
      if (next.travelers?.[name]) continue;
      next = setTravelerTiers(next, name, start);
      added.push(name);
    }
    return next;
  });
  if (!added.length) {
    await home(interaction, ctx, 'Those travelers were already tracked.', config);
    return;
  }
  invalidate(interaction.guildId);

  // Svim and Ramparte ask for some materials at several amounts, and those
  // stay untracked until they are given a number. Say so here rather than
  // leave it to be found on the tracker.
  const lines = [`Now tracking ${bold(added)}.`];
  for (const name of added) {
    const pending = unconfiguredMaterials(config, name, rulebook.travelers[name]);
    if (!pending.length) continue;
    lines.push(
      `⚠️ ${name} asks for ${pending.map((m) => m.name).join(', ')} at varying amounts, so ` +
      `${pending.length === 1 ? 'it needs' : 'they need'} a number before ` +
      `${pending.length === 1 ? 'it is' : 'they are'} tracked. Set a varying-quantity default under ` +
      `**Defaults**, or a number each from ${name}'s thresholds.`,
    );
  }
  await home(interaction, ctx, lines.join('\n'), config);
}

async function askTiers(interaction, ctx, name) {
  const config = await loadGuildConfig(interaction.guildId);
  if (!config.travelers?.[name]) return travelerPage(interaction, ctx, name, null, config);
  await interaction.showModal(forms.tiersForm(config, name));
}

/** The tier range typed into a form: `{ tiers }`, or `{ problem }` saying why not. */
function typedTierRange(interaction) {
  const min = parseWhole(typed(interaction, 'min'));
  const max = parseWhole(typed(interaction, 'max'));
  const isTier = (n) => n !== null && n >= 1 && n <= 10;

  if (!isTier(min) || !isTier(max)) {
    return { problem: '⚠️ Tiers are whole numbers from 1 to 10. Nothing was changed.' };
  }
  if (min > max) {
    return { problem: `⚠️ Tier range ${min}–${max} is backwards. Nothing was changed.` };
  }
  return { tiers: [min, max] };
}

async function saveTiers(interaction, ctx, name) {
  const { tiers, problem } = typedTierRange(interaction);
  if (problem) return travelerPage(interaction, ctx, name, problem);

  const config = await updateGuildConfig(
    interaction.guildId,
    (c) => (c.travelers?.[name] ? setTravelerTiers(c, name, tiers) : c),
  );
  invalidate(interaction.guildId, name);
  await travelerPage(interaction, ctx, name, `Now watching **${tierSpan(tiers)}**.`, config);
}

async function askAllTiers(interaction, ctx) {
  const config = await loadGuildConfig(interaction.guildId);
  if (!tieredTravelers(config, ctx.rulebook).length) {
    return home(interaction, ctx, 'No tracked traveler has tiers to set.', config);
  }
  await interaction.showModal(forms.allTiersForm(config, ctx.rulebook));
}

/**
 * One tier range for everyone who has tiers. Each traveler keeps a range of
 * its own, and this simply sets them all — nothing is inherited, so changing
 * one traveler afterwards works exactly as before.
 */
async function saveAllTiers(interaction, ctx) {
  const { tiers, problem } = typedTierRange(interaction);
  if (problem) return home(interaction, ctx, problem);

  let changed = [];
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    changed = tieredTravelers(c, ctx.rulebook);
    return changed.reduce((next, name) => setTravelerTiers(next, name, tiers), c);
  });
  if (!changed.length) return home(interaction, ctx, 'No tracked traveler has tiers to set.', config);

  invalidate(interaction.guildId);
  await home(interaction, ctx, `Now watching **${tierSpan(tiers)}** for ${bold(changed)}.`, config);
}

async function saveFamilies(interaction, ctx, name) {
  const traveler = ctx.rulebook.travelers[name];
  const selected = new Set(interaction.values);
  const lower = (list) => new Set(list.map((n) => String(n).toLowerCase()));

  let before = [];
  let after = [];
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    if (!c.travelers?.[name] || !traveler) return c;
    // The list on screen holds at most 25 families. Anything ignored that was
    // not on it keeps its state, rather than being quietly switched back on.
    const shown = familiesOf(traveler).slice(0, 25).map((f) => f.name);
    const onScreen = lower(shown);
    before = c.travelers[name].excluded ?? [];
    after = [
      ...before.filter((e) => !onScreen.has(String(e).toLowerCase())),
      ...shown.filter((family) => !selected.has(family)),
    ];
    return edit.setExcludedFamilies(c, name, after);
  });
  invalidate(interaction.guildId);

  const was = lower(before);
  const now = lower(after);
  const ignored = after.filter((n) => !was.has(String(n).toLowerCase()));
  const restored = before.filter((n) => !now.has(String(n).toLowerCase()));
  const note = [
    ignored.length && `Now ignoring ${bold(ignored)} — every tier dropped from the tracker.`,
    restored.length && `Watching ${bold(restored)} again.`,
  ].filter(Boolean).join(' ') || 'Nothing changed.';
  await travelerPage(interaction, ctx, name, note, config);
}

async function askRemoveTraveler(interaction, ctx, name) {
  await show(interaction, views.confirmView({
    title: `Stop tracking ${name}?`,
    body: `Its tracker message is deleted. Anything set just for ${name} — its own turn-ins or ` +
      'bands — is kept in case you add it back.',
    yes: { id: cid('rmyes', name), label: 'Stop tracking' },
    no: { id: cid('trav', name) },
  }));
}

async function removeTraveler(interaction, ctx, name) {
  // Deleting the message talks to Discord, which can outlast three seconds.
  await interaction.deferUpdate();
  const config = await loadGuildConfig(interaction.guildId);
  if (!config.travelers?.[name]) {
    await home(interaction, ctx, `**${name}** was already gone.`, config);
    return;
  }
  // Tidy up the message first — once the config entry is gone, so is its id.
  const removed = await removeTravelerMessage(interaction.client, interaction.guildId, name);
  const after = await updateGuildConfig(interaction.guildId, (c) => edit.removeTraveler(c, name));
  invalidate(interaction.guildId);
  await home(
    interaction, ctx,
    `Stopped tracking **${name}**.${removed ? ' Its message has been deleted.' : ''}`,
    after,
  );
}

// --- turn-ins, varying default ---------------------------------------------

async function askTurnIns(interaction, ctx, scope) {
  const config = await loadGuildConfig(interaction.guildId);
  if (scope !== EVERYONE && !config.travelers?.[scope]) return travelerPage(interaction, ctx, scope, null, config);
  await interaction.showModal(forms.turnInsForm(config, scope));
}

async function saveTurnIns(interaction, ctx, scope) {
  const raw = typed(interaction, 'count').trim();
  const name = travelerOf(scope);

  if (raw === '' && name) {
    const config = await updateGuildConfig(interaction.guildId, (c) => edit.clearTravelerTurnIns(c, name));
    invalidate(interaction.guildId);
    return scopePage(
      interaction, ctx, scope,
      `**${name}** is back on the default turn-ins (${withCommas(config.turnIns ?? 5)}).`, config,
    );
  }

  const count = parseWhole(raw);
  if (count === null || count < 1 || count > 999) {
    return scopePage(interaction, ctx, scope, '⚠️ Turn-ins are a whole number from 1 to 999. Nothing was changed.');
  }
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.setTurnIns(c, count, name));
  invalidate(interaction.guildId);
  await scopePage(
    interaction, ctx, scope,
    name
      ? `**${name}** now targets **${count}** turn-ins.`
      : `The default is now **${count}** turn-ins. A traveler with its own count keeps it.`,
    config,
  );
}

async function askVarying(interaction, ctx, scope) {
  const config = await loadGuildConfig(interaction.guildId);
  if (scope !== EVERYONE && !config.travelers?.[scope]) return travelerPage(interaction, ctx, scope, null, config);
  await interaction.showModal(forms.varyingForm(config, scope));
}

async function saveVarying(interaction, ctx, scope) {
  const raw = typed(interaction, 'amount').trim();
  const name = travelerOf(scope);

  if (raw === '') {
    const config = await updateGuildConfig(interaction.guildId, (c) => edit.clearVariableDefault(c, name));
    invalidate(interaction.guildId);
    const fallback = Number.isFinite(config.variableDefault) ? withCommas(config.variableDefault) : 'not set';
    return scopePage(
      interaction, ctx, scope,
      name
        ? `**${name}** is back on the default for varying-quantity materials (${fallback}).`
        : 'There is no varying-quantity default any more. Those materials need a number each, ' +
          'or a default of their traveler\'s own.',
      config,
    );
  }

  const amount = parseWhole(raw);
  if (amount === null) {
    return scopePage(interaction, ctx, scope, '⚠️ That is not a whole number. Nothing was changed.');
  }
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.setVariableDefault(c, amount, name));
  invalidate(interaction.guildId);
  await scopePage(
    interaction, ctx, scope,
    (name
      ? `**${name}**'s varying-quantity materials now target **${withCommas(amount)}** each.`
      : `Varying-quantity materials now target **${withCommas(amount)}** each by default.`) +
    ' A manual threshold on one of them still wins.',
    config,
  );
}

// --- tier bands ------------------------------------------------------------

async function saveBand(interaction, ctx, scope) {
  const min = parseWhole(typed(interaction, 'min'));
  const max = parseWhole(typed(interaction, 'max'));
  const turnIns = parseWhole(typed(interaction, 'turnins'));
  const isTier = (n) => n !== null && n >= 1 && n <= 10;

  if (!isTier(min) || !isTier(max)) {
    return bandsPage(interaction, ctx, scope, '⚠️ Tiers are whole numbers from 1 to 10. Nothing was changed.');
  }
  if (min > max) {
    return bandsPage(interaction, ctx, scope, `⚠️ Tier range ${min}–${max} is backwards. Nothing was changed.`);
  }
  if (turnIns === null || turnIns < 1 || turnIns > 100000) {
    return bandsPage(interaction, ctx, scope, '⚠️ Turn-ins are a whole number from 1 to 100,000. Nothing was changed.');
  }

  const name = travelerOf(scope);
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.setBand(c, [min, max], turnIns, name));
  invalidate(interaction.guildId);

  // A band is turn-ins, not an amount, so what it costs varies by material.
  const cost = bandCostRange(ctx.rulebook, [min, max], turnIns, name);
  await bandsPage(
    interaction, ctx, scope,
    `**${tierSpan([min, max])}** now targets **${withCommas(turnIns)}** turn-ins` +
    (cost
      ? ` — ${withCommas(cost.low)}${cost.high > cost.low ? ` to ${withCommas(cost.high)}` : ''} ` +
        'of each material, depending on how many a task asks for.'
      : '.'),
    config,
  );
}

async function removeBand(interaction, ctx, scope) {
  const tiers = String(interaction.values[0]).split('-').map(Number);
  const name = travelerOf(scope);

  let removed = null;
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    const result = edit.removeBand(c, tiers, name);
    removed = result.removed;
    return result.config;
  });
  if (removed) invalidate(interaction.guildId);
  await bandsPage(
    interaction, ctx, scope,
    removed
      ? `Removed **${tierSpan(removed.tiers)}** (${plural(removed.turnIns, 'turn-in')}).`
      : 'That band was already gone.',
    config,
  );
}

async function clearBands(interaction, ctx, scope) {
  const name = travelerOf(scope);

  let before = [];
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    before = edit.bandsOf(c, name);
    return edit.clearBands(c, name);
  });
  if (before.length) invalidate(interaction.guildId);
  await bandsPage(
    interaction, ctx, scope,
    before.length
      ? `Cleared ${plural(before.length, 'band')} — ${clip(bandsLine(before), 600)}.`
      : 'There were no bands to clear.',
    config,
  );
}

// --- thresholds ------------------------------------------------------------

async function askThresholds(interaction, ctx, name, groupId, index) {
  const config = await loadGuildConfig(interaction.guildId);
  if (!config.travelers?.[name]) return travelerPage(interaction, ctx, name, null, config);

  const modal = forms.thresholdsForm(config, ctx.rulebook, name, groupId, Number(index));
  if (!modal) {
    return familyPage(interaction, ctx, name, groupId, '⚠️ Those materials are not there any more.', config);
  }
  await interaction.showModal(modal);
}

async function saveThresholds(interaction, ctx, name, groupId, index) {
  const group = groupsOf(ctx.rulebook.travelers[name]).find((g) => g.id === groupId);
  const block = group ? blocksOf(group)[Number(index)] : null;
  if (!block?.length) {
    return familyPage(interaction, ctx, name, groupId, '⚠️ Those materials are not there any more.');
  }

  // A blank field clears that material back to automatic. Anything typed that
  // is not a whole number is left exactly as it was and reported, so one slip
  // does not throw away the four good numbers beside it.
  const changes = {};
  const refused = [];
  for (const material of block) {
    const field = interaction.fields.fields.get(material.key);
    if (!field) continue;
    const raw = String(field.value ?? '').trim();
    if (raw === '') {
      changes[material.key] = null;
      continue;
    }
    const amount = parseWhole(raw);
    if (amount === null) refused.push({ material, raw });
    else changes[material.key] = amount;
  }

  let changed = [];
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    const result = edit.setThresholds(c, changes);
    changed = result.changed;
    return result.config;
  });
  if (changed.length) invalidate(interaction.guildId);

  const named = new Map(block.map((m) => [m.key, m.name]));
  const lines = changed.map(({ key, from, to }) => (
    to === null ? `${named.get(key)}: back to automatic (was ${withCommas(from)})`
      : from === null ? `${named.get(key)}: set to ${withCommas(to)}`
        : `${named.get(key)}: ${withCommas(from)} → ${withCommas(to)}`));
  for (const { material, raw } of refused) {
    lines.push(`⚠️ ${material.name}: "${escapeMarkdown(clip(raw, 20))}" is not a whole number, so it was left as it was.`);
  }
  await familyPage(interaction, ctx, name, groupId, lines.join('\n') || 'Nothing changed.', config);
}

/** The removed numbers, named, for the lists that let a reset be undone by hand. */
const removedLines = (cleared, rulebook) => cleared
  .map(({ key, amount }) => `${findMaterial(rulebook, key)?.name ?? key}: ${amount}`);

async function askReset(interaction, ctx) {
  const config = await loadGuildConfig(interaction.guildId);
  const { cleared, config: after } = edit.clearManualThresholds(config);
  if (!cleared.length) {
    return defaultsPage(interaction, ctx, 'No manual thresholds are set, so there is nothing to reset.', config);
  }

  // Worked out before anything is removed, so the question can say what the
  // answer would cost.
  const stranded = strandedAmong(after, ctx.rulebook, cleared.map((c) => c.key));
  await show(interaction, views.confirmView({
    title: 'Reset every manual threshold?',
    body: `${plural(cleared.length, 'manual threshold')} will be removed, and those materials go back ` +
      'to tier bands, turn-ins and the varying-quantity default.' +
      (stranded.length
        ? `\n⚠️ ${bold(stranded.slice(0, 10).map((m) => m.name))}` +
          `${stranded.length > 10 ? ` and ${stranded.length - 10} more` : ''} would be left with no ` +
          'target, because no varying-quantity default covers them.'
        : '') +
      fitLines(removedLines(cleared, ctx.rulebook), NOTE_LIST_ROOM),
    yes: { id: cid('resetyes'), label: `Reset all ${cleared.length}` },
    no: { id: cid('defaults') },
  }));
}

async function resetThresholds(interaction, ctx) {
  let cleared = [];
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    const result = edit.clearManualThresholds(c);
    cleared = result.cleared;
    return result.config;
  });
  if (!cleared.length) {
    return defaultsPage(interaction, ctx, 'No manual thresholds were set, so nothing changed.', config);
  }
  invalidate(interaction.guildId);

  const stranded = strandedAmong(config, ctx.rulebook, cleared.map((c) => c.key));
  await defaultsPage(
    interaction, ctx,
    `Reset ${plural(cleared.length, 'manual threshold')}.` +
    (stranded.length
      ? `\n⚠️ Left without a target, so no longer tracked: ${bold(stranded.slice(0, 10).map((m) => m.name))}` +
        `${stranded.length > 10 ? ` and ${stranded.length - 10} more` : ''}. Set a varying-quantity default ` +
        'above to cover them.'
      : '') +
    '\nRemoved, in case you want any back:' +
    fitLines(removedLines(cleared, ctx.rulebook), NOTE_LIST_ROOM),
    config,
  );
}

// --- channels --------------------------------------------------------------

/** Check a picked channel can be posted in; resolves to the channel, or to a note saying why not. */
async function postableChannel(interaction) {
  const denied = cannotMoveTracker(interaction);
  if (denied) return { note: denied };

  const channel = await pickedChannel(interaction);
  if (!channel) return { note: '⚠️ I could not find that channel.' };

  const missing = missingPostPermissions(channel, interaction.guild.members.me);
  if (missing.length) {
    return { note: `⚠️ I can't post in <#${channel.id}>. Missing: **${missing.join(', ')}**.` };
  }
  return { channel };
}

async function setDefaultChan(interaction, ctx) {
  const { channel, note } = await postableChannel(interaction);
  if (!channel) return channelsPage(interaction, ctx, note);

  // Moving deletes stranded messages and redraws, both of which talk to Discord.
  await interaction.deferUpdate();
  const config = await applyChannelChange(
    interaction.client, interaction.guildId, (c) => setDefaultChannel(c, channel.id),
  );
  const drawn = await redrawSentence(interaction, ctx);
  await channelsPage(
    interaction, ctx,
    `The tracker now posts in <#${channel.id}>, unless a traveler has a channel of its own.${drawn}`,
    config,
  );
}

async function setTravelerChan(interaction, ctx, name) {
  const { channel, note } = await postableChannel(interaction);
  if (!channel) return travelerChannelPage(interaction, ctx, name, note);

  await interaction.deferUpdate();
  const config = await applyChannelChange(
    interaction.client, interaction.guildId,
    (c) => (c.travelers?.[name] ? setTravelerChannel(c, name, channel.id) : { config: c, orphans: [] }),
  );
  const drawn = await redrawSentence(interaction, ctx);
  await travelerPage(interaction, ctx, name, `**${name}** now posts in <#${channel.id}>.${drawn}`, config);
}

async function clearTravelerChan(interaction, ctx, name) {
  const denied = cannotMoveTracker(interaction);
  if (denied) return travelerChannelPage(interaction, ctx, name, denied);

  await interaction.deferUpdate();
  const config = await applyChannelChange(
    interaction.client, interaction.guildId, (c) => clearTravelerChannel(c, name),
  );
  const drawn = await redrawSentence(interaction, ctx);
  await travelerPage(
    interaction, ctx, name,
    (config.channelId
      ? `**${name}** is back in the default channel, <#${config.channelId}>.`
      : `**${name}** no longer has a channel of its own — and there is no default channel yet.`) + drawn,
    config,
  );
}

async function redraw(interaction, ctx) {
  // A redraw fetches stock from bitjita first, which takes as long as it takes.
  await interaction.deferUpdate();
  let note;
  try {
    const r = await runOnce(interaction.client, interaction.guildId, { rulebook: ctx.rulebook, force: true });
    note = r.status === 'no-travelers' ? 'No travelers are tracked, so there is nothing to draw.'
      : r.status === 'no-channel' ? 'No channel is set — choose one under **Channel and reminder**.'
        : `Redrew ${plural(r.updated, 'message')} — ${plural(r.totalShort, 'material')} below target.` +
          (r.problems?.length ? `\n⚠️ ${r.problems.join('; ')}` : '');
  } catch (err) {
    console.error('[settings] redraw failed:', err);
    note = '⚠️ The tracker could not be redrawn just now. It will try again on its next pass.';
  }
  await home(interaction, ctx, note);
}

// --- reminder --------------------------------------------------------------

async function setReminderRole(interaction, ctx) {
  const role = interaction.roles?.first();
  if (!role) return channelsPage(interaction, ctx, '⚠️ I could not find that role.');

  // The @everyone role's id is the server's id. Mentioning it as a role renders
  // but never notifies, which is exactly the silent failure to refuse.
  if (role.id === interaction.guildId) {
    return channelsPage(
      interaction, ctx,
      '⚠️ Pick a specific role rather than @everyone — make one people can opt into.',
    );
  }
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.patchReminder(c, {
    roleId: role.id,
    hoursBefore: sanitizeHours(c.reminder?.hoursBefore),
  }));
  await channelsPage(interaction, ctx, `The reminder now pings <@&${role.id}>.`, config);
}

async function setReminderChan(interaction, ctx) {
  const id = interaction.values?.[0];
  if (!id) return channelsPage(interaction, ctx, '⚠️ I could not find that channel.');
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.patchReminder(c, { channelId: id }));
  await channelsPage(interaction, ctx, `The reminder now pings in <#${id}>.`, config);
}

async function clearReminderChan(interaction, ctx) {
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.patchReminder(c, { channelId: null }));
  await channelsPage(interaction, ctx, 'The reminder now pings in the tracker channel.', config);
}

async function reminderOff(interaction, ctx) {
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.patchReminder(c, { roleId: null }));
  await channelsPage(interaction, ctx, 'The reroll reminder is off. Pick a role to turn it back on.', config);
}

async function saveReminderHours(interaction, ctx) {
  const hours = parseWhole(typed(interaction, 'hours'));
  if (hours === null || hours < 1 || hours > 168) {
    return channelsPage(interaction, ctx, '⚠️ Hours ahead is a whole number from 1 to 168. Nothing was changed.');
  }
  const config = await updateGuildConfig(interaction.guildId, (c) => edit.patchReminder(c, { hoursBefore: hours }));
  await channelsPage(interaction, ctx, `The reminder now pings **${hours}h** before the reroll.`, config);
}

// --- storage ---------------------------------------------------------------

async function addStorage(interaction) {
  // The picker is its own message: it is built from embeds, and a message
  // using the panel's layout cannot be turned back into one.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const query = typed(interaction, 'name').trim();
  if (query.length < 2) {
    await interaction.editReply('That name is too short to look up — give me at least two characters.');
    return;
  }
  await startAdd(interaction, query);
}

async function editSource(interaction, ctx, key) {
  const config = await loadGuildConfig(interaction.guildId);
  const storage = views.findSource(config, key);
  if (!storage) return storagePage(interaction, ctx, 'That source is not tracked any more.', config);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await beginPicker(interaction, storage.source);
}

async function askRemoveSource(interaction, ctx, key) {
  const config = await loadGuildConfig(interaction.guildId);
  const storage = views.findSource(config, key);
  if (!storage) return storagePage(interaction, ctx, 'That source is not tracked any more.', config);

  await show(interaction, views.confirmView({
    title: `Stop tracking ${escapeMarkdown(String(storage.source.name))}?`,
    body: `Its ${plural(storage.containers?.length ?? 0, 'container')} stop counting as stock. ` +
      'Nothing in the game is touched, and you can add it back at any time.',
    yes: { id: cid('srcrmyes', key), label: 'Stop tracking' },
    no: { id: cid('srcpage', key) },
  }));
}

async function removeSource(interaction, ctx, key) {
  let gone = null;
  const config = await updateGuildConfig(interaction.guildId, (c) => {
    gone = views.findSource(c, key);
    return gone ? setStorageContainers(c, gone.source, []) : c;
  });
  await storagePage(
    interaction, ctx,
    gone
      ? `Stopped tracking **${escapeMarkdown(String(gone.source.name))}** ` +
        `(${plural(gone.containers?.length ?? 0, 'container')}).`
      : 'That source was already gone.',
    config,
  );
}

// --- routing ---------------------------------------------------------------

/** Clicks and picks, by the action in their custom id. */
const onComponent = {
  home: (i, ctx) => home(i, ctx),
  open: (i, ctx) => travelerPage(i, ctx, i.values[0]),
  trav: (i, ctx, name) => travelerPage(i, ctx, name),
  addpage: async (i, ctx) => show(i, views.addTravelersView(await loadGuildConfig(i.guildId), ctx.rulebook)),
  add: addTravelers,
  alltiers: askAllTiers,
  redraw,

  tiers: askTiers,
  fams: saveFamilies,
  famopen: (i, ctx, name) => familyPage(i, ctx, name, i.values[0]),
  thr: askThresholds,
  rm: askRemoveTraveler,
  rmyes: removeTraveler,

  tchan: (i, ctx, name) => travelerChannelPage(i, ctx, name),
  tchanset: setTravelerChan,
  tchanclear: clearTravelerChan,

  defaults: (i, ctx) => defaultsPage(i, ctx),
  turnins: askTurnIns,
  vary: askVarying,
  bands: (i, ctx, scope) => bandsPage(i, ctx, scope),
  bandadd: (i, ctx, scope) => i.showModal(forms.bandForm(scope)),
  banddel: removeBand,
  bandclear: clearBands,
  reset: askReset,
  resetyes: resetThresholds,

  chan: (i, ctx) => channelsPage(i, ctx),
  defchan: setDefaultChan,
  remrole: setReminderRole,
  remchan: setReminderChan,
  remchanclear: clearReminderChan,
  remoff: reminderOff,
  remhours: async (i) => i.showModal(forms.hoursForm(await loadGuildConfig(i.guildId))),

  stor: (i, ctx) => storagePage(i, ctx),
  storadd: (i) => i.showModal(forms.storageForm()),
  src: (i, ctx) => sourcePage(i, ctx, i.values[0]),
  srcpage: (i, ctx, key) => sourcePage(i, ctx, key),
  srcedit: editSource,
  srcrm: askRemoveSource,
  srcrmyes: removeSource,
};

/** Submitted forms, by the same action that opened them. */
const onModal = {
  tiers: saveTiers,
  alltiers: saveAllTiers,
  turnins: saveTurnIns,
  vary: saveVarying,
  bandadd: saveBand,
  thr: saveThresholds,
  remhours: saveReminderHours,
  storadd: addStorage,
};

/** Every action the panel answers to, for tests that check no button leads nowhere. */
export const ACTIONS = { components: Object.keys(onComponent), modals: Object.keys(onModal) };

/**
 * A panel left open across an update can hold a button this version no longer
 * knows. Showing the current panel beats failing in silence.
 */
const OUTDATED = 'That button was from an older version of this panel. Here is the current one.';

export async function handleComponent(interaction, ctx) {
  const { action, args } = parse(interaction.customId);
  const handler = onComponent[action];
  if (!handler) return home(interaction, ctx, OUTDATED);
  await handler(interaction, ctx, ...args);
}

export async function handleModal(interaction, ctx) {
  const { action, args } = parse(interaction.customId);
  const handler = onModal[action];
  if (!handler) return home(interaction, ctx, OUTDATED);
  await handler(interaction, ctx, ...args);
}

/** Open the panel: the reply to `/settings`. Only whoever ran it can see it. */
export async function openPanel(interaction, { rulebook }) {
  const config = await loadGuildConfig(interaction.guildId);
  const view = views.homeView(config, rulebook);
  await interaction.reply({ ...view, flags: view.flags | MessageFlags.Ephemeral });
}
