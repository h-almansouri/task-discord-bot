/**
 * The settings panel's screens.
 *
 * Each is a plain function from the saved config to a Discord message, so a
 * screen can be built and checked without a gateway — and so that what a screen
 * shows can only ever be what is actually saved.
 *
 * These use Components V2 rather than embeds, the reverse of the tracker's
 * choice (DESIGN.md §4.17). The tracker needed one row per material family and
 * ran into the 40-component cap at two travelers. A settings screen has a
 * handful of settings, and what it needs is the thing V2 is good at: a line of
 * text with its own button beside it.
 */
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, ChannelType,
  ContainerBuilder, MessageFlags, RoleSelectMenuBuilder, SectionBuilder, SeparatorBuilder,
  StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder, escapeMarkdown,
} from 'discord.js';
import { countContainers } from '../config/store.mjs';
import { bandsOf, overlappingBands } from '../config/edit.mjs';
import {
  resolveTarget, inTierRange, isExcluded, watchedMaterials, unconfiguredMaterials, familiesOf,
} from '../tracker/thresholds.mjs';
import { sanitizeHours } from '../reminder/rotation.mjs';
import { plural, withCommas, fitLines } from '../format.mjs';
import { cid, EVERYONE } from './ids.mjs';
import {
  clip, tierSpan, bandsLine, groupsOf, blocksOf, blockLabel, automaticTarget, explain, sharedWith,
  tieredTravelers, sharedTiers, unreachedByDefaultBands,
} from './text.mjs';

/** A select menu holds at most this many options. */
const OPTION_LIMIT = 25;
/** A row holds at most this many buttons. */
const ROW_LIMIT = 5;
/**
 * Room for one free-running list on a screen. All the text on a message shares
 * a 4,000 character budget; this leaves the rest of the screen plenty.
 */
const LIST_ROOM = 2400;
/** How many overlapping pairs of bands a screen spells out before summarising. */
const OVERLAPS_SHOWN = 3;
/** Room for bands summarised inside a setting's row. Nobody reads a tenth band there. */
const BANDS_SUMMARY = 200;

// --- building blocks -------------------------------------------------------

const text = (content) => new TextDisplayBuilder().setContent(content);
const divider = () => new SeparatorBuilder();

function button(id, label, { style = ButtonStyle.Secondary, disabled = false } = {}) {
  return new ButtonBuilder().setCustomId(id).setLabel(clip(label, 80)).setStyle(style).setDisabled(disabled);
}

const row = (...components) => new ActionRowBuilder().addComponents(...components);

/** One setting: what it is, what it is set to, and the button that changes it. */
function setting(label, value, accessory) {
  return new SectionBuilder()
    .addTextDisplayComponents(text(`**${label}**\n${value}`))
    .setButtonAccessory(accessory);
}

function option(label, value, description) {
  const o = new StringSelectMenuOptionBuilder().setLabel(clip(label, 100)).setValue(String(value));
  if (description) o.setDescription(clip(description, 100));
  return o;
}

/**
 * Assemble a screen. A `note` — what the last click did, or why it did nothing
 * — goes on top, where the eye already is after pressing a button.
 */
function screen(parts, note) {
  const container = new ContainerBuilder();
  const all = [...(note ? [text(note), divider()] : []), ...parts].filter(Boolean);
  for (const part of all) {
    if (part instanceof TextDisplayBuilder) container.addTextDisplayComponents(part);
    else if (part instanceof SectionBuilder) container.addSectionComponents(part);
    else if (part instanceof SeparatorBuilder) container.addSeparatorComponents(part);
    else if (part instanceof ActionRowBuilder) container.addActionRowComponents(part);
    else throw new TypeError('a settings screen was given something that is not a component');
  }
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    // The screens name roles and channels. Nothing here should ever ping.
    allowedMentions: { parse: [] },
  };
}

const scopeName = (scope) => (scope === EVERYONE ? null : scope);
const backFrom = (scope) => (scope === EVERYONE
  ? button(cid('defaults'), 'Back')
  : button(cid('trav', scope), 'Back'));

// --- home ------------------------------------------------------------------

export function homeView(config, rulebook, { note } = {}) {
  const tracked = Object.keys(config.travelers ?? {});
  const containers = countContainers(config);
  const sources = config.storages?.length ?? 0;
  const anyChannel = Boolean(config.channelId) || tracked.some((n) => config.travelers[n]?.channelId);
  const untracked = Object.keys(rulebook.travelers).filter((n) => !tracked.includes(n));

  const parts = [text(
    '## Supply tracker settings\n' +
    `${plural(tracked.length, 'traveler')} · ${plural(containers, 'container')} · ` +
    (config.channelId ? `tracker in <#${config.channelId}>`
      : anyChannel ? 'no default channel'
        : 'no channel yet'),
  )];

  // Until all three are done the tracker has nothing to show, so say what is
  // missing rather than leave an empty screen to be puzzled over.
  const todo = [
    !containers && 'Pick the containers that hold your supplies — **Storage**',
    !tracked.length && 'Choose who to keep stocked — **Add travelers**',
    !anyChannel && 'Choose where the tracker posts — **Channel and reminder**',
  ].filter(Boolean);
  if (todo.length) {
    parts.push(text(`**Still to set up**\n${todo.map((line, i) => `${i + 1}. ${line}`).join('\n')}`));
  }

  parts.push(divider());

  parts.push(setting(
    'Storage',
    containers
      ? `${plural(containers, 'container')} from ${plural(sources, 'source')}`
      : '*Nothing picked yet — stock reads as zero until you add some.*',
    button(cid('stor'), 'Manage'),
  ));

  const bands = bandsLine(bandsOf(config));
  const manual = Object.keys(config.absolute ?? {}).length;
  parts.push(setting(
    'Defaults for every traveler',
    `${plural(config.turnIns ?? 5, 'turn-in')} · ` +
    `${bands ? `bands ${clip(bands, BANDS_SUMMARY)}` : 'no tier bands'}\n` +
    (Number.isFinite(config.variableDefault)
      ? `varying-quantity default ${withCommas(config.variableDefault)}`
      : 'no varying-quantity default') +
    ` · ${plural(manual, 'manual threshold')}`,
    button(cid('defaults'), 'Change'),
  ));

  const reminder = config.reminder ?? {};
  parts.push(setting(
    'Channel and reminder',
    (config.channelId ? `<#${config.channelId}>` : '*no default channel*') + ' · ' +
    (reminder.roleId
      ? `pings <@&${reminder.roleId}> ${sanitizeHours(reminder.hoursBefore)}h before the reroll`
      : 'reminder off'),
    button(cid('chan'), 'Change'),
  ));

  parts.push(divider());

  if (tracked.length) {
    parts.push(text('**Travelers** — open one to change its tiers, channel, families and targets'));
    parts.push(row(new StringSelectMenuBuilder()
      .setCustomId(cid('open'))
      .setPlaceholder('Open a traveler')
      .addOptions(tracked.slice(0, OPTION_LIMIT).map((name) => {
        const traveler = rulebook.travelers[name];
        if (!traveler) return option(name, name, 'not in the rulebook');
        const watched = watchedMaterials(config, name, traveler).length;
        const pending = unconfiguredMaterials(config, name, traveler).length;
        const tiers = config.travelers[name]?.tiers;
        const tiered = traveler.materials.some((m) => m.tier >= 1);
        return option(name, name, [
          tiered && Array.isArray(tiers) && tierSpan(tiers),
          `${watched} watched`,
          pending && `${plural(pending, 'needs', 'need')} a number`,
        ].filter(Boolean).join(' · '));
      }))));
  } else {
    parts.push(text('**Travelers**\n*None tracked yet.*'));
  }

  parts.push(row(
    button(cid('addpage'), 'Add travelers', {
      style: tracked.length ? ButtonStyle.Secondary : ButtonStyle.Primary,
      disabled: !untracked.length,
    }),
    // Which tiers are watched is each traveler's own setting, and the obvious
    // wish — "stop showing me T6 and up" — is the same wish for all of them.
    button(cid('alltiers'), 'Tiers for all', { disabled: !tieredTravelers(config, rulebook).length }),
    button(cid('redraw'), 'Redraw tracker', { disabled: !tracked.length }),
  ));

  return screen(parts, note);
}

// --- adding travelers ------------------------------------------------------

export function addTravelersView(config, rulebook, { note } = {}) {
  const tracked = new Set(Object.keys(config.travelers ?? {}));
  const untracked = Object.entries(rulebook.travelers)
    .filter(([name]) => !tracked.has(name))
    .sort((a, b) => a[0].localeCompare(b[0]));

  // A newcomer starts where the others are, when they all agree — someone who
  // has narrowed everyone to T1–T5 does not want the next one arriving at T10.
  const shared = sharedTiers(config, rulebook);
  const parts = [text(
    '## Add travelers\n' +
    (untracked.length
      ? 'Pick who to keep stocked. ' +
        (shared
          ? `Each starts at ${tierSpan(shared)}, like the travelers you already track`
          : 'Each starts at every tier') +
        ' — change that on its own page afterwards.'
      : 'Every traveler is already tracked.'),
  )];

  if (untracked.length) {
    const shown = untracked.slice(0, OPTION_LIMIT);
    parts.push(row(new StringSelectMenuBuilder()
      .setCustomId(cid('add'))
      .setPlaceholder('Choose travelers to add')
      .setMinValues(1)
      .setMaxValues(shown.length)
      .addOptions(shown.map(([name, traveler]) => {
        const varying = traveler.materials.filter((m) => !m.fixed).length;
        return option(name, name, [
          plural(traveler.materials.length, 'material'),
          plural(familiesOf(traveler).length, 'family', 'families'),
          varying && `${varying} asked for at varying amounts`,
        ].filter(Boolean).join(' · '));
      }))));
  }

  parts.push(row(button(cid('home'), 'Back')));
  return screen(parts, note);
}

// --- one traveler ----------------------------------------------------------

export function travelerView(config, rulebook, name, { note } = {}) {
  const traveler = rulebook.travelers[name];
  if (!traveler) {
    return screen([
      text(`## ${name}\nTracked, but not in the rulebook — regenerating the rulebook may bring it back.`),
      row(button(cid('home'), 'Back'), button(cid('rm', name), 'Stop tracking', { style: ButtonStyle.Danger })),
    ], note);
  }

  const settings = config.travelers?.[name] ?? {};
  const override = config.overrides?.[name] ?? {};
  const watched = watchedMaterials(config, name, traveler);
  const pending = unconfiguredMaterials(config, name, traveler);
  const hasTiers = traveler.materials.some((m) => m.tier >= 1);
  const hasVarying = traveler.materials.some((m) => !m.fixed);
  const manual = traveler.materials.filter((m) => Number.isFinite(config.absolute?.[m.key])).length;

  let header = `## ${name}\n${watched.length} of ${plural(traveler.materials.length, 'material')} watched`;
  if (manual) header += ` · ${plural(manual, 'manual threshold')}`;
  if (pending.length) {
    const names = pending.slice(0, 6).map((m) => m.name).join(', ');
    header += `\n⚠️ Needs a number: ${names}${pending.length > 6 ? ` and ${pending.length - 6} more` : ''}`;
  }
  const parts = [text(header), divider()];

  // Untiered materials are always included, so a tier range means nothing to a
  // traveler who has no tiers — Ramparte, today.
  if (hasTiers) {
    parts.push(setting(
      'Tiers',
      Array.isArray(settings.tiers) ? tierSpan(settings.tiers) : 'every tier',
      button(cid('tiers', name), 'Change'),
    ));
  }

  parts.push(setting(
    'Posts in',
    settings.channelId ? `<#${settings.channelId}> — its own channel`
      : config.channelId ? `<#${config.channelId}> — the default channel`
        : '*nowhere yet — no default channel is set*',
    button(cid('tchan', name), 'Change'),
  ));

  parts.push(setting(
    'Turn-ins',
    Number.isFinite(override.turnIns)
      ? `${withCommas(override.turnIns)} — its own`
      : `${withCommas(config.turnIns ?? 5)} — the default`,
    button(cid('turnins', name), 'Change'),
  ));

  const ownBands = bandsOf(config, name);
  if (hasTiers || ownBands.length) {
    const defaults = bandsLine(bandsOf(config));
    let value;
    if (ownBands.length) {
      value = `${clip(bandsLine(ownBands), BANDS_SUMMARY)} — its own` +
        (hasTiers ? '' : `\n*These do nothing: none of ${name}'s materials have a tier.*`);
    } else if (defaults && Number.isFinite(override.turnIns)) {
      // Its own turn-in count is consulted before the default bands, so calling
      // them "the defaults" here would describe bands that never apply to it.
      value = `*The default bands (${clip(defaults, BANDS_SUMMARY)}) are not used: ` +
        `${name}'s own turn-ins come first. Blank its turn-ins to use them.*`;
    } else {
      value = defaults ? `${clip(defaults, BANDS_SUMMARY)} — the defaults` : '*none*';
    }
    parts.push(setting('Tier bands', value, button(cid('bands', name), 'Edit')));
  }

  if (hasVarying) {
    parts.push(setting(
      'Varying-quantity default',
      Number.isFinite(override.variableDefault) ? `${withCommas(override.variableDefault)} of each — its own`
        : Number.isFinite(config.variableDefault) ? `${withCommas(config.variableDefault)} of each — the default`
          : '*not set — those materials need a number each*',
      button(cid('vary', name), 'Change'),
    ));
  }

  // A select with no options is refused outright, so a traveler with no
  // materials at all simply gets neither list.
  const families = familiesOf(traveler).slice(0, OPTION_LIMIT);
  if (families.length) {
    parts.push(text('**Families watched** — untick one to stop watching all of it'));
    parts.push(row(new StringSelectMenuBuilder()
      .setCustomId(cid('fams', name))
      .setPlaceholder('No families watched')
      .setMinValues(0)
      .setMaxValues(families.length)
      .addOptions(families.map((f) => option(f.name, f.name, plural(f.count, 'material'))
        .setDefault(!isExcluded(config, name, { family: f.name }))))));
  }

  const groups = groupsOf(traveler).slice(0, OPTION_LIMIT);
  if (groups.length) parts.push(text('**Thresholds** — open a family to see each target and where it comes from'));
  if (groups.length) parts.push(row(new StringSelectMenuBuilder()
    .setCustomId(cid('famopen', name))
    .setPlaceholder('Open a family')
    .addOptions(groups.map((g) => {
      const set = g.materials.filter((m) => Number.isFinite(config.absolute?.[m.key])).length;
      const per = new Set(g.materials.map((m) => m.perTurnIn));
      return option(g.label, g.id, [
        g.tiered ? tierSpan([g.materials[0].tier, g.materials.at(-1).tier]) : plural(g.materials.length, 'material'),
        g.tiered && per.size === 1 && g.materials[0].perTurnIn && `${withCommas(g.materials[0].perTurnIn)} per turn-in`,
        set && `${set} manual`,
        g.tiered && isExcluded(config, name, { family: g.id }) && 'ignored',
      ].filter(Boolean).join(' · '));
    }))));

  parts.push(divider());
  parts.push(row(
    button(cid('home'), 'Back'),
    button(cid('rm', name), 'Stop tracking', { style: ButtonStyle.Danger }),
  ));
  return screen(parts, note);
}

/** Where one traveler posts. A native channel picker, plus the way back to the default. */
export function travelerChannelView(config, name, { note } = {}) {
  const own = config.travelers?.[name]?.channelId;
  return screen([
    text(
      `## ${name} · channel\n` +
      (own ? `Posts in <#${own}>, its own channel.`
        : config.channelId ? `Posts in <#${config.channelId}>, the default channel.`
          : 'Has nowhere to post yet: no default channel is set.') +
      `\nGive ${name} a channel of its own and people can follow or mute it separately.`,
    ),
    row(new ChannelSelectMenuBuilder()
      .setCustomId(cid('tchanset', name))
      .setPlaceholder(`Choose a channel for ${name}`)
      .setChannelTypes(ChannelType.GuildText)),
    row(
      button(cid('trav', name), 'Back'),
      button(cid('tchanclear', name), 'Use the default channel', { disabled: !own }),
    ),
  ], note);
}

// --- one family's thresholds -----------------------------------------------

export function familyView(config, rulebook, name, groupId, { note } = {}) {
  const traveler = rulebook.travelers[name];
  const group = groupsOf(traveler).find((g) => g.id === groupId);
  if (!group) {
    return screen([
      text(`## ${name}\nThat family is not one ${name} asks for any more.`),
      row(button(cid('trav', name), 'Back')),
    ], note);
  }

  const tiers = config.travelers?.[name]?.tiers;
  const lines = group.materials.map((m, i) => {
    const resolved = resolveTarget(config, name, m);
    const lead = group.tiered ? `**T${m.tier}** ${m.name}` : `**${i + 1}.** ${m.name}`;

    let detail;
    if (!resolved.configured) {
      detail = `*no target* · needs a number, asked for at ${m.quantities.join(', ')}`;
    } else {
      detail = `**${withCommas(resolved.target)}** · ${explain(resolved, m, name)}`;
      if (resolved.basis === 'absolute') {
        const auto = automaticTarget(config, name, m);
        detail += auto.configured
          ? ` (automatic would be ${withCommas(auto.target)})`
          : ' (nothing automatic to fall back on)';
      }
    }
    const unwatched = isExcluded(config, name, m) ? ' · *ignored*'
      : !inTierRange(m, tiers) ? ' · *outside the watched tiers*'
        : '';
    return `${lead} — ${detail}${unwatched}`;
  });

  const per = new Set(group.materials.map((m) => m.perTurnIn));
  const others = sharedWith(rulebook, name, group.materials);
  const about = [
    group.tiered && per.size === 1 && group.materials[0].perTurnIn
      && `${withCommas(group.materials[0].perTurnIn)} per turn-in.`,
    'A manual threshold beats every band and turn-in count; leave a field blank to go back to automatic.',
    others.length && `⚠️ ${others.join(' and ')} ${others.length === 1 ? 'asks' : 'ask'} for these same items, ` +
      'and a manual threshold is kept per item — so one set here applies there too.',
  ].filter(Boolean).join('\n');

  const edits = blocksOf(group).map((_, index) => button(
    cid('thr', name, group.id, String(index)),
    `Edit ${blockLabel(group, index)}`,
    { style: ButtonStyle.Primary },
  ));
  const rows = [];
  for (let i = 0; i < edits.length; i += ROW_LIMIT) rows.push(row(...edits.slice(i, i + ROW_LIMIT)));

  return screen([
    text(`## ${name} · ${group.label}\n${about}`),
    divider(),
    text(fitLines(lines, LIST_ROOM).trimStart()),
    ...rows,
    row(button(cid('trav', name), 'Back')),
  ], note);
}

// --- defaults --------------------------------------------------------------

export function defaultsView(config, rulebook, { note } = {}) {
  const bands = bandsLine(bandsOf(config));
  const manual = Object.keys(config.absolute ?? {}).length;

  return screen([
    text('## Defaults\nWhat every traveler uses unless it has its own.'),
    divider(),
    setting(
      'Turn-ins',
      `${withCommas(config.turnIns ?? 5)} — a target is this many turn-ins' worth of each material`,
      button(cid('turnins', EVERYONE), 'Change'),
    ),
    setting(
      'Tier bands',
      bands ? clip(bands, BANDS_SUMMARY) : '*none — every tier uses the turn-in count*',
      button(cid('bands', EVERYONE), 'Edit'),
    ),
    setting(
      'Varying-quantity default',
      (Number.isFinite(config.variableDefault)
        ? `${withCommas(config.variableDefault)} of each`
        : '*not set*') +
      ' — for materials asked for at several amounts, where turn-ins have no single meaning',
      button(cid('vary', EVERYONE), 'Change'),
    ),
    setting(
      'Manual thresholds',
      manual
        ? `${manual} set — these beat everything above. Change them one family at a time from a traveler's page.`
        : '*none set* — add them from a traveler\'s page, one family at a time',
      button(cid('reset'), 'Reset all', { style: ButtonStyle.Danger, disabled: !manual }),
    ),
    divider(),
    row(button(cid('home'), 'Back')),
  ], note);
}

/** Tier bands — the defaults, or one traveler's own. */
export function bandsView(config, rulebook, scope, { note } = {}) {
  const name = scopeName(scope);
  // Shown in the order they are tried, so "listed first" below is the literal truth.
  const bands = [...bandsOf(config, name)].sort((a, b) => a.tiers[0] - b.tiers[0]);
  const traveler = name ? rulebook.travelers[name] : null;
  const untieredOnly = Boolean(traveler) && !traveler.materials.some((m) => m.tier >= 1);

  // A band reads as "the tiers I care about", and people set one expecting the
  // other tiers to go away. It only ever changes how much to keep, so say where
  // the setting that hides tiers lives.
  const about = name
    ? `Bands of ${name}'s own. A tier none of them covers uses ${name}'s own turn-in count ` +
      'if it has one, and the default bands after that.\n' +
      `A band changes how much to keep, not which tiers are watched — to stop watching tiers, change ${name}'s **Tiers**.`
    : 'A band keeps a set number of turn-ins for a range of tiers — 250 for T1–T4, say. ' +
      'A tier no band covers uses the plain turn-in count.\n' +
      'A band changes how much to keep, not which tiers are watched — to stop watching tiers, ' +
      'use **Tiers for all** on the first screen, or a traveler\'s own **Tiers**.';

  // The default bands never reach a traveler with a turn-in count of its own.
  // Said here because this is where someone adds a band and then wonders why
  // nothing moved.
  const unreached = name ? [] : unreachedByDefaultBands(config, rulebook);
  const unreachedNames = unreached.map((n) => `**${n}**`).join(', ');

  // Ten nested bands overlap in forty-five pairs. Naming three makes the point;
  // naming all of them ran the screen past Discord's text limit.
  const overlaps = overlappingBands(bands);
  const warnings = [
    unreached.length > 0 && (
      `⚠️ ${bands.length ? 'These do not reach' : 'A band added here would not reach'} ${unreachedNames}: ` +
      `${unreached.length === 1 ? 'it has' : 'each has'} a turn-in count of its own, and that is used ` +
      'first. Blank **Turn-ins** on a traveler\'s page to put it back on the defaults.'),
    untieredOnly && `⚠️ None of ${name}'s materials have a tier, so bands do nothing for it.`,
    ...overlaps.slice(0, OVERLAPS_SHOWN).map(([first, second]) => (
      `⚠️ ${tierSpan(first.tiers)} and ${tierSpan(second.tiers)} overlap. Where two bands cover the ` +
      `same tier the one listed first wins, so ${tierSpan(first.tiers)} does.`)),
    overlaps.length > OVERLAPS_SHOWN
      && `⚠️ …and ${plural(overlaps.length - OVERLAPS_SHOWN, 'more pair')} of bands overlap in the same way.`,
  ].filter(Boolean);

  const lines = bands.map((b) => `• **${tierSpan(b.tiers)}** — ${plural(b.turnIns, 'turn-in')}`);
  const parts = [
    text(`## Tier bands — ${name ?? 'defaults'}\n${about}`),
    divider(),
    text(
      (bands.length ? fitLines(lines, LIST_ROOM).trimStart() : '*No bands yet.*') +
      (warnings.length ? `\n${warnings.join('\n')}` : ''),
    ),
  ];

  // Two bands cannot share a range, but a hand-edited config might; a select
  // with a repeated value is refused outright, so drop repeats here.
  const seen = new Set();
  const removable = bands.filter((b) => {
    const value = b.tiers.join('-');
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  }).slice(0, OPTION_LIMIT);

  if (removable.length) {
    parts.push(row(new StringSelectMenuBuilder()
      .setCustomId(cid('banddel', scope))
      .setPlaceholder('Remove a band')
      .addOptions(removable.map((b) => option(
        `${tierSpan(b.tiers)} — ${plural(b.turnIns, 'turn-in')}`, b.tiers.join('-'),
      )))));
  }

  parts.push(row(
    backFrom(scope),
    button(cid('bandadd', scope), 'Add a band', { style: ButtonStyle.Primary }),
    button(cid('bandclear', scope), 'Clear all', { style: ButtonStyle.Danger, disabled: !bands.length }),
  ));
  return screen(parts, note);
}

// --- channel and reminder --------------------------------------------------

/**
 * `problems` and `timing` come from the reminder's own helpers. They depend on
 * the server's roles and on the reroll clock, neither of which is in config.
 */
export function channelsView(config, { note, problems = null, timing = null } = {}) {
  const reminder = config.reminder ?? {};
  const hours = sanitizeHours(reminder.hoursBefore);

  let reminderText;
  if (!reminder.roleId) {
    reminderText = 'Off. Pick a role below and it is pinged before the weekly task reroll.';
  } else {
    reminderText = `Pings <@&${reminder.roleId}> ${hours}h before the weekly task reroll, in ` +
      (reminder.channelId ? `<#${reminder.channelId}>` : 'the tracker channel') + '.';
    if (timing) {
      reminderText += timing.state === 'announced'
        ? `\nNext reroll <t:${timing.unix}:F> — already pinged for this one.`
        : timing.state === 'due'
          ? `\nNext reroll <t:${timing.unix}:F> — inside the window, so the ping lands within a minute.`
          : `\nNext reroll <t:${timing.unix}:F> — the ping lands <t:${timing.pingUnix}:R>.`;
    }
    if (problems?.noChannel) {
      reminderText += '\n⚠️ There is no channel to ping in yet. Choose a default channel above, or one for the reminder below.';
    }
    if (problems?.unmentionable) {
      reminderText += `\n⚠️ <@&${reminder.roleId}> isn't mentionable, so the ping won't notify anyone. ` +
        'Make it mentionable, or grant me **Mention @everyone, @here and All Roles**.';
    }
  }

  return screen([
    text(
      '## Channel and reminder\n**Default channel**\n' +
      (config.channelId ? `<#${config.channelId}>` : '*Not set.*') +
      ' Every traveler without a channel of its own posts here.',
    ),
    row(new ChannelSelectMenuBuilder()
      .setCustomId(cid('defchan'))
      .setPlaceholder('Choose the default channel')
      .setChannelTypes(ChannelType.GuildText)),
    divider(),
    text(`**Reroll reminder**\n${reminderText}`),
    row(new RoleSelectMenuBuilder()
      .setCustomId(cid('remrole'))
      .setPlaceholder(reminder.roleId ? 'Ping a different role' : 'Choose the role to ping')),
    row(new ChannelSelectMenuBuilder()
      .setCustomId(cid('remchan'))
      .setPlaceholder('Ping in a channel other than the tracker\'s')
      .setChannelTypes(ChannelType.GuildText)),
    divider(),
    row(
      button(cid('home'), 'Back'),
      button(cid('remhours'), `Hours ahead: ${hours}`),
      button(cid('remchanclear'), 'Ping in the tracker channel', { disabled: !reminder.channelId }),
      button(cid('remoff'), 'Turn reminder off', { style: ButtonStyle.Danger, disabled: !reminder.roleId }),
    ),
  ], note);
}

// --- storage ---------------------------------------------------------------

/** A storage source's identity as carried in an id: type and id, which never collide. */
export const sourceKey = (source) => `${source.type}:${source.id}`;

export function findSource(config, key) {
  return (config.storages ?? []).find((s) => sourceKey(s.source) === key) ?? null;
}

const containerNames = (storage, max) => clip(
  escapeMarkdown((storage.containers ?? []).map((c) => c.name).join(', ')), max,
);

export function storageView(config, { note } = {}) {
  const storages = config.storages ?? [];
  const lines = storages.map((s, i) => (
    `**${i + 1}. ${escapeMarkdown(String(s.source.name))}** *(${s.source.type})* — ` +
    `${plural(s.containers?.length ?? 0, 'container')}\n${containerNames(s, 140)}`));

  const parts = [
    text('## Storage\nOnly the containers picked here count as stock — nothing is tracked by default.'),
    divider(),
    text(storages.length ? fitLines(lines, LIST_ROOM).trimStart() : '*Nothing picked yet.*'),
  ];

  if (storages.length) {
    parts.push(row(new StringSelectMenuBuilder()
      .setCustomId(cid('src'))
      .setPlaceholder('Open a source to change or remove it')
      .addOptions(storages.slice(0, OPTION_LIMIT).map((s) => option(
        String(s.source.name), sourceKey(s.source),
        `${s.source.type} · ${plural(s.containers?.length ?? 0, 'container')}`,
      )))));
  }

  parts.push(row(
    button(cid('home'), 'Back'),
    button(cid('storadd'), 'Add a player or claim', { style: ButtonStyle.Primary }),
  ));
  return screen(parts, note);
}

export function sourceView(config, key, { note } = {}) {
  const storage = findSource(config, key);
  if (!storage) {
    return storageView(config, { note: note ?? 'That source is not tracked any more.' });
  }
  return screen([
    text(
      `## ${escapeMarkdown(String(storage.source.name))} *(${storage.source.type})*\n` +
      `${plural(storage.containers?.length ?? 0, 'container')} counted as stock:\n` +
      containerNames(storage, 1500),
    ),
    row(
      button(cid('stor'), 'Back'),
      button(cid('srcedit', key), 'Change containers', { style: ButtonStyle.Primary }),
      button(cid('srcrm', key), 'Stop tracking', { style: ButtonStyle.Danger }),
    ),
  ], note);
}

// --- confirmations ---------------------------------------------------------

/** A question with a way out. Used before anything that throws work away. */
export function confirmView({ title, body, yes, no }) {
  return screen([
    text(`## ${title}\n${body}`),
    row(
      button(no.id, no.label ?? 'Cancel'),
      button(yes.id, yes.label, { style: ButtonStyle.Danger }),
    ),
  ]);
}
