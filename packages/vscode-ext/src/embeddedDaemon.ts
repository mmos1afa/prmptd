import type * as http from "node:http";
import { loadConfig } from "../../daemon/src/env.js";
import { createDaemonServer } from "../../daemon/src/server.js";

let embeddedServer: http.Server | null = null;
let startInFlight: Promise<boolean> | null = null;

function parseLoopbackTarget(daemonUrl: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(daemonUrl);
    if (parsed.protocol !== "http:") return null;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
      return null;
    }
    const port = parsed.port ? Number(parsed.port) : 80;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { host: parsed.hostname, port };
  } catch {
    return null;
  }
}

async function isDaemonHealthy(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 600);
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/health`, {
      signal: controller.signal
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ensures a local loopback daemon is running for VS Code users without requiring
 * a manual terminal command. Reuses an already-running daemon if present.
 */
export async function ensureEmbeddedDaemon(daemonUrl: string): Promise<boolean> {
  if (await isDaemonHealthy(daemonUrl)) {
    return true;
  }

  const target = parseLoopbackTarget(daemonUrl);
  if (!target) {
    return false;
  }

  if (embeddedServer?.listening) {
    return true;
  }

  if (startInFlight) {
    return startInFlight;
  }

  startInFlight = (async () => {
    try {
      const baseConfig = loadConfig();
      const server = createDaemonServer({
        ...baseConfig,
        host: target.host,
        port: target.port
      });

      const started = await new Promise<boolean>((resolve) => {
        server.once("error", (err: NodeJS.ErrnoException) => {
          // Another VS Code window or local daemon may already be bound to this port.
          if (err.code === "EADDRINUSE") {
            resolve(true);
            return;
          }
          resolve(false);
        });
        server.listen(target.port, target.host, () => {
          embeddedServer = server;
          resolve(true);
        });
      });

      if (!started) {
        return isDaemonHealthy(daemonUrl);
      }
      return true;
    } catch {
      return isDaemonHealthy(daemonUrl);
    } finally {
      startInFlight = null;
    }
  })();

  return startInFlight;
}

export function stopEmbeddedDaemon(): void {
  if (!embeddedServer) return;
  const server = embeddedServer;
  embeddedServer = null;
  try {
    server.close();
  } catch {
    // Ignore close errors during shutdown
  }
}
