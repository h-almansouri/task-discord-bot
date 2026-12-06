/**
 * Custom ids for the settings panel.
 *
 * The panel keeps no state of its own. Everything a click needs is in the id of
 * the thing clicked, and every screen is redrawn from the saved config. That is
 * what lets a panel opened before a restart keep working after it: the bot has
 * to be restarted to pick up every update, and anything held in memory is gone
 * by then — which is how the storage picker ends up saying "that picker expired".
 */
export const PREFIX = 'set';

/** Stands in for a traveler's name where a setting applies to everyone. */
export const EVERYONE = '*';

/** Discord's cap on a custom id. */
export const ID_LIMIT = 100;

const SEPARATOR = '|';

// Traveler and family names are carried inside ids. None contains the
// separator today, but they come from game data, so escape it rather than
// trust that it never will.
const escape = (part) => String(part).replace(/%/g, '%25').replace(/\|/g, '%7C');
const unescape = (part) => part.replace(/%7C/g, '|').replace(/%25/g, '%');

/** Build a custom id: an action and whatever it needs to act on. */
export function cid(action, ...args) {
  const id = [PREFIX, action, ...args.map(escape)].join(SEPARATOR);
  if (id.length > ID_LIMIT) {
    throw new RangeError(`custom id is ${id.length} characters, over Discord's ${ID_LIMIT}: ${id}`);
  }
  return id;
}

/** Take a custom id apart again. */
export function parse(customId) {
  const [prefix, action = '', ...args] = String(customId).split(SEPARATOR);
  return { prefix, action, args: args.map(unescape) };
}
