import test from 'node:test';
import assert from 'node:assert/strict';
import { registerGlobal, listGuilds, clearGuildCopies } from '../src/commands/register.mjs';

const APP = 'app-1';
const GLOBAL = `/applications/${APP}/commands`;
const guildRoute = (id) => `/applications/${APP}/guilds/${id}/commands`;

/**
 * A stand-in for discord.js's REST client, holding just enough of Discord's
 * state to register against: the guilds the bot is in, each guild's own copies
 * of the commands, and the global set.
 */
function fakeRest({ guilds = [], copies = {}, unreachable = [] } = {}) {
  const state = { global: null, copies: structuredClone(copies) };
  const writes = [];
  const pages = [];
  const guildIn = (route) => {
    const id = route.split('/')[4];
    if (unreachable.includes(id)) throw new Error('Missing Access');
    return id;
  };
  return {
    state,
    writes,
    pages,
    async get(route, { query } = {}) {
      if (route === '/users/@me/guilds') {
        const after = query.get('after');
        pages.push(after);
        const from = after ? guilds.findIndex((g) => g.id === after) + 1 : 0;
        return guilds.slice(from, from + Number(query.get('limit')));
      }
      return state.copies[guildIn(route)] ?? [];
    },
    async put(route, { body }) {
      writes.push(route);
      if (route === GLOBAL) state.global = body;
      else state.copies[guildIn(route)] = body;
      return body;
    },
  };
}

const serversNamed = (...names) => names.map((name, i) => ({ id: `g${i + 1}`, name }));

test('registering replaces the global command set, not one server\'s', async () => {
  const rest = fakeRest();
  const body = [{ name: 'ping' }, { name: 'setup' }];

  const stored = await registerGlobal(rest, APP, body);

  assert.deepEqual(rest.writes, [GLOBAL]);
  assert.deepEqual(rest.state.global, body);
  assert.deepEqual(stored, body);
});

test('old server-only copies are removed, and only where they exist', async () => {
  const guilds = serversNamed('Old', 'New');
  const rest = fakeRest({ guilds, copies: { g1: [{ name: 'ping' }, { name: 'setup' }] } });

  const r = await clearGuildCopies(rest, APP);

  assert.deepEqual(rest.state.copies.g1, [], 'the copies are still there, so commands would show twice');
  assert.deepEqual(rest.writes, [guildRoute('g1')], 'a server with no copies was written to');
  assert.deepEqual(r.cleared, [{ guild: guilds[0], count: 2 }]);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.guilds, guilds);
});

test('a server that cannot be checked does not stop the others', async () => {
  const guilds = serversNamed('Locked', 'Old');
  const rest = fakeRest({ guilds, copies: { g2: [{ name: 'ping' }] }, unreachable: ['g1'] });

  const r = await clearGuildCopies(rest, APP);

  assert.deepEqual(r.failed, [{ guild: guilds[0], error: 'Missing Access' }]);
  assert.deepEqual(r.cleared, [{ guild: guilds[1], count: 1 }]);
  assert.deepEqual(rest.state.copies.g2, []);
});

test('listing servers follows pages past Discord\'s 200-per-page cap', async () => {
  const guilds = Array.from({ length: 201 }, (_, i) => ({ id: `g${i}`, name: `Server ${i}` }));
  const rest = fakeRest({ guilds });

  assert.deepEqual(await listGuilds(rest), guilds);
  assert.deepEqual(rest.pages, [null, 'g199'], 'the second page should start after the last guild of the first');
});

test('a full final page ends the listing instead of looping', async () => {
  const guilds = Array.from({ length: 200 }, (_, i) => ({ id: `g${i}`, name: `Server ${i}` }));
  const rest = fakeRest({ guilds });

  assert.equal((await listGuilds(rest)).length, 200);
  assert.deepEqual(rest.pages, [null, 'g199']);
});
