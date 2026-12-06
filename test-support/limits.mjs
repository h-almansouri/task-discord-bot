/**
 * Discord's documented limits on a message and on a form, as checks.
 *
 * The bot cannot be pointed at Discord from a test, and Discord answers a
 * payload it dislikes with a 400 — which a person meets as "That hit an
 * error". So everything the settings panel sends is run through these first.
 * The numbers are from the developer docs (components reference, 2026-12):
 * 40 components to a message, 4,000 characters of text across it, 25 options
 * to a menu, five buttons to a row, five fields to a form, 100 characters to a
 * custom id.
 *
 * These are a reading of the documentation, not Discord itself. Passing here
 * means "nothing documented is broken", which is the most a test can say.
 */
import assert from 'node:assert/strict';

const IS_COMPONENTS_V2 = 1 << 15;

const T = {
  ROW: 1, BUTTON: 2, STRING_SELECT: 3, TEXT_INPUT: 4, USER_SELECT: 5, ROLE_SELECT: 6,
  MENTIONABLE_SELECT: 7, CHANNEL_SELECT: 8, SECTION: 9, TEXT: 10, THUMBNAIL: 11,
  GALLERY: 12, FILE: 13, SEPARATOR: 14, CONTAINER: 17, LABEL: 18,
};
const SELECTS = [T.STRING_SELECT, T.USER_SELECT, T.ROLE_SELECT, T.MENTIONABLE_SELECT, T.CHANNEL_SELECT];
const V2_ONLY = [T.SECTION, T.TEXT, T.THUMBNAIL, T.GALLERY, T.FILE, T.SEPARATOR, T.CONTAINER];

const children = (node) => [
  ...(node.components ?? []),
  ...(node.accessory ? [node.accessory] : []),
  ...(node.component ? [node.component] : []),
];

/** Every component in a tree, parents before children. */
export function walk(nodes) {
  const out = [];
  const visit = (node) => {
    out.push(node);
    children(node).forEach(visit);
  };
  (nodes ?? []).forEach(visit);
  return out;
}

const within = (value, max, what) => {
  assert.equal(typeof value, 'string', `${what} should be text`);
  assert.ok(value.length >= 1, `${what} is empty`);
  assert.ok(value.length <= max, `${what} is ${value.length} characters, over ${max}: ${value.slice(0, 60)}…`);
};

function checkButton(b, where) {
  assert.ok([1, 2, 3, 4].includes(b.style), `${where}: a button with style ${b.style} is not one the panel should send`);
  within(b.custom_id, 100, `${where}: button custom id`);
  within(b.label, 80, `${where}: button label`);
}

function checkSelect(s, where) {
  within(s.custom_id, 100, `${where}: select custom id`);
  if (s.placeholder !== undefined) within(s.placeholder, 150, `${where}: select placeholder`);

  const min = s.min_values ?? 1;
  const max = s.max_values ?? 1;
  assert.ok(min >= 0 && min <= 25, `${where}: min_values ${min}`);
  assert.ok(max >= 1 && max <= 25, `${where}: max_values ${max}`);
  assert.ok(min <= max, `${where}: min_values ${min} is over max_values ${max}`);

  if (s.type !== T.STRING_SELECT) return;
  assert.ok(Array.isArray(s.options) && s.options.length >= 1, `${where}: a menu with no options is refused`);
  assert.ok(s.options.length <= 25, `${where}: ${s.options.length} options, over 25`);
  assert.ok(max <= s.options.length, `${where}: max_values ${max} is over its ${s.options.length} options`);

  const values = new Set();
  for (const o of s.options) {
    within(o.label, 100, `${where}: option label`);
    within(o.value, 100, `${where}: option value`);
    if (o.description !== undefined) within(o.description, 100, `${where}: option description`);
    assert.ok(!values.has(o.value), `${where}: option value "${o.value}" appears twice`);
    values.add(o.value);
  }
  const defaults = s.options.filter((o) => o.default).length;
  assert.ok(defaults <= max, `${where}: ${defaults} options pre-ticked, over max_values ${max}`);
}

function checkRow(row, where) {
  const inside = row.components ?? [];
  assert.ok(inside.length >= 1 && inside.length <= 5, `${where}: a row holds 1 to 5 components, not ${inside.length}`);
  if (inside.some((c) => SELECTS.includes(c.type))) {
    assert.equal(inside.length, 1, `${where}: a menu must have a row to itself`);
    checkSelect(inside[0], where);
    return;
  }
  for (const c of inside) {
    assert.equal(c.type, T.BUTTON, `${where}: a row holds buttons or one menu, not type ${c.type}`);
    checkButton(c, where);
  }
}

function checkNode(node, where) {
  switch (node.type) {
    case T.ROW: return checkRow(node, where);
    case T.TEXT: return within(node.content, 4000, `${where}: text`);
    case T.SEPARATOR: return undefined;
    case T.SECTION: {
      const texts = node.components ?? [];
      assert.ok(texts.length >= 1 && texts.length <= 3, `${where}: a section holds 1 to 3 texts, not ${texts.length}`);
      for (const t of texts) {
        assert.equal(t.type, T.TEXT, `${where}: a section holds only text`);
        within(t.content, 4000, `${where}: section text`);
      }
      assert.ok(node.accessory, `${where}: a section needs an accessory`);
      assert.ok([T.BUTTON, T.THUMBNAIL].includes(node.accessory.type), `${where}: a section's accessory is a button or thumbnail`);
      if (node.accessory.type === T.BUTTON) checkButton(node.accessory, where);
      return undefined;
    }
    case T.CONTAINER: {
      const inside = node.components ?? [];
      assert.ok(inside.length >= 1, `${where}: an empty container`);
      for (const c of inside) {
        assert.ok(
          [T.ROW, T.TEXT, T.SECTION, T.GALLERY, T.SEPARATOR, T.FILE].includes(c.type),
          `${where}: a container cannot hold type ${c.type}`,
        );
        checkNode(c, where);
      }
      return undefined;
    }
    default:
      return assert.fail(`${where}: component type ${node.type} is not one a message should carry`);
  }
}

/**
 * Check a message body the way it leaves the bot.
 *
 * @returns what was found, for tests that want to assert on it further
 */
export function checkMessage(body, where = 'message') {
  assert.ok(body && typeof body === 'object', `${where}: no body`);
  const top = body.components ?? [];
  const all = walk(top);
  const usesV2 = all.some((c) => V2_ONLY.includes(c.type));

  if (usesV2) {
    assert.ok(
      (body.flags ?? 0) & IS_COMPONENTS_V2,
      `${where}: uses the newer layout without setting the IS_COMPONENTS_V2 flag`,
    );
    assert.ok(!body.content, `${where}: content is not allowed alongside the newer layout`);
    assert.ok(!(body.embeds ?? []).length, `${where}: embeds are not allowed alongside the newer layout`);
    for (const c of top) {
      assert.ok(
        [T.ROW, T.SECTION, T.TEXT, T.GALLERY, T.FILE, T.SEPARATOR, T.CONTAINER].includes(c.type),
        `${where}: type ${c.type} cannot sit at the top of a message`,
      );
    }
    assert.ok(all.length <= 40, `${where}: ${all.length} components, over 40`);
  } else {
    assert.ok(top.length <= 5, `${where}: ${top.length} rows, over 5`);
    for (const c of top) assert.equal(c.type, T.ROW, `${where}: an older-style message holds only rows`);
    if (body.content !== undefined && body.content !== null) {
      assert.ok(String(body.content).length <= 2000, `${where}: content is ${String(body.content).length} characters, over 2000`);
    }
  }
  top.forEach((c) => checkNode(c, where));

  const text = all.filter((c) => c.type === T.TEXT).reduce((n, c) => n + c.content.length, 0);
  assert.ok(text <= 4000, `${where}: ${text} characters of text, over 4000`);

  const ids = all.map((c) => c.custom_id).filter(Boolean);
  const repeated = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(repeated, [], `${where}: custom ids appear more than once`);

  return { components: all.length, text, ids };
}

/** Check a form the way it leaves the bot. */
export function checkModal(modal, where = 'form') {
  within(modal.custom_id, 100, `${where}: custom id`);
  within(modal.title, 45, `${where}: title`);

  const fields = modal.components ?? [];
  assert.ok(fields.length >= 1 && fields.length <= 5, `${where}: a form holds 1 to 5 fields, not ${fields.length}`);

  const ids = new Set();
  for (const top of fields) {
    let input;
    if (top.type === T.LABEL) {
      within(top.label, 45, `${where}: field name`);
      if (top.description !== undefined) within(top.description, 100, `${where}: field help`);
      input = top.component;
      assert.equal(input?.type, T.TEXT_INPUT, `${where}: a Label here should wrap a text input`);
      assert.equal(input.label, undefined, `${where}: a text input inside a Label must not carry its own label`);
    } else {
      // The older shape, which the /traveler add prompt still uses: a row
      // holding one text input that carries its own name.
      assert.equal(top.type, T.ROW, `${where}: a field is a Label or a row, not type ${top.type}`);
      assert.equal(top.components?.length, 1, `${where}: a form row holds exactly one text input`);
      [input] = top.components;
      assert.equal(input.type, T.TEXT_INPUT, `${where}: a form row should hold a text input`);
      within(input.label, 45, `${where}: field name`);
    }

    within(input.custom_id, 100, `${where}: field custom id`);
    assert.ok(!ids.has(input.custom_id), `${where}: field id "${input.custom_id}" appears twice`);
    ids.add(input.custom_id);
    assert.ok([1, 2].includes(input.style), `${where}: text input style ${input.style}`);

    const min = input.min_length ?? 0;
    const max = input.max_length ?? 4000;
    assert.ok(min >= 0 && min <= 4000 && max >= 1 && max <= 4000 && min <= max, `${where}: field length ${min}–${max}`);
    if (input.placeholder !== undefined) within(input.placeholder, 100, `${where}: placeholder`);
    // An empty pre-fill is let through. The docs give a maximum and no minimum,
    // and the /traveler add prompt has sent one for an unset material since it
    // was written. The settings panel leaves the field off instead.
    if (input.value !== undefined && input.value !== '') {
      within(input.value, 4000, `${where}: pre-filled value`);
      assert.ok(
        input.value.length >= min && input.value.length <= max,
        `${where}: "${input.value}" is pre-filled into a field that only allows ${min}–${max} characters`,
      );
    }
  }
  return { fields: [...ids] };
}
