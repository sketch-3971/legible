import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'lgb-'));
process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
process.env.RAZORPAY_KEY_SECRET = 'sekret';
const { buildFixPack } = await import('../src/fixpack.js');
const { issueCode, authorize, verifyPayment } = await import('../src/payments.js');
const { save } = await import('../src/store.js');
const { isPrivateIp } = await import('../src/audit.js');

const report = {
  url: 'https://acme.com/', scannedAt: '2026-12-12T00:00:00Z', grade: 'D', percentage: 41,
  checks: [],
  pageInfo: [
    { url: 'https://acme.com/', title: 'Acme Notes | Home', description: 'Notes for students that turns lectures into searchable text.', h1: 'Acme Notes', tokens: 2100 },
    { url: 'https://acme.com/pricing', title: 'Pricing', description: '', h1: 'Plans', tokens: 800 },
  ],
};

test('fix pack builds files that satisfy the audit patterns', () => {
  const { files } = buildFixPack(report);
  assert.deepEqual(Object.keys(files).sort(), ['AGENTS.md', 'README.md', 'agent-permissions.json', 'llms.txt', 'meta-tags.md', 'robots-additions.txt', 'skill.md']);
  assert.match(files['llms.txt'], /^# Acme Notes/);
  assert.match(files['llms.txt'], /\[Plans\]\(https:\/\/acme\.com\/pricing\): .+\(~800 tokens\)/);
  assert.ok((files['llms.txt'].match(/^#{1,3} /gm) || []).length >= 2);
  assert.doesNotThrow(() => JSON.parse(files['agent-permissions.json']));
  assert.match(files['meta-tags.md'], /Meta description: missing/);
  assert.match(files['skill.md'], /^---\nname: acme-com/);
});

test('codes bind to the first site they unlock', () => {
  const code = issueCode({ note: 'test' });
  assert.equal(authorize({ code }, 'typo.com', { commit: false }), true); // check only, does not bind
  assert.equal(authorize({ code }, 'acme.com'), true);
  assert.equal(authorize({ code }, 'acme.com'), true);
  assert.throws(() => authorize({ code }, 'other.com'), /different site/);
  assert.throws(() => authorize({ code: 'LGB-NOPE' }, 'acme.com'), /not valid/);
  assert.throws(() => authorize({}, 'acme.com'), /unlock code or pay/);
});

test('razorpay signature is verified and tied to the ordered domain', () => {
  save('orders', { order_1: { domain: 'acme.com', amount: 99900 } });
  const sig = crypto.createHmac('sha256', 'sekret').update('order_1|pay_1').digest('hex');
  const body = { razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: sig };
  assert.equal(verifyPayment(body, 'acme.com'), true);
  assert.throws(() => verifyPayment(body, 'other.com'), /different site/);
  assert.throws(() => verifyPayment({ ...body, razorpay_signature: 'a'.repeat(64) }, 'acme.com'), /verified/);
});

test('IPv4-mapped IPv6 in hex form is private', () => {
  for (const ip of ['::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:a00:1', '64:ff9b::7f00:1']) assert.equal(isPrivateIp(ip), true, ip);
  assert.equal(isPrivateIp('::ffff:808:808'), false);
});
