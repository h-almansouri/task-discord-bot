/**
 * The settings panel's forms — the pop-ups that take typed numbers.
 *
 * A form holds five fields at most, which is why thresholds are edited a block
 * of five at a time: the same T1–T5 / T6–T10 split the tracker draws.
 *
 * Each field is a text input wrapped in a Label. The Label is what carries the
 * line of help under the field's name, and that line is the point: it says what
 * the bot will use if the field is left empty.
 */
import { LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { sanitizeHours } from '../reminder/rotation.mjs';
import { withCommas } from '../format.mjs';
import { cid, EVERYONE } from './ids.mjs';
import { clip, groupsOf, blocksOf, blockLabel, automaticHint, sharedTiers } from './text.mjs';

/** Discord's limits on a form's title, a field's name and its help line. */
const TITLE_LIMIT = 45;
const LABEL_LIMIT = 45;
const HELP_LIMIT = 100;

function form(id, title, fields) {
  const modal = new ModalBuilder().setCustomId(id).setTitle(clip(title, TITLE_LIMIT));
  for (const field of fields) {
    // An empty pre-fill is left off rather than sent as "".
    const value = field.value === undefined || field.value === null ? '' : String(field.value);

    // Discord refuses a form whose pre-filled text is longer than the field
    // allows. A number saved some other way — a slash command takes far bigger
    // ones than these forms do — must still open, so the field stretches to it.
    const input = new TextInputBuilder()
      .setCustomId(field.id)
      .setStyle(TextInputStyle.Short)
      .setRequired(field.required ?? true)
      .setMaxLength(Math.max(field.maxLength ?? 12, value.length));
    if (field.minLength) input.setMinLength(field.minLength);
    if (value) input.setValue(value);
    if (field.placeholder) input.setPlaceholder(clip(field.placeholder, 100));

    const label = new LabelBuilder().setLabel(clip(field.label, LABEL_LIMIT)).setTextInputComponent(input);
    if (field.help) label.setDescription(clip(field.help, HELP_LIMIT));
    modal.addLabelComponents(label);
  }
  return modal;
}

export function tiersForm(config, name) {
  const [min, max] = config.travelers?.[name]?.tiers ?? [1, 10];
  return form(cid('tiers', name), `${name} · tiers`, [
    { id: 'min', label: 'Lowest tier to watch', help: 'A whole number from 1 to 10', value: min, maxLength: 2 },
    { id: 'max', label: 'Highest tier to watch', help: 'A whole number from 1 to 10', value: max, maxLength: 2 },
  ]);
}

/**
 * One tier range for every traveler that has tiers. Pre-filled only when they
 * already agree: a number that is right for some and wrong for others would
 * read as "this is what is set".
 */
export function allTiersForm(config, rulebook) {
  const shared = sharedTiers(config, rulebook);
  const help = shared
    ? 'A whole number from 1 to 10'
    : '1 to 10 — travelers differ at the moment, so nothing is filled in';
  return form(cid('alltiers'), 'Tiers for every traveler', [
    { id: 'min', label: 'Lowest tier to watch', help, value: shared?.[0], maxLength: 2 },
    { id: 'max', label: 'Highest tier to watch', help, value: shared?.[1], maxLength: 2 },
  ]);
}

export function turnInsForm(config, scope) {
  if (scope === EVERYONE) {
    return form(cid('turnins', scope), 'Default turn-ins', [{
      id: 'count',
      label: 'Turn-ins to keep stocked',
      help: 'A whole number from 1 to 999',
      value: config.turnIns ?? 5,
      maxLength: 3,
    }]);
  }
  return form(cid('turnins', scope), `${scope} · turn-ins`, [{
    id: 'count',
    label: 'Turn-ins to keep stocked',
    help: `1 to 999 — or leave blank to use the default (${withCommas(config.turnIns ?? 5)})`,
    value: config.overrides?.[scope]?.turnIns,
    required: false,
    maxLength: 3,
  }]);
}

export function varyingForm(config, scope) {
  if (scope === EVERYONE) {
    return form(cid('vary', scope), 'Varying-quantity default', [{
      id: 'amount',
      label: 'How many to keep of each',
      help: 'Leave blank for none — those materials then need a number each',
      value: Number.isFinite(config.variableDefault) ? config.variableDefault : null,
      required: false,
    }]);
  }
  const fallback = Number.isFinite(config.variableDefault)
    ? withCommas(config.variableDefault) : 'not set';
  const own = config.overrides?.[scope]?.variableDefault;
  return form(cid('vary', scope), `${scope} · varying default`, [{
    id: 'amount',
    label: 'How many to keep of each',
    help: `Leave blank to use the default (${fallback})`,
    value: Number.isFinite(own) ? own : null,
    required: false,
  }]);
}

export function bandForm(scope) {
  return form(cid('bandadd', scope), 'Add a tier band', [
    { id: 'min', label: 'Lowest tier in the band', help: 'A whole number from 1 to 10', maxLength: 2 },
    { id: 'max', label: 'Highest tier in the band', help: 'A whole number from 1 to 10', maxLength: 2 },
    { id: 'turnins', label: 'Turn-ins to keep stocked', help: 'From 1 to 100,000 — applied to every tier in the band', maxLength: 7 },
  ]);
}

export function hoursForm(config) {
  return form(cid('remhours'), 'Reroll reminder', [{
    id: 'hours',
    label: 'Hours before the reroll to ping',
    help: 'A whole number from 1 to 168',
    value: sanitizeHours(config.reminder?.hoursBefore),
    maxLength: 3,
  }]);
}

export function storageForm() {
  return form(cid('storadd'), 'Add storage', [{
    id: 'name',
    label: 'Player or claim name',
    help: 'Its containers are listed next, and you choose which count as stock',
    minLength: 2,
    maxLength: 100,
  }]);
}

/**
 * One block of a family's thresholds, or null if the block does not exist.
 *
 * Fields are keyed by material, so what comes back on submit says which
 * material each number belongs to without the form having to be remembered.
 */
export function thresholdsForm(config, rulebook, name, groupId, blockIndex) {
  const group = groupsOf(rulebook.travelers[name]).find((g) => g.id === groupId);
  const block = group ? blocksOf(group)[blockIndex] : null;
  if (!block?.length) return null;

  return form(
    cid('thr', name, groupId, String(blockIndex)),
    `${name} · ${group.label} · ${blockLabel(group, blockIndex)}`,
    block.map((m) => ({
      id: m.key,
      label: group.tiered ? `T${m.tier} · ${m.name}` : m.name,
      help: automaticHint(config, name, m),
      value: Number.isFinite(config.absolute?.[m.key]) ? config.absolute[m.key] : null,
      required: false,
      placeholder: 'Blank = automatic',
    })),
  );
}
