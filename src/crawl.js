// Downloads a small sample of a site's pages into a temp folder so that
// agentic-seo's content checks (structure, markdown, tokens, meta tags,
// copy-for-AI), which only read files on disk, have something to analyze.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const MAX_PAGES = Number(process.env.CRAWL_MAX_PAGES || 8);
const MAX_BYTES = 2_000_000;
const UA = 'Mozilla/5.0 (compatible; LegibleBot/0.1; agent-readiness audit)';
const SKIP_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|json|xml|pdf|zip|gz|mp4|webm|mp3|woff2?|ttf|otf|txt|rss|atom)$/i;

const bareHost = (h) => h.replace(/^www\./, '');

async function get(fetcher, url) {
  try {
    const res = await fetcher(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,text/markdown;q=0.9,*/*;q=0.5' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { status: res.status };
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) return { status: 413 };
    const text = await res.text();
    if (text.length > MAX_BYTES) return { status: 413 };
    return { status: res.status, text, type: res.headers.get('content-type') || '' };
  } catch (err) {
    return { status: 0, error: err.message };
  }
}

export function extractLinks(base, { html = '', markdown = '', sitemap = '' }) {
  const raw = [
    ...[...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]),
    ...[...html.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)].map((m) => m[1]),
    ...[...sitemap.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]),
  ];
  const out = [];
  const seen = new Set();
  for (const r of raw) {
    let u;
    try {
      u = new URL(r.replace(/&amp;/g, '&'), base);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(u.protocol)) continue;
    if (bareHost(u.hostname) !== bareHost(base.hostname)) continue;
    if (SKIP_EXT.test(u.pathname)) continue;
    u.hash = '';
    u.search = '';
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    out.push(u);
  }
  return out;
}

export function fileNameFor(u, isMarkdown) {
  let p = decodeURIComponent(u.pathname).replace(/\/+$/, '');
  if (!p) p = '/index';
  const segs = p.split('/').filter(Boolean).map((s) => s.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || '_');
  let name = segs.join('/');
  if (isMarkdown) {
    if (!/\.mdx?$/i.test(name)) name += '.md';
  } else if (!/\.html?$/i.test(name)) {
    name += '.html';
  }
  return name;
}

export async function crawlSite(startUrl, { fetcher = globalThis.fetch, maxPages = MAX_PAGES, onEvent = () => {} } = {}) {
  const base = new URL(startUrl);
  onEvent({ msg: `Fetching the homepage ${base.href}` });
  const home = await get(fetcher, base.href);
  if (!home.text) {
    return { ok: false, status: home.status, error: home.error, pages: [] };
  }

  onEvent({ msg: `Homepage loaded (HTTP ${home.status}). Looking for /llms.txt and /sitemap.xml` });
  const root = new URL('/', base);
  const [llms, sitemap] = await Promise.all([
    get(fetcher, new URL('/llms.txt', root).href),
    get(fetcher, new URL('/sitemap.xml', root).href),
  ]);

  const homeLinks = extractLinks(base, { html: home.text });
  const llmsLinks = extractLinks(base, { markdown: llms.text || '' });
  const mapLinks = extractLinks(base, { sitemap: sitemap.text || '' });
  // llms.txt first (what agents are told to read), then the homepage's own links, then the sitemap.
  const queue = [];
  const seen = new Set([base.href]);
  for (const u of [...llmsLinks, ...homeLinks, ...mapLinks]) {
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    queue.push(u);
    if (queue.length >= maxPages - 1) break;
  }

  onEvent({ msg: `${llms.text ? 'Found' : 'No'} llms.txt, ${sitemap.text ? 'found' : 'no'} sitemap.xml. Reading up to ${queue.length + 1} pages` });
  const dir = await mkdtemp(join(tmpdir(), 'legible-'));
  const pages = [];
  const save = async (u, res) => {
    const isMd = /markdown/i.test(res.type) || /\.mdx?$/i.test(u.pathname);
    const isHtml = /html/i.test(res.type) || (!res.type && /<html/i.test(res.text));
    if (!isMd && !isHtml) return;
    const name = fileNameFor(u, isMd && !isHtml);
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, res.text);
    const clean = (v) => (v || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 300);
    const title = clean(res.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const description = clean(res.text.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] || res.text.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1]);
    const h1 = clean(res.text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
    pages.push({ url: u.href, file: name, title, description, h1, tokens: Math.round(res.text.replace(/<[^>]*>/g, ' ').length / 4) });
  };

  // agentic-seo looks for AGENTS.md and skill.md only on disk, never over HTTP, so fetch the
  // well-known ones ourselves into a separate folder (kept apart so they don't inflate the page counts).
  const projectDir = await mkdtemp(join(tmpdir(), 'legible-site-'));
  const looksLikeMarkdown = (r) => r.text && !/html/i.test(r.type) && !/^\s*<(!doctype|html|\?xml)/i.test(r.text);
  const roots = [
    ['AGENTS.md', ['/AGENTS.md', '/.well-known/AGENTS.md']],
    ['CLAUDE.md', ['/CLAUDE.md']],
    ['skill.md', ['/skill.md', '/SKILL.md', '/.well-known/skill.md', '/.well-known/skills/skill.md']],
  ];
  const rootFiles = [];
  await Promise.all(roots.map(async ([name, paths]) => {
    for (const path of paths) {
      const r = await get(fetcher, new URL(path, root).href);
      if (looksLikeMarkdown(r)) {
        await writeFile(join(projectDir, name), r.text);
        rootFiles.push(name);
        onEvent({ msg: `Found ${path}` });
        return;
      }
    }
  }));

  await save(base, home);
  // fetch the rest a few at a time
  for (let i = 0; i < queue.length; i += 4) {
    const batch = queue.slice(i, i + 4);
    const results = await Promise.all(batch.map((u) => get(fetcher, u.href)));
    for (let j = 0; j < batch.length; j++) {
      if (results[j].text) await save(batch[j], results[j]);
      onEvent({ msg: `${results[j].text ? 'Read' : 'Could not read'} ${batch[j].pathname || '/'}` });
    }
  }

  return { ok: true, dir, projectDir, rootFiles, pages };
}
