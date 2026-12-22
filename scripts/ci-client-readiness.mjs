import { fetchReady, waitForReadiness } from "./service-readiness.mjs";

/** Waits until a seeded user can read a seeded channel and their stored profile is complete. */
export async function verifyClientReadiness(
  seed,
  { gateway, probeStoredProfile, timeoutMs = 60_000 },
) {
  const user = seed.users?.[0];
  const channel = seed.channels?.[0];
  if (!user?.id || !user.token || !channel?.id || !seed.gatewayUrl) {
    throw new Error(
      "Native readiness requires a seeded user, token and channel",
    );
  }
  await waitForReadiness({
    name: "Gateway",
    timeoutMs,
    isAlive: gateway.isAlive,
    probe: async (timeout) => {
      const health = await fetchReady(`${seed.gatewayUrl}/health`, timeout);
      await health.arrayBuffer();
      const response = await fetchReady(
        `${seed.gatewayUrl}/channels/${encodeURIComponent(channel.id)}`,
        timeout,
        { headers: { Authorization: `Bearer ${user.token}` } },
      );
      const body = await response.json();
      if (body.id !== channel.id)
        throw new Error("Seeded channel did not match");
      await probeStoredProfile();
    },
  });
}
