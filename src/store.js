// Tiny JSON file store for unlock codes, orders and purchases. Fine for one small server.
// Set DATA_DIR to a persistent disk; on free hosts with an ephemeral disk, records vanish on redeploy.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const dir = () => process.env.DATA_DIR || join(process.cwd(), 'data');

export function load(name) {
  try { return JSON.parse(readFileSync(join(dir(), name + '.json'), 'utf8')); } catch { return {}; }
}
export function save(name, obj) {
  mkdirSync(dir(), { recursive: true });
  const file = join(dir(), name + '.json');
  writeFileSync(file + '.tmp', JSON.stringify(obj, null, 2));
  renameSync(file + '.tmp', file);
}
