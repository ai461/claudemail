/**
 * SQLite database layer — inbox tracking, action items, mailbox sync.
 * Tables: inbox (briefs with read/unread state), actions (extracted action items).
 * All queries are synchronous via better-sqlite3.
 */
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";

export interface InboxRow {
  filename: string;
  source: string;
  received_at: string;
  read_at: string | null;
  summary: string | null;
  processed: number;
  starred: number;
  from_instance: string | null;
  to_instance: string | null;
  from_node: string | null;
  to_node: string | null;
}

export interface ActionRow {
  id: number;
  brief_filename: string;
  slug: string | null;
  action: string;
  status: string;
  created_at: string;
  github_issue: string | null;
  closed_by: string | null;
  closed_at: string | null;
  priority: string;
  assignee: string | null;
  due_date: string | null;
  notes: string | null;
  wip_since: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS inbox (
  filename TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  received_at TEXT NOT NULL,
  read_at TEXT,
  summary TEXT,
  processed INTEGER DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  from_instance TEXT,
  to_instance TEXT,
  from_node TEXT,
  to_node TEXT
);
CREATE INDEX IF NOT EXISTS idx_inbox_unread ON inbox(read_at) WHERE read_at IS NULL;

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

function migrateActions(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info(actions)").all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("priority")) {
    db.exec("ALTER TABLE actions ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
  }
  if (!names.has("assignee")) {
    db.exec("ALTER TABLE actions ADD COLUMN assignee TEXT");
  }
  if (!names.has("due_date")) {
    db.exec("ALTER TABLE actions ADD COLUMN due_date TEXT");
  }
  if (!names.has("notes")) {
    db.exec("ALTER TABLE actions ADD COLUMN notes TEXT");
  }
  if (!names.has("wip_since")) {
    db.exec("ALTER TABLE actions ADD COLUMN wip_since TEXT");
  }
}

function migrateInbox(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info(inbox)").all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("from_node")) db.exec("ALTER TABLE inbox ADD COLUMN from_node TEXT");
  if (!names.has("to_node")) db.exec("ALTER TABLE inbox ADD COLUMN to_node TEXT");
}

export function openDb(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);
  migrateActions(db);
  migrateInbox(db);
  return db;
}

export function getUnread(db: Database.Database): InboxRow[] {
  return db.prepare("SELECT * FROM inbox WHERE read_at IS NULL ORDER BY received_at ASC").all() as InboxRow[];
}

export function getUnreadCount(db: Database.Database): number {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM inbox WHERE read_at IS NULL").get() as { cnt: number };
  return row.cnt;
}

export function getByFilename(db: Database.Database, filename: string): InboxRow | undefined {
  return db.prepare("SELECT * FROM inbox WHERE filename = ?").get(filename) as InboxRow | undefined;
}

export function markRead(db: Database.Database, filename: string): void {
  const now = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
  db.prepare("UPDATE inbox SET read_at = ? WHERE filename = ?").run(now, filename);
}

export function insertBrief(db: Database.Database, row: Partial<InboxRow>): void {
  db.prepare(
    `INSERT OR IGNORE INTO inbox (filename, source, received_at, read_at, summary, from_instance, to_instance, from_node, to_node)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.filename, row.source, row.received_at || new Date().toISOString(),
    row.read_at || null, row.summary || null,
    row.from_instance || null, row.to_instance || null,
    row.from_node || null, row.to_node || null
  );
}

export function toggleStar(db: Database.Database, filename: string): boolean {
  const current = db.prepare("SELECT starred FROM inbox WHERE filename = ?").get(filename) as { starred: number } | undefined;
  if (!current) return false;
  const next = current.starred ? 0 : 1;
  db.prepare("UPDATE inbox SET starred = ? WHERE filename = ?").run(next, filename);
  return next === 1;
}

export function getStarred(db: Database.Database): InboxRow[] {
  return db.prepare("SELECT * FROM inbox WHERE starred = 1 ORDER BY received_at DESC").all() as InboxRow[];
}

export function getInboxStats(db: Database.Database): { total: number; unread: number; starred: number } {
  const total = (db.prepare("SELECT COUNT(*) as cnt FROM inbox").get() as { cnt: number }).cnt;
  const unread = getUnreadCount(db);
  const starred = (db.prepare("SELECT COUNT(*) as cnt FROM inbox WHERE starred = 1").get() as { cnt: number }).cnt;
  return { total, unread, starred };
}

export function getActions(db: Database.Database, statuses: string[]): ActionRow[] {
  const placeholders = statuses.map(() => "?").join(",");
  return db.prepare(
    `SELECT * FROM actions WHERE status IN (${placeholders}) ORDER BY slug, id`
  ).all(...statuses) as ActionRow[];
}

export interface ActionUpdate {
  status?: string;
  priority?: string;
  assignee?: string | null;
  due_date?: string | null;
  notes?: string | null;
  slug?: string | null;
  closed_by?: string;
}

export function updateAction(db: Database.Database, id: number, status: string, closedBy?: string): void {
  if (status === "done" || status === "skip") {
    const now = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
    db.prepare("UPDATE actions SET status = ?, closed_by = ?, closed_at = ?, wip_since = NULL WHERE id = ?")
      .run(status, closedBy || "manual", now, id);
  } else if (status === "wip") {
    const now = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
    db.prepare("UPDATE actions SET status = ?, wip_since = COALESCE(wip_since, ?) WHERE id = ?").run(status, now, id);
  } else {
    db.prepare("UPDATE actions SET status = ? WHERE id = ?").run(status, id);
  }
}

export function updateActionFields(db: Database.Database, id: number, updates: ActionUpdate): void {
  if (updates.status) {
    updateAction(db, id, updates.status, updates.closed_by);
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
    db.prepare(`UPDATE actions SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  }
}

export function insertAction(db: Database.Database, action: Partial<ActionRow>): number {
  const result = db.prepare(
    "INSERT INTO actions (brief_filename, slug, action, priority, assignee, due_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    action.brief_filename, action.slug || null, action.action,
    action.priority || "normal", action.assignee || null,
    action.due_date || null, action.notes || null
  );
  return Number(result.lastInsertRowid);
}

export interface ActionFilter {
  status?: string[];
  slug?: string;
  assignee?: string;
  priority?: string;
}

export function listActions(db: Database.Database, filter: ActionFilter): ActionRow[] {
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
  return db.prepare(
    `SELECT * FROM actions ${where} ORDER BY
      CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 END,
      due_date IS NULL, due_date ASC, id ASC`
  ).all(...values) as ActionRow[];
}

export interface CheckupResult {
  stale_wip: ActionRow[];
  overdue: ActionRow[];
  pending_count: number;
  wip_count: number;
}

export function getCheckup(db: Database.Database, staleHours: number = 4): CheckupResult {
  const now = new Date();
  const cutoff = new Date(now.getTime() - staleHours * 60 * 60 * 1000)
    .toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
  const today = now.toISOString().split("T")[0];

  const staleWip = db.prepare(
    "SELECT * FROM actions WHERE status = 'wip' AND wip_since IS NOT NULL AND wip_since < ? ORDER BY wip_since ASC"
  ).all(cutoff) as ActionRow[];

  const overdue = db.prepare(
    "SELECT * FROM actions WHERE status IN ('pending', 'wip') AND due_date IS NOT NULL AND due_date <= ? ORDER BY due_date ASC"
  ).all(today) as ActionRow[];

  const pendingCount = (db.prepare("SELECT COUNT(*) as cnt FROM actions WHERE status = 'pending'").get() as { cnt: number }).cnt;
  const wipCount = (db.prepare("SELECT COUNT(*) as cnt FROM actions WHERE status = 'wip'").get() as { cnt: number }).cnt;

  return { stale_wip: staleWip, overdue, pending_count: pendingCount, wip_count: wipCount };
}

function parseHeader(content: string, header: string, tokens: string[]): string | null {
  const lines = content.split("\n").slice(0, 10);
  for (const line of lines) {
    if (line.toLowerCase().startsWith(header.toLowerCase() + ":")) {
      const val = line.slice(header.length + 1).toLowerCase();
      for (const tok of tokens) {
        if (val.includes(tok)) return tok;
      }
      if (val.includes("all")) return "all";
    }
  }
  return null;
}

function parseNodeFromHeader(content: string, header: string, nodeIds: string[]): string | null {
  const lines = content.split("\n").slice(0, 10);
  for (const line of lines) {
    if (line.toLowerCase().startsWith(header.toLowerCase() + ":")) {
      const val = line.slice(header.length + 1).toLowerCase();
      for (const nid of nodeIds) {
        if (val.includes(nid)) return nid;
      }
    }
  }
  return null;
}

export function syncMailbox(
  db: Database.Database,
  mailboxDir: string,
  localNodeId: string,
  allCallsigns: string[],
  allInstanceIds: string[],
  allNodeIds: string[]
): number {
  let count = 0;
  const entries = fs.readdirSync(mailboxDir);
  const searchTokens = [...allCallsigns, ...allInstanceIds];

  for (const entry of entries) {
    if (entry === "server" || entry === "archive" || entry.startsWith(".")) continue;
    const fullPath = path.join(mailboxDir, entry);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    if (!entry.endsWith(".md") && !entry.endsWith(".txt")) continue;

    const existing = getByFilename(db, entry);
    if (existing) continue;

    const content = fs.readFileSync(fullPath, "utf-8");
    const fromInst = parseHeader(content, "From", searchTokens);
    const toInst = parseHeader(content, "To", [...searchTokens, "all"]);
    const fromNode = parseNodeFromHeader(content, "From", allNodeIds);
    const toNode = parseNodeFromHeader(content, "To", allNodeIds);
    const receivedAt = new Date(stat.mtimeMs).toISOString();

    insertBrief(db, {
      filename: entry,
      source: localNodeId,
      received_at: receivedAt,
      from_instance: fromInst,
      to_instance: toInst || "all",
      from_node: fromNode,
      to_node: toNode,
    });
    count++;
  }
  return count;
}
