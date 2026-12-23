import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { crawlSite, extractLinks, fileNameFor } from '../src/crawl.js';

const site = {
  'https://ex.com/': ['text/html', '<html><a href="/docs">Docs</a><a href="https://other.com/x">x</a><a href="/logo.png">i</a><a href="/pricing?ref=1#top">P</a></html>'],
  'https://ex.com/llms.txt': ['text/plain', '# Ex\n- [Guide](/guide.md)\n- [Docs](https://www.ex.com/docs)'],
  'https://ex.com/sitemap.xml': ['application/xml', '<urlset><url><loc>https://ex.com/blog/post-1</loc></url></urlset>'],
  'https://ex.com/docs': ['text/html; charset=utf-8', '<html><h1>Docs</h1></html>'],
  'https://ex.com/guide.md': ['text/markdown', '# Guide'],
  'https://ex.com/pricing': ['text/html', '<html>Pricing</html>'],
  'https://ex.com/blog/post-1': ['text/html', '<html>Post</html>'],
};
const fakeFetch = async (url) => {
  const hit = site[url];
  return {
    ok: !!hit, status: hit ? 200 : 404,
    headers: { get: (h) => (h === 'content-type' && hit ? hit[0] : null) },
    text: async () => (hit ? hit[1] : ''),
  };
};

test('extractLinks keeps same-site pages only, drops assets, query and hash', () => {
  const base = new URL('https://ex.com/');
  const links = extractLinks(base, { html: site['https://ex.com/'][1] }).map((u) => u.href);
  assert.deepEqual(links, ['https://ex.com/docs', 'https://ex.com/pricing']);
});

test('fileNameFor maps URLs to safe file names', () => {
  assert.equal(fileNameFor(new URL('https://ex.com/'), false), 'index.html');
  assert.equal(fileNameFor(new URL('https://ex.com/docs/getting started/'), false), 'docs/getting_started.html');
  assert.equal(fileNameFor(new URL('https://ex.com/guide.md'), true), 'guide.md');
  assert.equal(fileNameFor(new URL('https://ex.com/../../etc/passwd'), false), 'etc/passwd.html');
});

test('crawlSite saves homepage, llms.txt links, nav links and sitemap pages', async () => {
  const r = await crawlSite('https://ex.com/', { fetcher: fakeFetch, maxPages: 8 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.pages.map((p) => p.file).sort(), ['blog/post-1.html', 'docs.html', 'guide.md', 'index.html', 'pricing.html']);
  assert.match(await readFile(join(r.dir, 'guide.md'), 'utf8'), /Guide/);
  await rm(r.dir, { recursive: true, force: true });
});

test('crawlSite respects maxPages and reports a dead homepage', async () => {
  const r = await crawlSite('https://ex.com/', { fetcher: fakeFetch, maxPages: 2 });
  assert.equal(r.pages.length, 2);
  await rm(r.dir, { recursive: true, force: true });
  const dead = await crawlSite('https://nope.com/', { fetcher: fakeFetch });
  assert.equal(dead.ok, false);
  assert.equal(dead.status, 404);
});

test('crawlSite fetches AGENTS.md and skill.md from the site root, ignoring HTML soft-404s', async () => {
  const withFiles = {
    ...site,
    'https://ex.com/AGENTS.md': ['text/markdown', '# Ex agents\n\nSee /docs for structure.'],
    'https://ex.com/skill.md': ['text/html', '<!doctype html><html>not found page</html>'], // soft 404: must be ignored
    'https://ex.com/.well-known/skill.md': ['text/markdown', '---\nname: ex\ndescription: d\n---\n## Capabilities\n- x'],
  };
  const f = async (url) => {
    const hit = withFiles[url];
    return { ok: !!hit, status: hit ? 200 : 404, headers: { get: (h) => (h === 'content-type' && hit ? hit[0] : null) }, text: async () => (hit ? hit[1] : '') };
  };
  const r = await crawlSite('https://ex.com/', { fetcher: f, maxPages: 8 });
  assert.deepEqual(r.rootFiles.sort(), ['AGENTS.md', 'skill.md']);
  assert.match(await readFile(join(r.projectDir, 'skill.md'), 'utf8'), /Capabilities/);
  assert.ok(!r.pages.some((p) => /AGENTS|skill/i.test(p.file)));
  await rm(r.dir, { recursive: true, force: true });
  await rm(r.projectDir, { recursive: true, force: true });
});
