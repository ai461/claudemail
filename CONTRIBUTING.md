# Contributing to ClaudeMail

## Getting Started

```bash
cd server
npm install
npm run build
npm test
```

## Development

- TypeScript strict mode
- Tests: `npx vitest run` (125 tests across 7 files)
- Build: `npm run build` (tsc)
- Source: `server/src/` — one file per concern, tools in `server/src/tools/`

## Architecture

- `index.ts` — entry point, poller, heartbeat, cleanup
- `db.ts` — SQLite schema and queries (inbox + actions)
- `hypernet.ts` — mesh networking (local + remote implementations)
- `config.ts` — configuration loading and routing helpers
- `callsign.ts` — PID-locked identity management
- `http-transport.ts` — HTTP gateway calls
- `tools/` — one MCP tool per file

## Adding a Tool

1. Create `server/src/tools/your-tool.ts`
2. Export a `registerYourTool(server, db, config)` function
3. Call `server.registerTool(...)` inside it
4. Import and call it in `index.ts`
5. Add tests in `server/tests/`
6. Add the permission string to the README

## Pull Requests

- Run `npm test` and `npm run build` before submitting
- One feature per PR
- Include tests for new functionality
