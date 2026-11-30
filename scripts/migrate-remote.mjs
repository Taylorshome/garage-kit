#!/usr/bin/env node
// Apply the D1 migrations to the deployed database, then PROVE they all applied before anything is deployed.
//   node scripts/migrate-remote.mjs            apply (wrangler asks you to confirm), then check
//   node scripts/migrate-remote.mjs --check    only check: fail if any migration is still unapplied
// `npm run deploy` runs this between configure and `wrangler deploy`. It exits non-zero (so the deploy stops) when
// wrangler fails, when you answer "no" to its prompt (wrangler itself exits 0 then), or when
// `wrangler d1 migrations list --remote` still shows a pending migration. Never pipe its output through grep/head:
// that hides wrangler's exit code (a skipped migration then looks like a clean deploy).
// GARAGE_WRANGLER=/path/to/wrangler overrides the wrangler command (tests).
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Read `wrangler d1 migrations list` output. Returns { ok, pending: [names], unknown }. Pure (tested). */
export function checkMigrationList(output, files = []) {
  const text = String(output || '').replace(ANSI, '');
  if (/No migrations to apply/i.test(text)) return { ok: true, pending: [], unknown: false };
  const pending = [...new Set(text.match(/\b\d{4}_[\w.-]+?\.sql\b/g) || [])];
  for (const f of files) if (text.includes(f) && !pending.includes(f)) pending.push(f);
  return { ok: false, pending, unknown: pending.length === 0 };
}

function wrangler(args, { capture = false } = {}) {
  const bin = process.env.GARAGE_WRANGLER;
  const [cmd, pre] = bin ? [bin, []] : [process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler']];
  const r = spawnSync(cmd, [...pre, ...args], { stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8' });
  if (r.error) throw r.error;
  return { status: r.status ?? 1, out: `${r.stdout || ''}\n${r.stderr || ''}` };
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const files = readdirSync(new URL('../migrations/', import.meta.url)).filter(f => /^\d{4}_.*\.sql$/.test(f)).sort();
  if (!checkOnly) {
    const a = wrangler(['d1', 'migrations', 'apply', 'DB', '--remote']);
    if (a.status !== 0) {
      console.error(`\n✖ wrangler d1 migrations apply failed (exit ${a.status}). Nothing was deployed. Fix the error above and run \`npm run deploy\` again.`);
      process.exit(a.status || 1);
    }
  }
  const l = wrangler(['d1', 'migrations', 'list', 'DB', '--remote'], { capture: true });
  const c = checkMigrationList(l.out, files);
  if (l.status !== 0 || !c.ok) {
    process.stderr.write(l.out.trim() + '\n');
    console.error(c.pending.length
      ? `\n✖ ${c.pending.length} migration(s) are NOT applied to the deployed database: ${c.pending.join(', ')}.\n  Nothing was deployed. Run \`npm run deploy\` again and answer yes to the migration prompt (or \`npm run db:migrate\`).`
      : `\n✖ Couldn't confirm the database migrations (wrangler d1 migrations list exit ${l.status}). Nothing was deployed.`);
    process.exit(1);
  }
  console.log(`✅ No migrations to apply: all ${files.length} migrations are on the deployed database (latest ${files.at(-1)}).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
