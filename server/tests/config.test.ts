import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { loadConfig, getSignature, getDeliveryNodes, getAllCallsigns, getRemoteNodes, getNode, getInstance, getGatewayUrl } from "../src/config";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemail-config-test-"));
  delete process.env.CLAUDEMAIL_CONFIG;
  delete process.env.CLAUDEMAIL_NODE_ID;
  delete process.env.CLAUDEMAIL_INSTANCE_ID;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.CLAUDEMAIL_CONFIG;
  delete process.env.CLAUDEMAIL_NODE_ID;
  delete process.env.CLAUDEMAIL_INSTANCE_ID;
});

function writeConfig(overrides: Record<string, unknown> = {}): string {
  const configPath = path.join(tmpDir, "config.json");
  const config = {
    nodes: [
      { id: "server1", ip: "10.0.0.1", gateway_port: 3300 },
      { id: "server2", ip: "10.0.0.2", gateway_port: 3301 },
      { id: "server3", ip: "10.0.0.3", gateway_port: 3302 },
    ],
    instances: [
      { id: "instance1", node_id: "server1", callsigns: ["alpha", "bravo"] },
      { id: "instance2", node_id: "server2", callsigns: ["charlie"] },
      { id: "instance3", node_id: "server3", callsigns: ["delta", "echo", "foxtrot"] },
    ],
    signatures: {
      alpha: "// alpha, over",
      bravo: "// bravo, clear",
      charlie: "// charlie out",
    },
    mailbox_dir: path.join(tmpDir, "mailbox"),
    db_path: path.join(tmpDir, "claudemail.db"),
    registry_db_path: path.join(tmpDir, "registry.db"),
    ping_dir: path.join(tmpDir, "pings"),
    poll_interval_ms: 5000,
    heartbeat_interval_ms: 30000,
    ...overrides,
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  return configPath;
}

describe("config loading", () => {
  it("loads a valid config file", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";

    const config = loadConfig(configPath);

    expect(config.nodes).toHaveLength(3);
    expect(config.instances).toHaveLength(3);
    expect(config.localNodeId).toBe("server1");
    expect(config.localInstanceId).toBe("instance1");
    expect(config.pollIntervalMs).toBe(5000);
    expect(config.heartbeatIntervalMs).toBe(30000);
  });

  it("throws when config file is missing", () => {
    process.env.CLAUDEMAIL_CONFIG = path.join(tmpDir, "nonexistent.json");
    expect(() => loadConfig()).toThrow("config not found");
  });

  it("throws when nodes array is empty", () => {
    const configPath = writeConfig({ nodes: [] });
    expect(() => loadConfig(configPath)).toThrow("nodes");
  });

  it("throws when instances array is empty", () => {
    const configPath = writeConfig({ instances: [] });
    expect(() => loadConfig(configPath)).toThrow("instances");
  });

  it("detects node from CLAUDEMAIL_NODE_ID env var", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server2";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance2";

    const config = loadConfig(configPath);
    expect(config.localNodeId).toBe("server2");
  });

  it("detects instance from CLAUDEMAIL_INSTANCE_ID env var", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";

    const config = loadConfig(configPath);
    expect(config.localInstanceId).toBe("instance1");
  });

  it("loads config from CLAUDEMAIL_CONFIG env var", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_CONFIG = configPath;
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";

    const config = loadConfig();
    expect(config.nodes).toHaveLength(3);
  });

  it("uses default paths when optional fields are omitted", () => {
    const configPath = path.join(tmpDir, "minimal.json");
    fs.writeFileSync(configPath, JSON.stringify({
      nodes: [{ id: "s1", ip: "10.0.0.1", gateway_port: 3300 }],
      instances: [{ id: "i1", node_id: "s1", callsigns: ["alpha"] }],
    }));
    process.env.CLAUDEMAIL_NODE_ID = "s1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "i1";

    const config = loadConfig(configPath);

    expect(config.dbPath).toContain(".claudemail");
    expect(config.mailboxDir).toContain(".claudemail");
    expect(config.pollIntervalMs).toBe(20000);
    expect(config.heartbeatIntervalMs).toBe(60000);
  });

  it("maps snake_case config to camelCase internal types", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";

    const config = loadConfig(configPath);
    expect(config.nodes[0].gatewayPort).toBe(3300);
    expect(config.instances[0].nodeId).toBe("server1");
  });
});

describe("signatures", () => {
  it("returns configured signature for known callsign", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    expect(getSignature("alpha")).toBe("// alpha, over");
    expect(getSignature("charlie")).toBe("// charlie out");
  });

  it("returns default signature for unknown callsign", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    expect(getSignature("unknown")).toBe("// unknown out");
  });
});

describe("getAllCallsigns", () => {
  it("returns all callsigns from all instances", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    const all = getAllCallsigns();
    expect(all).toContain("alpha");
    expect(all).toContain("bravo");
    expect(all).toContain("charlie");
    expect(all).toContain("delta");
    expect(all).toContain("echo");
    expect(all).toContain("foxtrot");
    expect(all).toHaveLength(6);
  });
});

describe("getRemoteNodes", () => {
  it("returns all nodes except the local one", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    const remote = getRemoteNodes("server1");
    expect(remote).toHaveLength(2);
    expect(remote.map((n) => n.id)).toContain("server2");
    expect(remote.map((n) => n.id)).toContain("server3");
    expect(remote.map((n) => n.id)).not.toContain("server1");
  });

  it("returns all nodes if local node not found", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    const remote = getRemoteNodes("nonexistent");
    expect(remote).toHaveLength(3);
  });
});

describe("getNode / getInstance", () => {
  it("looks up node by id", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    const node = getNode("server2");
    expect(node).toBeDefined();
    expect(node!.ip).toBe("10.0.0.2");
    expect(node!.gatewayPort).toBe(3301);
  });

  it("returns undefined for unknown node", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    expect(getNode("nonexistent")).toBeUndefined();
  });

  it("looks up instance by id", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    const inst = getInstance("instance3");
    expect(inst).toBeDefined();
    expect(inst!.nodeId).toBe("server3");
    expect(inst!.callsigns).toEqual(["delta", "echo", "foxtrot"]);
  });

  it("returns undefined for unknown instance", () => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);

    expect(getInstance("nonexistent")).toBeUndefined();
  });
});

describe("getGatewayUrl", () => {
  it("constructs correct gateway URL", () => {
    expect(getGatewayUrl({ id: "s1", ip: "10.0.0.1", gatewayPort: 3300 }))
      .toBe("http://10.0.0.1:3300/api/tool");
  });
});

describe("getDeliveryNodes", () => {
  beforeEach(() => {
    const configPath = writeConfig();
    process.env.CLAUDEMAIL_NODE_ID = "server1";
    process.env.CLAUDEMAIL_INSTANCE_ID = "instance1";
    loadConfig(configPath);
  });

  it("returns all remote nodes for 'all' target", () => {
    const nodes = getDeliveryNodes("all", "server1");
    expect(nodes).toHaveLength(2);
    expect(nodes.map((n) => n.id)).not.toContain("server1");
  });

  it("returns target node for instance id", () => {
    const nodes = getDeliveryNodes("instance2", "server1");
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe("server2");
  });

  it("returns empty array when target is on local node", () => {
    const nodes = getDeliveryNodes("instance1", "server1");
    expect(nodes).toHaveLength(0);
  });

  it("returns target node for callsign", () => {
    const nodes = getDeliveryNodes("charlie", "server1");
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe("server2");
  });

  it("returns empty when callsign is on local node", () => {
    const nodes = getDeliveryNodes("alpha", "server1");
    expect(nodes).toHaveLength(0);
  });

  it("broadcasts to all remote nodes for unknown target", () => {
    const nodes = getDeliveryNodes("unknown-target", "server1");
    expect(nodes).toHaveLength(2);
  });
});
