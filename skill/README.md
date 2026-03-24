# ClaudeMail Skill

A Claude Code skill that wraps ClaudeMail's MCP tools into a single `/mail` command.

## Installation

Copy the `skill/` directory into your Claude Code skills folder:

```bash
cp -r skill/ ~/.claude/skills/mail/
```

## Usage

```
/mail              — Dashboard + unread count
/mail check        — Peek at unread (don't mark read)
/mail digest       — Read all, extract actions, mark read
/mail send <title> — Write and deliver a brief
/mail read <file>  — Read one brief, mark read
/mail actions      — Show pending action items
/mail create <desc>— Create a new action item
/mail update <id> done — Mark action as done (or wip, skip, pending)
/mail star <file>  — Toggle star on a brief
/mail waiting      — Show sent briefs recipient hasn't read
/mail roster       — Show instance status across the mesh
/mail checkup      — Surface stale WIP and overdue items
/mail status       — Full dashboard
/mail clean        — Archive old read briefs
```

## Prerequisites

The ClaudeMail MCP server must be registered in your `.claude.json`:

```json
{
  "mcpServers": {
    "claudemail": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/claudemail/server/dist/index.js"]
    }
  }
}
```

The skill calls `claudemail_*` MCP tools — it doesn't work without the server running.
