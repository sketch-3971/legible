// Waitlist signups, stored in the same small JSON store as unlock codes.
import { load, save } from './store.js';
import { ScanError } from './audit.js';

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;

export function addToWaitlist(raw) {
  const email = String(raw ?? '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) throw new ScanError('Enter a valid email address.', 400);
  const list = load('waitlist');
  if (!list[email]) {
    list[email] = { addedAt: new Date().toISOString() };
    save('waitlist', list);
  }
  return { ok: true }; // same answer whether new or repeat, so the form cannot be used to probe the list
}
