/** Digest all unread briefs — groups FOR YOU vs BROADCAST, extracts actions, marks read. */
import * as fs from "fs";
import * as path from "path";
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { ClaudeMailConfig, getAllCallsigns, getRemoteNodes, getGatewayUrl, PROJECT_SLUGS } from "../config";
import { getUnread, markRead, syncMailbox, InboxRow } from "../db";
import { getActiveCallsign } from "../callsign";
import { gatewayCall, GatewayConfig } from "../http-transport";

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
  // Extract action items from brief body — look for bullet points with actionable verbs
  const actions: Array<{ slug: string; action: string }> = [];
  const bodyStart = content.indexOf("---");
  if (bodyStart === -1) return actions;
  const body = content.slice(bodyStart + 3);
  const secondSep = body.indexOf("---");
  const bodyText = secondSep > -1 ? body.slice(0, secondSep) : body;

  // Try to detect which project slug this brief is about
  const lower = (filename + " " + content).toLowerCase();
  let detectedSlug = "general";
  for (const slug of PROJECT_SLUGS) {
    if (lower.includes(slug)) {
      detectedSlug = slug;
      break;
    }
  }

  // Look for Action: line in frontmatter
  const lines = content.split("\n").slice(0, 10);
  for (const line of lines) {
    if (/^Action:/i.test(line.trim())) {
      const actionText = line.trim().slice(7).trim();
      if (actionText.length > 5) {
        actions.push({ slug: detectedSlug, action: actionText });
      }
      break;
    }
  }

  // Look for bullet-pointed actions in body (lines starting with - that contain action verbs)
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

interface DigestBrief {
  filename: string;
  source: string;
  received_at: string;
  from_instance: string | null;
  to_instance: string | null;
  starred: boolean;
  title: string;
  preview: string;
  actionLine: string | null;
  group: "for_you" | "broadcast";
  actions: Array<{ slug: string; action: string }>;
}

function isForYou(row: InboxRow, callsign: string | null, instanceId: string): boolean {
  if (!row.to_instance) return false;
  const to = row.to_instance.toLowerCase();
  if (to === "all") return false;
  if (callsign && to === callsign.toLowerCase()) return true;
  if (to === instanceId.toLowerCase()) return true;
  return false;
}

export function registerDigest(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_digest",
    {
      description: "Read all unread briefs — groups FOR YOU vs BROADCAST, extracts actions, marks read.",
    },
    async (_args: ToolInput): Promise<ToolResult> => {
      const allCallsigns = getAllCallsigns();
      const allInstanceIds = config.instances.map((i) => i.id);
      const allNodeIds = config.nodes.map((n) => n.id);
      syncMailbox(db, config.mailboxDir, config.localNodeId, allCallsigns, allInstanceIds, allNodeIds);

      const unread = getUnread(db);
      if (unread.length === 0) {
        return { content: [{ type: "text", text: JSON.stringify({ unread_count: 0, for_you: [], broadcast: [], actions: [] }) }] };
      }

      const callsign = getActiveCallsign();
      const remoteNodes = getRemoteNodes(config.localNodeId);

      const forYou: DigestBrief[] = [];
      const broadcast: DigestBrief[] = [];
      const allActions: Array<{ slug: string; action: string; from_brief: string }> = [];

      for (const row of unread) {
        const localPath = path.join(config.mailboxDir, row.filename);
        let content: string;
        if (fs.existsSync(localPath)) {
          content = fs.readFileSync(localPath, "utf-8");
        } else {
          content = "";
          for (const node of remoteNodes) {
            try {
              const gw: GatewayConfig = { url: getGatewayUrl(node) };
              const result = await gatewayCall(gw, "claudemail_brief_read", { filename: row.filename }) as { content: string };
              content = result.content;
              break;
            } catch {}
          }
        }

        const { title, preview, actionLine } = extractPreview(content);
        const actions = extractActions(content, row.filename);
        const directed = isForYou(row, callsign, config.localInstanceId);

        const brief: DigestBrief = {
          filename: row.filename,
          source: row.source,
          received_at: row.received_at,
          from_instance: row.from_instance,
          to_instance: row.to_instance,
          starred: row.starred === 1,
          title,
          preview,
          actionLine,
          group: directed ? "for_you" : "broadcast",
          actions,
        };

        if (directed) {
          forYou.push(brief);
        } else {
          broadcast.push(brief);
        }

        for (const a of actions) {
          allActions.push({ ...a, from_brief: row.filename });
        }

        markRead(db, row.filename);
      }

      // Insert extracted actions into local DB
      const insertedActionIds: number[] = [];
      const insertStmt = db.prepare(
        "INSERT INTO actions (brief_filename, slug, action) VALUES (?, ?, ?)"
      );
      for (const a of allActions) {
        try {
          const result = insertStmt.run(a.from_brief, a.slug, a.action);
          insertedActionIds.push(Number(result.lastInsertRowid));
        } catch {}
      }

      // Mark briefs as processed
      const processStmt = db.prepare("UPDATE inbox SET processed = 1 WHERE filename = ?");
      for (const row of unread) {
        processStmt.run(row.filename);
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            unread_count: unread.length,
            for_you: forYou,
            broadcast,
            actions: allActions,
            action_ids: insertedActionIds,
          }),
        }],
      };
    }
  );
}
