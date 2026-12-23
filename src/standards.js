// Legible's own checks for current agent-facing web standards. They run next to the
// agentic-seo checks and use the same result shape. Every check ignores "soft 404s"
// (a 200 response that is really an HTML page), which sites often return for unknown paths.

export const STANDARDS_CATEGORY = { key: 'agent-standards', name: 'Modern agent standards' };
const UA = 'Mozilla/5.0 (compatible; LegibleBot/0.1; agent-readiness audit)';

export const standardsMeta = [
  { id: 'sitemap', name: 'Sitemap', maxScore: 8 },
  { id: 'markdown-negotiation', name: 'Markdown on request', maxScore: 12 },
  { id: 'link-headers', name: 'Link response headers', maxScore: 5 },
  { id: 'content-signals', name: 'Content Signals in robots.txt', maxScore: 5 },
  { id: 'mcp-discovery', name: 'MCP server discovery', maxScore: 12 },
  { id: 'agent-skills', name: 'Agent skills index', maxScore: 8 },
  { id: 'api-catalog', name: 'API catalog / OpenAPI', maxScore: 6 },
  { id: 'oauth-discovery', name: 'OAuth discovery', maxScore: 3 },
].map((m) => ({ ...m, category: STANDARDS_CATEGORY.key }));

const meta = (id) => standardsMeta.find((m) => m.id === id);
const f = (severity, message, fix) => (fix ? { severity, message, fix } : { severity, message });
const result = (id, score, findings) => {
  const m = meta(id);
  const status = score >= m.maxScore * 0.8 ? 'pass' : score > 0 ? 'warn' : 'fail';
  return { id, name: m.name, category: m.category, score: Math.min(score, m.maxScore), maxScore: m.maxScore, status, findings };
};

const looksHtml = (r) => /html/i.test(r.type) || /^\s*<(!doctype|html|\?xml.*\?>\s*<html)/i.test(r.text || '');
const isMarkdownBody = (r) => r.ok && !!r.text && !looksHtml(r) && (/markdown/i.test(r.type) || /^(#|---|>|-|\*|\[)/m.test(r.text.slice(0, 400)));
function parseJson(r) {
  if (!r.ok || !r.text || looksHtml(r)) return null;
  try { return JSON.parse(r.text); } catch { return null; }
}

export function makeFetcher(fetcher = globalThis.fetch) {
  return async function get(url, headers = {}) {
    try {
      const res = await fetcher(url, { headers: { 'User-Agent': UA, Accept: '*/*', ...headers }, signal: AbortSignal.timeout(10_000) });
      const text = res.ok ? (await res.text()).slice(0, 1_500_000) : '';
      return { ok: res.ok, status: res.status, text, type: res.headers.get('content-type') || '', link: res.headers.get('link') || '' };
    } catch (e) {
      return { ok: false, status: 0, text: '', type: '', link: '', error: e.message };
    }
  };
}

export async function runStandardsChecks(siteUrl, { fetcher } = {}) {
  const get = makeFetcher(fetcher);
  const base = new URL(siteUrl);
  const root = new URL('/', base);
  const at = (p) => new URL(p, root).href;

  const [home, mdHome, robots, sitemap, llms] = await Promise.all([
    get(base.href),
    get(base.href, { Accept: 'text/markdown, text/plain;q=0.8, */*;q=0.1' }),
    get(at('/robots.txt')),
    get(at('/sitemap.xml')),
    get(at('/llms.txt')),
  ]);
  const out = [];

  // sitemap
  {
    const fin = [];
    let score = 0;
    const robotsSitemap = robots.ok && !looksHtml(robots) && /^\s*sitemap:\s*\S+/im.test(robots.text);
    const sm = sitemap.ok && /<(urlset|sitemapindex)[\s>]/i.test(sitemap.text) ? sitemap : null;
    if (sm) {
      const n = (sm.text.match(/<loc>/gi) || []).length;
      score += 6;
      fin.push(f('info', `sitemap.xml found with ${n} entries.`));
    } else {
      fin.push(f('warning', 'No valid /sitemap.xml found.', 'Publish a sitemap.xml listing your public pages. Agents and crawlers use it to find content.'));
    }
    if (robotsSitemap) { score += 2; fin.push(f('info', 'robots.txt points to a sitemap.')); }
    else fin.push(f('warning', 'robots.txt has no Sitemap: line.', 'Add "Sitemap: https://yourdomain.com/sitemap.xml" to robots.txt.'));
    out.push(result('sitemap', score, fin));
  }

  // markdown on request
  {
    const fin = [];
    let score = 0;
    if (isMarkdownBody(mdHome)) {
      score = 12;
      fin.push(f('info', 'Homepage returns markdown when asked with Accept: text/markdown.'));
    } else {
      const suffixes = base.pathname === '/' ? ['/index.md', '/index.html.md'] : [base.pathname.replace(/\/$/, '') + '.md'];
      let found = null;
      for (const s of suffixes) {
        const r = await get(at(s));
        if (isMarkdownBody(r)) { found = s; break; }
      }
      if (found) {
        score = 8;
        fin.push(f('info', `A markdown version is available at ${found}, but not through Accept: text/markdown.`));
        fin.push(f('warning', 'Content negotiation for markdown is not enabled.', 'Return markdown when the request has "Accept: text/markdown". Agents ask for it by default.'));
      } else if (/rel=["']?alternate["']?[^,]*text\/markdown|text\/markdown[^,]*rel=["']?alternate/i.test(home.link) || /<link[^>]+type=["']text\/markdown["']/i.test(home.text)) {
        score = 4;
        fin.push(f('warning', 'A markdown alternate is advertised but the homepage does not return markdown on request.'));
      } else {
        fin.push(f('warning', 'No markdown version of the homepage is available.', 'Serve markdown for pages: via a .md URL suffix and/or the Accept: text/markdown header. It cuts the tokens an agent spends on your page.'));
      }
    }
    out.push(result('markdown-negotiation', score, fin));
  }

  // Link headers
  {
    const fin = [];
    const rels = [...(home.link || '').matchAll(/rel=["']?([a-z-]+(?:\s+[a-z-]+)*)["']?/gi)].map((m) => m[1].toLowerCase());
    const useful = rels.filter((r) => /api-catalog|service-doc|service-desc|describedby|alternate|llms|sitemap/.test(r));
    let score = 0;
    if (useful.length) { score = 5; fin.push(f('info', `Link header advertises: ${[...new Set(useful)].join(', ')}.`)); }
    else if (home.link) { score = 2; fin.push(f('warning', 'A Link header exists but points to nothing agent-specific.', 'Add Link headers with rel="api-catalog", "service-doc" or a markdown rel="alternate".')); }
    else fin.push(f('warning', 'No Link response header on the homepage.', 'Send Link headers (for example rel="api-catalog" or rel="service-doc") so agents find your docs without parsing HTML.'));
    out.push(result('link-headers', score, fin));
  }

  // Content Signals
  {
    const fin = [];
    const has = robots.ok && !looksHtml(robots) && /^\s*content-signal:\s*\S+/im.test(robots.text);
    if (has) fin.push(f('info', 'robots.txt declares Content-Signal preferences.'));
    else fin.push(f('warning', 'No Content-Signal line in robots.txt.', 'Add e.g. "Content-Signal: search=yes, ai-input=yes, ai-train=no" to state how AI may use your content.'));
    out.push(result('content-signals', has ? 5 : 0, fin));
  }

  // MCP discovery
  {
    const fin = [];
    let score = 0;
    const paths = ['/.well-known/mcp/server-card.json', '/.well-known/mcp.json', '/.well-known/mcp/server.json', '/.well-known/mcp'];
    const rs = await Promise.all(paths.map((p) => get(at(p))));
    const hit = rs.map((r, i) => ({ r, p: paths[i] })).find((x) => parseJson(x.r));
    if (hit) { score = 12; fin.push(f('info', `MCP server card found at ${hit.p}.`)); }
    else if (llms.ok && !looksHtml(llms) && /\bmcp\b/i.test(llms.text)) {
      score = 5;
      fin.push(f('info', 'llms.txt mentions an MCP server.'));
      fin.push(f('warning', 'No machine-readable MCP server card.', 'Publish /.well-known/mcp/server-card.json so agents can discover and connect to your MCP server automatically.'));
    } else fin.push(f('warning', 'No MCP server card found.', 'If you offer an MCP server, publish /.well-known/mcp/server-card.json describing its endpoint and tools.'));
    out.push(result('mcp-discovery', score, fin));
  }

  // agent skills
  {
    const fin = [];
    const paths = ['/.well-known/agent-skills/index.json', '/.well-known/skills/index.json', '/.well-known/agent-skills.json'];
    const rs = await Promise.all(paths.map((p) => get(at(p))));
    const i = rs.findIndex((r) => parseJson(r));
    if (i >= 0) fin.push(f('info', `Agent skills index found at ${paths[i]}.`));
    else fin.push(f('warning', 'No agent skills index found.', 'Publish /.well-known/agent-skills/index.json listing the skills agents can use with your product.'));
    out.push(result('agent-skills', i >= 0 ? 8 : 0, fin));
  }

  // API catalog / OpenAPI
  {
    const fin = [];
    const paths = ['/.well-known/api-catalog', '/openapi.json', '/.well-known/openapi.json', '/swagger.json', '/api/openapi.json'];
    const rs = await Promise.all(paths.map((p) => get(at(p))));
    const i = rs.findIndex((r) => { const j = parseJson(r); return j && (j.linkset || j.openapi || j.swagger || j.paths); });
    if (i >= 0) fin.push(f('info', `API description found at ${paths[i]}.`));
    else fin.push(f('info', 'No API catalog or OpenAPI document found at the usual paths.', 'If you have a public API, publish /.well-known/api-catalog or an OpenAPI file.'));
    out.push(result('api-catalog', i >= 0 ? 6 : 0, fin));
  }

  // OAuth discovery
  {
    const fin = [];
    const paths = ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration', '/.well-known/oauth-protected-resource'];
    const rs = await Promise.all(paths.map((p) => get(at(p))));
    const i = rs.findIndex((r) => { const j = parseJson(r); return j && (j.issuer || j.authorization_endpoint || j.resource); });
    if (i >= 0) fin.push(f('info', `OAuth metadata found at ${paths[i]}.`));
    else fin.push(f('info', 'No OAuth discovery metadata found. Only matters if agents must sign in to use your product.'));
    out.push(result('oauth-discovery', i >= 0 ? 3 : 0, fin));
  }

  return out;
}

// Bonus checks add points when present but are not held against a site when absent.
// AGENTS.md and skill.md are repository-style files (the agent skills index is the web standard),
// and MCP, API and OAuth discovery only apply to sites that offer those things.
export const BONUS_IDS = new Set(['agents-md', 'skill-md', 'mcp-discovery', 'api-catalog', 'oauth-discovery']);

const countedMax = (r) => (r.bonus ? r.score : r.maxScore);
const gradeFor = (p) => (p >= 90 ? 'A' : p >= 75 ? 'B' : p >= 60 ? 'C' : p >= 40 ? 'D' : 'F');

// Merge extra results into an agentic-seo report and recompute totals, grade and categories.
export function combineReports(raw, extra) {
  const results = [...raw.results, ...extra].map((r) => {
    if (!BONUS_IDS.has(r.id)) return r;
    // a missing optional file is not a failure: soften its findings and keep it out of the denominator
    const findings = r.score > 0 ? r.findings : r.findings.map((x) => (x.severity === 'info' ? x : { ...x, severity: 'info', message: 'Optional: ' + x.message }));
    return { ...r, bonus: true, findings, status: r.score > 0 ? r.status : 'skip' };
  });
  const score = results.reduce((a, r) => a + r.score, 0);
  const maxScore = results.reduce((a, r) => a + countedMax(r), 0);
  const percentage = Math.round((score / maxScore) * 100);
  const names = { ...Object.fromEntries(Object.entries(raw.categories).map(([k, c]) => [k, c.name])), [STANDARDS_CATEGORY.key]: STANDARDS_CATEGORY.name };
  const categories = {};
  for (const [key, name] of Object.entries(names)) {
    const rs = results.filter((r) => r.category === key);
    const cMax = rs.reduce((a, r) => a + countedMax(r), 0);
    if (!cMax) continue;
    const cScore = rs.reduce((a, r) => a + r.score, 0);
    categories[key] = { name, score: cScore, maxScore: cMax, percentage: Math.round((cScore / cMax) * 100) };
  }
  return { ...raw, results, score, maxScore, percentage, grade: gradeFor(percentage), categories };
}
