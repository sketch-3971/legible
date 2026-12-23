import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runStandardsChecks, combineReports, standardsMeta } from '../src/standards.js';

const mk = (files) => async (url, init = {}) => {
  const u = new URL(url);
  const accept = (init.headers && init.headers.Accept) || '';
  const key = u.pathname + (accept.includes('text/markdown') && files['ACCEPT_MD'] ? '' : '');
  let hit = files[u.pathname];
  if (u.pathname === '/' && accept.includes('text/markdown') && files['MD_HOME']) hit = files['MD_HOME'];
  return {
    ok: !!hit, status: hit ? 200 : 404,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? hit?.[0] ?? null : h.toLowerCase() === 'link' ? hit?.[2] ?? null : null) },
    text: async () => hit?.[1] ?? '',
  };
};
const HTML = ['text/html', '<!doctype html><html><body>app shell</body></html>'];
const by = (r) => Object.fromEntries(r.map((x) => [x.id, x]));

test('a bare site scores zero, and HTML soft-404s are not counted as files', async () => {
  const soft = new Proxy({}, { get: (_, k) => (k === 'MD_HOME' ? undefined : HTML) });
  const r = by(await runStandardsChecks('https://bare.com/', { fetcher: mk(soft) }));
  for (const id of Object.keys(r)) assert.equal(r[id].score, 0, id);
});

test('a well-equipped site earns the points', async () => {
  const files = {
    '/': ['text/html', '<html></html>', '<https://x.com/docs>; rel="service-doc"'],
    MD_HOME: ['text/markdown; charset=utf-8', '# Home\n\nHello'],
    '/robots.txt': ['text/plain', 'User-agent: *\nContent-Signal: search=yes, ai-train=no\nSitemap: https://x.com/sitemap.xml'],
    '/sitemap.xml': ['application/xml', '<urlset><url><loc>https://x.com/</loc></url></urlset>'],
    '/llms.txt': ['text/plain', '# X'],
    '/.well-known/mcp/server-card.json': ['application/json', '{"name":"x","url":"https://x.com/mcp"}'],
    '/.well-known/agent-skills/index.json': ['application/json', '{"skills":[]}'],
    '/openapi.json': ['application/json', '{"openapi":"3.1.0","paths":{}}'],
    '/.well-known/openid-configuration': ['application/json', '{"issuer":"https://x.com"}'],
  };
  const r = await runStandardsChecks('https://x.com/', { fetcher: mk(files) });
  assert.equal(r.reduce((a, x) => a + x.score, 0), standardsMeta.reduce((a, m) => a + m.maxScore, 0));
});

test('markdown via .md suffix only gets partial credit; llms.txt mention of MCP gets partial credit', async () => {
  const files = {
    '/': ['text/html', '<html></html>'],
    '/index.md': ['text/markdown', '# Home'],
    '/llms.txt': ['text/plain', '# X\n- [MCP server](https://x.com/mcp): connect an agent'],
  };
  const r = by(await runStandardsChecks('https://x.com/', { fetcher: mk(files) }));
  assert.equal(r['markdown-negotiation'].score, 8);
  assert.equal(r['mcp-discovery'].score, 5);
});

test('combineReports: bonus checks add points when present and are not penalised when absent', () => {
  const mkRaw = (skill) => ({
    categories: { 'capability-signaling': { name: 'Capability' } },
    results: [
      { id: 'robots-txt', category: 'discovery', score: 8, maxScore: 10, findings: [] },
      { id: 'skill-md', category: 'capability-signaling', score: skill, maxScore: 10, status: 'fail', findings: [{ severity: 'error', message: 'No skill.md' }] },
    ],
  });
  const absent = combineReports(mkRaw(0), []);
  assert.equal(absent.maxScore, 10); // skill.md left out of the denominator
  assert.equal(absent.percentage, 80);
  assert.equal(absent.results[1].findings[0].severity, 'info');
  assert.match(absent.results[1].findings[0].message, /^Optional:/);
  const present = combineReports(mkRaw(10), []);
  assert.equal(present.maxScore, 20);
  assert.equal(present.percentage, 90);
});

test('combineReports recomputes totals, grade and adds the standards category', () => {
  const raw = { categories: {}, results: [{ id: 'a', category: 'x', score: 60, maxScore: 100, findings: [] }] };
  const extra = [{ id: 'sitemap', category: 'agent-standards', score: 50, maxScore: 61, findings: [] }];
  const c = combineReports(raw, extra);
  assert.equal(c.maxScore, 161);
  assert.equal(c.percentage, 68);
  assert.equal(c.grade, 'C');
  assert.equal(c.categories['agent-standards'].maxScore, 61);
});
