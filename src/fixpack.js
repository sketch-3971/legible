// Builds the paid "fix pack": ready-to-publish files tailored to one scanned site.
// Pure functions: take a scan report (with pageInfo from the crawl) and return { files, notes }.

const host = (u) => new URL(u).hostname.replace(/^www\./, '');
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const failing = (report, id) => {
  const c = report.checks.find((x) => x.id === id);
  return !c || c.score < c.maxScore;
};

function siteName(report) {
  const home = report.pageInfo?.[0];
  const t = clean(home?.title).split(/\s[|\-–—·:]\s/)[0];
  return clip(t || host(report.url), 60);
}

function siteDescription(report) {
  const home = report.pageInfo?.[0];
  return clean(home?.description) || clean(home?.h1) || `Website at ${host(report.url)}.`;
}

function pageLabel(p) {
  return clip(clean(p.h1) || clean(p.title).split(/\s[|\-–—·:]\s/)[0] || new URL(p.url).pathname, 70);
}

export function makeLlmsTxt(report) {
  const origin = new URL(report.url).origin;
  const pages = (report.pageInfo || []).slice(0, 8);
  const lines = [`# ${siteName(report)}`, '', `> ${siteDescription(report)}`, '', '## Key pages', ''];
  for (const p of pages) {
    const path = new URL(p.url).pathname || '/';
    const desc = clip(clean(p.description) || clean(p.title) || pageLabel(p), 110);
    const toks = p.tokens ? ` (~${p.tokens >= 1000 ? Math.round(p.tokens / 1000) + 'K' : p.tokens} tokens)` : '';
    lines.push(`- [${pageLabel(p)}](${origin}${path}): ${desc}${toks}`);
  }
  lines.push('', '## Optional', '', `- [Sitemap](${origin}/sitemap.xml): Every public page`);
  return lines.join('\n') + '\n';
}

export function makeRobotsAdditions(report) {
  const origin = new URL(report.url).origin;
  return [
    '# Add these groups to your existing robots.txt (keep your current rules for other bots).',
    '# Do not paste a second "User-agent: *" group; merge it with the one you already have.',
    'User-agent: GPTBot', 'Allow: /', '',
    'User-agent: ClaudeBot', 'Allow: /', '',
    'User-agent: PerplexityBot', 'Allow: /', '',
    'User-agent: Google-Extended', 'Allow: /', '',
    `Sitemap: ${origin}/sitemap.xml`, '',
  ].join('\n');
}

export function makeAgentsMd(report) {
  const origin = new URL(report.url).origin;
  const pages = (report.pageInfo || []).slice(0, 6);
  return [
    `# ${siteName(report)}`, '', siteDescription(report), '',
    '## Site structure', '',
    ...pages.map((p) => `- \`${new URL(p.url).pathname || '/'}\`: ${pageLabel(p)}`), '',
    '## Documentation and references', '',
    `- Index for agents: ${origin}/llms.txt`,
    `- Sitemap: ${origin}/sitemap.xml`, '',
    '## Conventions', '',
    '- Prefer the markdown version of a page when one exists.',
    '- Prices, limits and availability on the live pages are the source of truth; do not rely on cached copies.',
    '- TODO: add repo layout, build commands and coding standards here if this is a code project.', '',
  ].join('\n');
}

export function makeSkillMd(report) {
  const origin = new URL(report.url).origin;
  return [
    '---', `name: ${host(report.url).replace(/\./g, '-')}`, `description: ${clip(siteDescription(report), 180).replace(/\n/g, ' ')}`, '---', '',
    `# ${siteName(report)}`, '',
    '## What this can accomplish', '',
    '- TODO: list 3 to 5 concrete things a user (or agent) can do here, one line each.', '',
    '## Required inputs', '',
    '- TODO: what an agent needs to supply (account, API key, parameters).', '',
    '## Constraints and limits', '',
    '- TODO: rate limits, plan limits, regions, anything that makes a request fail.', '',
    '## Documentation', '',
    `- [Index for agents](${origin}/llms.txt)`, '',
  ].join('\n');
}

export function makeAgentPermissions(report) {
  return JSON.stringify({
    version: '1.0',
    site: new URL(report.url).origin,
    permissions: { read: ['public pages', 'llms.txt', 'sitemap.xml'], write: [], actions_requiring_human_approval: ['purchase', 'account changes'] },
    rate_limits: { requests_per_minute: 60 },
    contact: 'TODO: security or support email',
  }, null, 2) + '\n';
}

export function makeMetaSuggestions(report) {
  const rows = (report.pageInfo || []).slice(0, 8).map((p) => {
    const path = new URL(p.url).pathname || '/';
    const needsDesc = clean(p.description).length <= 20;
    const proposed = needsDesc ? clip(`${pageLabel(p)}. TODO: one sentence on what this page covers.`, 155) : null;
    return [
      `## ${path}`,
      `Title now: ${p.title || '(missing)'}`,
      needsDesc ? `Meta description: missing or too short. Suggested tag:\n\`\`\`html\n<meta name="description" content="${proposed.replace(/"/g, '&quot;')}">\n\`\`\`` : 'Meta description: OK',
      `Add: \`<meta name="ai:token-count" content="${p.tokens || 0}">\` and \`<meta name="ai:page-type" content="guide">\` (use api-reference, tutorial or quickstart where it fits)`,
      '',
    ].join('\n');
  });
  return ['# Meta tag fixes', '', ...rows].join('\n');
}

export function buildFixPack(report) {
  const files = {};
  const notes = [];
  files['llms.txt'] = makeLlmsTxt(report);
  notes.push('llms.txt: upload to the site root so it is served at /llms.txt.');
  files['robots-additions.txt'] = makeRobotsAdditions(report);
  notes.push('robots-additions.txt: merge into your existing /robots.txt; do not replace the file.');
  files['AGENTS.md'] = makeAgentsMd(report);
  notes.push('AGENTS.md: fill in the TODO line, then publish at the site root (and in your repo if you have one).');
  files['skill.md'] = makeSkillMd(report);
  notes.push('skill.md: replace the TODO lines with real capabilities and limits. The audit rewards specifics, so do not leave placeholders.');
  files['agent-permissions.json'] = makeAgentPermissions(report);
  notes.push('agent-permissions.json: publish at /agent-permissions.json after replacing the contact line.');
  files['meta-tags.md'] = makeMetaSuggestions(report);
  notes.push('meta-tags.md: per-page tags to add inside <head>; finish the description sentences.');
  files['README.md'] = [
    `# Agent-readiness fix pack for ${host(report.url)}`, '',
    `Scanned ${report.scannedAt.slice(0, 10)}: grade ${report.grade}, ${report.percentage}/100.`, '',
    '## Do this, in order', '', ...notes.map((n, i) => `${i + 1}. ${n}`), '',
    'Then rescan at the same place you ran the free scan. Some files contain TODO lines I could not know from outside your site; fill those in or the checks that read them will score low.', '',
    'Scores are directional guidance from heuristic checks. Nothing here guarantees more traffic or AI recommendations.', '',
  ].join('\n');
  return { files, notes };
}
