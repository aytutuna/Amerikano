// The checks, run on this machine: the server suite split into parallel copies, the language checks, the Android
// debug build and the browser tests, one browser per process. Every job starts its own servers on free ports, so they
// all run at once. Usage: node test/ci.js [job ...], jobs: langs server android chromium webkit
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execSync } = require('child_process');

const root = path.join(__dirname, '..');
// the folder's own wrapper by path, since cmd may be set not to look in the current folder
const gradle = process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew';
const browser = p => [['npx playwright test -c test/browser/playwright.config.js --project ' + p + ' --reporter=list --output test/browser/out/results-' + p, root]];
const jobs = {
  langs: [['node server/test/langs.js', root], ['node server/test/turkish.js', root], ['node server/test/static.js', root]],
  server: [['node test/split.js', path.join(root, 'server')]],
  android: [['npx cap sync android', root], [gradle + ' assembleDebug', path.join(root, 'android')]],
  chromium: browser('chromium'),
  webkit: browser('webkit'),
};
const pick = process.argv.slice(2);
const bad = pick.filter(j => !jobs[j]);
if (bad.length) throw new Error('no such job: ' + bad.join(', ') + ' (have ' + Object.keys(jobs).join(' ') + ')');
const names = pick.length ? pick : Object.keys(jobs);

const head = execSync('git rev-parse --short HEAD', { cwd: root }).toString().trim();
const dirty = execSync('git status --porcelain --untracked-files=no', { cwd: root }).toString().trim() !== '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amk-ci-'));
const t0 = Date.now();
const mins = () => ((Date.now() - t0) / 60000).toFixed(1) + ' min';
console.log('checking ' + head + (dirty ? ' with uncommitted changes' : '') + ': ' + names.join(' ') + ', logs in ' + dir);

const run = name => new Promise(res => {
  const log = path.join(dir, name + '.log');
  const out = fs.openSync(log, 'w');
  const env = Object.assign({}, process.env, { AMK_WRANGLER_LOG: path.join(dir, name + '-wrangler.log') });
  // the browser servers get port blocks of their own, apart from the server copies' 30000 to 30999
  if (name === 'chromium' || name === 'webkit') env.AMK_PORT_BASE = name === 'chromium' ? '31000' : '31050';
  const next = i => {
    if (i === jobs[name].length) return done(0);
    const [cmd, cwd] = jobs[name][i];
    fs.writeSync(out, '$ ' + cmd + '\n');
    spawn(cmd, { cwd, env, shell: true, stdio: ['ignore', out, out] }).on('exit', code => code === 0 ? next(i + 1) : done(code === null ? 1 : code));
  };
  const done = code => {
    fs.closeSync(out);
    console.log(name + ': ' + (code === 0 ? 'ok' : 'failed (' + code + ')') + ' after ' + mins());
    res({ name, code, log });
  };
  next(0);
});

Promise.all(names.map(run)).then(results => {
  const failed = results.filter(r => r.code !== 0);
  for (const r of failed) {
    console.log('\n--- ' + r.name + ', end of ' + r.log);
    console.log(fs.readFileSync(r.log, 'utf8').split('\n').slice(-80).join('\n'));
  }
  console.log(failed.length ? failed.map(r => r.name).join(', ') + ' failed on ' + head : 'all passed on ' + head + (dirty ? ' (with uncommitted changes)' : '') + ' in ' + mins());
  process.exit(failed.length ? 1 : 0);
});
