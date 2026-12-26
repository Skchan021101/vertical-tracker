#!/usr/bin/env node
// Tracks a clip in the app in headless Chromium and saves its keypoint file
// (how tests/fixtures/synth-240-movenet.json was made). Start the app first
// (npm start), then: node tools/track-clip.cjs http://localhost:8080/ clip.mp4 out.json
// Needs Playwright with Chromium; tracking runs on the CPU (SwiftShader), so
// a 2 s 240 fps clip takes about 10 minutes.
const { chromium } = require('playwright');

const [,, url, clip, out] = process.argv;
if (!url || !clip || !out) { console.error('Usage: node tools/track-clip.cjs APP_URL CLIP OUT.json'); process.exit(1); }
(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ acceptDownloads: true });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(url);
  await page.setInputFiles('#file', clip);
  await page.waitForSelector('#view-clip:not([hidden])', { timeout: 30000 });
  const t0 = Date.now();
  await page.click('#track');
  await page.waitForSelector('#view-result:not([hidden])', { timeout: 30 * 60 * 1000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#save-kp')]);
  await dl.saveAs(out);
  console.log('tracked in', ((Date.now() - t0) / 1000).toFixed(0), 's ->', out);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
