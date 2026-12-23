# Legible: notes for agents

Legible audits a public website for AI agent readiness and returns a score out of 100, an A–F grade and a ranked fix list.

## How to call it

- MCP (preferred): connect to `/mcp` over Streamable HTTP and call `audit_site` with `{"url": "example.com"}`.
- HTTP: `POST /api/scan` with `{"url": "example.com"}`; add `"fresh": true` to skip the 10-minute cache.

## Limits

- About 10 scans per minute per client. A 429 response means wait and retry.
- A scan takes 10–60 seconds. Only public http/https sites on ports 80/443 can be scanned.
- Scores are heuristic guidance, not guarantees.
