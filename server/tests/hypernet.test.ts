import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { createHyperNet, HyperNet, PingData } from "../src/hypernet";
import { ClaudeMailConfig } from "../src/config";

let net: HyperNet;
let tmpDir: string;

function makeConfig(): ClaudeMailConfig {
  return {
    localNodeId: "server1",
    localInstanceId: "instance1",
    localCallsign: "alpha",
    nodes: [
      { id: "server1", ip: "10.0.0.1", gatewayPort: 3300 },
      { id: "server2", ip: "10.0.0.2", gatewayPort: 3301 },
    ],
    instances: [
      { id: "instance1", nodeId: "server1", callsigns: ["alpha", "bravo"] },
      { id: "instance2", nodeId: "server2", callsigns: ["charlie"] },
    ],
    signatures: {},
    mailboxDir: path.join(tmpDir, "mailbox"),
    dbPath: path.join(tmpDir, "claudemail.db"),
    hypernetDbPath: path.join(tmpDir, "registry.db"),
    pingDir: path.join(tmpDir, "pings"),
    pollIntervalMs: 5000,
    heartbeatIntervalMs: 30000,
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemail-hyper-test-"));
  fs.mkdirSync(path.join(tmpDir, "pings"), { recursive: true });
  net = createHyperNet(makeConfig());
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("actions via HyperNet", () => {
  it("inserts and retrieves an action", async () => {
    const id = await net.insertAction({
      brief_filename: "brief.md",
      slug: "my-project",
      action: "Fix the deploy",
      priority: "high",
    });

    expect(id).toBeGreaterThan(0);

    const actions = await net.getActions(["pending"]);
    expect(actions).toHaveLength(1);
    expect(actions[0].action).toBe("Fix the deploy");
    expect(actions[0].priority).toBe("high");
  });

  it("updates action status to done", async () => {
    const id = await net.insertAction({
      brief_filename: "a.md",
      action: "Complete me",
    });

    await net.updateAction(id, { status: "done" });

    const pending = await net.getActions(["pending"]);
    expect(pending).toHaveLength(0);

    const done = await net.getActions(["done"]);
    expect(done).toHaveLength(1);
    expect(done[0].closed_at).not.toBeNull();
    expect(done[0].wip_since).toBeNull();
  });

  it("updates action status to wip and sets wip_since", async () => {
    const id = await net.insertAction({
      brief_filename: "a.md",
      action: "Work on me",
    });

    await net.updateAction(id, { status: "wip" });

    const wip = await net.getActions(["wip"]);
    expect(wip).toHaveLength(1);
    expect(wip[0].wip_since).not.toBeNull();
  });

  it("updates action fields (priority, assignee, notes)", async () => {
    const id = await net.insertAction({
      brief_filename: "a.md",
      action: "Update fields",
    });

    await net.updateAction(id, {
      priority: "critical",
      assignee: "alpha",
      notes: "Very important",
    });

    const actions = await net.getActions(["pending"]);
    expect(actions[0].priority).toBe("critical");
    expect(actions[0].assignee).toBe("alpha");
    expect(actions[0].notes).toBe("Very important");
  });

  it("lists actions with filters", async () => {
    await net.insertAction({ brief_filename: "a.md", slug: "proj-a", action: "A1", priority: "high" });
    await net.insertAction({ brief_filename: "b.md", slug: "proj-b", action: "B1", priority: "low" });

    const result = await net.listActions({ status: ["pending"], slug: "proj-a" });
    expect(result).toHaveLength(1);
    expect(result[0].action).toBe("A1");
  });

  it("returns checkup results", async () => {
    await net.insertAction({ brief_filename: "a.md", action: "Normal" });

    const result = await net.getCheckup(4);
    expect(result.stale_wip).toHaveLength(0);
    expect(result.overdue).toHaveLength(0);
    expect(result.pending_count).toBe(1);
    expect(result.wip_count).toBe(0);
  });
});

describe("heartbeat and roster", () => {
  it("registers an instance via heartbeat", async () => {
    await net.heartbeat("alpha", "server1", process.pid);

    const roster = await net.getRoster();
    const alpha = roster.instances.find((i) => i.instanceId === "alpha");
    expect(alpha).toBeDefined();
    expect(alpha!.nodeId).toBe("server1");
    expect(alpha!.online).toBe(true);
  });

  it("marks an instance offline", async () => {
    await net.heartbeat("alpha", "server1", process.pid);
    await net.markOffline("alpha");

    const roster = await net.getRoster();
    const alpha = roster.instances.find((i) => i.instanceId === "alpha");
    expect(alpha).toBeDefined();
    // Offline in DB, but no ping file so should be offline
    expect(alpha!.online).toBe(false);
  });

  it("records reads and shows in roster", async () => {
    await net.heartbeat("alpha", "server1", process.pid);
    await net.recordRead("brief1.md", "alpha");
    await net.recordRead("brief2.md", "alpha");

    const roster = await net.getRoster();
    const alpha = roster.instances.find((i) => i.instanceId === "alpha");
    expect(alpha!.reads).toBe(2);
    expect(alpha!.lastRead).not.toBeNull();
  });
});

describe("pings", () => {
  it("writes and reads ping files", () => {
    const ping: PingData = {
      instanceId: "instance1",
      nodeId: "server1",
      callsign: "alpha",
      timestamp: new Date().toISOString(),
      pid: process.pid,
    };

    net.writePing(ping);

    const pings = net.readPings(60);
    expect(pings).toHaveLength(1);
    expect(pings[0].callsign).toBe("alpha");
    expect(pings[0].instanceId).toBe("instance1");
  });

  it("filters out stale pings", () => {
    const stalePing: PingData = {
      instanceId: "old-instance",
      nodeId: "server1",
      callsign: "bravo",
      timestamp: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), // 2 hours ago
      pid: 12345,
    };

    net.writePing(stalePing);

    const pings = net.readPings(1); // 1 minute threshold
    expect(pings).toHaveLength(0);
  });
});
