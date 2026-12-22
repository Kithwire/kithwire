import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, readFileSync } from "node:fs";

export async function startService(command, args, logPath, environment) {
  const output = openSync(logPath, "w", 0o600);
  const child = spawn(command, args, {
    env: environment,
    detached: true,
    stdio: ["ignore", output, output],
  });
  closeSync(output);
  await once(child, "spawn");
  return {
    pid: child.pid,
    isAlive: () => child.exitCode === null && child.signalCode === null,
    stop: () => {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    },
    release: () => child.unref(),
  };
}

export function runningProcess(pid) {
  if (!Number.isInteger(pid) || pid < 1) throw new Error("Invalid service PID");
  return {
    isAlive: () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function printServiceLogs(paths, secrets = []) {
  for (const path of paths) {
    let content;
    try {
      content = readFileSync(path, "utf8").slice(-32_768);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const secret of secrets) {
      if (secret) content = content.replaceAll(secret, "[redacted]");
    }
    console.error(`Service log: ${path}\n${content}`);
  }
}
