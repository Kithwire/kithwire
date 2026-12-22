// A lone UTF-16 surrogate (what String.prototype.isWellFormed rejects). JSON
// escapes such as "\ud800" produce one; relayed, it breaks strict JSON
// decoders such as the native SDKs', so neither end accepts it.
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True when every string in the value, keys included, is well-formed UTF-16. */
export function isWellFormedText(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === "string") {
      if (LONE_SURROGATE.test(next)) return false;
    } else if (Array.isArray(next)) pending.push(...next);
    else if (next !== null && typeof next === "object")
      for (const [key, item] of Object.entries(next)) pending.push(key, item);
  }
  return true;
}
