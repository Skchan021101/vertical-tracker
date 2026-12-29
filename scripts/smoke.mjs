// Opens the real page in headless Chrome, loads a saved synthetic jump and
// checks that a height appears with no errors. No dependencies: it serves
// the site itself and talks to Chrome over its DevTools WebSocket.
// Once Phase 2 exists, also opens a run-up with known steps and reads the
// approach numbers off the result screen.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, extname, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
// What pages.yml publishes. Serving only this catches a file the site needs
// but the deploy would leave out.
const SITE = ['index.html', 'sw.js', 'manifest.webmanifest', 'css', 'js', 'models', 'vendor', 'icons'];
const FIXTURE = join(ROOT, 'tests/fixtures/synth-240-movenet.json'); // true height 44.1 cm
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const problems = [];

// Every app module must be in the offline list, or the app breaks at a track
// with no signal; every listed file must exist, or the service worker fails.
// (The worker itself only registers on https, so it doesn't run here.)
const sw = await readFile(join(ROOT, 'sw.js'), 'utf8');
const shell = [...sw.match(/SHELL = \[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
for (const f of shell) if (!existsSync(join(ROOT, f))) problems.push(`sw.js lists ${f}, which doesn't exist`);
for (const f of readdirSync(join(ROOT, 'js'), { recursive: true })) {
  if (f.endsWith('.js') && !shell.includes(`js/${f}`)) problems.push(`js/${f} is not in SHELL in sw.js, so it is missing offline`);
}

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1) || 'index.html';
  try {
    if (!SITE.includes(path.split('/')[0]) || path.includes('..')) throw new Error('not part of the site');
    const body = await readFile(join(ROOT, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }).end(body);
  } catch { problems.push(`404: ${path}`); res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}/`;

const bin = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/pw-browsers/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
let chrome, profile;
try {
  if (!bin) throw new Error('no Chrome or Chromium found; set CHROME_PATH');
  profile = await mkdtemp(join(tmpdir(), 'smoke-'));
  chrome = spawn(bin, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-proxy-server', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await within(20, 'Chrome to start', new Promise((ok, no) => {
    let err = '';
    chrome.stderr.on('data', (d) => { err += d; const m = err.match(/DevTools listening on (ws:\S+)/); if (m) ok(m[1]); });
    chrome.on('exit', () => no(new Error(`Chrome exited: ${err.slice(-300)}`)));
    chrome.on('error', no);
  }));
  const ws = new WebSocket(wsUrl);
  await within(5, 'DevTools', new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('DevTools refused')); }));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); }
    if (m.method === 'Runtime.exceptionThrown') { const e = m.params.exceptionDetails; problems.push(`page error: ${e.exception?.description || e.text}`); }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') problems.push(`console error: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  };
  let sessionId;
  const cdp = (method, params = {}) => within(10, method, new Promise((ok, no) => { waiting.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params, sessionId })); }));
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  sessionId = (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('DOM.enable');
  const page = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  const until = async (what, expression) => {
    for (let i = 0; i < 100; i++) { const v = await page(expression); if (v) return v; await new Promise((ok) => setTimeout(ok, 100)); }
    throw new Error(`timed out waiting for ${what}`);
  };
  const openJump = async (file, trueHeight) => {
    await cdp('Page.navigate', { url: 'about:blank' });
    await cdp('Page.navigate', { url });
    await until('the page to load', "document.readyState === 'complete' && !!document.querySelector('#kpfile')");
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#kpfile' });
    await cdp('DOM.setFileInputFiles', { nodeId, files: [file] });
    const height = Number(await until('a jump height', "document.querySelector('.bignum .num')?.textContent"));
    if (!(Math.abs(height - trueHeight) < 4)) problems.push(`jump height ${height} cm, expected ${trueHeight} +- 4`);
    console.log(`height on the page: ${height} cm`);
  };
  await openJump(FIXTURE, 44.1);
  if (existsSync(join(ROOT, 'js/core/metrics/approach.js'))) await checkApproach(openJump, page);
} catch (e) { problems.push(e.message); } finally {
  if (chrome && chrome.exitCode === null) { const gone = new Promise((ok) => chrome.on('exit', ok)); chrome.kill('SIGKILL'); await gone; }
  if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  server.close(); server.closeAllConnections();
}
for (const p of new Set(problems)) console.error(p);
process.exit(problems.length ? 1 : 0);

// The metrics card must show these rows, in these units, with right values.
async function checkApproach(openJump, page) {
  const { synthFrames } = await import('../tests/helpers/synth.mjs');
  const { APPROACHES } = await import('../tests/acceptance/approaches.mjs');
  const { buildKeypointFile } = await import('../js/core/keypoints.js');
  const s = synthFrames({ approach: APPROACHES[0][1] });
  const [a, b, c] = s.truth.approach.contacts;
  const kp = buildKeypointFile({
    source: { name: 'run-up.mp4', size: 1, width: s.width, height: s.height }, model: 'synthetic',
    timing: { fps: s.fps, frameTimes: s.frames.map((f) => f.t), duration: s.frames.length / s.fps },
    frames: s.frames.map((f) => ({ i: f.i, vt: f.t, kps: f.kps })),
  });
  const file = join(profile, 'run-up.json');
  await writeFile(file, JSON.stringify(kp));
  await openJump(file, 44.1);
  const rows = await page("Object.fromEntries([...document.querySelectorAll('#metrics dl > div')].map((d) => [d.querySelector('dt').textContent.trim(), d.querySelector('dd').textContent.trim()]))");
  const expect = [
    ['Approach speed', 'm/s', s.truth.approach.speed, 0.15],
    ['Penultimate step', 'm', b.x - a.x, 0.04],
    ['Final step', 'm', c.x - b.x, 0.04],
    ['Penultimate hip drop', 'cm', s.truth.approach.hipDrop * 100, 2.5],
    ['Penultimate step time', 'ms', (b.t - a.t) * 1000, 21],
    ['Final step time', 'ms', (c.t - b.t) * 1000, 21],
  ];
  for (const [label, unit, value, tol] of expect) {
    const m = rows[label]?.match(/^(-?[\d.]+)\s*(\S+)$/);
    if (!m || m[2] !== unit || !(Math.abs(Number(m[1]) - value) <= tol)) {
      problems.push(`metrics card: "${label}" shows ${rows[label] ?? 'nothing'}, expected ${value.toFixed(2)} ${unit}`);
    }
  }
}

function within(s, what, promise) {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`timed out waiting for ${what}`)), s * 1000); })]).finally(() => clearTimeout(timer));
}
