import type {
  SocketEvents,
  SocketFactory,
  TransportSocket,
} from "../../transport/socket";

export class FakeSocket implements TransportSocket {
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | undefined;
  private events: SocketEvents | undefined;

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {}

  get attached(): boolean {
    return this.events !== undefined;
  }
  /** The frames the client sent, parsed. */
  get frames(): Array<Record<string, any>> {
    return this.sent.map((raw) => JSON.parse(raw));
  }

  attach(events: SocketEvents) {
    this.events = events;
  }
  detach() {
    this.events = undefined;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
  }

  open() {
    this.events?.onOpen();
  }
  receive(frame: Record<string, unknown>) {
    this.receiveData(JSON.stringify(frame));
  }
  receiveData(data: unknown) {
    this.events?.onMessage(data);
  }
  serverClose(code: number, reason = "") {
    this.events?.onClose(code, reason);
  }
  drop() {
    this.serverClose(1006);
  }
  reject() {
    this.serverClose(4001);
  }
  established(userId = "alice") {
    this.receive({
      type: "connection.established",
      user_id: userId,
      connected_at: "2026-10-03T00:00:00Z",
    });
  }
  establish(userId = "alice") {
    this.open();
    this.established(userId);
  }
}

/** A socket factory that keeps every socket it created, oldest first. */
export class FakeSockets {
  all: FakeSocket[] = [];
  create: SocketFactory = (url, protocols) => {
    const socket = new FakeSocket(url, protocols);
    this.all.push(socket);
    return socket;
  };
  at(index: number): FakeSocket {
    const socket = this.all.at(index);
    if (!socket) throw new Error(`No socket at ${index}`);
    return socket;
  }
  latest(): FakeSocket {
    return this.at(-1);
  }
}
