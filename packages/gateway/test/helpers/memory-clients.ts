import WebSocket from "ws";

let clients: WebSocket[] = [];
const connect = (url: string, token: string) =>
  new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url, ["kithwire", `kithwire-token.${token}`]);
    clients.push(socket);
    socket.once("error", reject);
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      if (frame.type === "connection.established") resolve();
    });
  });

process.on(
  "message",
  async (message: {
    action: "open" | "close";
    url?: string;
    tokens?: string[];
  }) => {
    try {
      if (message.action === "open") {
        for (let start = 0; start < message.tokens!.length; start += 16)
          await Promise.all(
            message
              .tokens!.slice(start, start + 16)
              .map((token) => connect(message.url!, token)),
          );
      } else {
        await Promise.all(
          clients.map(
            (socket) =>
              new Promise<void>((resolve) => {
                socket.once("close", () => resolve());
                socket.close();
              }),
          ),
        );
        clients = [];
      }
      process.send?.({ done: message.action });
    } catch (error) {
      process.send?.({ error: String(error) });
    }
  },
);
