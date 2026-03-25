/**
 * PID-locked callsign management.
 * Each instance claims a callsign from its pool using lock files in /tmp.
 * Stale locks from dead processes are automatically reclaimed.
 */
import * as fs from "fs";

let activeCallsign: string | null = null;

function lockPath(callsign: string): string {
  return `/tmp/hypernet-${callsign}.lock`;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function claimCallsign(callsigns: string[], pid: number): string {
  // Fast path: already own one
  for (const cs of callsigns) {
    const lp = lockPath(cs);
    if (fs.existsSync(lp)) {
      const lockPid = parseInt(fs.readFileSync(lp, "utf-8").trim(), 10);
      if (lockPid === pid) {
        activeCallsign = cs;
        return cs;
      }
    }
  }

  // Slow path: claim first free
  for (const cs of callsigns) {
    const lp = lockPath(cs);
    if (fs.existsSync(lp)) {
      const lockPid = parseInt(fs.readFileSync(lp, "utf-8").trim(), 10);
      if (!isNaN(lockPid) && isProcessAlive(lockPid)) continue;
    }
    fs.writeFileSync(lp, String(pid));
    activeCallsign = cs;
    return cs;
  }

  // Fallback
  activeCallsign = callsigns[0];
  return activeCallsign;
}

export function releaseCallsign(callsign: string): void {
  const lp = lockPath(callsign);
  try { fs.unlinkSync(lp); } catch {}
  if (activeCallsign === callsign) activeCallsign = null;
}

export function getActiveCallsign(callsigns?: string[]): string | null {
  if (activeCallsign) return activeCallsign;
  if (!callsigns) return null;
  for (const cs of callsigns) {
    const lp = lockPath(cs);
    if (fs.existsSync(lp)) {
      const lockPid = parseInt(fs.readFileSync(lp, "utf-8").trim(), 10);
      if (!isNaN(lockPid) && isProcessAlive(lockPid)) return cs;
    }
  }
  return null;
}
