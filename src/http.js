// Web server: the site, the JSON API, and the remote MCP endpoint, on one port.
//   GET  /                  site (public/)
//   POST /api/scan          { "url": "example.com", "fresh": false } -> report JSON
//   GET  /api/scan?url=...  same, for quick testing
//   GET  /api/checks        list of checks
//   GET  /api/health        liveness
//   GET  /api/pricing       price and whether online payment is on
//   POST /api/checkout      { url } -> Razorpay order
//   POST /api/fixpack       { url, code | razorpay_* } -> fix files
//   POST /api/waitlist      { email } -> saved to DATA_DIR/waitlist.json
//   POST /mcp               MCP over Streamable HTTP (stateless)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanUrl, listChecks, normalizeUrl, ScanError } from './audit.js';
import { buildFixPack } from './fixpack.js';
import { addToWaitlist } from './waitlist.js';
import { authorize, createOrder, domainOf, paymentsEnabled, priceInr } from './payments.js';

const PORT = Number(process.env.PORT || 8787);
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim());
const RATE_LIMIT = Number(process.env.RATE_LIMIT_PER_MIN || 10);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png',
};

// simple per-IP sliding window for scans
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 10_000) hits.clear();
  return arr.length > RATE_LIMIT;
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes('*')) res.setHeader('Access-Control-Allow-Origin', '*');
  else if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function readJson(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new ScanError('Request body too large.', 413);
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ScanError('Request body must be JSON.', 400);
  }
}

function clientIp(req) {
  // X-Forwarded-For is client-controlled, so only trust it behind a proxy you run (TRUST_PROXY=1);
  // then take the LAST entry, which is the one your proxy appended.
  if (process.env.TRUST_PROXY === '1') {
    const parts = (req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

async function serveStatic(pathname, res) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = normalize(join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: 'Forbidden' });
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

let mcpModule; // loaded on first /mcp call
async function handle(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');

  if (pathname === '/api/health') return sendJson(res, 200, { ok: true });

  if (pathname === '/api/checks' && req.method === 'GET') return sendJson(res, 200, await listChecks());

  if (pathname === '/api/scan' && (req.method === 'POST' || req.method === 'GET')) {
    if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: 'Too many scans. Wait a minute and try again.' });
    const body = req.method === 'POST' ? await readJson(req) : { url: searchParams.get('url'), fresh: searchParams.get('fresh') === '1' };
    const report = await scanUrl(body.url, { fresh: !!body.fresh });
    return sendJson(res, 200, report);
  }

  if (pathname === '/api/scan-stream' && req.method === 'POST') {
    if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: 'Too many scans. Wait a minute and try again.' });
    const body = await readJson(req);
    // Newline-delimited JSON: {type:"log"}..., then {type:"done",report} or {type:"error"}.
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const send = (o) => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
    try {
      const report = await scanUrl(body.url, { fresh: !!body.fresh, onEvent: (e) => send({ type: 'log', ...e }) });
      send({ type: 'done', report });
    } catch (err) {
      if (!(err instanceof ScanError)) console.error(err);
      send({ type: 'error', error: err instanceof ScanError ? err.message : 'Something went wrong on the server.' });
    }
    return res.end();
  }

  if (pathname === '/api/pricing' && req.method === 'GET') {
    return sendJson(res, 200, { priceInr: priceInr(), onlinePayment: paymentsEnabled() });
  }

  if (pathname === '/api/checkout' && req.method === 'POST') {
    const body = await readJson(req);
    const url = normalizeUrl(body.url);
    return sendJson(res, 200, await createOrder(domainOf(url.href)));
  }

  if (pathname === '/api/fixpack' && req.method === 'POST') {
    if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: 'Too many requests. Wait a minute and try again.' });
    const body = await readJson(req);
    const url = normalizeUrl(body.url);
    const dom = domainOf(url.href);
    authorize(body, dom, { commit: false }); // throws 402/403 unless paid or a valid code
    const report = await scanUrl(url.href);
    authorize(body, dom); // bind a code to this site only now that the pack can be delivered
    return sendJson(res, 200, { url: report.url, grade: report.grade, percentage: report.percentage, ...buildFixPack(report) });
  }

  if (pathname === '/api/waitlist' && req.method === 'POST') {
    if (rateLimited(clientIp(req))) return sendJson(res, 429, { error: 'Too many requests. Wait a minute and try again.' });
    const body = await readJson(req, 4 * 1024);
    return sendJson(res, 200, addToWaitlist(body.email));
  }

  if (pathname === '/mcp') {
    if (req.method !== 'POST') {
      // Stateless server: no SSE stream or sessions to open or close.
      return sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null });
    }
    const body = await readJson(req, 1024 * 1024);
    // Rate-limit only actual scans, not handshakes or tool listing.
    if (body?.method === 'tools/call' && body?.params?.name === 'audit_site' && rateLimited(clientIp(req))) {
      return sendJson(res, 429, { jsonrpc: '2.0', error: { code: -32000, message: 'Too many scans. Wait a minute.' }, id: body.id ?? null });
    }
    mcpModule ??= await import('./mcp.js');
    return mcpModule.handleMcpHttp(req, res, body);
  }

  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(pathname, res);
  sendJson(res, 404, { error: 'Not found' });
}

export function createHttpServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof ScanError ? err.status : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Something went wrong on the server.' : err.message });
      else res.end();
    });
  });
}

// Start only when run directly (works on Windows, macOS and Linux).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createHttpServer().listen(PORT, () => {
    console.log(`Legible running on http://localhost:${PORT}  (site, /api/scan, /mcp)`);
  });
}
