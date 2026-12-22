const HEX_GROUP = /^[0-9a-f]{1,4}$/;
const OCTET = /^(0|[1-9]\d{0,2})$/;

/** The two groups of a dotted IPv4 tail, or undefined when it is not one. */
function ipv4Groups(text: string): number[] | undefined {
  const octets = text.split(".");
  if (octets.length !== 4) return undefined;
  const values: number[] = [];
  for (const octet of octets) {
    if (!OCTET.test(octet) || Number(octet) > 255) return undefined;
    values.push(Number(octet));
  }
  const [a = 0, b = 0, c = 0, d = 0] = values;
  return [(a << 8) | b, (c << 8) | d];
}

/** The 16-bit groups a run of `:`-separated pieces spells. */
function groupsOf(text: string, last: boolean): number[] | undefined {
  if (text === "") return [];
  const pieces = text.split(":");
  const groups: number[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (last && index === pieces.length - 1 && piece.includes(".")) {
      const tail = ipv4Groups(piece);
      if (!tail) return undefined;
      groups.push(...tail);
    } else if (HEX_GROUP.test(piece)) groups.push(Number.parseInt(piece, 16));
    else return undefined;
  }
  return groups;
}

/** The eight groups of an IPv6 address, or undefined when it is not one. */
function parse(address: string): number[] | undefined {
  const halves = address.split("::");
  if (halves.length > 2) return undefined;
  if (halves.length === 1) {
    const groups = groupsOf(address, true);
    return groups?.length === 8 ? groups : undefined;
  }
  const head = groupsOf(halves[0] ?? "", false);
  const tail = groupsOf(halves[1] ?? "", true);
  if (!head || !tail || head.length + tail.length > 7) return undefined;
  const zeros = new Array<number>(8 - head.length - tail.length).fill(0);
  return [...head, ...zeros, ...tail];
}

/** The first longest run of two or more zero groups, as [start, length]. */
function longestZeroRun(groups: readonly number[]): [number, number] {
  let best: [number, number] = [-1, 0];
  let start = -1;
  for (let i = 0; i <= groups.length; i++) {
    if (i < groups.length && groups[i] === 0) {
      if (start < 0) start = i;
      continue;
    }
    if (start >= 0 && i - start > best[1] && i - start > 1)
      best = [start, i - start];
    start = -1;
  }
  return best;
}

/**
 * The canonical spelling of the IPv6 address between a URL's brackets, as a
 * WHATWG URL parser serializes it (lower-case hex without leading zeros, the
 * first longest run of zero groups compressed, an IPv4 tail as hex), or
 * undefined when `address` is not one. Pure string work: the same in
 * browsers, Node and React Native.
 */
export function canonicalIPv6(address: string): string | undefined {
  const groups = parse(address.toLowerCase());
  if (!groups) return undefined;
  const [start, length] = longestZeroRun(groups);
  const hex = groups.map((group) => group.toString(16));
  if (start < 0) return hex.join(":");
  return `${hex.slice(0, start).join(":")}::${hex.slice(start + length).join(":")}`;
}
