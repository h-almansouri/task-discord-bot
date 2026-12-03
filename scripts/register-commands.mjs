#!/usr/bin/env node
/**
 * Register slash commands with Discord, for every server the bot is in and
 * every server it is added to later.
 *
 *   npm run commands
 *
 * Run it once, and again whenever a command's shape changes. It also removes
 * the server-specific copies that older versions of this script created when
 * they registered to a single server — left alone, those show up twice.
 */
import 'dotenv/config';
import { REST } from 'discord.js';
import { loadRulebook } from '../src/rulebook/load.mjs';
import { buildCommands } from '../src/commands/index.mjs';
import { registerGlobal, clearGuildCopies } from '../src/commands/register.mjs';

const { DISCORD_TOKEN: token, DISCORD_CLIENT_ID: clientId } = process.env;

const missing = [
  !token && 'DISCORD_TOKEN',
  !clientId && 'DISCORD_CLIENT_ID',
].filter(Boolean);
if (missing.length) {
  console.error(`Missing in .env: ${missing.join(', ')}`);
  console.error('Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const rulebook = await loadRulebook();
const body = buildCommands(rulebook).map((c) => c.data.toJSON());
const rest = new REST({ version: '10' }).setToken(token);

let registered;
try {
  registered = await registerGlobal(rest, clientId, body);
} catch (err) {
  console.error('Registration failed:', err.message);
  if (err.status === 401) console.error('Unauthorized — DISCORD_TOKEN looks wrong. Regenerate it in the Developer Portal.');
  process.exit(1);
}
console.log(`registered ${registered.length} command(s) for every server:`);
for (const c of registered) console.log(`  /${c.name} — ${c.description}`);

// From here the commands are registered. A failure below only means old copies
// may linger, so it warns rather than failing the run.
try {
  const { guilds, cleared, failed } = await clearGuildCopies(rest, clientId);
  console.log(`\nthe bot is in ${guilds.length} server(s): ${guilds.map((g) => g.name).join(', ') || '(none yet)'}`);
  for (const { guild, count } of cleared) {
    console.log(`  removed ${count} old server-only cop${count === 1 ? 'y' : 'ies'} from ${guild.name}`);
  }
  for (const { guild, error } of failed) {
    console.warn(`  could not check ${guild.name} for old copies: ${error}`);
  }
} catch (err) {
  console.warn(`\nCould not check for old server-only copies: ${err.message}`);
  console.warn('The commands are registered. If a server lists each one twice, run this again.');
}

console.log('\nIf a server doesn\'t list them straight away, restart Discord (Ctrl+R) to refresh its command list.');
if (process.env.DISCORD_GUILD_ID) {
  console.log('Note: DISCORD_GUILD_ID is no longer used — commands go to every server. You can delete that line from .env.');
}
