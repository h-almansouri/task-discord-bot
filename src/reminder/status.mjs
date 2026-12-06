/**
 * What is worth telling someone about the reroll reminder as it stands.
 *
 * `/config reminder` and the settings panel both need to say the same two
 * things — "this will not actually notify anyone" and "here is when it next
 * fires" — so the facts are worked out once here and each caller words them.
 */
import { PermissionFlagsBits } from 'discord.js';
import { sanitizeHours } from './rotation.mjs';
import { currentRotation } from './poll.mjs';

/**
 * Ways the ping would post and still reach nobody.
 *
 * `given` carries a role or channel the caller already holds, which saves a
 * cache lookup and covers a channel picked a moment ago.
 */
export function reminderProblems(guild, config, given = {}) {
  const reminder = config.reminder ?? {};
  const channelId = reminder.channelId ?? config.channelId ?? null;
  const role = given.role ?? (reminder.roleId ? guild?.roles?.cache.get(reminder.roleId) : null);
  const channel = given.channel ?? (channelId ? guild?.channels?.cache.get(channelId) : null);

  // A non-mentionable role posts fine but notifies nobody, unless the bot may
  // force mentions in that channel. Worth knowing now rather than at 3am on
  // reroll day.
  const canForce = Boolean(channel?.permissionsFor?.(guild?.members?.me)
    ?.has(PermissionFlagsBits.MentionEveryone));

  return {
    channelId,
    noChannel: !channelId,
    unmentionable: Boolean(role && !role.mentionable && !canForce),
  };
}

/**
 * When the next ping lands, or null if the reroll clock has not been read yet.
 *
 * `state` is 'announced' when this rotation was already pinged, 'due' when the
 * window is already open, and 'scheduled' otherwise.
 */
export function reminderTiming(config, nowMs = Date.now()) {
  const rotation = currentRotation();
  if (!rotation || rotation.atMs <= nowMs) return null;

  const hours = sanitizeHours(config.reminder?.hoursBefore);
  const pingUnix = Math.floor((rotation.atMs - hours * 3_600_000) / 1000);
  return {
    unix: Math.floor(rotation.atMs / 1000),
    pingUnix,
    state: config.reminder?.announcedFor === rotation.micros ? 'announced'
      : pingUnix * 1000 <= nowMs ? 'due'
        : 'scheduled',
  };
}
