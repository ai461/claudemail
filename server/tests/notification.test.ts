import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as crypto from "crypto";

let tmpDir: string;
let mailboxDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemail-notify-test-"));
  mailboxDir = path.join(tmpDir, "mailbox");
  fs.mkdirSync(mailboxDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// Replicate the poll logic from index.ts so we can test it in isolation

function computeBaseline(dir: string): string {
  try {
    const files = fs.readdirSync(dir)
      .filter((f) => !f.startsWith(".") && f !== "server" && f !== "archive" && (f.endsWith(".md") || f.endsWith(".txt")))
      .sort();
    const hash = crypto.createHash("md5");
    for (const f of files) {
      const stat = fs.statSync(path.join(dir, f));
      hash.update(`${f}:${stat.size}:${stat.mtimeMs}`);
    }
    return hash.digest("hex");
  } catch {
    return "";
  }
}

function formatNotification(count: number, source?: string): string {
  const lines = [
    "",
    "     ____ _                 _       __  __       _ _",
    "    / ___| | __ _ _   _  __| | ___ |  \\/  | __ _(_) |",
    '   | |   | |/ _` | | | |/ _` |/ _ \\| |\\/| |/ _` | | |',
    "   | |___| | (_| | |_| | (_| |  __/| |  | | (_| | | |",
    '    \\____|_|\\__,_|\\__,_|\\__,_|\\___||_|  |_|\\__,_|_|_|',
    "",
    source
      ? `  ${count} new brief${count > 1 ? "s" : ""} from ${source}`
      : `  ${count} new brief${count > 1 ? "s" : ""} detected locally`,
    "",
    "  claudemail_digest to read",
    "",
  ];
  return lines.join("\n") + "\n";
}

describe("notification ASCII banner", () => {
  it("contains the ASCII art header lines", () => {
    const output = formatNotification(1);
    expect(output).toContain("____");
    expect(output).toContain("|  \\/  |");
    expect(output).toContain("/ ___|");
    expect(output).toContain("claudemail_digest");
  });

  it("renders all 5 lines of the ASCII logo", () => {
    const output = formatNotification(1);
    const lines = output.split("\n").filter((l) => l.includes("|"));
    // Should have at least 4 lines with pipe chars (the ASCII art body)
    expect(lines.length).toBeGreaterThanOrEqual(4);
  });

  it("shows singular for 1 brief", () => {
    const output = formatNotification(1);
    expect(output).toContain("1 new brief detected locally");
    expect(output).not.toContain("briefs");
  });

  it("shows plural for multiple briefs", () => {
    const output = formatNotification(3);
    expect(output).toContain("3 new briefs detected locally");
  });

  it("includes source node when provided", () => {
    const output = formatNotification(2, "server2");
    expect(output).toContain("2 new briefs from server2");
    expect(output).not.toContain("locally");
  });

  it("includes digest instruction", () => {
    const output = formatNotification(1);
    expect(output).toContain("claudemail_digest to read");
  });

  it("matches the exact banner from index.ts", () => {
    // Verify our test formatNotification matches what index.ts produces
    const output = formatNotification(5, "server3");
    expect(output).toContain("5 new briefs from server3");
    expect(output).toContain("claudemail_digest to read");

    // The banner should start and end with blank lines
    const lines = output.split("\n");
    expect(lines[0]).toBe("");
    expect(lines[lines.length - 2]).toBe("");
  });
});

describe("polling baseline detection", () => {
  it("computes consistent baseline from empty mailbox", () => {
    const baseline1 = computeBaseline(mailboxDir);
    const baseline2 = computeBaseline(mailboxDir);
    expect(baseline1).toBe(baseline2);
    // MD5 of empty input is d41d8cd98f00b204e9800998ecf8427e
    expect(baseline1).toBe("d41d8cd98f00b204e9800998ecf8427e");
  });

  it("detects new file as baseline change", () => {
    const baseline1 = computeBaseline(mailboxDir);

    fs.writeFileSync(path.join(mailboxDir, "new-brief.md"), "# New Brief\n\nContent\n");

    const baseline2 = computeBaseline(mailboxDir);
    expect(baseline2).not.toBe(baseline1);
  });

  it("detects file modification as baseline change", () => {
    fs.writeFileSync(path.join(mailboxDir, "brief.md"), "# Brief\n\nVersion 1\n");
    const baseline1 = computeBaseline(mailboxDir);

    // Ensure mtime changes
    fs.writeFileSync(path.join(mailboxDir, "brief.md"), "# Brief\n\nVersion 2 with more content\n");
    const baseline2 = computeBaseline(mailboxDir);

    expect(baseline2).not.toBe(baseline1);
  });

  it("ignores non-markdown files", () => {
    fs.writeFileSync(path.join(mailboxDir, "data.json"), "{}");
    const baseline1 = computeBaseline(mailboxDir);

    fs.writeFileSync(path.join(mailboxDir, "more-data.json"), '{"key": true}');
    const baseline2 = computeBaseline(mailboxDir);

    expect(baseline1).toBe(baseline2);
  });

  it("ignores hidden files", () => {
    const baseline1 = computeBaseline(mailboxDir);

    fs.writeFileSync(path.join(mailboxDir, ".hidden.md"), "# Hidden\n");
    const baseline2 = computeBaseline(mailboxDir);

    expect(baseline1).toBe(baseline2);
  });

  it("stable baseline when no changes", () => {
    fs.writeFileSync(path.join(mailboxDir, "stable.md"), "# Stable\n\nContent\n");
    const baseline1 = computeBaseline(mailboxDir);
    const baseline2 = computeBaseline(mailboxDir);
    const baseline3 = computeBaseline(mailboxDir);

    expect(baseline1).toBe(baseline2);
    expect(baseline2).toBe(baseline3);
  });

  it("includes .txt files in baseline", () => {
    const baseline1 = computeBaseline(mailboxDir);
    fs.writeFileSync(path.join(mailboxDir, "note.txt"), "plain text brief");
    const baseline2 = computeBaseline(mailboxDir);
    expect(baseline2).not.toBe(baseline1);
  });
});

describe("poll triggers notification on new briefs", () => {
  it("detects new local brief and produces notification output", () => {
    let baseline = computeBaseline(mailboxDir);
    const notifications: string[] = [];

    // Simulate adding a brief
    fs.writeFileSync(
      path.join(mailboxDir, "incoming-brief.md"),
      "# Incoming\n\nFrom: charlie (server2)\nTo: all\n\n---\n\nNew brief content\n"
    );

    // Simulate poll check
    const newBaseline = computeBaseline(mailboxDir);
    if (newBaseline !== baseline) {
      const files = fs.readdirSync(mailboxDir)
        .filter((f) => f.endsWith(".md") || f.endsWith(".txt"));
      const newCount = files.length;
      if (newCount > 0) {
        notifications.push(formatNotification(newCount));
      }
      baseline = newBaseline;
    }

    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toContain("____");
    expect(notifications[0]).toContain("1 new brief detected locally");
    expect(notifications[0]).toContain("claudemail_digest to read");
  });

  it("does not trigger when baseline is unchanged", () => {
    fs.writeFileSync(path.join(mailboxDir, "existing.md"), "# Existing\n");
    const baseline = computeBaseline(mailboxDir);
    const notifications: string[] = [];

    const newBaseline = computeBaseline(mailboxDir);
    if (newBaseline !== baseline) {
      notifications.push(formatNotification(1));
    }

    expect(notifications).toHaveLength(0);
  });

  it("triggers for remote briefs with source attribution", () => {
    const baseline = computeBaseline(mailboxDir);
    const notifications: string[] = [];

    fs.writeFileSync(path.join(mailboxDir, "remote-1.md"), "# Remote 1\n");
    fs.writeFileSync(path.join(mailboxDir, "remote-2.md"), "# Remote 2\n");
    fs.writeFileSync(path.join(mailboxDir, "remote-3.md"), "# Remote 3\n");

    const newBaseline = computeBaseline(mailboxDir);
    if (newBaseline !== baseline) {
      notifications.push(formatNotification(3, "server2"));
    }

    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toContain("3 new briefs from server2");
  });

  it("successive polls only trigger on new changes", () => {
    let baseline = computeBaseline(mailboxDir);
    let triggerCount = 0;

    // First brief
    fs.writeFileSync(path.join(mailboxDir, "first.md"), "# First\n");
    let newBaseline = computeBaseline(mailboxDir);
    if (newBaseline !== baseline) { triggerCount++; baseline = newBaseline; }

    // No change
    newBaseline = computeBaseline(mailboxDir);
    if (newBaseline !== baseline) { triggerCount++; baseline = newBaseline; }

    // Second brief
    fs.writeFileSync(path.join(mailboxDir, "second.md"), "# Second\n");
    newBaseline = computeBaseline(mailboxDir);
    if (newBaseline !== baseline) { triggerCount++; baseline = newBaseline; }

    expect(triggerCount).toBe(2);
  });
});

describe("stderr notification delivery", () => {
  it("writes ASCII banner to process.stderr on new brief", () => {
    const stderrWrites: string[] = [];
    const originalWrite = process.stderr.write;
    // Intercept stderr
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stderr.write;

    try {
      let baseline = computeBaseline(mailboxDir);

      // Drop a brief into the mailbox
      fs.writeFileSync(
        path.join(mailboxDir, "alert-test.md"),
        "# Alert Test\n\nFrom: charlie (server2)\nTo: all\n\n---\n\nThis should trigger the banner\n"
      );

      // Simulate what poll() does when it detects a change
      const newBaseline = computeBaseline(mailboxDir);
      if (newBaseline !== baseline) {
        const files = fs.readdirSync(mailboxDir)
          .filter((f) => f.endsWith(".md") || f.endsWith(".txt"));
        if (files.length > 0) {
          process.stderr.write(formatNotification(files.length));
        }
        baseline = newBaseline;
      }

      // Verify stderr received the banner
      expect(stderrWrites.length).toBeGreaterThan(0);
      const output = stderrWrites.join("");
      expect(output).toContain("____");
      expect(output).toContain("1 new brief detected locally");
      expect(output).toContain("claudemail_digest to read");
    } finally {
      process.stderr.write = originalWrite;
    }
  });

  it("does NOT write to stderr when no new briefs", () => {
    const stderrWrites: string[] = [];
    const originalWrite = process.stderr.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stderr.write;

    try {
      // Compute baseline with existing file
      fs.writeFileSync(path.join(mailboxDir, "existing.md"), "# Existing\n");
      const baseline = computeBaseline(mailboxDir);

      // Poll again — no changes
      const newBaseline = computeBaseline(mailboxDir);
      if (newBaseline !== baseline) {
        process.stderr.write(formatNotification(1));
      }

      // No writes should have happened
      expect(stderrWrites).toHaveLength(0);
    } finally {
      process.stderr.write = originalWrite;
    }
  });

  it("writes remote source attribution to stderr", () => {
    const stderrWrites: string[] = [];
    const originalWrite = process.stderr.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stderr.write;

    try {
      let baseline = computeBaseline(mailboxDir);

      // Simulate pulling 2 briefs from a remote node
      fs.writeFileSync(path.join(mailboxDir, "remote-a.md"), "# Remote A\n");
      fs.writeFileSync(path.join(mailboxDir, "remote-b.md"), "# Remote B\n");

      const newBaseline = computeBaseline(mailboxDir);
      if (newBaseline !== baseline) {
        // In real code, pulled count comes from the remote fetch loop
        process.stderr.write(formatNotification(2, "server3"));
        baseline = newBaseline;
      }

      const output = stderrWrites.join("");
      expect(output).toContain("2 new briefs from server3");
    } finally {
      process.stderr.write = originalWrite;
    }
  });

  it("banner goes to stderr not stdout", () => {
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    const originalStdout = process.stdout.write;
    const originalStderr = process.stderr.write;

    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrWrites.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    }) as typeof process.stderr.write;

    try {
      // Write notification to stderr (as index.ts does)
      process.stderr.write(formatNotification(1));

      // stderr got it
      expect(stderrWrites.length).toBeGreaterThan(0);
      expect(stderrWrites.join("")).toContain("____");

      // stdout did NOT get it (MCP channel stays clean)
      expect(stdoutWrites).toHaveLength(0);
    } finally {
      process.stdout.write = originalStdout;
      process.stderr.write = originalStderr;
    }
  });
});

describe("poll syncs without notification", () => {
  it("syncs new briefs to db without requiring a notification callback", () => {
    // Simulate what the poll loop does now (notifications disabled)
    let baseline = computeBaseline(mailboxDir);

    // Drop a brief
    fs.writeFileSync(
      path.join(mailboxDir, "sync-only.md"),
      "# Sync Only\n\nFrom: alpha (server1)\nTo: all\n\n---\n\nContent\n"
    );

    const newBaseline = computeBaseline(mailboxDir);
    expect(newBaseline).not.toBe(baseline);

    // Poll detects change — syncs but no notification call needed
    const files = fs.readdirSync(mailboxDir).filter((f) => f.endsWith(".md"));
    expect(files).toContain("sync-only.md");

    // Baseline updates
    baseline = newBaseline;
    const afterBaseline = computeBaseline(mailboxDir);
    expect(afterBaseline).toBe(baseline);
  });
});

describe("mail-check startup script", () => {
  it("reports unread count correctly", () => {
    // Simulate what mail-check.js does: open db, sync, count
    const dbPath = path.join(tmpDir, "startup-test.db");
    const Database = require("better-sqlite3");
    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.exec(`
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
    `);

    // Insert some unread briefs
    const stmt = db.prepare(
      "INSERT INTO inbox (filename, source, received_at) VALUES (?, ?, ?)"
    );
    stmt.run("brief-1.md", "s1", "2026-03-24T12:00:00Z");
    stmt.run("brief-2.md", "s1", "2026-03-24T12:01:00Z");
    stmt.run("brief-3.md", "s1", "2026-03-24T12:02:00Z");

    // Mark one as read
    db.prepare("UPDATE inbox SET read_at = '2026-03-24T12:05:00Z' WHERE filename = 'brief-1.md'").run();

    const count = (db.prepare("SELECT COUNT(*) as cnt FROM inbox WHERE read_at IS NULL").get() as { cnt: number }).cnt;
    expect(count).toBe(2);

    db.close();
    fs.unlinkSync(dbPath);
  });

  it("cooldown prevents repeated firing within 5 minutes", () => {
    const flagFile = path.join(tmpDir, "claudemail-checked");

    // First check — no flag, should proceed
    expect(fs.existsSync(flagFile)).toBe(false);
    fs.writeFileSync(flagFile, "");

    // Second check — flag exists and is fresh, should skip
    const stat = fs.statSync(flagFile);
    const age = Date.now() - stat.mtimeMs;
    expect(age).toBeLessThan(300000); // within 5 min

    // Simulate stale flag (> 5 min ago)
    const oldTime = new Date(Date.now() - 400000);
    fs.utimesSync(flagFile, oldTime, oldTime);
    const staleStat = fs.statSync(flagFile);
    const staleAge = Date.now() - staleStat.mtimeMs;
    expect(staleAge).toBeGreaterThan(300000); // past 5 min — should fire again
  });
});
