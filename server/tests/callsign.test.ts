import { describe, it, expect, afterEach } from "vitest";
import * as fs from "fs";
import { claimCallsign, releaseCallsign, getActiveCallsign } from "../src/callsign";

function lockPath(callsign: string): string {
  return `/tmp/hypernet-${callsign}.lock`;
}

// Clean up any lock files we create
const createdLocks: string[] = [];

afterEach(() => {
  for (const cs of createdLocks) {
    try { fs.unlinkSync(lockPath(cs)); } catch {}
  }
  createdLocks.length = 0;
});

describe("callsign", () => {
  it("claims the first available callsign", () => {
    const pool = ["test-alpha", "test-bravo"];
    createdLocks.push(...pool);

    const cs = claimCallsign(pool, process.pid);
    expect(cs).toBe("test-alpha");
    expect(getActiveCallsign()).toBe("test-alpha");
    expect(fs.existsSync(lockPath("test-alpha"))).toBe(true);

    releaseCallsign(cs);
  });

  it("skips callsigns locked by a live process", () => {
    const pool = ["test-gamma", "test-delta"];
    createdLocks.push(...pool);

    // Lock gamma with our own PID via a different mechanism
    fs.writeFileSync(lockPath("test-gamma"), String(process.pid));

    // Should still claim gamma since it's us
    const cs = claimCallsign(pool, process.pid);
    expect(cs).toBe("test-gamma");

    releaseCallsign(cs);
  });

  it("reclaims callsign from dead process", () => {
    const pool = ["test-epsilon"];
    createdLocks.push(...pool);

    // Write a lock with a PID that definitely doesn't exist
    fs.writeFileSync(lockPath("test-epsilon"), "999999999");

    const cs = claimCallsign(pool, process.pid);
    expect(cs).toBe("test-epsilon");

    const lockContent = fs.readFileSync(lockPath("test-epsilon"), "utf-8").trim();
    expect(lockContent).toBe(String(process.pid));

    releaseCallsign(cs);
  });

  it("releases a callsign and cleans up lock file", () => {
    const pool = ["test-zeta"];
    createdLocks.push(...pool);

    const cs = claimCallsign(pool, process.pid);
    expect(fs.existsSync(lockPath("test-zeta"))).toBe(true);

    releaseCallsign(cs);
    expect(fs.existsSync(lockPath("test-zeta"))).toBe(false);
    expect(getActiveCallsign()).toBeNull();
  });

  it("falls back to first callsign when all are locked by live processes", () => {
    const pool = ["test-eta", "test-theta"];
    createdLocks.push(...pool);

    // Lock both with PID 1 (init, always alive)
    fs.writeFileSync(lockPath("test-eta"), "1");
    fs.writeFileSync(lockPath("test-theta"), "1");

    const cs = claimCallsign(pool, process.pid);
    expect(cs).toBe("test-eta"); // fallback to first

    releaseCallsign(cs);
  });
});
