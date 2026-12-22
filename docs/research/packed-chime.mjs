// Replay trusted, verified Chime split archives in the existing Cordis + React browser fixture.
// Never attach to a running browser or use a production host. See VALIDATION_0130.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { checkNativeHost } from '../../scripts/native-host.mjs';

const archives = process.argv.slice(2);
assert.ok(archives.length, 'Pass verified dsh-extras-chime archives');
for (const key of ['HOME', 'DSH_HOME', 'DSH_PROFILE_DIR', 'TMPDIR']) assert.ok(process.env[key], key);
const root = fileURLToPath(new URL('../../', import.meta.url));
await checkNativeHost(root);
const id = 'dsh-extras-chime';
const descriptor = { rowId: id, packageName: id, moduleIds: ['chime'] };
const fixture = await readFile(new URL('../../test/client/browser-harness.fixture.js', import.meta.url), 'utf8');
// Attach counters to the test owner, not to the archived plugin or its private functions.
const instrumentation = `
  window.commits = 0;
  window.decodes = 0;
  window.AudioContext = class extends window.AudioContext {
    decodeAudioData(...args) { window.decodes++; return super.decodeAudioData(...args); }
  };
  const renderPage = root.render.bind(root);
  root.render = tree => renderPage(h(React.Profiler, {id:'page', onRender: () => window.commits++}, tree));
  window.listenerCount = () => sessionListeners.size;
  window.sample = count => {
    const ids = Array.from({length: count}, (_, i) => 's' + i);
    const byId = Object.fromEntries(ids.map((id, index) => [id, {id, running: index === 0}]));
    const batch = () => {
      for (let i = 0; i < 5; i++) {
        sessions = { ids, byId };
        for (const notify of sessionListeners) notify();
      }
    };
    for (let i = 0; i < 10; i++) batch();
    const times = [];
    for (let i = 0; i < 51; i++) {
      const start = performance.now();
      batch();
      times.push((performance.now() - start) / 5);
    }
    times.sort((a, b) => a - b);
    return { rows: count, p50ms: times[25], p95ms: times[48] };
  };
`;
const harness = (await build({ stdin: { contents: fixture + '\n' + instrumentation, resolveDir: root },
  platform: 'browser', format: 'iife', bundle: true, write: false, define: { 'process.env.NODE_ENV': '"development"' },
})).outputFiles[0].text;
const html = '<div id="root"></div><script>window.descriptor=' + JSON.stringify(descriptor) +
  ';window.__DSH_BOOT__={entries:[]}</script><script src="/fixture.js"></script><script src="/client.js"></script>';
const status = JSON.stringify({ modules: { chime: { enabled: true, phase: 'active', ready: true } } });
const statusPath = '/extras/' + id + '/status';
async function replay(browser, archive) {
  const extract = file => execFileSync('tar', ['-xOzf', resolve(archive), 'package/' + file]);
  const pkg = JSON.parse(extract('package.json'));
  assert.equal(pkg.name, id);
  const script = extract('lib/client.js');
  const server = createServer((req, res) => {
    const data = req.url === '/' ? html : req.url === '/client.js' ? script : req.url === '/fixture.js' ? harness : req.url === statusPath ? status : null;
    if (!data) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'cache-control': 'no-store', 'content-type': req.url === '/' ? 'text/html; charset=utf-8' : req.url === statusPath ? 'application/json' : 'text/javascript' });
    res.end(data);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await browser.newPage();
    try {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.goto(origin);
      await page.waitForFunction(() => window.listenerCount() === 1 && window.commits > 0 && document.querySelector('[aria-pressed]'));
      const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.commits)))));
      const initial = await frames();
      for (let n = 0; n < 4; n++) await page.waitForResponse(origin + statusPath);
      const commits = (await frames()) - initial;
      const timings = await page.evaluate(() => [1000, 10000].map(window.sample));
      assert.equal(await page.evaluate(() => window.decodes), 0, 'idle playback must not decode embedded assets');
      await page.context().setOffline(true);
      await page.evaluate(() => { window.setRunning(true); window.setRunning(false); });
      await page.waitForFunction(() => window.starts === 1, undefined, { timeout: 5000 });
      assert.equal(await page.evaluate(() => window.decodes), 1, 'first offline ring decodes only its selected clip');
      await page.context().setOffline(false);
      await page.evaluate(() => window.disableChime());
      await page.waitForFunction(() => window.listenerCount() === 0);
      assert.deepEqual(await page.evaluate(() => window.slotRenderErrors), []);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ version: pkg.version, unchangedResponses: 4, commits, timings, offlineStart: true }));
      await page.evaluate(() => window.unload());
    } finally { await page.close(); }
  } finally { await new Promise(resolve => server.close(resolve)); }
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.DSH_EXTRAS_CHROMIUM,
  args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  console.log('Chromium', browser.version());
  for (const archive of archives) await replay(browser, archive);
} finally { await browser.close(); }
