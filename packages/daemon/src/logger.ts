import fs from "node:fs";
import path from "node:path";
import { redactObject } from "@prmptd/shared";

export type LogLevel = "info" | "warn" | "error";

export interface StructuredLogger {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
}

function rotateIfNeeded(filePath: string, maxBytes: number, maxFiles: number): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const stats = fs.statSync(filePath);
    if (stats.size < maxBytes) return;

    for (let i = maxFiles - 1; i >= 1; i -= 1) {
      const src = `${filePath}.${i}`;
      const dest = `${filePath}.${i + 1}`;
      if (fs.existsSync(src)) {
        fs.renameSync(src, dest);
      }
    }
    fs.renameSync(filePath, `${filePath}.1`);
  } catch {
    // Ignore rotation errors in local-first logger
  }
}

export function createLogger(options: {
  logFile?: string;
  maxBytes?: number;
  maxFiles?: number;
}): StructuredLogger {
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const maxFiles = options.maxFiles ?? 3;

  const emit = (level: LogLevel, event: string, data?: Record<string, unknown>): void => {
    if (!options.logFile) return;
    const { value: redactedData } = redactObject(data ?? {});
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      event,
      ...redactedData
    });

    try {
      const dir = path.dirname(options.logFile);
      fs.mkdirSync(dir, { recursive: true });
      rotateIfNeeded(options.logFile, maxBytes, maxFiles);
      fs.appendFileSync(options.logFile, `${entry}\n`, "utf8");
    } catch {
      // Never crash daemon on optional log write failures
    }
  };

  return {
    info: (event, data) => emit("info", event, data),
    warn: (event, data) => emit("warn", event, data),
    error: (event, data) => emit("error", event, data)
  };
}
