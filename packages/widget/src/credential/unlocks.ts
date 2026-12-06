/**
 * What a valid 0x04 proof unlocks, when the server says. Read from the
 * `GET /api/capabilities` envelope, tolerantly: the field is optional and
 * staging-only for now, so its absence, or any shape this does not know,
 * reads as "the server listed nothing" and the receipt says "Nothing yet".
 *
 * Accepted, at the envelope's top level or under `features`:
 *
 *     "erc8262": { "unlocks": ["Private settlement", { "label": "Verified fee" }] }
 *
 * Entries that are not a non-empty string or an object with a string `label`
 * are dropped; labels are trimmed, capped at `MAX_LABEL` characters and at
 * `MAX_UNLOCKS` entries, so a server typo cannot flood the panel.
 */

const MAX_UNLOCKS = 6;
const MAX_LABEL = 48;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function unlockLabel(entry: unknown): string | null {
  const raw = typeof entry === "string" ? entry : isRecord(entry) ? entry.label : undefined;
  if (typeof raw !== "string") return null;
  const label = raw.trim();
  if (label === "") return null;
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 3)}...` : label;
}

function unlocksIn(scope: unknown): readonly string[] | null {
  if (!isRecord(scope) || !isRecord(scope.erc8262)) return null;
  const { unlocks } = scope.erc8262;
  if (!Array.isArray(unlocks)) return null;
  return unlocks
    .map(unlockLabel)
    .filter((label): label is string => label !== null)
    .slice(0, MAX_UNLOCKS);
}

/** The labels the envelope lists, or null when it lists none. */
export function parseCredentialUnlocks(envelope: unknown): readonly string[] | null {
  const listed =
    unlocksIn(envelope) ?? (isRecord(envelope) ? unlocksIn(envelope.features) : null) ?? null;
  return listed !== null && listed.length > 0 ? listed : null;
}
