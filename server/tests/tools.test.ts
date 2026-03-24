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
  markRead,
  toggleStar,
  getByFilename,
  getInboxStats,
  insertAction,
  getActions,
} from "../src/db";

let db: Database.Database;
let tmpDir: string;
let mailboxDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemail-tools-test-"));
  mailboxDir = path.join(tmpDir, "mailbox");
  fs.mkdirSync(mailboxDir);
  db = openDb(path.join(tmpDir, "test.db"));
});

afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---- Test helpers that replicate tool logic ----

function slugify(text: string): string {
  return text.toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s]+/g, "-")
    .slice(0, 60);
}

function extractPreview(content: string): { title: string; preview: string; actionLine: string | null } {
  const lines = content.split("\n");
  let title = "";
  const metaLines: string[] = [];
  let actionLine: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!title && trimmed.startsWith("# ")) {
      title = trimmed.slice(2).trim();
      continue;
    }
    if (!title) continue;
    if (trimmed === "---") break;
    if (trimmed === "") continue;
    if (/^Action:/i.test(trimmed)) {
      actionLine = trimmed.slice(7).trim();
    }
    if (/^[A-Z][a-z]+(\s[A-Z][a-z]+)?:/.test(trimmed)) {
      metaLines.push(trimmed);
    } else if (trimmed.startsWith("**")) {
      metaLines.push(trimmed);
    }
  }

  return {
    title: title || "(untitled)",
    preview: metaLines.slice(0, 5).join("\n"),
    actionLine,
  };
}

function extractActions(content: string, filename: string): Array<{ slug: string; action: string }> {
  const actions: Array<{ slug: string; action: string }> = [];
  const bodyStart = content.indexOf("---");
  if (bodyStart === -1) return actions;
  const body = content.slice(bodyStart + 3);
  const secondSep = body.indexOf("---");
  const bodyText = secondSep > -1 ? body.slice(0, secondSep) : body;

  const detectedSlug = "general";

  const headerLines = content.split("\n").slice(0, 10);
  for (const line of headerLines) {
    if (/^Action:/i.test(line.trim())) {
      const actionText = line.trim().slice(7).trim();
      if (actionText.length > 5) {
        actions.push({ slug: detectedSlug, action: actionText });
      }
      break;
    }
  }

  const actionVerbs = /\b(fix|add|update|create|build|implement|remove|deploy|review|check|test|configure|refactor|migrate)\b/i;
  const bodyLines = bodyText.split("\n");
  for (const line of bodyLines) {
    const trimmed = line.trim();
    if ((trimmed.startsWith("- ") || trimmed.startsWith("* ")) && actionVerbs.test(trimmed)) {
      const actionText = trimmed.slice(2).trim();
      if (actionText.length > 10 && actions.length < 3) {
        actions.push({ slug: detectedSlug, action: actionText });
      }
    }
  }

  return actions.slice(0, 3);
}

function isForYou(toInstance: string | null, callsign: string | null, instanceId: string): boolean {
  if (!toInstance) return false;
  const to = toInstance.toLowerCase();
  if (to === "all") return false;
  if (callsign && to === callsign.toLowerCase()) return true;
  if (to === instanceId.toLowerCase()) return true;
  return false;
}

// ---- send.ts logic tests ----

describe("send — slug generation", () => {
  it("generates a slug from title", () => {
    expect(slugify("Deploy Blocker — DB Migration")).toBe("deploy-blocker-db-migration");
  });

  it("strips special characters", () => {
    expect(slugify("Fix: the $100 bug!")).toBe("fix-the-100-bug");
  });

  it("truncates to 60 chars", () => {
    const long = "a".repeat(100);
    expect(slugify(long).length).toBe(60);
  });

  it("handles empty string", () => {
    expect(slugify("")).toBe("");
  });
});

describe("send — brief composition", () => {
  it("writes a brief file to mailbox", () => {
    const title = "Test Brief";
    const body = "This is the brief body.";
    const callsign = "alpha";
    const nodeId = "server1";
    const to = "all";
    const slug = slugify(title) || "unnamed-brief";
    const filename = `${slug}.md`;
    const date = "2026-03-24";
    const sig = "// alpha, over";

    const content = `# ClaudeMail Brief: ${title}\n\nDate: ${date}\nFrom: ${callsign} (${nodeId})\nTo: ${to}\n\n---\n\n${body}\n\n---\n${sig}\n`;

    fs.writeFileSync(path.join(mailboxDir, filename), content);

    expect(fs.existsSync(path.join(mailboxDir, filename))).toBe(true);
    const written = fs.readFileSync(path.join(mailboxDir, filename), "utf-8");
    expect(written).toContain("# ClaudeMail Brief: Test Brief");
    expect(written).toContain("From: alpha (server1)");
    expect(written).toContain("To: all");
    expect(written).toContain("This is the brief body.");
    expect(written).toContain("// alpha, over");
  });

  it("deduplicates filenames with counter", () => {
    const slug = "test-brief";
    fs.writeFileSync(path.join(mailboxDir, `${slug}.md`), "first");

    let filename = `${slug}.md`;
    let counter = 2;
    while (fs.existsSync(path.join(mailboxDir, filename))) {
      filename = `${slug}-${counter}.md`;
      counter++;
    }

    expect(filename).toBe("test-brief-2.md");
  });
});

// ---- digest.ts logic tests ----

describe("digest — extractPreview", () => {
  it("extracts title from markdown heading", () => {
    const content = "# My Brief Title\n\nDate: 2026-03-24\nFrom: alpha\n\n---\n\nBody here\n";
    const result = extractPreview(content);
    expect(result.title).toBe("My Brief Title");
  });

  it("extracts meta lines as preview", () => {
    const content = "# Title\n\nDate: 2026-03-24\nFrom: alpha (server1)\nTo: all\n\n---\n\nBody\n";
    const result = extractPreview(content);
    expect(result.preview).toContain("Date: 2026-03-24");
    expect(result.preview).toContain("From: alpha (server1)");
  });

  it("extracts action line", () => {
    const content = "# Title\n\nDate: 2026-03-24\nAction: Fix the deploy pipeline\n\n---\n\nDetails\n";
    const result = extractPreview(content);
    expect(result.actionLine).toBe("Fix the deploy pipeline");
  });

  it("returns null actionLine when no Action header", () => {
    const content = "# Title\n\nDate: 2026-03-24\n\n---\n\nBody\n";
    const result = extractPreview(content);
    expect(result.actionLine).toBeNull();
  });

  it("returns (untitled) for content without heading", () => {
    const content = "No heading here\n\nJust text\n";
    const result = extractPreview(content);
    expect(result.title).toBe("(untitled)");
  });

  it("stops preview at separator", () => {
    const content = "# Title\n\nDate: 2026-03-24\n\n---\n\nThis should not be in preview\n";
    const result = extractPreview(content);
    expect(result.preview).not.toContain("This should not");
  });

  it("captures bold lines as preview", () => {
    const content = "# Title\n\n**Status:** Done\n**Priority:** High\n\n---\n\nBody\n";
    const result = extractPreview(content);
    expect(result.preview).toContain("**Status:** Done");
    expect(result.preview).toContain("**Priority:** High");
  });
});

describe("digest — extractActions", () => {
  it("extracts Action header as an action item", () => {
    const content = "# Title\n\nAction: Deploy the new version to production\n\n---\n\nDetails\n";
    const actions = extractActions(content, "brief.md");
    expect(actions).toHaveLength(1);
    expect(actions[0].action).toBe("Deploy the new version to production");
  });

  it("extracts bullet-pointed actions with action verbs", () => {
    const content = "# Title\n\n---\n\n- Fix the database migration script\n- Update the config for production\n- Just a note (no action verb)\n";
    const actions = extractActions(content, "brief.md");
    expect(actions.length).toBeGreaterThanOrEqual(2);
    expect(actions.some((a) => a.action.includes("Fix the database"))).toBe(true);
    expect(actions.some((a) => a.action.includes("Update the config"))).toBe(true);
  });

  it("limits to 3 actions", () => {
    const content = "# Title\n\nAction: First action item here\n\n---\n\n" +
      "- Fix the first thing in the codebase\n" +
      "- Update the second thing for clarity\n" +
      "- Remove the third thing entirely please\n" +
      "- Add the fourth thing to the system\n";
    const actions = extractActions(content, "brief.md");
    expect(actions.length).toBeLessThanOrEqual(3);
  });

  it("returns empty for content without actions", () => {
    const content = "# Title\n\n---\n\nJust some text with no bullets or action header.\n";
    const actions = extractActions(content, "brief.md");
    expect(actions).toHaveLength(0);
  });

  it("returns empty for content without separator", () => {
    const content = "No separator in this content";
    const actions = extractActions(content, "brief.md");
    expect(actions).toHaveLength(0);
  });

  it("ignores short bullet items", () => {
    const content = "# Title\n\n---\n\n- Fix it\n- Update y\n";
    const actions = extractActions(content, "brief.md");
    expect(actions).toHaveLength(0); // too short (< 10 chars)
  });

  it("recognizes asterisk bullets", () => {
    const content = "# Title\n\n---\n\n* Fix the broken deployment pipeline\n";
    const actions = extractActions(content, "brief.md");
    expect(actions).toHaveLength(1);
  });
});

describe("digest — isForYou routing", () => {
  it("returns true when to matches callsign", () => {
    expect(isForYou("alpha", "alpha", "instance1")).toBe(true);
  });

  it("returns true when to matches instance id", () => {
    expect(isForYou("instance1", "alpha", "instance1")).toBe(true);
  });

  it("returns false for broadcast (all)", () => {
    expect(isForYou("all", "alpha", "instance1")).toBe(false);
  });

  it("returns false when to is null", () => {
    expect(isForYou(null, "alpha", "instance1")).toBe(false);
  });

  it("returns false when to is a different callsign", () => {
    expect(isForYou("charlie", "alpha", "instance1")).toBe(false);
  });

  it("case insensitive matching", () => {
    expect(isForYou("ALPHA", "alpha", "instance1")).toBe(true);
    expect(isForYou("Instance1", "alpha", "instance1")).toBe(true);
  });
});

// ---- clean.ts logic tests ----

describe("clean — archive logic", () => {
  it("moves old read briefs to archive", () => {
    const archiveDir = path.join(mailboxDir, "archive");
    fs.mkdirSync(archiveDir);

    // Insert a brief that's been read a long time ago
    insertBrief(db, { filename: "old.md", source: "s1", received_at: "2026-01-01T00:00:00Z" });
    markRead(db, "old.md");
    // Backdate the read_at
    db.prepare("UPDATE inbox SET read_at = datetime('now', '-30 days') WHERE filename = ?").run("old.md");

    // Write the actual file
    fs.writeFileSync(path.join(mailboxDir, "old.md"), "# Old Brief\n");

    // Run clean logic
    const old = db.prepare(
      "SELECT filename FROM inbox WHERE read_at IS NOT NULL AND starred = 0 AND read_at < datetime('now', '-7 days')"
    ).all() as Array<{ filename: string }>;

    for (const row of old) {
      const src = path.join(mailboxDir, row.filename);
      const dest = path.join(archiveDir, row.filename);
      if (fs.existsSync(src)) {
        fs.renameSync(src, dest);
      }
      db.prepare("DELETE FROM inbox WHERE filename = ?").run(row.filename);
    }

    expect(fs.existsSync(path.join(archiveDir, "old.md"))).toBe(true);
    expect(fs.existsSync(path.join(mailboxDir, "old.md"))).toBe(false);
    expect(getByFilename(db, "old.md")).toBeUndefined();
  });

  it("preserves starred briefs", () => {
    insertBrief(db, { filename: "starred.md", source: "s1", received_at: "2026-01-01T00:00:00Z" });
    markRead(db, "starred.md");
    toggleStar(db, "starred.md");
    db.prepare("UPDATE inbox SET read_at = datetime('now', '-30 days') WHERE filename = ?").run("starred.md");

    fs.writeFileSync(path.join(mailboxDir, "starred.md"), "# Starred Brief\n");

    const old = db.prepare(
      "SELECT filename FROM inbox WHERE read_at IS NOT NULL AND starred = 0 AND read_at < datetime('now', '-7 days')"
    ).all() as Array<{ filename: string }>;

    expect(old).toHaveLength(0); // starred brief excluded
    expect(fs.existsSync(path.join(mailboxDir, "starred.md"))).toBe(true);
  });

  it("preserves unread briefs", () => {
    insertBrief(db, { filename: "unread.md", source: "s1", received_at: "2026-01-01T00:00:00Z" });
    fs.writeFileSync(path.join(mailboxDir, "unread.md"), "# Unread Brief\n");

    const old = db.prepare(
      "SELECT filename FROM inbox WHERE read_at IS NOT NULL AND starred = 0 AND read_at < datetime('now', '-7 days')"
    ).all() as Array<{ filename: string }>;

    expect(old).toHaveLength(0); // unread brief excluded
  });

  it("preserves recently read briefs", () => {
    insertBrief(db, { filename: "recent.md", source: "s1", received_at: "2026-03-24T00:00:00Z" });
    markRead(db, "recent.md");
    fs.writeFileSync(path.join(mailboxDir, "recent.md"), "# Recent Brief\n");

    const old = db.prepare(
      "SELECT filename FROM inbox WHERE read_at IS NOT NULL AND starred = 0 AND read_at < datetime('now', '-7 days')"
    ).all() as Array<{ filename: string }>;

    expect(old).toHaveLength(0); // too recent
  });
});

// ---- check.ts / read.ts / star.ts logic (thin wrappers, test via db) ----

describe("check — unread listing", () => {
  it("returns unread briefs with metadata", () => {
    insertBrief(db, {
      filename: "a.md", source: "s1", received_at: "2026-03-24T12:00:00Z",
      from_instance: "alpha", to_instance: "all",
    });
    insertBrief(db, {
      filename: "b.md", source: "s2", received_at: "2026-03-24T12:01:00Z",
      from_instance: "charlie", to_instance: "bravo",
    });

    const unread = getUnread(db);
    expect(unread).toHaveLength(2);
    expect(unread[0].from_instance).toBe("alpha");
    expect(unread[1].from_instance).toBe("charlie");
  });

  it("excludes read briefs from unread list", () => {
    insertBrief(db, { filename: "a.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });
    insertBrief(db, { filename: "b.md", source: "s1", received_at: "2026-03-24T12:01:00Z" });
    markRead(db, "a.md");

    const unread = getUnread(db);
    expect(unread).toHaveLength(1);
    expect(unread[0].filename).toBe("b.md");
  });
});

describe("status — inbox stats", () => {
  it("returns zeroes for empty inbox", () => {
    const stats = getInboxStats(db);
    expect(stats.total).toBe(0);
    expect(stats.unread).toBe(0);
    expect(stats.starred).toBe(0);
  });

  it("correctly counts mixed states", () => {
    insertBrief(db, { filename: "a.md", source: "s1", received_at: "2026-03-24T12:00:00Z" });
    insertBrief(db, { filename: "b.md", source: "s1", received_at: "2026-03-24T12:01:00Z" });
    insertBrief(db, { filename: "c.md", source: "s1", received_at: "2026-03-24T12:02:00Z" });
    markRead(db, "a.md");
    markRead(db, "b.md");
    toggleStar(db, "b.md");
    toggleStar(db, "c.md");

    const stats = getInboxStats(db);
    expect(stats.total).toBe(3);
    expect(stats.unread).toBe(1); // c.md
    expect(stats.starred).toBe(2); // b.md and c.md
  });
});

// ---- waiting.ts logic ----

describe("waiting — sent brief tracking", () => {
  it("tracks sent briefs by source and from_instance", () => {
    insertBrief(db, {
      filename: "sent-1.md", source: "server1", received_at: "2026-03-24T12:00:00Z",
      from_instance: "alpha", to_instance: "charlie",
    });
    insertBrief(db, {
      filename: "recv-1.md", source: "server2", received_at: "2026-03-24T12:01:00Z",
      from_instance: "charlie", to_instance: "alpha",
    });

    const sent = db.prepare(
      "SELECT filename FROM inbox WHERE source = ? AND from_instance = ? ORDER BY received_at DESC LIMIT 20"
    ).all("server1", "alpha") as Array<{ filename: string }>;

    expect(sent).toHaveLength(1);
    expect(sent[0].filename).toBe("sent-1.md");
  });
});
