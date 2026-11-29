// Writes the INSERT statements that record the identities of existing accounts in linked_ids, so that deleting such an account and
// signing in again pays no linking bonus. It reads a file and prints SQL; it never touches a database. The table exists only after the
// migrations have run, so on live this goes after the deploy; until then every sign-in of an existing account records its own hash.
//
//   wrangler d1 execute amerikano --local --json --command "SELECT apple, google FROM players" > players.json
//   node scripts/backfill-linked.mjs players.json > linked.sql
//   wrangler d1 execute amerikano --local --file linked.sql   (--remote after the deploy, at Aytu's word)
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/backfill-linked.mjs players.json');
  process.exit(2);
}

// the same hash the Worker keeps: SHA-256 of "<kind>:<identity>", in hex
const hash = s => createHash('sha256').update(s).digest('hex');

const rows = JSON.parse(readFileSync(file, 'utf8'))[0].results;
const at = Date.now();
const seen = new Set();
for (const r of rows) {
  for (const kind of ['apple', 'google']) {
    if (!r[kind]) continue;
    const h = hash(kind + ':' + r[kind]);
    if (seen.has(h)) continue;
    seen.add(h);
    console.log("INSERT OR IGNORE INTO linked_ids (hash, at) VALUES ('" + h + "', " + at + ');');
  }
}
