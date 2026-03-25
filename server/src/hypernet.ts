/**
 * Mesh networking layer — manages actions, roster, heartbeats, and pings.
 * Two implementations: HyperNetLocal (direct SQLite) and HyperNetRemote (via HTTP gateway).
 * The interface is identical so tools work the same regardless of where data lives.
 */
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { ClaudeMailConfig } from "./config";
import { gatewayCall, GatewayConfig } from "./http-transport";
import { ActionRow, ActionUpdate, ActionFilter, CheckupResult } from "./db";

const HYPERNET_SCHEMA = `
CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  node TEXT NOT NULL,
  ip TEXT,
  last_seen TEXT,
  status TEXT DEFAULT 'online',
  pid INTEGER,
  callsign TEXT
);

CREATE TABLE IF NOT EXISTS reads (
  filename TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (filename, instance_id)
);
CREATE INDEX IF NOT EXISTS idx_reads_file ON reads(filename);

CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brief_filename TEXT NOT NULL,
  slug TEXT,
  action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT (datetime('now')),
  github_issue TEXT,
  closed_by TEXT,
  closed_at TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee TEXT,
  due_date TEXT,
  notes TEXT,
  wip_since TEXT
);
CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status);
`;

function migrateHyperNet(db: Database.Database): void {
  const instCols = db.prepare("PRAGMA table_info(instances)").all() as { name: string }[];
  if (instCols.length > 0) {
    const instNames = new Set(instCols.map((c) => c.name));
    if (!instNames.has("node") && instNames.has("server")) {
      db.exec("ALTER TABLE instances RENAME COLUMN server TO node");
    }
    if (!instNames.has("callsign")) {
      db.exec("ALTER TABLE instances ADD COLUMN callsign TEXT");
    }
  }

  const cols = db.prepare("PRAGMA table_info(actions)").all() as { name: string }[];
  if (cols.length === 0) return;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("priority")) db.exec("ALTER TABLE actions ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
  if (!names.has("assignee")) db.exec("ALTER TABLE actions ADD COLUMN assignee TEXT");
  if (!names.has("due_date")) db.exec("ALTER TABLE actions ADD COLUMN due_date TEXT");
  if (!names.has("notes")) db.exec("ALTER TABLE actions ADD COLUMN notes TEXT");
  if (!names.has("wip_since")) db.exec("ALTER TABLE actions ADD COLUMN wip_since TEXT");
}

// --- Ping types ---

export interface PingData {
  instanceId: string;
  nodeId: string;
  callsign: string;
  timestamp: string;
  pid: number;
}

export interface RosterEntry {
  instanceId: string;
  nodeId: string;
  callsign: string;
  lastSeen: string;
  online: boolean;
  reads: number;
  lastRead: string | null;
}

// --- HyperNet Interface ---

export interface HyperNet {
  insertAction(action: Partial<ActionRow>): Promise<number>;
  updateAction(id: number, updates: ActionUpdate): Promise<void>;
  getActions(statuses: string[]): Promise<ActionRow[]>;
  listActions(filter: ActionFilter): Promise<ActionRow[]>;
  getCheckup(staleHours?: number): Promise<CheckupResult>;
  heartbeat(instanceId: string, callsign: string, nodeId: string, pid: number): Promise<void>;
  markOffline(instanceId: string): Promise<void>;
  recordRead(filename: string, instanceId: string): Promise<void>;
  getRoster(): Promise<{ instances: RosterEntry[] }>;
  writePing(ping: PingData): void;
  readPings(staleMinutes?: number): PingData[];
}

// --- Ping file helpers ---

function ensurePingDir(pingDir: string): void {
  if (!fs.existsSync(pingDir)) {
    fs.mkdirSync(pingDir, { recursive: true });
  }
}

function writePingFile(pingDir: string, ping: PingData): void {
  ensurePingDir(pingDir);
  const filename = `${ping.instanceId}.json`;
  fs.writeFileSync(path.join(pingDir, filename), JSON.stringify(ping));
}

function readPingFiles(pingDir: string, staleMinutes: number = 60): PingData[] {
  ensurePingDir(pingDir);
  const pings: PingData[] = [];
  const now = Date.now();
  const cutoff = staleMinutes * 60 * 1000;

  for (const file of fs.readdirSync(pingDir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = fs.readFileSync(path.join(pingDir, file), "utf-8");
      const ping = JSON.parse(raw) as PingData;
      const age = now - new Date(ping.timestamp).getTime();
      if (age <= cutoff) {
        pings.push(ping);
      }
    } catch {
      // corrupt ping file, skip
    }
  }
  return pings;
}

// --- Status change helper ---

function applyStatusChange(db: Database.Database, id: number, status: string, closedBy?: string): void {
  const now = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
  if (status === "done" || status === "skip") {
    db.prepare("UPDATE actions SET status = ?, closed_by = ?, closed_at = ?, wip_since = NULL WHERE id = ?")
      .run(status, closedBy || "manual", now, id);
  } else if (status === "wip") {
    db.prepare("UPDATE actions SET status = ?, wip_since = COALESCE(wip_since, ?) WHERE id = ?")
      .run(status, now, id);
  } else {
    db.prepare("UPDATE actions SET status = ? WHERE id = ?").run(status, id);
  }
}

// --- Local HyperNet (each node runs its own DB) ---

class HyperNetLocal implements HyperNet {
  private db: Database.Database;
  private pingDir: string;

  constructor(dbPath: string, pingDir: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(HYPERNET_SCHEMA);
    migrateHyperNet(this.db);
    this.pingDir = pingDir;
  }

  async insertAction(action: Partial<ActionRow>): Promise<number> {
    const result = this.db.prepare(
      "INSERT INTO actions (brief_filename, slug, action, priority, assignee, due_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(
      action.brief_filename, action.slug || null, action.action,
      action.priority || "normal", action.assignee || null,
      action.due_date || null, action.notes || null
    );
    return Number(result.lastInsertRowid);
  }

  async updateAction(id: number, updates: ActionUpdate): Promise<void> {
    if (updates.status) {
      applyStatusChange(this.db, id, updates.status, updates.closed_by);
    }
    const fields: string[] = [];
    const values: unknown[] = [];
    if (updates.priority !== undefined) { fields.push("priority = ?"); values.push(updates.priority); }
    if (updates.assignee !== undefined) { fields.push("assignee = ?"); values.push(updates.assignee); }
    if (updates.due_date !== undefined) { fields.push("due_date = ?"); values.push(updates.due_date); }
    if (updates.notes !== undefined) { fields.push("notes = ?"); values.push(updates.notes); }
    if (updates.slug !== undefined) { fields.push("slug = ?"); values.push(updates.slug); }
    if (fields.length > 0) {
      values.push(id);
      this.db.prepare(`UPDATE actions SET ${fields.join(", ")} WHERE id = ?`).run(...values);
    }
  }

  async getActions(statuses: string[]): Promise<ActionRow[]> {
    const placeholders = statuses.map(() => "?").join(",");
    return this.db.prepare(
      `SELECT * FROM actions WHERE status IN (${placeholders}) ORDER BY slug, id`
    ).all(...statuses) as ActionRow[];
  }

  async listActions(filter: ActionFilter): Promise<ActionRow[]> {
    const clauses: string[] = [];
    const values: unknown[] = [];
    if (filter.status && filter.status.length > 0) {
      clauses.push(`status IN (${filter.status.map(() => "?").join(",")})`);
      values.push(...filter.status);
    }
    if (filter.slug) { clauses.push("slug = ?"); values.push(filter.slug); }
    if (filter.assignee) { clauses.push("assignee = ?"); values.push(filter.assignee); }
    if (filter.priority) { clauses.push("priority = ?"); values.push(filter.priority); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.prepare(
      `SELECT * FROM actions ${where} ORDER BY
        CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 END,
        due_date IS NULL, due_date ASC, id ASC`
    ).all(...values) as ActionRow[];
  }

  async getCheckup(staleHours: number = 4): Promise<CheckupResult> {
    const now = new Date();
    const cutoff = new Date(now.getTime() - staleHours * 60 * 60 * 1000)
      .toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
    const today = now.toISOString().split("T")[0];

    const stale_wip = this.db.prepare(
      "SELECT * FROM actions WHERE status = 'wip' AND wip_since IS NOT NULL AND wip_since < ? ORDER BY wip_since ASC"
    ).all(cutoff) as ActionRow[];
    const overdue = this.db.prepare(
      "SELECT * FROM actions WHERE status IN ('pending', 'wip') AND due_date IS NOT NULL AND due_date <= ? ORDER BY due_date ASC"
    ).all(today) as ActionRow[];
    const pending_count = (this.db.prepare("SELECT COUNT(*) as cnt FROM actions WHERE status = 'pending'").get() as { cnt: number }).cnt;
    const wip_count = (this.db.prepare("SELECT COUNT(*) as cnt FROM actions WHERE status = 'wip'").get() as { cnt: number }).cnt;

    return { stale_wip, overdue, pending_count, wip_count };
  }

  async heartbeat(instanceId: string, callsign: string, nodeId: string, pid: number): Promise<void> {
    this.db.prepare(
      `INSERT INTO instances (id, node, ip, last_seen, status, pid, callsign)
       VALUES (?, ?, '', datetime('now'), 'online', ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_seen=datetime('now'), status='online', pid=?, callsign=?`
    ).run(instanceId, nodeId, pid, callsign, pid, callsign);
  }

  async markOffline(instanceId: string): Promise<void> {
    this.db.prepare("UPDATE instances SET status='offline' WHERE id=?").run(instanceId);
  }

  async recordRead(filename: string, instanceId: string): Promise<void> {
    this.db.prepare(
      "INSERT OR REPLACE INTO reads (filename, instance_id, read_at) VALUES (?, ?, datetime('now'))"
    ).run(filename, instanceId);
  }

  async getRoster(): Promise<{ instances: RosterEntry[] }> {
    const pings = this.readPings(60);
    const pingMap = new Map<string, PingData>();
    for (const p of pings) {
      pingMap.set(p.instanceId, p);
    }

    const dbInstances = this.db.prepare(
      "SELECT id, node, status, last_seen, pid, callsign FROM instances ORDER BY node, id"
    ).all() as { id: string; node: string; status: string; last_seen: string; pid: number; callsign: string | null }[];

    const reads = this.db.prepare(
      "SELECT instance_id, COUNT(*) as read_count, MAX(read_at) as last_read FROM reads GROUP BY instance_id"
    ).all() as { instance_id: string; read_count: number; last_read: string }[];
    const readMap = new Map(reads.map((r) => [r.instance_id, r]));

    const seenIds = new Set<string>();
    const roster: RosterEntry[] = [];

    for (const inst of dbInstances) {
      seenIds.add(inst.id);
      const ping = pingMap.get(inst.id);
      const rd = readMap.get(inst.id);
      roster.push({
        instanceId: inst.id,
        nodeId: inst.node,
        callsign: ping?.callsign || inst.callsign || inst.id,
        lastSeen: ping?.timestamp || inst.last_seen,
        online: ping ? true : inst.status === "online",
        reads: rd?.read_count || 0,
        lastRead: rd?.last_read || null,
      });
    }

    for (const ping of pings) {
      if (!seenIds.has(ping.instanceId)) {
        const rd = readMap.get(ping.instanceId);
        roster.push({
          instanceId: ping.instanceId,
          nodeId: ping.nodeId,
          callsign: ping.callsign,
          lastSeen: ping.timestamp,
          online: true,
          reads: rd?.read_count || 0,
          lastRead: rd?.last_read || null,
        });
      }
    }

    return { instances: roster };
  }

  writePing(ping: PingData): void {
    writePingFile(this.pingDir, ping);
  }

  readPings(staleMinutes: number = 60): PingData[] {
    return readPingFiles(this.pingDir, staleMinutes);
  }
}

// --- Remote HyperNet (calls gateway on another node) ---

class HyperNetRemote implements HyperNet {
  private gw: GatewayConfig;
  private pingDir: string;

  constructor(gatewayUrl: string, pingDir: string) {
    this.gw = { url: gatewayUrl, timeout: 15000 };
    this.pingDir = pingDir;
  }

  private async query(operation: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return gatewayCall(this.gw, "claudemail_cnet_query", { operation, params });
  }

  async insertAction(action: Partial<ActionRow>): Promise<number> {
    const result = await this.query("insert_action", {
      brief_filename: action.brief_filename, slug: action.slug,
      action: action.action, priority: action.priority,
      assignee: action.assignee, due_date: action.due_date, notes: action.notes,
    }) as { id: number };
    return result.id;
  }

  async updateAction(id: number, updates: ActionUpdate): Promise<void> {
    await this.query("update_action", { id, ...updates });
  }

  async getActions(statuses: string[]): Promise<ActionRow[]> {
    const result = await this.query("get_actions", { statuses }) as { actions: ActionRow[] };
    return result.actions;
  }

  async listActions(filter: ActionFilter): Promise<ActionRow[]> {
    const result = await this.query("list_actions", filter as Record<string, unknown>) as { actions: ActionRow[] };
    return result.actions;
  }

  async getCheckup(staleHours: number = 4): Promise<CheckupResult> {
    return await this.query("get_checkup", { stale_hours: staleHours }) as CheckupResult;
  }

  async heartbeat(instanceId: string, callsign: string, nodeId: string, _pid: number): Promise<void> {
    await this.query("heartbeat", { instance_id: instanceId, callsign, node: nodeId }).catch(() => {});
  }

  async markOffline(instanceId: string): Promise<void> {
    await this.query("offline", { instance_id: instanceId }).catch(() => {});
  }

  async recordRead(filename: string, instanceId: string): Promise<void> {
    await this.query("record_read", { filename, instance_id: instanceId }).catch(() => {});
  }

  async getRoster(): Promise<{ instances: RosterEntry[] }> {
    return await this.query("get_roster") as { instances: RosterEntry[] };
  }

  writePing(ping: PingData): void {
    writePingFile(this.pingDir, ping);
  }

  readPings(staleMinutes: number = 60): PingData[] {
    return readPingFiles(this.pingDir, staleMinutes);
  }
}

// --- Factory ---

export function createHyperNet(config: ClaudeMailConfig): HyperNet {
  return new HyperNetLocal(config.hypernetDbPath, config.pingDir);
}

export function createRemoteHyperNet(gatewayUrl: string, pingDir: string): HyperNet {
  return new HyperNetRemote(gatewayUrl, pingDir);
}
