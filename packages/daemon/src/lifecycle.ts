import fs from "node:fs";
import path from "node:path";

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquirePidLock(pidFile: string): void {
  const resolved = path.resolve(pidFile);
  if (fs.existsSync(resolved)) {
    const raw = fs.readFileSync(resolved, "utf8").trim();
    const existingPid = Number(raw);
    if (Number.isInteger(existingPid) && existingPid > 0 && isProcessAlive(existingPid)) {
      throw new Error(
        `Another prmptd daemon appears to be running (PID ${existingPid}, lockfile ${resolved}).`
      );
    }
    // Stale lockfile — clean it up
    try {
      fs.unlinkSync(resolved);
    } catch {
      // ignore
    }
  }

  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${process.pid}\n`, { encoding: "utf8", flag: "wx" });
}

export function releasePidLock(pidFile: string): void {
  const resolved = path.resolve(pidFile);
  try {
    if (!fs.existsSync(resolved)) return;
    const raw = fs.readFileSync(resolved, "utf8").trim();
    if (Number(raw) === process.pid) {
      fs.unlinkSync(resolved);
    }
  } catch {
    // ignore cleanup failures on exit
  }
}
