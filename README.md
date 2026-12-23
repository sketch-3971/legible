# Legible server

One Node app that runs three things on one port:

| Path | What it is |
|---|---|
| `/` | The Legible website, with a working "Scan site" box |
| `/api/scan` | JSON API: `POST {"url":"example.com"}` returns grade, score, per-check results and a fix list |
| `/mcp` | MCP server (Streamable HTTP) so Claude Code, Cursor and other agents can run audits |

There is also a stdio MCP entry (`src/stdio.js`) for running it locally inside Claude Desktop or Claude Code.

The checks come from [addyosmani/agentic-seo](https://github.com/addyosmani/agentic-seo) (MIT), installed straight from GitHub. Legible calls the same URL-audit path the agentic-seo CLI uses for `--url`.

## Run it

Needs Node 20.10 or newer and git.

```bash
npm install
npm start            # http://localhost:8787
npm test             # unit tests for URL safety checks and report shaping
```

Try a scan:

```bash
curl -X POST localhost:8787/api/scan -H 'content-type: application/json' -d '{"url":"vercel.com"}'
```

## Connect an agent

**Remote (after you deploy):**

```bash
claude mcp add --transport http legible https://YOUR-DOMAIN/mcp
```

**Local, over stdio** (Claude Desktop `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "legible": { "command": "node", "args": ["/full/path/to/legible-server/src/stdio.js"] }
  }
}
```

or `claude mcp add legible -- node /full/path/to/legible-server/src/stdio.js`

Tools exposed:

- `audit_site(url, fresh?)`: scans a site; returns a readable summary plus the full JSON report
- `list_checks()`: the 10 checks with categories and points
- Prompt `fix_agent_readiness(url)`: audit, then write the file changes for the top 3 fixes

Test it with the MCP Inspector: `npx @modelcontextprotocol/inspector node src/stdio.js`

## Paid fix pack

The scan stays free. `POST /api/fixpack` returns tailored files (llms.txt, robots additions, AGENTS.md, skill.md, agent-permissions.json, per-page meta tags, README with order of work) once the caller pays or has a code.

Two ways to unlock:

1. **Unlock codes (start here, no gateway needed).** Someone pays you by UPI, bank transfer or PayPal, then you run `node scripts/issue-code.js "their name"` on the server and send them the code. A code binds to the first site it successfully builds a pack for.
2. **Razorpay checkout.** Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` (test keys first) and a "Pay" button appears. The server creates the order, verifies the HMAC signature and checks the payment was for that domain. Razorpay's own docs say what KYC they need for an individual account; check before relying on it.

Before launch: replace `YOUR-EMAIL@example.com` in `public/index.html`, set `PRICE_INR`, and set `DATA_DIR` to a disk that survives redeploys (free hosts often wipe it, which would lose codes and orders). Behind a proxy set `TRUST_PROXY=1` so rate limits see real client IPs.

Honest limit: some files contain TODO lines (what the product can do, limits, contact) that only the site owner knows. The README in the pack says so.

## Deploy (free tiers)

The scanner makes outbound requests and a scan can take up to a minute, so use a host that runs a normal Node process:

- **Render**: New → Web Service → connect the repo. Build `npm install`, start `npm start`.
- **Railway** or **Fly.io**: use the included `Dockerfile`.

Then point your domain at it. Vercel and Netlify serverless functions have short time limits that a scan can exceed.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8787 | Port to listen on |
| `RATE_LIMIT_PER_MIN` | 10 | Scans per minute per IP (API and MCP `audit_site`) |
| `MAX_CONCURRENT_SCANS` | 3 | Scans running at once; extra requests get a 429 |
| `SCAN_TIMEOUT_MS` | 60000 | Give up on a scan after this long |
| `CACHE_TTL_MS` | 600000 | Reuse a result for the same URL for this long |
| `ALLOWED_ORIGINS` | `*` | Comma-separated origins allowed to call the API from a browser |

If the site is hosted separately from the API, add `<meta name="legible-api" content="https://api.your-domain">` to `public/index.html`.

## Safety

A public scanner fetches URLs that strangers type in, so it guards against being used to reach private networks:

- Only http/https on ports 80 and 443; no credentials in URLs; `localhost`, `.local` and `.internal` are refused.
- The hostname is resolved and refused if any address is private, loopback, link-local or cloud metadata (`169.254.169.254`).
- Every redirect hop made during a scan is re-checked the same way.
- Scans never read files from this server (`dir` and `projectDir` are null in URL mode).

IPv4-mapped IPv6 addresses (such as `::ffff:127.0.0.1`) are now blocked in both forms.

One known gap: a DNS record that changes between the check and the request (DNS rebinding) could still get through. If you run this in a cloud network with sensitive internal services, also block private ranges at the firewall level.

## Files

```
src/audit.js   scanning, URL safety checks, cache, report shaping
src/mcp.js     MCP tools and prompt, HTTP transport handler
src/http.js    web server: site, /api/*, /mcp
src/stdio.js   local MCP entry
public/        the website plus its own llms.txt, robots.txt, AGENTS.md
test/          unit tests
```
