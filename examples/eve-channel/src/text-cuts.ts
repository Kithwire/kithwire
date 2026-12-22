// Every cut is made on code points: the gateway's JSON Schema maxLength
// counts them, and a cut inside a surrogate pair would send a lone surrogate.

export const codePointLength = (value: string) => Array.from(value).length;

/** Keep the newest `cap` code points; the head is what scrolled away. */
export function truncateHead(value: string, cap: number): string {
  const points = Array.from(value);
  return points.length <= cap
    ? value
    : `…${points.slice(points.length - cap + 1).join("")}`;
}

/** Keep the first `cap` code points. */
export function truncateTail(value: string, cap: number): string {
  const points = Array.from(value);
  return points.length <= cap ? value : `${points.slice(0, cap - 1).join("")}…`;
}

/** Split into parts of at most `size` code points, never inside a character. */
export function chunk(value: string, size: number): string[] {
  const points = Array.from(value);
  const chunks: string[] = [];
  for (let i = 0; i < points.length; i += size) {
    chunks.push(points.slice(i, i + size).join(""));
  }
  return chunks;
}

export const jsonByteLength = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).length;
