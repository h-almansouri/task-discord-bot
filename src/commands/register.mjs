/**
 * Registering slash commands with Discord.
 *
 * Commands are registered globally: one registration covers every server the
 * bot is in and every server it joins later. They used to be registered to a
 * single named server, which left every other server with no commands at all.
 */
import { Routes } from 'discord.js';

/** Discord returns at most this many guilds per page. */
const GUILD_PAGE_SIZE = 200;

/** Replace the bot's global command set. Resolves to the commands as Discord stored them. */
export function registerGlobal(rest, clientId, body) {
  return rest.put(Routes.applicationCommands(clientId), { body });
}

/** Every guild the bot is in, following pages until a short one. */
export async function listGuilds(rest) {
  const guilds = [];
  for (;;) {
    const query = new URLSearchParams({ limit: String(GUILD_PAGE_SIZE) });
    if (guilds.length) query.set('after', guilds.at(-1).id);
    const page = await rest.get(Routes.userGuilds(), { query });
    guilds.push(...page);
    if (page.length < GUILD_PAGE_SIZE) return guilds;
  }
}

/**
 * Remove server-specific copies of the commands.
 *
 * To Discord a global command and a server's own command of the same name are
 * two commands, so a server still holding copies lists every command twice.
 * Call this only once the global set is in place — until then the copies are
 * the only commands that server has.
 *
 * A server that can't be checked is reported rather than thrown, so one bad
 * server doesn't leave the rest showing duplicates. It costs a request per
 * server, which suits a bot in a handful of them.
 */
export async function clearGuildCopies(rest, clientId) {
  const guilds = await listGuilds(rest);
  const cleared = [];
  const failed = [];
  for (const guild of guilds) {
    const route = Routes.applicationGuildCommands(clientId, guild.id);
    try {
      const copies = await rest.get(route);
      if (!copies.length) continue;
      await rest.put(route, { body: [] });
      cleared.push({ guild, count: copies.length });
    } catch (err) {
      failed.push({ guild, error: err.message });
    }
  }
  return { guilds, cleared, failed };
}
