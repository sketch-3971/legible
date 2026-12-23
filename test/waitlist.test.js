import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'legible-wl-'));
const { addToWaitlist } = await import('../src/waitlist.js');

test('waitlist stores a normalised email once', () => {
  addToWaitlist('  Someone@Example.COM ');
  addToWaitlist('someone@example.com');
  const saved = JSON.parse(readFileSync(join(process.env.DATA_DIR, 'waitlist.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved), ['someone@example.com']);
});

test('waitlist rejects things that are not emails', () => {
  for (const bad of ['', 'nope', 'a@b', 'a b@c.com', '@x.com', null, 'x'.repeat(300) + '@a.com']) {
    assert.throws(() => addToWaitlist(bad), /valid email/);
  }
});
