import { lookup as callbackLookup } from 'node:dns';
import { Agent } from 'undici';
// Core scanner: wraps agentic-seo's URL audit with input checks, a cache,
// a concurrency cap and a time limit. Shared by the web API and the MCP server.
import { lookup } from 'node:dns/promises';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import { crawlSite } from './crawl.js';
import { runStandardsChecks, combineReports, standardsMeta, STANDARDS_CATEGORY } from './standards.js';

const SCAN_TIMEOUT_MS = Number(process.env.SCAN_TIMEOUT_MS || 60_000);
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10 * 60_000);
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_SCANS || 3);

export class ScanError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------- agentic-seo loading ----------
// agentic-seo only exports directory audits; its URL mode lives in runner.js
// (the same call its CLI makes for --url). We resolve the package entry and
// load runner.js next to it. Loaded lazily so the rest of the server can start
// and be tested without it.
let enginePromise;
function loadEngine() {
  enginePromise ??= (async () => {
    const entry = import.meta.resolve('agentic-seo'); // .../agentic-seo/src/index.js
    const [{ runAudit }, { checkers, categories }] = await Promise.all([
      import(new URL('./runner.js', entry).href),
      import(entry),
    ]);
    return { runAudit, checkers, categories };
  })();
  return enginePromise;
}

export async function listChecks() {
  const { checkers, categories } = await loadEngine();
  return [
    ...checkers.map((c) => ({
      id: c.meta.id,
      name: c.meta.name,
      category: categories[c.meta.category]?.name ?? c.meta.category,
      maxScore: c.meta.maxScore,
    })),
    ...standardsMeta.map((m) => ({ id: m.id, name: m.name, category: STANDARDS_CATEGORY.name, maxScore: m.maxScore })),
  ];
}

// ---------- URL validation (blocks scans of private networks) ----------
export function normalizeUrl(input) {
  if (typeof input !== 'string' || !input.trim()) throw new ScanError('Enter a domain or URL to scan.');
  let raw = input.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ScanError(`"${input}" is not a valid URL.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ScanError('Only http and https URLs can be scanned.');
  if (url.username || url.password) throw new ScanError('URLs with a username or password are not allowed.');
  if (url.port && !['80', '443'].includes(url.port)) throw new ScanError('Only the standard ports 80 and 443 can be scanned.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ScanError('Local and internal addresses cannot be scanned.');
  }
  if (!net.isIP(host) && !host.includes('.')) throw new ScanError('Enter a full domain, such as example.com.');
  url.hash = '';
  return url;
}

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  let v6 = ip.toLowerCase().replace(/%.*$/, '');
  // IPv4-mapped addresses: dotted (::ffff:1.2.3.4) or the hex form URL parsing produces (::ffff:7f00:1)
  const dotted = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPrivateIp(dotted[1]);
  const hex = v6.match(/^(?:0:){0,5}:?(?:ffff:)(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/) || v6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  // NAT64 (64:ff9b::/96) embeds an IPv4 address too
  const nat = v6.match(/^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (nat) {
    const hi = parseInt(nat[1], 16), lo = parseInt(nat[2], 16);
    return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return (
    v6 === '::' || v6 === '::1' ||
    v6.startsWith('fc') || v6.startsWith('fd') ||
    /^fe[89ab]/.test(v6) || v6.startsWith('ff')
  );
}

export async function assertPublicHost(url, resolver = lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addrs;
  try {
    addrs = net.isIP(host) ? [{ address: host }] : await resolver(host, { all: true });
  } catch {
    throw new ScanError(`Could not find ${host}. Check the spelling of the domain.`, 422);
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new ScanError('That address points to a private network and cannot be scanned.');
  }
}

// ---------- guarded fetch ----------
// agentic-seo calls the global fetch and lets it follow redirects. A public
// site could redirect to an internal address, so every hop is checked here.
// This server makes no other outbound requests, so wrapping the global is safe.
const nativeFetch = globalThis.fetch;
export async function guardedFetch(input, init = {}, resolver = lookup) {
  let target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  for (let hop = 0; hop <= 5; hop++) {
    if (!['http:', 'https:'].includes(target.protocol)) throw new TypeError('Blocked non-http URL');
    await assertPublicHost(target, resolver);
    const res = await nativeFetch(target, { ...init, redirect: 'manual' });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      target = new URL(loc, target);
      continue;
    }
    return res;
  }
  throw new TypeError('Too many redirects');
}
globalThis.fetch = (input, init) => guardedFetch(input, init);

// ---------- scanning ----------
const cache = new Map(); // href -> { at, report }
const inflight = new Map(); // href -> Promise
let running = 0;

export async function scanUrl(input, { fresh = false, onEvent = () => {} } = {}) {
  const url = normalizeUrl(input);
  const key = url.href;

  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    onEvent({ msg: 'Using a result from the last 10 minutes' });
    return { ...hit.report, cached: true };
  }
  if (inflight.has(key)) {
    onEvent({ msg: 'This site is already being scanned. Waiting for that result' });
    return inflight.get(key);
  }
  if (running >= MAX_CONCURRENT) throw new ScanError('The scanner is busy. Try again in a few seconds.', 429);

  const job = (async () => {
    running++;
    try {
      onEvent({ msg: `Checking that ${url.hostname} is a public address` });
      await assertPublicHost(url);
      const { runAudit } = await loadEngine();
      let timer;
      let crawlDir, crawlProjectDir;
      const work = (async () => {
        // agentic-seo's content checks only read files on disk, so download a
        // sample of the site's pages into a temp folder and point them at it.
        const crawl = await crawlSite(key, { onEvent });
        if (!crawl.ok) {
          const why = crawl.status ? `it answered with HTTP ${crawl.status}` : 'it did not respond';
          throw new ScanError(`Could not load ${key}: ${why}. The site may be down or blocking automated requests.`, 422);
        }
        crawlDir = crawl.dir;
        crawlProjectDir = crawl.projectDir;
        // dir and projectDir are both temp folders, so no file on this server is read into a report.
        onEvent({ msg: `Running the 10 core checks on ${crawl.pages.length} page${crawl.pages.length === 1 ? '' : 's'}` });
        const rawBase = await runAudit({ dir: crawl.dir, projectDir: crawl.projectDir, url: key, config: {} }, {
          onProgress: (p) => onEvent({ msg: `Check ${p.current + 1} of ${p.total}: ${p.checker}`, step: p.current + 1, total: p.total }),
        });
        onEvent({ msg: 'Running the 8 modern-standards checks (markdown on request, MCP, skills, sitemap, headers …)' });
        const extra = await runStandardsChecks(key);
        onEvent({ msg: `Standards checks done: ${extra.filter((e) => e.score > 0).length} of ${extra.length} found` });
        const raw = combineReports(rawBase, extra);
        return { raw, pages: crawl.pages };
      })();
      const { raw, pages } = await Promise.race([
        work,
        new Promise((_, rej) => {
          timer = setTimeout(() => rej(new ScanError('The scan took too long. The site may be slow or blocking automated requests.', 504)), SCAN_TIMEOUT_MS);
        }),
      ]).finally(() => {
        clearTimeout(timer);
        work.catch(() => {}).finally(() => crawlDir && Promise.all([crawlDir, crawlProjectDir].map((d) => rm(d, { recursive: true, force: true }).catch(() => {}))));
      });
      const report = shapeReport(key, raw);
      report.pagesAnalyzed = pages.map((p) => p.url);
      report.pageInfo = pages.map(({ url, title, description, h1, tokens }) => ({ url, title, description, h1, tokens }));
      cache.set(key, { at: Date.now(), report });
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return report;
    } finally {
      running--;
      inflight.delete(key);
    }
  })();
  inflight.set(key, job);
  return job;
}

// Compact, stable shape for the site and for agents.
export function shapeReport(url, raw) {
  const checks = raw.results.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    score: r.score,
    maxScore: r.maxScore,
    status: r.status,
    bonus: !!r.bonus,
    findings: (r.findings || [])
      .filter((f) => f.severity !== 'info')
      .map((f) => ({ severity: f.severity, message: f.message })),
  }));
  const fixFirst = checks
    .filter((c) => c.score < c.maxScore && !(c.bonus && c.score === 0))
    .sort((a, b) => b.maxScore - b.score - (a.maxScore - a.score))
    .slice(0, 5)
    .map((c) => ({
      check: c.id,
      name: c.name,
      pointsAvailable: +(c.maxScore - c.score).toFixed(1),
      reason: c.findings[0]?.message ?? 'Partially passing',
    }));
  return {
    url,
    scannedAt: new Date().toISOString(),
    grade: raw.grade,
    percentage: raw.percentage,
    score: raw.score,
    maxScore: raw.maxScore,
    categories: Object.fromEntries(
      Object.entries(raw.categories).map(([k, c]) => [k, { name: c.name, score: c.score, maxScore: c.maxScore, percentage: c.percentage }])
    ),
    checks,
    fixFirst,
    summary: raw.summary,
    engine: 'agentic-seo checks (MIT, github.com/addyosmani/agentic-seo) plus Legible modern-standards checks',
  };
}

export function reportToText(r) {
  const lines = [
    `Agent readiness for ${r.url}: ${r.percentage}/100, grade ${r.grade}${r.cached ? ' (cached)' : ''}`,
    r.pagesAnalyzed ? `Pages analyzed: ${r.pagesAnalyzed.length}` : '',
    '',
    'Checks:',
    ...r.checks.map((c) => `- [${c.status}] ${c.name} (${c.id}): ${+c.score.toFixed(1)}/${c.maxScore}`),
  ];
  if (r.fixFirst.length) {
    lines.push('', 'Fix first (most points available):');
    r.fixFirst.forEach((f, i) => lines.push(`${i + 1}. ${f.name} (+${f.pointsAvailable}): ${f.reason}`));
  }
  lines.push('', 'Scores are directional guidance from heuristic checks, not guarantees.');
  return lines.join('\n');
}
