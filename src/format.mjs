/**
 * Small text helpers shared by the slash commands and the settings panel.
 */

/**
 * A whole number of zero or more from something a person typed, or null.
 *
 * Commas, spaces and underscores are forgiven — "25,000" is how people write
 * it. Everything else is refused rather than coerced: `Number('')` is 0 and
 * `Number('1e3')` is 1000, and neither is what someone who typed that meant.
 */
export function parseWhole(raw) {
  const text = String(raw ?? '').replace(/[,_\s]/g, '');
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
}

/** 1 thing, 2 things. */
export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Thousands separators, the same for every server whatever the host's locale. */
export function withCommas(n) {
  return Number(n).toLocaleString('en-US');
}

/**
 * As many lines as fit in `room` characters, each on its own line, ending with
 * "…and N more" when some had to be left out.
 *
 * The closing line is written after the list stops, so the list has to stop
 * early enough to leave room for it — which is why each line reserves space
 * for the note that would follow if it were the last one shown.
 */
export function fitLines(lines, room) {
  const overflow = (hidden) => `\n…and ${hidden} more`;
  let out = '';
  let listed = 0;
  for (const line of lines) {
    const remaining = lines.length - listed - 1;
    const reserve = remaining ? overflow(remaining).length : 0;
    if (out.length + 1 + line.length + reserve > room) break;
    out += `\n${line}`;
    listed++;
  }
  if (listed < lines.length) out += overflow(lines.length - listed);
  return out;
}
