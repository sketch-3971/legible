// Paid unlock: Razorpay checkout (optional) or hand-issued codes. Both end the same way:
// grantFor(domain) proves the caller may download the fix pack for that domain.
import crypto from 'node:crypto';
import { load, save } from './store.js';
import { ScanError } from './audit.js';

export const priceInr = () => Number(process.env.PRICE_INR || 999);
const keyId = () => process.env.RAZORPAY_KEY_ID;
const keySecret = () => process.env.RAZORPAY_KEY_SECRET;
export const paymentsEnabled = () => !!(keyId() && keySecret());

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function domainOf(url) {
  return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
}

// ---- codes (you issue these by hand with scripts/issue-code.js) ----
export function issueCode({ note = '' } = {}) {
  const code = 'LGB-' + crypto.randomBytes(5).toString('hex').toUpperCase();
  const codes = load('codes');
  codes[code] = { note, createdAt: new Date().toISOString(), domain: null };
  save('codes', codes);
  return code;
}

// A code binds to the first domain it is used for; it can be reused for that domain only.
export function redeemCode(code, domain, { commit = true } = {}) {
  const codes = load('codes');
  const key = String(code || '').trim().toUpperCase();
  const rec = codes[key];
  if (!rec) throw new ScanError('That code is not valid.', 403);
  if (rec.domain && rec.domain !== domain) throw new ScanError('That code was already used for a different site.', 403);
  if (!rec.domain && commit) {
    rec.domain = domain;
    rec.redeemedAt = new Date().toISOString();
    save('codes', codes);
  }
  return true;
}

// ---- Razorpay ----
export async function createOrder(domain) {
  if (!paymentsEnabled()) throw new ScanError('Online payment is not set up yet. Ask for an unlock code instead.', 503);
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Basic ' + Buffer.from(`${keyId()}:${keySecret()}`).toString('base64'),
    },
    body: JSON.stringify({
      amount: priceInr() * 100, currency: 'INR',
      receipt: ('fp_' + Date.now()).slice(0, 40), notes: { domain },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Razorpay order failed', res.status, data?.error?.description);
    throw new ScanError('Could not start the payment. Try again.', 502);
  }
  const orders = load('orders');
  orders[data.id] = { domain, amount: data.amount, createdAt: new Date().toISOString() };
  save('orders', orders);
  return { orderId: data.id, keyId: keyId(), amount: data.amount, currency: 'INR' };
}

export function verifyPayment({ razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig }, domain) {
  if (!paymentsEnabled()) throw new ScanError('Online payment is not set up.', 503);
  if (!orderId || !paymentId || !sig) throw new ScanError('Missing payment details.', 400);
  const expected = crypto.createHmac('sha256', keySecret()).update(`${orderId}|${paymentId}`).digest('hex');
  if (!safeEq(expected, sig)) throw new ScanError('Payment could not be verified.', 403);
  const order = load('orders')[orderId];
  if (!order) throw new ScanError('Unknown order.', 403);
  if (order.domain !== domain) throw new ScanError('That payment was made for a different site.', 403);
  const orders = load('orders');
  if (!orders[orderId].paidAt) {
    orders[orderId].paidAt = new Date().toISOString();
    orders[orderId].paymentId = paymentId;
    save('orders', orders);
  }
  return true;
}

// Entry point used by the HTTP layer.
// Codes are only bound to a site after the pack is built (commit), so a typo'd domain does not burn one.
export function authorize(body, domain, opts) {
  if (body.code) return redeemCode(body.code, domain, opts);
  if (body.razorpay_signature) return verifyPayment(body, domain);
  throw new ScanError('Enter an unlock code or pay to get the fix pack.', 402);
}
