#!/usr/bin/env node
// Usage: node scripts/issue-code.js "who it is for"
// Run it on the server (same DATA_DIR) after someone pays you by UPI/bank/PayPal.
import { issueCode } from '../src/payments.js';
console.log(issueCode({ note: process.argv.slice(2).join(' ') }));
