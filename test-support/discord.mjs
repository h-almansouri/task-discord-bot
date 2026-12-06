/**
 * A real discord.js client with no connection, for driving the bot the way
 * Discord would.
 *
 * Raw interaction payloads — shaped as the gateway sends them — go in through
 * discord.js's own InteractionCreate handling, so handlers are given the very
 * objects they get in production: a ChannelSelectMenuInteraction with resolved
 * channels, a ModalSubmitInteraction with its fields parsed. Everything the bot
 * then sends is caught at the REST layer, after discord.js has serialised it,
 * so tests see the bytes that would have gone to Discord rather than the
 * builders that made them.
 *
 * What this cannot do is be Discord. It does not validate anything it is sent;
 * limits.mjs does that from the documentation.
 */
import assert from 'node:assert/strict';
import {
  Client, ClientUser, Events, ChannelType, ComponentType, InteractionType, PermissionFlagsBits,
} from 'discord.js';
import { buildCommands } from '../src/commands/index.mjs';
import { createDispatcher } from '../src/commands/dispatch.mjs';
import { saveGuildConfig, deleteGuildConfig, defaultConfig } from '../src/config/store.mjs';
import { invalidate } from '../src/tracker/poll.mjs';
import { checkMessage, checkModal, walk } from './limits.mjs';

export const IDS = {
  bot: '900000000000000002',
  user: '900000000000000003',
  channel: '900000000000000010',   // #supplies — the bot can post here
  other: '900000000000000011',     // #alesi — and here
  locked: '900000000000000012',    // #locked — but not here
  role: '900000000000000020',      // @task-reminders, mentionable
  quietRole: '900000000000000021', // @officers, not mentionable
  panel: '920000000000000001',
};

const CALLBACK = { REPLY: 4, DEFERRED_REPLY: 5, DEFERRED_UPDATE: 6, UPDATE: 7, MODAL: 9 };
const EPHEMERAL = 1 << 6;
const IS_COMPONENTS_V2 = 1 << 15;

const BASIC = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks;

let counter = 0;
const nextId = () => String(930000000000000000n + BigInt(++counter));

const unknown = (what, code) => Object.assign(new Error(`Unknown ${what}`), { code, status: 404 });

/**
 * @param rulebook            the rulebook the commands are built from
 * @param config              starting config for the test server, over the defaults
 * @param canManage           whether the person clicking has Manage Server
 */
export async function createWorld(t, { rulebook, config = {}, canManage = true } = {}) {
  const guildId = String(940000000000000000n + BigInt(process.pid) * 1000n + BigInt(++counter));
  const client = new Client({ intents: [] });
  t.after(() => client.destroy());
  t.after(() => deleteGuildConfig(guildId));

  const requests = [];
  const errors = [];
  /** Messages the bot has posted to channels — the tracker's — by channel then id. */
  const posted = new Map();
  const channelMessages = (channelId) => {
    if (!posted.has(channelId)) posted.set(channelId, new Map());
    return posted.get(channelId);
  };
  const rawMessage = (id, channelId, body = {}) => ({
    id,
    channel_id: channelId,
    author: { id: IDS.bot, username: 'supply-bot', discriminator: '0', bot: true },
    content: body.content ?? '',
    timestamp: new Date().toISOString(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    mentions: [],
    mention_roles: [],
    attachments: [],
    embeds: body.embeds ?? [],
    components: body.components ?? [],
    flags: body.flags ?? 0,
    pinned: false,
    type: 0,
  });

  async function rest(method, route, options = {}) {
    // Round-tripped through JSON: what is recorded is what would be on the wire.
    const body = options.body === undefined ? undefined : JSON.parse(JSON.stringify(options.body));
    requests.push({ method, route, body });

    if (/^\/interactions\/\d+\/[^/]+\/callback$/.test(route)) return undefined;

    // discord.js percent-encodes the @ of @original.
    let m = route.match(/^\/webhooks\/\d+\/[^/]+\/messages\/(@original|%40original|\d+)$/);
    if (m) return method === 'delete' ? undefined : rawMessage(IDS.panel, IDS.channel, body);
    if (/^\/webhooks\/\d+\/[^/]+$/.test(route)) return rawMessage(nextId(), IDS.channel, body);

    m = route.match(/^\/channels\/(\d+)\/messages$/);
    if (m && method === 'post') {
      const message = rawMessage(nextId(), m[1], body);
      channelMessages(m[1]).set(message.id, message);
      return message;
    }
    m = route.match(/^\/channels\/(\d+)\/messages\/(\d+)$/);
    if (m) {
      const messages = channelMessages(m[1]);
      const existing = messages.get(m[2]);
      if (!existing) throw unknown('Message', 10008);
      if (method === 'delete') {
        messages.delete(m[2]);
        return undefined;
      }
      if (method === 'patch') Object.assign(existing, rawMessage(m[2], m[1], { ...existing, ...body }));
      return existing;
    }
    if (/^\/channels\/\d+$/.test(route)) throw unknown('Channel', 10003);

    throw new Error(`the test client was asked for something it does not know: ${method} ${route}`);
  }
  for (const method of ['get', 'post', 'patch', 'put', 'delete']) {
    client.rest[method] = (route, options) => rest(method, route, options);
  }

  client.user = new ClientUser(client, { id: IDS.bot, username: 'supply-bot', discriminator: '0', bot: true });
  const role = (id, name, mentionable, permissions = 0n) => ({
    id, name, permissions: String(permissions), position: 1, color: 0, hoist: false, managed: false, mentionable,
  });
  const channel = (id, name, overwrites = []) => ({
    id, name, type: ChannelType.GuildText, guild_id: guildId, position: 0, permission_overwrites: overwrites,
  });
  client.guilds._add({
    id: guildId,
    name: 'Test Server',
    owner_id: '900000000000000099',
    unavailable: false,
    roles: [
      { ...role(guildId, '@everyone', false, BASIC), position: 0 },
      role(IDS.role, 'task-reminders', true),
      role(IDS.quietRole, 'officers', false),
    ],
    channels: [
      channel(IDS.channel, 'supplies'),
      channel(IDS.other, 'alesi'),
      channel(IDS.locked, 'locked', [
        { id: guildId, type: 0, allow: '0', deny: String(PermissionFlagsBits.SendMessages) },
      ]),
    ],
    members: [{
      user: { id: IDS.bot, username: 'supply-bot', discriminator: '0', bot: true },
      roles: [], joined_at: new Date().toISOString(),
    }],
  });

  await saveGuildConfig(guildId, { ...defaultConfig(), ...config });
  // The tracker remembers what it last drew per server; a fresh server starts clean.
  invalidate(guildId);

  const commands = new Map(buildCommands(rulebook).map((c) => [c.data.name, c]));
  const dispatch = createDispatcher({
    commands,
    ctx: { rulebook },
    onError: (label, err) => errors.push(Object.assign(err, { during: label })),
  });

  const memberPermissions = BASIC | (canManage ? PermissionFlagsBits.ManageGuild : 0n);

  /** A raw interaction, as the gateway would send it, turned into discord.js's own object. */
  function interaction(extra) {
    const raw = {
      id: nextId(),
      application_id: IDS.bot,
      token: `token-${counter}`,
      version: 1,
      guild_id: guildId,
      channel_id: IDS.channel,
      channel: { id: IDS.channel, type: ChannelType.GuildText, guild_id: guildId, name: 'supplies' },
      member: {
        user: { id: IDS.user, username: 'tester', discriminator: '0' },
        roles: [], permissions: String(memberPermissions), joined_at: new Date().toISOString(),
      },
      app_permissions: String(BASIC),
      locale: 'en-US',
      guild_locale: 'en-US',
      entitlements: [],
      authorizing_integration_owners: { 0: guildId },
      context: 0,
      attachment_size_limit: 10485760,
      ...extra,
    };
    let built = null;
    client.once(Events.InteractionCreate, (i) => { built = i; });
    client.actions.InteractionCreate.handle(raw);
    assert.ok(built, 'discord.js did not build an interaction from that payload');
    return built;
  }

  /**
   * Run one interaction through the bot and report what it sent back.
   * Anything a handler throws fails the test: in production it would have been
   * swallowed into "That hit an error".
   */
  async function run(extra) {
    const from = requests.length;
    await dispatch(interaction(extra));
    if (errors.length) throw errors.shift();
    return requests.slice(from);
  }

  const world = {
    client, guildId, requests, posted, IDS,

    /** Put the server back to a known config, as if nothing had been clicked yet. */
    async reset(to = config) {
      await saveGuildConfig(guildId, { ...defaultConfig(), ...structuredClone(to) });
      invalidate(guildId);
      requests.length = 0;
      posted.clear();
      Object.assign(panel, { screen: null, form: null, side: [], history: [], last: null });
    },

    /**
     * Run a slash command and resolve to what it said back.
     *
     * `options` are a plain { name: value } map. A value that is one of this
     * server's channel or role ids is sent as that kind of option, with the
     * resolved data Discord would attach.
     */
    async say(name, sub = null, options = {}) {
      const guild = client.guilds.cache.get(guildId);
      const resolved = { channels: {}, roles: {} };
      const list = Object.entries(options).map(([key, value]) => {
        if (guild.channels.cache.has(value)) {
          resolved.channels[value] = {
            id: value, type: ChannelType.GuildText, name: guild.channels.cache.get(value).name, permissions: '0',
          };
          return { name: key, type: 7, value };
        }
        if (guild.roles.cache.has(value)) {
          const r = guild.roles.cache.get(value);
          resolved.roles[value] = {
            id: value, name: r.name, permissions: '0', position: 1, color: 0,
            hoist: false, managed: false, mentionable: r.mentionable,
          };
          return { name: key, type: 8, value };
        }
        return { name: key, type: typeof value === 'number' ? 4 : 3, value };
      });
      const sent = await run({
        type: InteractionType.ApplicationCommand,
        data: {
          id: nextId(), name, type: 1, resolved,
          options: sub ? [{ name: sub, type: 1, options: list }] : list,
        },
      });
      const replies = sent
        .filter((r) => r.route.endsWith('/callback') || (r.route.includes('/webhooks/') && r.method !== 'get'))
        .map((r) => r.body?.data ?? r.body)
        .filter((body) => body && (body.content || body.embeds?.length || body.components?.length));
      for (const body of replies) checkMessage(body, `/${name}${sub ? ` ${sub}` : ''}`);
      return { sent, replies, text: replies.map((b) => b.content ?? '').join('\n') };
    },

    /** Run a slash command for its raw requests. */
    command(name, { sub = null, options = [] } = {}) {
      return run({
        type: InteractionType.ApplicationCommand,
        data: {
          id: nextId(), name, type: 1,
          options: sub ? [{ name: sub, type: 1, options }] : options,
        },
      });
    },

    panel: null,
  };

  // --- the panel, as a person would use it ---------------------------------

  const panel = {
    /** The screen showing now: the message body as it went out. */
    screen: null,
    /** The form open now, if a click opened one. */
    form: null,
    /** Other messages a click produced — the storage picker lives in its own. */
    side: [],
    /** Every screen and form seen, in order. */
    history: [],

    get all() { return walk(this.screen?.components ?? []); },
    get text() { return this.all.filter((c) => c.type === ComponentType.TextDisplay).map((c) => c.content).join('\n'); },
    get ids() { return this.all.map((c) => c.custom_id).filter(Boolean); },
    find(customId) { return this.all.find((c) => c.custom_id === customId) ?? null; },
    /** The title line of the screen, without the markdown. */
    get title() { return this.text.match(/^## (.+)$/m)?.[1] ?? '(untitled)'; },

    /** Take in whatever one interaction produced. */
    absorb(sent, { sideAllowed = false } = {}) {
      this.form = null;
      const callbacks = sent.filter((r) => r.route.endsWith('/callback'));
      assert.equal(callbacks.length, 1, `expected exactly one answer to the interaction, got ${callbacks.length}`);
      const { type, data } = callbacks[0].body;
      const edit = sent.findLast((r) => r.method === 'patch' && r.route.includes('/webhooks/'));

      if (type === CALLBACK.MODAL) {
        checkModal(data, `form ${data.custom_id}`);
        this.form = data;
        this.history.push({ kind: 'form', id: data.custom_id, body: data });
        return { kind: 'form', body: data };
      }
      if (type === CALLBACK.UPDATE || type === CALLBACK.DEFERRED_UPDATE) {
        const body = type === CALLBACK.UPDATE ? data : edit?.body;
        assert.ok(body, 'the click was acknowledged but the panel was never redrawn');
        checkMessage(body, `screen after ${this.last ?? 'opening'}`);
        this.screen = body;
        this.history.push({ kind: 'screen', title: this.title, body });
        return { kind: 'screen', body };
      }
      if (type === CALLBACK.REPLY || type === CALLBACK.DEFERRED_REPLY) {
        const body = type === CALLBACK.REPLY ? data : edit?.body;
        assert.ok(body, 'a reply was promised and never sent');
        assert.ok(sideAllowed, `the panel answered ${this.last} with a new message instead of redrawing: ${JSON.stringify(body).slice(0, 200)}`);
        checkMessage(body, `message after ${this.last}`);
        this.side.push(body);
        return { kind: 'side', body };
      }
      return assert.fail(`unexpected interaction answer type ${type}`);
    },

    /** Run /settings. */
    async open() {
      const sent = await world.command('settings');
      const callback = sent.find((r) => r.route.endsWith('/callback'));
      assert.equal(callback?.body.type, CALLBACK.REPLY, '/settings should answer with a message');
      const body = callback.body.data;
      assert.ok(body.flags & EPHEMERAL, 'the panel must be visible only to whoever opened it');
      assert.ok(body.flags & IS_COMPONENTS_V2, 'the panel uses the newer layout and must say so');
      checkMessage(body, '/settings');
      this.screen = body;
      this.form = null;
      this.history.push({ kind: 'screen', title: this.title, body });
      return this;
    },

    /**
     * Drive some other message the bot sent — the prompt `/traveler add` replies
     * with, say — with the same click, choose and submit.
     */
    adopt(body) {
      checkMessage(body, 'adopted message');
      Object.assign(this, { screen: body, form: null, last: null });
      return this;
    },

    message() {
      return rawMessage(IDS.panel, IDS.channel, { ...this.screen, flags: (this.screen.flags ?? 0) | EPHEMERAL });
    },

    /** Press a button. It has to be on screen and enabled, as it would for a person. */
    async click(customId, options) {
      const button = this.find(customId);
      assert.ok(button, `no "${customId}" on the ${this.title} screen — it has: ${this.ids.join(', ')}`);
      assert.equal(button.type, ComponentType.Button, `"${customId}" is not a button`);
      assert.ok(!button.disabled, `"${customId}" (${button.label}) is disabled on the ${this.title} screen`);
      this.last = `clicking "${button.label}"`;
      return this.absorb(await run({
        type: InteractionType.MessageComponent,
        message: this.message(),
        data: { custom_id: customId, component_type: ComponentType.Button },
      }), options);
    },

    /** Pick from a menu. Text menus only accept what they list; channel and role menus take ids. */
    async choose(customId, values, options) {
      const select = this.find(customId);
      assert.ok(select, `no "${customId}" on the ${this.title} screen — it has: ${this.ids.join(', ')}`);
      values = [].concat(values);
      const data = { custom_id: customId, component_type: select.type, values };

      if (select.type === ComponentType.StringSelect) {
        const known = new Set(select.options.map((o) => o.value));
        for (const v of values) assert.ok(known.has(v), `"${v}" is not an option of ${customId}: ${[...known].join(', ')}`);
        assert.ok(values.length >= (select.min_values ?? 1), `${customId} needs at least ${select.min_values ?? 1} picked`);
        assert.ok(values.length <= (select.max_values ?? 1), `${customId} allows at most ${select.max_values ?? 1} picked`);
      } else if (select.type === ComponentType.ChannelSelect) {
        const guild = client.guilds.cache.get(guildId);
        data.resolved = {
          channels: Object.fromEntries(values.map((id) => [id, {
            id, type: ChannelType.GuildText, name: guild.channels.cache.get(id)?.name ?? 'gone', permissions: '0',
          }])),
        };
      } else if (select.type === ComponentType.RoleSelect) {
        const guild = client.guilds.cache.get(guildId);
        data.resolved = {
          roles: Object.fromEntries(values.map((id) => {
            const r = guild.roles.cache.get(id);
            return [id, {
              id, name: r?.name ?? 'gone', permissions: '0', position: 1, color: 0,
              hoist: false, managed: false, mentionable: r?.mentionable ?? false,
            }];
          })),
        };
      } else {
        assert.fail(`"${customId}" is not a menu`);
      }
      this.last = `choosing ${values.join(', ') || 'nothing'} in ${customId}`;
      return this.absorb(await run({ type: InteractionType.MessageComponent, message: this.message(), data }), options);
    },

    /**
     * Submit the open form. Fields not mentioned keep what they were pre-filled
     * with, as they would if a person left them alone.
     */
    async submit(values = {}, options) {
      assert.ok(this.form, 'no form is open');
      const form = this.form;
      // A field is a Label wrapping a text input, or — the older shape — a row holding one.
      const inputOf = (top) => (top.type === ComponentType.Label ? top.component : top.components[0]);
      const fields = form.components.map(inputOf);
      for (const id of Object.keys(values)) {
        assert.ok(fields.some((f) => f.custom_id === id), `the form has no field "${id}": ${fields.map((f) => f.custom_id).join(', ')}`);
      }
      const components = form.components.map((top, i) => {
        const f = inputOf(top);
        const value = String(values[f.custom_id] ?? f.value ?? '');
        // Discord's own form would not let these through, so neither does this.
        if (f.required !== false) assert.ok(value.length >= 1, `field "${f.custom_id}" is required`);
        if (value.length) assert.ok(value.length >= (f.min_length ?? 0), `field "${f.custom_id}" needs ${f.min_length} characters`);
        assert.ok(value.length <= (f.max_length ?? 4000), `"${value}" is too long for field "${f.custom_id}" (max ${f.max_length})`);
        // What comes back mirrors the shape that was sent.
        const input = { type: ComponentType.TextInput, id: i * 2 + 2, custom_id: f.custom_id, value };
        return top.type === ComponentType.Label
          ? { type: ComponentType.Label, id: i * 2 + 1, component: input }
          : { type: ComponentType.ActionRow, id: i * 2 + 1, components: [input] };
      });
      this.last = `submitting ${form.custom_id}`;
      return this.absorb(await run({
        type: InteractionType.ModalSubmit,
        message: this.message(),
        data: { custom_id: form.custom_id, components },
      }), options);
    },
  };

  world.panel = panel;
  return world;
}

/** Replace the network for a test, so nothing here ever reaches a real server. */
export function offline(t) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('fetch failed (tests run offline)'); };
  t.after(() => { globalThis.fetch = real; });
}

/**
 * Answer bitjita's API from a table of paths, so a storage lookup can be
 * followed all the way through without a network. A path not in the table is a
 * 404, which is what bitjita itself says for something it does not have.
 *
 * @returns the paths that were asked for, in order
 */
export function bitjita(t, routes) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    asked.push(pathname);
    const body = routes[pathname];
    return body === undefined
      ? { status: 404, ok: false, json: async () => null }
      : { status: 200, ok: true, json: async () => body };
  };
  t.after(() => { globalThis.fetch = real; });
  return asked;
}
