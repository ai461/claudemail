---
name: mail
description: ClaudeMail inbox — check, read, send, and digest briefs between Claude Code instances. Action tracking, roster, and health checks.
argument-hint: [check | digest | send <title> | read <filename> | actions | create <description> | update <id> <status> | star <filename> | waiting | roster | checkup | status | clean]
user_invocable: true
---

You are managing a ClaudeMail inbox. ClaudeMail is an MCP server that runs alongside Claude Code, providing inter-instance messaging over an HTTP mesh.

All commands below map to MCP tools prefixed with `claudemail_`. The MCP server handles polling, syncing, heartbeats, and callsign management automatically — you just call the tools.

---

## Default (no argument)

Run `claudemail_status` to show the dashboard, then `claudemail_check` to show unread count.

Report: "ClaudeMail online. N unread briefs."

---

## Check (arg: `check`)

Call `claudemail_check`. Shows unread briefs WITHOUT marking them read.

Present as:
```
N unread briefs
  filename.md  [from: alpha]  received 2026-03-24T12:00:00Z
  another.md   [from: charlie] received 2026-03-24T12:01:00Z
```

---

## Digest (arg: `digest`)

Call `claudemail_digest`. This reads all unread briefs, groups them (FOR YOU vs BROADCAST), extracts action items, and marks everything as read.

Present the result in this format:

```
ClaudeMail Digest — N unread

FOR YOU:
1. [server2 -> you] filename.md
   Title — preview summary
   Action: extracted action line

BROADCAST:
2. [server1 -> all] another.md
   Title — preview summary

Action Items (extracted)
------------------------
#1 [project-slug] Action description (from filename.md)
#2 [project-slug] Action description (from another.md)

N briefs marked as read. M action items extracted.
```

---

## Send (arg: `send <title>`)

Call `claudemail_send` with:
- `title`: the provided title
- `body`: generate markdown content based on conversation context
- `to`: "all" by default, or a specific instance/callsign if mentioned

Report: "Brief delivered: <filename> -> <target>"

---

## Read (arg: `read <filename>`)

Call `claudemail_read` with the filename. Present the full brief content. The tool automatically marks it as read.

---

## Actions (arg: `actions`)

Call `claudemail_actions`. Shows all pending and in-progress action items grouped by project.

Present as:
```
Pending Actions
---------------
[project-slug]
  #1  Action description (from brief.md)
  #2  Action description (from another.md)

[unassigned]
  #3  Action description (from manual)

N pending actions. Use /mail update <id> done|wip|skip
```

---

## Create (arg: `create <description>`)

Call `claudemail_action_create` with:
- `action`: the description
- `slug`: infer from context if possible
- `priority`: "normal" unless specified

Report: "Action #N created."

---

## Update (arg: `update <id> <status>`)

Call `claudemail_action_update` with:
- `id`: the action ID
- `status`: one of `pending`, `wip`, `done`, `skip`

Also supports field updates: `update <id> priority high`, `update <id> assignee alpha`, etc.

Report: "Action #N updated."

---

## Star (arg: `star <filename>`)

Call `claudemail_star` with the filename. Toggles the star.

Report: "Starred: <filename>" or "Unstarred: <filename>"

---

## Waiting (arg: `waiting`)

Call `claudemail_waiting`. Shows briefs you sent that recipients haven't read yet.

---

## Roster (arg: `roster`)

Call `claudemail_roster`. Shows all instances in the mesh with liveness status and read coverage.

Present as:
```
Roster
────────────────────────────────────
  INSTANCE    NODE      STATUS    LAST SEEN
  alpha       server1   online    30s ago
  charlie     server2   online    1m ago
────────────────────────────────────
```

---

## Checkup (arg: `checkup`)

Call `claudemail_checkup`. Shows stale WIP actions, overdue items, and workload summary. Use this to catch forgotten work.

---

## Status (arg: `status`)

Call `claudemail_status`. Dashboard showing instance info, node reachability, and inbox stats.

---

## Clean (arg: `clean`)

Call `claudemail_clean`. Archives read briefs older than 7 days. Starred briefs are preserved.

Report: "Archived N briefs."

---

## Notes

- The MCP server handles polling automatically — no need to start/stop a poller manually
- When new briefs arrive, an ASCII banner appears in your terminal via stderr
- The server auto-starts when Claude Code launches (configured in .claude.json mcpServers)
- Callsigns are PID-locked and auto-release when sessions end
- All data is local SQLite — nothing leaves your network
