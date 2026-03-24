import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import {
  openDb,
  insertBrief,
  getUnread,
  getUnreadCount,
  getByFilename,
  markRead,
  toggleStar,
  getStarred,
  getInboxStats,
  getActions,
  insertAction,
  ActionUpdate,
  ActionFilter,
  listActions,
  getCheckup,
  syncMailbox,
} from "../src/db";

let db: Database.Database;
let dbPath: string;
let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemail-test-"));
  dbPath = path.join(tmpDir, "test.db");
  db = openDb(dbPath);
});

afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("inbox", () => {
  it("inserts and retrieves a brief", () => {
    insertBrief(db, {
      filename: "test-brief.md",
      source: "server1",
      received_at: "2026-03-24T12:00:00Z",
      from_instance: "alpha",
      to_instance: "all",
    });

    const row = getByFilename(db, "test-brief.md");
    expect(row).toBeDefined();
    expect(row!.filename).toBe("test-brief.md");
    expect(row!.source).toBe("server1");
    expect(row!.from_instance).toBe("alpha");
    expect(row!.to_instance).toBe("all");
    expect(row!.read_at).toBeNull();
  });

  it("counts unread briefs", () => {
    expect(getUnreadCount(db)).toBe(0);

    insertBrief(db, { filename: "a.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });
    insertBrief(db, { filename: "b.md", source: "s1", received_at: "2026-03-24T12:01:00Z" });

    expect(getUnreadCount(db)).toBe(2);
  });

  it("lists unread briefs in order", () => {
    insertBrief(db, { filename: "second.md", source: "s1", received_at: "2026-03-24T12:01:00Z" });
    insertBrief(db, { filename: "first.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });

    const unread = getUnread(db);
    expect(unread).toHaveLength(2);
    expect(unread[0].filename).toBe("first.md");
    expect(unread[1].filename).toBe("second.md");
  });

  it("marks a brief as read", () => {
    insertBrief(db, { filename: "brief.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });

    expect(getUnreadCount(db)).toBe(1);
    markRead(db, "brief.md");
    expect(getUnreadCount(db)).toBe(0);

    const row = getByFilename(db, "brief.md");
    expect(row!.read_at).not.toBeNull();
  });

  it("ignores duplicate inserts", () => {
    insertBrief(db, { filename: "dupe.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });
    insertBrief(db, { filename: "dupe.md", source: "s2", received_at: "2026-03-24T13:00:00Z" });

    // Should still be only 1 row (INSERT OR IGNORE)
    const stats = getInboxStats(db);
    expect(stats.total).toBe(1);
  });

  it("toggles star on a brief", () => {
    insertBrief(db, { filename: "star-me.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });

    const starred1 = toggleStar(db, "star-me.md");
    expect(starred1).toBe(true);

    const starredList = getStarred(db);
    expect(starredList).toHaveLength(1);
    expect(starredList[0].filename).toBe("star-me.md");

    const starred2 = toggleStar(db, "star-me.md");
    expect(starred2).toBe(false);
    expect(getStarred(db)).toHaveLength(0);
  });

  it("returns false when starring nonexistent brief", () => {
    expect(toggleStar(db, "nope.md")).toBe(false);
  });

  it("returns correct inbox stats", () => {
    insertBrief(db, { filename: "a.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });
    insertBrief(db, { filename: "b.md", source: "s1", received_at: "2026-03-24T12:01:00Z" });
    markRead(db, "a.md");
    toggleStar(db, "b.md");

    const stats = getInboxStats(db);
    expect(stats.total).toBe(2);
    expect(stats.unread).toBe(1);
    expect(stats.starred).toBe(1);
  });
});

describe("actions", () => {
  it("inserts an action and retrieves it", () => {
    const id = insertAction(db, {
      brief_filename: "brief.md",
      slug: "my-project",
      action: "Fix the bug",
      priority: "high",
    });

    expect(id).toBeGreaterThan(0);

    const actions = getActions(db, ["pending"]);
    expect(actions).toHaveLength(1);
    expect(actions[0].action).toBe("Fix the bug");
    expect(actions[0].slug).toBe("my-project");
    expect(actions[0].priority).toBe("high");
    expect(actions[0].status).toBe("pending");
  });

  it("inserts with defaults", () => {
    const id = insertAction(db, {
      brief_filename: "manual",
      action: "Do something",
    });

    const actions = getActions(db, ["pending"]);
    expect(actions).toHaveLength(1);
    expect(actions[0].priority).toBe("normal");
    expect(actions[0].assignee).toBeNull();
    expect(actions[0].due_date).toBeNull();
  });

  it("filters by status", () => {
    insertAction(db, { brief_filename: "a.md", action: "Pending item" });

    // Mark as wip via direct SQL
    const id = insertAction(db, { brief_filename: "b.md", action: "WIP item" });
    db.prepare("UPDATE actions SET status = 'wip' WHERE id = ?").run(id);

    const id2 = insertAction(db, { brief_filename: "c.md", action: "Done item" });
    db.prepare("UPDATE actions SET status = 'done' WHERE id = ?").run(id2);

    expect(getActions(db, ["pending"])).toHaveLength(1);
    expect(getActions(db, ["wip"])).toHaveLength(1);
    expect(getActions(db, ["done"])).toHaveLength(1);
    expect(getActions(db, ["pending", "wip"])).toHaveLength(2);
  });

  it("lists actions with filters", () => {
    insertAction(db, { brief_filename: "a.md", slug: "proj-a", action: "Task A", priority: "high" });
    insertAction(db, { brief_filename: "b.md", slug: "proj-b", action: "Task B", priority: "low" });
    insertAction(db, { brief_filename: "c.md", slug: "proj-a", action: "Task C", priority: "normal", assignee: "alpha" });

    // Filter by slug
    const projA = listActions(db, { status: ["pending"], slug: "proj-a" });
    expect(projA).toHaveLength(2);

    // Filter by priority
    const high = listActions(db, { status: ["pending"], priority: "high" });
    expect(high).toHaveLength(1);
    expect(high[0].action).toBe("Task A");

    // Filter by assignee
    const alpha = listActions(db, { status: ["pending"], assignee: "alpha" });
    expect(alpha).toHaveLength(1);
    expect(alpha[0].action).toBe("Task C");
  });

  it("sorts actions by priority then due date", () => {
    insertAction(db, { brief_filename: "a.md", action: "Low", priority: "low" });
    insertAction(db, { brief_filename: "b.md", action: "Critical", priority: "critical" });
    insertAction(db, { brief_filename: "c.md", action: "High with date", priority: "high", due_date: "2026-03-25" });
    insertAction(db, { brief_filename: "d.md", action: "High no date", priority: "high" });

    const all = listActions(db, { status: ["pending"] });
    expect(all[0].action).toBe("Critical");
    expect(all[1].action).toBe("High with date");
    expect(all[2].action).toBe("High no date");
    expect(all[3].action).toBe("Low");
  });
});

describe("checkup", () => {
  it("detects overdue actions", () => {
    insertAction(db, {
      brief_filename: "a.md",
      action: "Overdue item",
      due_date: "2020-01-01",
    });

    const result = getCheckup(db, 4);
    expect(result.overdue).toHaveLength(1);
    expect(result.overdue[0].action).toBe("Overdue item");
  });

  it("detects stale WIP", () => {
    const id = insertAction(db, { brief_filename: "a.md", action: "Stale WIP" });
    const oldTime = new Date(Date.now() - 10 * 3600 * 1000)
      .toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
    db.prepare("UPDATE actions SET status = 'wip', wip_since = ? WHERE id = ?").run(oldTime, id);

    const result = getCheckup(db, 4);
    expect(result.stale_wip).toHaveLength(1);
    expect(result.wip_count).toBe(1);
  });

  it("reports clean when nothing is stale or overdue", () => {
    insertAction(db, { brief_filename: "a.md", action: "Normal item" });

    const result = getCheckup(db, 4);
    expect(result.stale_wip).toHaveLength(0);
    expect(result.overdue).toHaveLength(0);
    expect(result.pending_count).toBe(1);
  });
});

describe("syncMailbox", () => {
  it("syncs markdown files from mailbox directory", () => {
    const mailboxDir = path.join(tmpDir, "mailbox");
    fs.mkdirSync(mailboxDir);

    fs.writeFileSync(
      path.join(mailboxDir, "brief-1.md"),
      "# Test Brief\n\nFrom: alpha\nTo: all\n\n---\n\nHello world\n"
    );
    fs.writeFileSync(
      path.join(mailboxDir, "brief-2.md"),
      "# Another Brief\n\nFrom: charlie\nTo: bravo\n\n---\n\nContent here\n"
    );
    fs.writeFileSync(path.join(mailboxDir, "not-a-brief.json"), "{}");

    const count = syncMailbox(db, mailboxDir, "server1", ["alpha", "bravo", "charlie"], ["inst1", "inst2"], ["server1", "server2"]);
    expect(count).toBe(2);

    // Second sync should find nothing new
    const count2 = syncMailbox(db, mailboxDir, "server1", ["alpha", "bravo", "charlie"], ["inst1", "inst2"], ["server1", "server2"]);
    expect(count2).toBe(0);
  });

  it("parses From/To headers from brief content", () => {
    const mailboxDir = path.join(tmpDir, "mailbox");
    fs.mkdirSync(mailboxDir);

    fs.writeFileSync(
      path.join(mailboxDir, "routed.md"),
      "# Routed Brief\n\nFrom: alpha (server1)\nTo: charlie (server2)\n\n---\n\nContent\n"
    );

    syncMailbox(db, mailboxDir, "server1", ["alpha", "charlie"], ["inst1"], ["server1", "server2"]);

    const row = getByFilename(db, "routed.md");
    expect(row).toBeDefined();
    expect(row!.from_instance).toBe("alpha");
    expect(row!.to_instance).toBe("charlie");
  });

  it("skips hidden files, server, and archive dirs", () => {
    const mailboxDir = path.join(tmpDir, "mailbox");
    fs.mkdirSync(mailboxDir);
    fs.mkdirSync(path.join(mailboxDir, "server"));
    fs.mkdirSync(path.join(mailboxDir, "archive"));

    fs.writeFileSync(path.join(mailboxDir, ".hidden.md"), "hidden");
    fs.writeFileSync(path.join(mailboxDir, "real.md"), "# Real\n\nFrom: alpha\nTo: all\n");

    const count = syncMailbox(db, mailboxDir, "s1", ["alpha"], ["inst1"], ["s1"]);
    expect(count).toBe(1);
    expect(getByFilename(db, ".hidden.md")).toBeUndefined();
    expect(getByFilename(db, "real.md")).toBeDefined();
  });
});
