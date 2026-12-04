/**
 * Webhook bodies (GitHub's especially) are mostly API links and ids no bot reads; dropping them keeps a
 * batch of events within the bot's context instead of spending it on URLs.
 */
const NOISE_KEY = /(^|_)(url|node_id|gravatar_id)$|^_links$/;
const MAX_EVENT_CHARS = 6_000;

function prune(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.map((v) => prune(v, depth + 1));
  if (!value || typeof value !== "object") return value;
  if (depth > 6) return "[…]";
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k, v]) => !NOISE_KEY.test(k) && v !== null && v !== "")
      .map(([k, v]) => [k, prune(v, depth + 1)]),
  );
}

/** The event as compact text a bot can read: JSON without link noise, clipped to a fixed size. */
export function compactPayload(body: unknown): string {
  const text = typeof body === "string" ? body : JSON.stringify(prune(body));
  return text.length > MAX_EVENT_CHARS ? `${text.slice(0, MAX_EVENT_CHARS)}…[recortado]` : text;
}
