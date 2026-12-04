// Runs the server suite as several run.js copies at once, each with its own wrangler dev and database. Most of the
// time goes to waiting for matches to play out, so the copies barely slow each other down. The sections are dealt out
// in turn, which keeps their order inside each copy and spreads the slow ones. Usage: node test/split.js [-j 6]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const at = process.argv.indexOf('-j');
const n = at > 0 ? Number(process.argv[at + 1]) : 6;
if (!(n >= 1)) throw new Error('-j wants a number');

// a name used by more than one sec() call runs all of them, so each name goes to one copy only
const sections = [...new Set([...fs.readFileSync(path.join(__dirname, 'play.js'), 'utf8').matchAll(/await sec\('([^']+)'/g)].map(m => m[1]))];
const shards = Array.from({ length: Math.min(n, sections.length) }, (_, i) => sections.filter((_, j) => j % n === i));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amk-split-'));
const t0 = Date.now();
const mins = () => ((Date.now() - t0) / 60000).toFixed(1) + ' min';
console.log(sections.length + ' sections in ' + shards.length + ' runs, logs in ' + dir);

const runs = shards.map((names, i) => new Promise(res => {
  const log = path.join(dir, 'run' + (i + 1) + '.log');
  const out = fs.openSync(log, 'w');
  const env = Object.assign({}, process.env, { AMK_WRANGLER_LOG: path.join(dir, 'wrangler' + (i + 1) + '.log'), AMK_PORT_BASE: String(30000 + i * 50) });
  const p = spawn(process.execPath, [path.join(__dirname, 'run.js'), ...names], { cwd: path.join(__dirname, '..'), stdio: ['ignore', out, out], env });
  p.on('exit', code => {
    fs.closeSync(out);
    console.log('run ' + (i + 1) + ': ' + (code === 0 ? 'ok' : 'failed (' + code + ')') + ' after ' + mins());
    res({ i, code, log });
  });
}));

Promise.all(runs).then(done => {
  const bad = done.filter(r => r.code !== 0);
  for (const r of bad) {
    console.log('\n--- run ' + (r.i + 1) + ' (' + shards[r.i].join(' ') + '), end of ' + r.log);
    console.log(fs.readFileSync(r.log, 'utf8').split('\n').slice(-60).join('\n'));
  }
  console.log(bad.length ? bad.length + ' of ' + done.length + ' runs failed' : 'all ' + done.length + ' runs passed in ' + mins());
  process.exit(bad.length ? 1 : 0);
});
