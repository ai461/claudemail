/**
 * Configuration loader — reads config.json, detects local node/instance,
 * resolves callsigns, and provides routing helpers (getDeliveryNodes, getRemoteNodes).
 * Config search: ~/.claudemail/config.json, ~/.config/claudemail/config.json, /etc/claudemail/config.json, or CLAUDEMAIL_CONFIG env.
 */
import * as fs from "fs";
import * as path from "path";
import * as os from "os";

// --- Types ---

export interface NodeConfig {
  id: string;
  ip: string;
  gatewayPort: number;
}

export interface InstanceConfig {
  id: string;
  nodeId: string;
  callsigns: string[];
}

export interface ClaudeMailConfig {
  localNodeId: string;
  localInstanceId: string;
  localCallsign: string;
  nodes: NodeConfig[];
  instances: InstanceConfig[];
  signatures: Record<string, string>;
  mailboxDir: string;
  dbPath: string;
  hypernetDbPath: string;
  pingDir: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
}

// --- Config File Schema ---

interface ConfigFile {
  nodes: Array<{ id: string; ip: string; gateway_port: number }>;
  instances: Array<{ id: string; node_id: string; callsigns: string[] }>;
  signatures?: Record<string, string>;
  mailbox_dir?: string;
  db_path?: string;
  registry_db_path?: string;
  ping_dir?: string;
  poll_interval_ms?: number;
  heartbeat_interval_ms?: number;
}

const CONFIG_SEARCH_PATHS = [
  "config.json",
  path.join(os.homedir(), ".claudemail", "config.json"),
  path.join(os.homedir(), ".config", "claudemail", "config.json"),
  "/etc/claudemail/config.json",
];

// --- Signatures ---

export function getSignature(callsign: string): string {
  // Loaded config populates this at runtime via loadConfig()
  return _signatures[callsign] || `// ${callsign} out`;
}

let _signatures: Record<string, string> = {};

// --- Detection ---

function detectNodeId(nodes: NodeConfig[]): string {
  if (process.env.CLAUDEMAIL_NODE_ID) return process.env.CLAUDEMAIL_NODE_ID;
  const hostname = os.hostname();
  for (const node of nodes) {
    if (hostname.includes(node.id)) return node.id;
  }
  return nodes[0]?.id || "unknown";
}

function detectInstanceId(instances: InstanceConfig[], nodeId: string): string {
  if (process.env.CLAUDEMAIL_INSTANCE_ID) return process.env.CLAUDEMAIL_INSTANCE_ID;
  const defaultInstance = instances.find((i) => i.nodeId === nodeId);
  return defaultInstance?.id || "unknown";
}

// --- Lookup Helpers ---

let _config: ClaudeMailConfig | null = null;

export function getNode(nodeId: string): NodeConfig | undefined {
  return _config?.nodes.find((n) => n.id === nodeId);
}

export function getInstance(instanceId: string): InstanceConfig | undefined {
  return _config?.instances.find((i) => i.id === instanceId);
}

export function getRemoteNodes(localNodeId: string): NodeConfig[] {
  return _config?.nodes.filter((n) => n.id !== localNodeId) || [];
}

export function getGatewayUrl(node: NodeConfig): string {
  return `http://${node.ip}:${node.gatewayPort}/api/tool`;
}

export function getAllCallsigns(): string[] {
  const all: string[] = [];
  for (const inst of _config?.instances || []) {
    all.push(...inst.callsigns);
  }
  return all;
}

export function getDeliveryNodes(toTarget: string, localNodeId: string): NodeConfig[] {
  if (!_config) return [];
  if (toTarget === "all") return _config.nodes.filter((n) => n.id !== localNodeId);

  const inst = _config.instances.find((i) => i.id === toTarget);
  if (inst) {
    if (inst.nodeId === localNodeId) return [];
    const node = _config.nodes.find((n) => n.id === inst.nodeId);
    return node ? [node] : [];
  }

  const byCallsign = _config.instances.find((i) => i.callsigns.includes(toTarget));
  if (byCallsign) {
    if (byCallsign.nodeId === localNodeId) return [];
    const node = _config.nodes.find((n) => n.id === byCallsign.nodeId);
    return node ? [node] : [];
  }

  return _config.nodes.filter((n) => n.id !== localNodeId);
}

// --- Known project slugs (user-configurable via brief content detection) ---

export const PROJECT_SLUGS: string[] = [];

// --- Config Loader ---

export function loadConfig(configPath?: string): ClaudeMailConfig {
  let raw: ConfigFile | undefined;

  const envPath = process.env.CLAUDEMAIL_CONFIG;
  const paths = [configPath, envPath, ...CONFIG_SEARCH_PATHS].filter(Boolean) as string[];

  for (const p of paths) {
    if (fs.existsSync(p)) {
      raw = JSON.parse(fs.readFileSync(p, "utf-8"));
      break;
    }
  }

  if (!raw) {
    throw new Error(
      `ClaudeMail config not found. Searched:\n${paths.map((p) => `  - ${p}`).join("\n")}\n\nCreate a config file or set CLAUDEMAIL_CONFIG env var. See config.example.json for format.`
    );
  }

  if (!raw.nodes?.length) throw new Error("Config requires nodes array");
  if (!raw.instances?.length) throw new Error("Config requires instances array");

  const homeDir = os.homedir();
  const defaultBase = path.join(homeDir, ".claudemail");

  const nodes: NodeConfig[] = raw.nodes.map((n) => ({
    id: n.id,
    ip: n.ip,
    gatewayPort: n.gateway_port,
  }));

  const instances: InstanceConfig[] = raw.instances.map((i) => ({
    id: i.id,
    nodeId: i.node_id,
    callsigns: i.callsigns,
  }));

  _signatures = raw.signatures || {};

  const localNodeId = detectNodeId(nodes);
  const localInstanceId = detectInstanceId(instances, localNodeId);
  const localInstance = instances.find((i) => i.id === localInstanceId);
  const localCallsign = localInstance?.callsigns[0] || localInstanceId;

  const config: ClaudeMailConfig = {
    localNodeId,
    localInstanceId,
    localCallsign,
    nodes,
    instances,
    signatures: _signatures,
    mailboxDir: raw.mailbox_dir || path.join(defaultBase, "mailbox"),
    dbPath: raw.db_path || path.join(defaultBase, "claudemail.db"),
    hypernetDbPath: raw.registry_db_path || path.join(defaultBase, "registry.db"),
    pingDir: raw.ping_dir || path.join(defaultBase, "pings"),
    pollIntervalMs: raw.poll_interval_ms || 20000,
    heartbeatIntervalMs: raw.heartbeat_interval_ms || 60000,
  };

  _config = config;
  return config;
}
