/**
 * The relay client: where it looks, and what it does when a relay says no.
 *
 * It had no tests of its own, and in November 2026 the game moved to databases
 * with new names. Both relays started refusing the old one, the weekly reroll
 * reminder stopped reading its clock, and it took three weeks and an unrelated
 * question for anyone to notice. The network is stood in for here. The values
 * are the reroll clock as region 12 gave it on 2026-12-06; the text around them
 * is rebuilt in each relay's own shape.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RELAYS, databaseName, fetchSchema, readTables } from '../src/relay/client.mjs';
import { rotationFromRows } from '../src/reminder/rotation.mjs';

const TIMER = 'traveler_task_loop_timer';
const TIMER_SCHEMA = {
  tables: [{ name: TIMER, product_type_ref: 0 }],
  typespace: { types: [{ Product: { elements: [{ name: { some: 'scheduled_id' } }, { name: { some: 'scheduled_at' } }] } }] },
};
/** One table's rows wrapped the way a relay sends its first snapshot. */
const snapshotOf = (...rows) => JSON.stringify({
  InitialSubscription: {
    database_update: { tables: [{ table_name: TIMER, num_rows: rows.length, updates: [{ deletes: [], inserts: rows }] }] },
    request_id: 1,
  },
});
// One moment in both encodings: positional from one relay, named from the other.
const BITJITA_ROW = '[8,[1,[1796828993476198]]]';
const SYNC_ROW = '{"scheduled_id":8,"scheduled_at":[1,{"__timestamp_micros_since_unix_epoch__":1796828993476198}]}';

/**
 * Stand in for the network: `answers` maps a relay's host to what its schema
 * request returns (an HTTP status, or a schema object) and the snapshot its
 * socket sends.
 */
function network(t, answers) {
  const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  t.after(() => Object.assign(globalThis, real));
  const seen = { schemas: [], sockets: [], subscriptions: [] };
  const answerFor = (url) => answers[new URL(url).hostname] ?? {};

  globalThis.fetch = async (url) => {
    seen.schemas.push(String(url));
    const { schema = 500 } = answerFor(url);
    return typeof schema === 'number'
      ? { ok: schema >= 200 && schema < 300, status: schema, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => schema };
  };

  globalThis.WebSocket = class {
    constructor(url, protocols) {
      seen.sockets.push({ url: String(url), protocols });
      this.url = String(url);
      this.listeners = {};
      queueMicrotask(() => this.emit('open'));
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    emit(type, event = {}) { for (const fn of this.listeners[type] ?? []) fn(event); }
    send(text) {
      seen.subscriptions.push(JSON.parse(text));
      queueMicrotask(() => {
        // Something else always arrives first; the client has to wait past it.
        this.emit('message', { data: '{"IdentityToken":{"identity":"x"}}' });
        this.emit('message', { data: answerFor(this.url).snapshot });
      });
    }
    close() {}
  };
  return seen;
}

test('the relays are asked for the database by the name the game uses now', () => {
  assert.equal(databaseName(12), 'idc-12');
  const [bitjita, sync] = RELAYS;
  assert.equal(bitjita.http(12), 'https://relay.bitjita.com/v1/database/idc-12');
  assert.equal(bitjita.ws(12), 'wss://relay.bitjita.com/v1/database/idc-12');
  // This relay gives each region a port of its own.
  assert.equal(sync.http(7), 'https://relay.bitcraftsync.app:3007/v1/database/idc-7');
  assert.equal(sync.ws(19), 'wss://relay.bitcraftsync.app:3019/v1/database/idc-19');
});

test('nothing still asks for the name the relays dropped', () => {
  for (const relay of RELAYS) {
    for (const url of [relay.http(12), relay.ws(12)]) assert.doesNotMatch(url, /bitcraft-live/);
  }
});

test('the reroll clock is read from the first relay, as that relay encodes it', async (t) => {
  const seen = network(t, { 'relay.bitjita.com': { schema: TIMER_SCHEMA, snapshot: snapshotOf(BITJITA_ROW) } });
  const { relay, tables } = await readTables([TIMER], { backoffMs: 0 });

  assert.equal(relay, 'bitjita');
  assert.deepEqual(seen.schemas, ['https://relay.bitjita.com/v1/database/idc-12/schema?version=9']);
  assert.equal(seen.sockets[0].url, 'wss://relay.bitjita.com/v1/database/idc-12/subscribe?compression=None');
  assert.deepEqual(seen.sockets[0].protocols, ['v1.json.spacetimedb']);
  assert.deepEqual(seen.subscriptions[0].Subscribe.query_strings, [`SELECT * FROM ${TIMER}`]);

  // Sixteen digits: kept as a string, or JSON would be free to round it.
  assert.deepEqual(tables[TIMER], [{ scheduled_id: 8, scheduled_at: [1, ['1796828993476198']] }]);
  assert.equal(new Date(rotationFromRows(tables[TIMER]).atMs).toISOString(), '2026-12-09T15:09:53.476Z');
});

test('a relay that has dropped the database is passed over for one that has it', async (t) => {
  const seen = network(t, {
    'relay.bitjita.com': { schema: 404 },
    'relay.bitcraftsync.app': { schema: TIMER_SCHEMA, snapshot: snapshotOf(SYNC_ROW) },
  });
  const log = [];
  const { relay, tables } = await readTables([TIMER], { backoffMs: 0, onLog: (line) => log.push(line) });

  assert.equal(relay, 'bitcraftsync');
  assert.equal(seen.sockets.length, 1, 'no socket should be opened to a relay whose schema request failed');
  assert.equal(seen.sockets[0].url, 'wss://relay.bitcraftsync.app:3012/v1/database/idc-12/subscribe?compression=None');
  assert.ok(log.some((line) => /bitjita failed — no database called idc-12/.test(line)), log.join('\n'));

  // The other encoding of the same moment reads as the same moment.
  assert.equal(rotationFromRows(tables[TIMER]).micros, '1796828993476198');
  assert.equal(new Date(rotationFromRows(tables[TIMER]).atMs).toISOString(), '2026-12-09T15:09:53.476Z');
});

test('when every relay has dropped the database, the error says that — not "unreachable"', async (t) => {
  // Exactly what both relays answered for the old name: 404 from one, 410 from the other.
  network(t, { 'relay.bitjita.com': { schema: 404 }, 'relay.bitcraftsync.app': { schema: 410 } });
  await assert.rejects(readTables([TIMER], { backoffMs: 0 }), (err) => {
    assert.match(err.message, /^all relays failed:/);
    assert.match(err.message, /bitjita: no database called idc-12 on bitjita \(HTTP 404\) — has the game renamed it\?/);
    assert.match(err.message, /bitcraftsync: no database called idc-12 on bitcraftsync \(HTTP 410\) — has the game renamed it\?/);
    return true;
  });
});

test('a relay that is merely having a bad moment is still reported as that', async (t) => {
  network(t, { 'relay.bitjita.com': { schema: 502 }, 'relay.bitcraftsync.app': { schema: 503 } });
  await assert.rejects(readTables([TIMER], { backoffMs: 0 }), (err) => {
    assert.match(err.message, /bitjita: schema 502 from bitjita/);
    assert.match(err.message, /bitcraftsync: schema 503 from bitcraftsync/);
    assert.doesNotMatch(err.message, /renamed/);
    return true;
  });
});

test('fetchSchema names the database from the address it actually asked', async (t) => {
  network(t, { 'example.test': { schema: 404 } });
  const relay = { name: 'elsewhere', http: (region) => `https://example.test/v1/database/some-other-name-${region}` };
  await assert.rejects(fetchSchema(relay, 3), /no database called some-other-name-3 on elsewhere \(HTTP 404\)/);
});

test('another region is asked for by its own name and port', async (t) => {
  const seen = network(t, {
    'relay.bitjita.com': { schema: 503 },
    'relay.bitcraftsync.app': { schema: TIMER_SCHEMA, snapshot: snapshotOf(SYNC_ROW) },
  });
  await readTables([TIMER], { region: 7, backoffMs: 0 });
  assert.deepEqual(seen.schemas, [
    'https://relay.bitjita.com/v1/database/idc-7/schema?version=9',
    'https://relay.bitcraftsync.app:3007/v1/database/idc-7/schema?version=9',
  ]);
});
