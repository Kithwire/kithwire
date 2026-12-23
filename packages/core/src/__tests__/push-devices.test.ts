import { expect, it } from "vitest";
import { HttpClient } from "../client/http";

it("registers and unregisters a device with the token in the body, never in the URL", async () => {
  const requests: Array<{ url: string; method?: string; body: unknown }> = [];
  const http = new HttpClient("https://chat.test", async () => "session", {
    fetch: async (input, init) => {
      requests.push({
        url: String(input),
        method: init?.method,
        body: JSON.parse(String(init?.body)),
      });
      return Response.json({ ok: true });
    },
  });
  await http.registerPushDevice({ token: "device-1", platform: "web" });
  await http.unregisterPushDevice("device-1");
  expect(requests).toEqual([
    {
      url: "https://chat.test/push/devices",
      method: "POST",
      body: { token: "device-1", platform: "web" },
    },
    {
      url: "https://chat.test/push/devices/unregister",
      method: "POST",
      body: { token: "device-1" },
    },
  ]);
});
