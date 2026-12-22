// Plaintext frontend protocol observer for the owned TCP proxy. Counts Execute
// frames, not prepares: repeated executions of a cached statement still count.
export function observePostgresStatements(record: (sql: string) => void) {
  let buffer = Buffer.alloc(0);
  let startup = true;
  const statements = new Map<string, string>();
  const portals = new Map<string, string>();

  function recordFrame(frame: Buffer): void {
    const type = frame.toString("ascii", 0, 1);
    const [first = "", second = ""] = frame.subarray(5).toString().split("\0");
    switch (type) {
      case "P":
        statements.set(first, second);
        break;
      case "B":
        portals.set(first, statements.get(second) ?? "");
        break;
      case "E":
        record(portals.get(first) ?? "");
        break;
      case "Q":
        record(first);
        break;
    }
  }

  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5) {
      const length = buffer.readInt32BE(startup ? 0 : 1);
      const frameLength = length + (startup ? 0 : 1);
      if (buffer.length < frameLength) return;
      if (startup) startup = false;
      else recordFrame(buffer.subarray(0, frameLength));
      buffer = buffer.subarray(frameLength);
    }
  };
}
