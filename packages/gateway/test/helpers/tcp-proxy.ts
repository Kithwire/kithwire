import net from "node:net";
import { observePostgresStatements } from "./postgres-statements";
import { DATABASE_URL } from "./database";

const LOOPBACK = "127.0.0.1";

export interface TcpProxy {
  databaseUrl: string;
  setLatency(ms: number): void;
  statementsContaining(fragment: string): number;
  // Resolves when a client next sends the proxy anything.
  nextClientWrite(): Promise<void>;
  freezeOpenConnections(): void;
  freezeConnectionsListeningTo(topic: string): number;
  // Cuts the links that issued LISTEN for `topic`: how many.
  closeConnectionsListeningTo(topic: string): number;
  // While false, a new client is closed as soon as it connects.
  setAccepting(accepting: boolean): void;
  thawOpenConnections(): void;
  close(): Promise<void>;
}

interface Link {
  client: net.Socket;
  upstream: net.Socket;
  frozen: boolean;
  statements: string[];
  pending: Array<() => void>;
}

export async function startPostgresProxy(): Promise<TcpProxy> {
  const target = new URL(DATABASE_URL);
  const links = new Set<Link>();
  let latencyMs = 0;
  const statements: string[] = [];
  let clientWrote: Array<() => void> = [];
  let accepting = true;

  const listeningTo = (topic: string) =>
    [...links].filter((link) =>
      link.statements.some(
        (sql) => sql.includes("LISTEN ") && sql.includes(topic),
      ),
    );

  function forward(from: net.Socket, to: net.Socket, link: Link): void {
    let lastDeliveryAt = 0;
    from.on("data", (chunk) => {
      const deliveryAt = Math.max(Date.now() + latencyMs, lastDeliveryAt);
      lastDeliveryAt = deliveryAt;
      setTimeout(
        () => {
          const deliver = () => {
            if (!to.destroyed) to.write(chunk);
          };
          if (link.frozen) link.pending.push(deliver);
          else deliver();
        },
        Math.max(0, deliveryAt - Date.now()),
      );
    });
  }

  const server = net.createServer((client) => {
    if (!accepting) {
      client.destroy();
      return;
    }
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    const link: Link = {
      client,
      upstream,
      frozen: false,
      pending: [],
      statements: [],
    };
    links.add(link);
    client.on(
      "data",
      observePostgresStatements((sql) => {
        statements.push(sql);
        link.statements.push(sql);
      }),
    );
    client.on("data", () => {
      const waiting = clientWrote;
      clientWrote = [];
      for (const resolve of waiting) resolve();
    });
    forward(client, upstream, link);
    forward(upstream, client, link);
    for (const socket of [client, upstream]) {
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        links.delete(link);
        client.destroy();
        upstream.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  const { port } = server.address() as net.AddressInfo;

  const proxied = new URL(DATABASE_URL);
  proxied.hostname = LOOPBACK;
  proxied.port = String(port);

  return {
    databaseUrl: proxied.toString(),
    statementsContaining: (fragment) =>
      statements.filter((sql) => sql.includes(fragment)).length,
    setLatency: (ms) => {
      latencyMs = ms;
    },
    nextClientWrite: () =>
      new Promise<void>((resolve) => clientWrote.push(resolve)),
    freezeConnectionsListeningTo: (topic) => {
      const listening = listeningTo(topic);
      for (const link of listening) link.frozen = true;
      return listening.length;
    },
    closeConnectionsListeningTo: (topic) => {
      const listening = listeningTo(topic);
      for (const link of listening) {
        link.client.destroy();
        link.upstream.destroy();
      }
      return listening.length;
    },
    setAccepting: (next) => {
      accepting = next;
    },
    freezeOpenConnections: () => {
      for (const link of links) link.frozen = true;
    },
    thawOpenConnections: () => {
      for (const link of links) {
        link.frozen = false;
        for (const deliver of link.pending.splice(0)) deliver();
      }
    },
    close: async () => {
      for (const link of links) {
        link.client.destroy();
        link.upstream.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
