import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl, isPrivateIp, assertPublicHost, shapeReport, reportToText, ScanError } from '../src/audit.js';

test('normalizeUrl adds https and rejects bad input', () => {
  assert.equal(normalizeUrl('example.com').href, 'https://example.com/');
  assert.equal(normalizeUrl(' https://docs.example.com/a#x ').href, 'https://docs.example.com/a');
  for (const bad of ['', 'ftp://x.com', 'localhost', 'http://foo.local', 'http://a:b@x.com', 'http://x.com:8080', 'intranet']) {
    assert.throws(() => normalizeUrl(bad), ScanError, bad);
  }
});

test('isPrivateIp covers private, loopback, link-local and mapped ranges', () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700::1111']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('assertPublicHost blocks domains that resolve privately', async () => {
  const fake = (addr) => async () => [{ address: addr }];
  await assert.rejects(assertPublicHost(new URL('https://evil.example'), fake('127.0.0.1')), ScanError);
  await assertPublicHost(new URL('https://ok.example'), fake('93.184.216.34'));
  await assert.rejects(assertPublicHost(new URL('http://169.254.169.254/')), ScanError);
});

test('shapeReport ranks fixes by points available', () => {
  const raw = {
    grade: 'D', percentage: 45, score: 45, maxScore: 100,
    categories: { discovery: { name: 'Discovery', score: 10, maxScore: 25, percentage: 40 } },
    results: [
      { id: 'robots-txt', name: 'robots.txt', category: 'discovery', score: 10, maxScore: 10, status: 'pass', findings: [] },
      { id: 'llms-txt', name: 'llms.txt', category: 'discovery', score: 0, maxScore: 10, status: 'fail', findings: [{ severity: 'error', message: 'No llms.txt found' }] },
      { id: 'token-budget', name: 'Token budget', category: 'token', score: 0, maxScore: 15, status: 'fail', findings: [{ severity: 'info', message: 'x' }, { severity: 'warning', message: 'Page too big' }] },
    ],
    summary: {},
  };
  const r = shapeReport('https://x.com/', raw);
  assert.deepEqual(r.fixFirst.map((f) => f.check), ['token-budget', 'llms-txt']);
  assert.equal(r.fixFirst[0].reason, 'Page too big');
  assert.match(reportToText(r), /45\/100, grade D/);
});
