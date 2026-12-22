import { spawn } from "node:child_process";

export async function seedWithGateway(
  environment,
  gateway,
  {
    timeoutMs = 60_000,
    intervalMs = 250,
    command = "pnpm",
    args = ["seed"],
  } = {},
) {
  const seed = spawn(command, args, {
    env: environment,
    stdio: "inherit",
    detached: true,
  });
  let timer;
  let monitor;
  let onError;
  let onExit;
  try {
    await new Promise((resolve, reject) => {
      onError = reject;
      onExit = (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`Session seeding failed: ${code}`));
      seed.once("error", onError);
      seed.once("exit", onExit);
      timer = setTimeout(
        () => reject(new Error("Session seeding timed out")),
        timeoutMs,
      );
      monitor = setInterval(() => {
        if (!gateway.isAlive())
          reject(new Error("Gateway exited during session seeding"));
      }, intervalMs);
    });
  } catch (error) {
    if (seed.pid) {
      try {
        process.kill(-seed.pid, "SIGTERM");
      } catch (failure) {
        if (failure.code !== "ESRCH") throw failure;
      }
    }
    throw error;
  } finally {
    clearTimeout(timer);
    clearInterval(monitor);
    seed.off("error", onError);
    seed.off("exit", onExit);
  }
}
