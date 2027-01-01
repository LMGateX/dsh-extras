// Disposable exact-host integration test. The running archive contains the code under test.
// node test/release/upgrade-running-extras.mjs GRAPH RUNNING_COMBINED_TGZ CONFLICT_SPLIT_TGZ [--manual-migration] [--cold-from PUBLISHED_TGZ [--prior-graph GRAPH] | --manager-from PUBLISHED_TGZ]
// Use --allow-late-status only to reproduce the behavioral regression against an unpatched archive.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { checkNativeHost } from '../../scripts/native-host.mjs';

const rowId = 'dsh-extras';
const peerName = 'dsh-extras-retry';
const profile = 'web';
const provider = 'offline/running-upgrade';
const visibleText = 'Synthetic visible reply after native Retry.';
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const sha = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const run = promisify(execFile);
const addArgs = (archive, offline = false) => ['plugin', '--profile', profile, 'add', archive, '--ignore-scripts', ...(offline ? ['--offline'] : [])];
const retry = enabled => ({ enabled, retryEmptyResponse: true, providers: [provider] });

async function eventually(fetchValue, accept, label) {
  const deadline = Date.now() + 15_000;
  let last;
  do {
    last = await fetchValue();
    if (accept(last)) return last;
    await delay(40);
  } while (Date.now() < deadline);
  assert.fail(`${label}. Last value: ${JSON.stringify(last)}`);
}

async function launch({ anchor, cli, caseName, oldVersion, installedVersion, nextArchive, strictIdle }) {
  const require = createRequire(anchor);
  const load = id => import(pathToFileURL(require.resolve(id)).href);
  const nativeFetch = globalThis.fetch;
  let origin;
  // Only the ephemeral, synthetic Web server is reachable by the host probe's fetch.
  globalThis.fetch = (url, options) => {
    const target = new URL(url instanceof Request ? url.url : url);
    if (target.origin !== origin) throw new Error('Fixture forbids external fetch');
    return nativeFetch(url, { ...options, signal: AbortSignal.timeout(3000) });
  };
  const { runProfile } = await load('@deepseek-ai/dsh/profile-boot');
  const { createLaunchEnvironmentSnapshot } = await load('@deepseek-ai/dsh-launch-environment');
  const { LlmAdapter, createUserMessage, resolveRetryPolicy } = await load('@deepseek-ai/dsh-llm');
  const { ctx, shutdown } = await runProfile({
    environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
    profile, patchFiles: [], args: ['--host', '127.0.0.1', '--port', '0', '--no-open'],
  });
  try {
    origin = ctx.webServer.getOrigin();
    const address = new URL(origin);
    assert.equal(address.hostname, '127.0.0.1');
    assert.ok(address.port && !['0', '3080'].includes(address.port), 'not a disposable listening port');
    const entries = [];
    ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries);
    const launchEntry = entries.find(entry => entry.label === 'dsh web' && entry.open);
    assert.ok(launchEntry, 'native ephemeral Web owner login unavailable');
    const login = await fetch(launchEntry.url, { redirect: 'manual' });
    await login.body?.cancel();
    const owner = login.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(owner, 'native ephemeral Web owner session not issued');
    const route = origin + '/extras/' + rowId + '/status';
    const readStatus = async () => {
      const response = await fetch(route, { headers: { cookie: owner }, redirect: 'error' });
      if (response.status === 404) { await response.body?.cancel(); return { code: 404 }; }
      assert.equal(response.status, 200, 'owner status response');
      return response.json();
    };
    const status = (accept, label) => eventually(readStatus, accept, label);
    const ready = result => result.modules?.retry?.phase === 'active' && result.modules.retry.ready === true;
    const firstEnable = caseName === 'first-enable';
    const stopped = result => result.modules?.retry?.enabled === false && result.modules.retry.phase === 'disabled' && result.modules.retry.ready === false;
    const initial = await status(firstEnable ? stopped : ready, 'fresh host must load previously selected Retry enablement');
    assert.equal(initial.pendingUpgrade, undefined, 'fresh host must not report a staged generation');
    const entry = id => {
      const found = [...ctx.loader.entries()].find(row => row.options.id === id);
      assert.ok(found, `running native row ${id} not found`);
      return found;
    };
    const editor = ctx.get('configEditor');
    assert.ok(editor, 'native ConfigEditor unavailable');
    const retryOverride = () => editor.configuration().find(item => item.entry.options.id === rowId)?.override.modules?.retry;
    const setRetry = enabled => editor.edit(entry(rowId), raw => ({ ...raw, modules: { ...raw.modules, retry: retry(enabled) } }));
    assert.deepEqual(retryOverride(), retry(!firstEnable));
    const installed = () => json(join(process.env.DSH_PROFILE_DIR, 'node_modules', rowId, 'package.json'));
    const runtimeVersion = () => ctx.get('pluginPackages').packageOf(rowId, entry(rowId).parent.tree.ctx.baseUrl)?.version;
    assert.equal((await installed()).version, oldVersion);
    assert.equal(runtimeVersion(), oldVersion, 'the fresh host must resolve its installed generation');
    const profileManifest = () => json(join(process.env.DSH_PROFILE_DIR, 'package.json'));
    const selected = (await profileManifest()).dsh.profile.bundles;
    assert.equal(selected.filter(name => name === rowId).length, 1);
    assert.ok(!selected.includes(peerName), 'competing split fixture must not be selected initially');

    let calls = 0;
    class OfflineAdapter extends LlmAdapter {
      providerRetryPolicy() {
        return resolveRetryPolicy({ mode: 'normal', maxRetries: 1, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } }, 'release.running-upgrade');
      }
      async resolveModel(route, id) {
        return { provider: route, id, name: id, context: { contextWindow: 100_000 }, defaultMaxTokens: 1_000 };
      }
      async *stream(options) {
        if (options.purpose && options.purpose !== 'agent') throw new Error('Unexpected auxiliary fixture request');
        ++calls;
        // Deliberately give native blocks and a normal stop, not a pre-classified error.
        yield { type: 'block-start', index: 0, blockType: 'reasoning' };
        yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Synthetic internal reasoning' } };
        yield { type: 'block-start', index: 1, blockType: 'text' };
        const text = calls === 2 ? visibleText : '';
        if (text) yield { type: 'text-delta', index: 1, text };
        yield { type: 'block-end', index: 1, block: { type: 'text', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    ctx.llm.registerAdapter([provider], new OfflineAdapter());
    const { agent, dispose } = await ctx.agents.create({
      sessionId: 'running-extras-' + caseName, agentOptions: { provider, model: 'fixture' },
      setup: async scope => { await scope.get('agentPresets').mount(scope, 'standard'); },
    });
    try {
      async function turn(label, expected) {
        calls = 0;
        const seq = agent.session.seq;
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Isolated running upgrade probe.' }], source: { kind: 'user' } }));
        await agent.whenIdle();
        const events = await agent.session.readEvents(seq);
        const completed = events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind);
        const retryCodes = events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code);
        const replies = events.filter(event => event.type === 'assistant/message').flatMap(event => event.data.message.content).filter(block => block.type === 'text' && block.text).map(block => block.text);
        const outcome = { calls, completed, retryCodes, replies };
        console.log(JSON.stringify({ label, ...outcome }));
        assert.deepEqual(outcome, expected, label);
      }
      const withRetry = { calls: 2, completed: ['completed'], retryCodes: ['EMPTY_RESPONSE'], replies: [visibleText] };
      const withoutRetry = { calls: 1, completed: ['completed'], retryCodes: [], replies: [] };
      await turn(caseName === 'upgrade' ? 'original running generation' : caseName === 'conflict' ? 'fresh installed generation' : firstEnable ? 'fresh generation with Retry initially disabled' : caseName, firstEnable ? withoutRetry : withRetry);
      if (!nextArchive) return; // A cold-upgrade probe exits fully before the parent installs anything.
      if (caseName === 'manager') {
        // Exercise the same native manager used by the plugin_manager tool, not an offline file replacement.
        const manager = ctx.get('pluginManager');
        assert.ok(manager && ctx.get('hmr'), 'live replacement requires native HMR');
        const id = (await manager.listPlugins()).find(row => row.moduleName === rowId)?.entryId;
        assert.ok(id);
        const original = entry(rowId).fiber;
        const previousCallback = original.runtime.callback;
        const patchPath = join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml');
        const patchBytes = await sha(patchPath);
        const apply = async (operation, change) => {
          const result = await change;
          console.log(JSON.stringify({ label: operation, application: result.application, reason: result.restartReason, code: result.error?.code }));
          assert.equal(result.application, 'applied', operation + ': ' + (result.error?.message ?? result.restartReason ?? 'not applied'));
        };
        await apply('remove previous bundle', manager.removeBundle(rowId));
        assert.equal((await manager.listPlugins()).some(row => row.entryId === id), false);
        assert.equal(original.isDisposed, true, 'the old owner must actually be disposed');
        await status(s => s.code === 404, 'old status route still present');
        await apply('install verified tarball', manager.installBundle(nextArchive));
        assert.equal((await installed()).version, installedVersion);
        assert.equal((await manager.listPlugins()).find(row => row.entryId === id)?.enabled, true);
        assert.notEqual(entry(rowId).fiber, original);
        assert.notEqual(entry(rowId).fiber.runtime.callback, previousCallback, 'old code must not survive a reported reload');
        assert.equal(runtimeVersion(), installedVersion);
        assert.equal(await sha(patchPath), patchBytes, 'replacing the package must not mutate the profile patch');
        // Native selection appends the reinstalled bundle; no sibling may move relative to another.
        assert.deepEqual((await profileManifest()).dsh.profile.bundles, [...selected.filter(name => name !== rowId), rowId]);
        assert.deepEqual(retryOverride(), retry(true));
        const replacement = await status(ready, 'new owner after manager replacement');
        assert.equal(replacement.pendingUpgrade, undefined);
        await editor.edit(entry('agent-loop'), raw => ({ ...raw, maxParallelToolCalls: 4 }));
        await turn('manager replacement after a configuration save', withRetry);
        return;
      }
      await run(process.execPath, [cli, ...addArgs(nextArchive, true)], { timeout: 90_000 });
      assert.equal((await installed()).version, installedVersion);
      assert.equal(runtimeVersion(), oldVersion, 'the existing process must keep its old native resolution');
      assert.deepEqual((await profileManifest()).dsh.profile.bundles, selected, 'installation must leave selected bundles unchanged');
      const versions = { runningVersion: oldVersion, installedVersion };
      if (strictIdle) {
        const idle = await status(result => Boolean(result.pendingUpgrade), 'idle owner status must show a staged install without a ConfigEditor save');
        console.log(JSON.stringify({ label: 'idle owner status after installing candidate', pendingUpgrade: idle.pendingUpgrade, retry: idle.modules?.retry }));
        assert.deepEqual(idle.pendingUpgrade, versions);
        assert.ok(firstEnable ? stopped(idle) : ready(idle), 'read-only status inspection must not change running effects');
        assert.equal(idle.report?.pendingUpgrade, undefined, 'read-only status must not apply migration or recompose DSH');
      }
      if (firstEnable) {
        await setRetry(true);
        await status(result => Boolean(result.report?.pendingUpgrade) && result.modules?.retry?.enabled === true && result.modules.retry.ready === false, 'first enable during skew must not mount an old feature');
        await turn('after first enabling Retry in the old process with newer bytes installed', withoutRetry);
        return;
      }
      await turn('after replacing only the staged package', withRetry);
      await editor.edit(entry('agent-loop'), raw => ({ ...raw, maxParallelToolCalls: raw.maxParallelToolCalls === 3 ? 4 : 3 }));
      const observed = await status(result => Boolean(result.report?.pendingUpgrade) || result.modules?.retry?.ready === false, 'Web status must reconcile a real unrelated save');
      console.log(JSON.stringify({ label: 'owner status after native config save', pendingUpgrade: observed.pendingUpgrade, retry: observed.modules?.retry }));
      // Exercise the user-visible turn first: the unpatched artifact is red here, not at a metadata-only check.
      await turn('after unrelated native config save', withRetry);
      assert.equal(ready(observed), true, 'the continuously admitted effect must still be active');
      assert.deepEqual(observed.pendingUpgrade, versions);
      assert.deepEqual(retryOverride(), retry(true), 'staging/reconciliation must not rewrite the existing Retry settings');

      if (caseName === 'upgrade') {
        await setRetry(false);
        await status(result => result.modules?.retry?.enabled === false && result.modules.retry.ready === false && result.modules.retry.phase !== 'active', 'explicit disable during skew must revoke the old effect');
        await turn('after explicit disable', withoutRetry);
        await setRetry(true);
        await status(result => result.modules?.retry?.enabled === true && result.modules.retry.ready === false, 're-enable during skew must not remount old effects');
        await turn('after re-enable before restart', withoutRetry);
      } else {
        await editor.insert({ id: peerName, name: peerName, config: { migration: { auto: false }, modules: { retry: retry(true) } } });
        await status(result => result.modules?.retry?.phase === 'conflict' && result.modules.retry.ready === false, 'selected competing split must revoke old Retry');
        await turn('after a genuine split Retry conflict', withoutRetry);
      }
    } finally { await dispose(); }
  } finally { await shutdown.shutdown(0); }
}

const cleanupMarker = 'extras-release-running-upgrade-';
async function main([graph, runningArchive, peerArchive, ...options]) {
  const priorIndex = options.indexOf('--prior-graph');
  let prior;
  if (priorIndex >= 0) {
    assert.ok(options.includes('--cold-from') && options[priorIndex + 1], 'prior graph requires a cold upgrade');
    const [, root] = options.splice(priorIndex, 2);
    const anchor = await realpath(resolve(root, 'node_modules/@deepseek-ai/dsh/package.json'));
    const pkg = await json(anchor);
    assert.equal(pkg.name, '@deepseek-ai/dsh');
    assert.equal(pkg.version, '0.4.1-alpha.1');
    prior = { anchor, cli: join(dirname(anchor), pkg.bin.dsh), version: pkg.version };
  }
  const managerMode = options.includes('--manager-from');
  const coldIndex = options.indexOf(managerMode ? '--manager-from' : '--cold-from');
  let coldArchive;
  if (coldIndex >= 0) {
    const [, file] = options.splice(coldIndex, 2);
    assert.ok(file, 'upgrade mode requires the published combined archive path');
    coldArchive = resolve(file);
  }
  assert.ok(graph && runningArchive && peerArchive && options.every(value => ['--manual-migration', '--allow-late-status'].includes(value)) && new Set(options).size === options.length,
    'expected GRAPH RUNNING_COMBINED_TGZ CONFLICT_SPLIT_TGZ [--manual-migration] [--cold-from PUBLISHED_TGZ [--prior-graph GRAPH] | --manager-from PUBLISHED_TGZ] [--allow-late-status]');
  const auto = !options.includes('--manual-migration');
  const strictIdle = !options.includes('--allow-late-status');
  [graph, runningArchive, peerArchive] = [graph, runningArchive, peerArchive].map(file => resolve(file));
  const { anchor, nativeVersion } = await checkNativeHost(graph);
  assert.equal(nativeVersion, '0.4.1-alpha.2');
  const cli = join(dirname(anchor), (await json(anchor)).bin.dsh);
  const parent = await realpath(tmpdir());
  const work = await mkdtemp(join(parent, cleanupMarker));
  const dshHome = join(work, 'dsh');
  const profileDir = join(dshHome, 'profiles', profile);
  const env = {
    PATH: process.env.PATH, CI: '1', NO_COLOR: '1', DSH_TELEMETRY_DISABLED: '1',
    HOME: join(work, 'home'), DSH_HOME: dshHome, DSH_PROFILE: profile, DSH_PROFILE_DIR: profileDir,
    TMPDIR: join(work, 'tmp'), XDG_CONFIG_HOME: join(work, 'config'), XDG_DATA_HOME: join(work, 'data'),
    XDG_CACHE_HOME: join(work, 'cache'), XDG_STATE_HOME: join(work, 'state'), npm_config_cache: join(work, 'npm'),
  };
  function exec(file, args) {
    try { return execFileSync(file, args, { cwd: work, env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) {
      // The ephemeral Web process prints a launch credential. Never report it or child stderr stack objects.
      const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]');
      throw new Error(`Disposable release probe failed (${error.status ?? error.code}):\n${output}`);
    }
  }
  const native = args => exec(process.execPath, [cli, ...args]);
  const tar = args => exec('tar', args);
  const manifest = archive => JSON.parse(tar(['-xOzf', archive, 'package/package.json']));
  try {
    const archiveInputs = [runningArchive, peerArchive, ...(coldArchive ? [coldArchive] : [])];
    const digests = () => Promise.all(archiveInputs.map(sha));
    const originalDigests = await digests();
    await Promise.all(['HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'npm_config_cache'].map(key => mkdir(env[key], { mode: 0o700 })));
    const base = manifest(runningArchive);
    assert.equal(base.name, rowId);
    assert.equal(base.engines.dsh, nativeVersion);
    const published = coldArchive ? manifest(coldArchive) : undefined;
    if (published) {
      assert.equal(published.name, rowId);
      if (prior) assert.equal(published.version, '0.16.2');
      assert.equal(published.engines.dsh, prior?.version ?? nativeVersion);
      assert.notEqual(published.version, base.version, 'cold upgrade must change versions');
    }
    assert.equal(manifest(peerArchive).name, peerName);
    const version = /^(\d+)\.(\d+)\.(\d+)(?:-|$)/.exec(base.version);
    assert.ok(version, 'packed release version must be semver');
    const archiveEntries = tar(['-tzf', runningArchive]).trimEnd().split('\n');
    assert.ok(archiveEntries.every(item => item.startsWith('package/') && !item.split('/').includes('..')), 'invalid fixture archive entries');
    const staging = join(work, 'staging');
    await mkdir(staging);
    tar(['-xzf', runningArchive, '--no-same-owner', '--no-same-permissions', '-C', staging]);
    const hostEntry = join(staging, 'package', 'lib', 'index.js');
    const originalEntry = await readFile(hostEntry, 'utf8');
    const versionStamp = 'releasedVersion: ' + JSON.stringify(base.version);
    // A generated Extras Host carries a build-time version as well as package.json.
    // Keep the two in sync in the successor fixture; historical unpatched archives have no stamp.
    const stamps = originalEntry.split(versionStamp).length - 1;
    assert.equal(stamps, originalEntry.includes('releasedVersion:') ? 1 : 0, 'unexpected generated Host version stamp');
    function versionAt(offset) { return `${version[1]}.${version[2]}.${Number(version[3]) + offset}`; }
    async function pack(offset) {
      const fixtureVersion = versionAt(offset);
      const archive = join(work, `${rowId}-${fixtureVersion}.tgz`);
      await writeFile(join(staging, 'package', 'package.json'), JSON.stringify({ ...base, version: fixtureVersion }) + '\n');
      if (stamps) await writeFile(hostEntry, originalEntry.replace(versionStamp, 'releasedVersion: ' + JSON.stringify(fixtureVersion)));
      tar(['-czf', archive, '-C', staging, 'package']);
      assert.equal(manifest(archive).version, fixtureVersion);
      return archive;
    }
    const nextArchive = await pack(1);
    const secondArchive = await pack(2);
    const thirdArchive = await pack(3);
    if (prior) {
      // Updating an existing lock can reuse resolutions without populating pnpm’s
      // metadata mirror for the new transitive versions. Seed only the disposable
      // cache, outside the profile, so every subsequent offline add stays offline.
      const warm = join(work, 'candidate-cache-seed');
      await mkdir(warm);
      const dependencies = { ...base.dependencies, '@deepseek-ai/cosmokit': base.peerDependencies['@deepseek-ai/cosmokit'] };
      await writeFile(join(warm, 'package.json'), JSON.stringify({ private: true, dependencies }));
      exec('pnpm', ['--dir', warm, 'install', '--ignore-scripts']);
      // pnpm 11 uses the unfiltered metadata-full mirror for this offline resolution.
      exec('pnpm', ['--dir', warm, 'outdated', '--compatible', '--format=json', '@deepseek-ai/cosmokit', '@deepseek-ai/schemastery']);
      exec(process.execPath, [prior.cli, ...addArgs(coldArchive)]);
      await seed(true);
      probe({ anchor: prior.anchor, cli: prior.cli, caseName: 'prior host before cold upgrade', oldVersion: published.version });
      native(addArgs(runningArchive));
      probe({ caseName: 'new host after cold upgrade', oldVersion: base.version });
    } else native(addArgs(coldArchive ?? runningArchive));
    native(addArgs(peerArchive, true));
    // Pre-install the real split peer but deliberately omit its bundle from the initial profile selection.
    const profileFile = join(profileDir, 'package.json');
    const profileManifest = await json(profileFile);
    assert.ok(profileManifest.dsh.profile.bundles.includes(peerName));
    profileManifest.dsh.profile.bundles = profileManifest.dsh.profile.bundles.filter(name => name !== peerName);
    await writeFile(profileFile, JSON.stringify(profileManifest, null, 2) + '\n');
    function seed(enabled) { return writeFile(join(profileDir, 'cordis.patch.yml'), JSON.stringify([{ id: rowId, config: { migration: { auto }, modules: { retry: retry(enabled) } } }]) + '\n'); }
    await seed(true);
    function probe(args) {
      const output = exec(process.execPath, [import.meta.filename, '--run-profile-probe', JSON.stringify({ anchor, cli, strictIdle, ...args })]);
      for (const line of output.split('\n').filter(line => line.startsWith('{"label":'))) console.log(line);
    }
    if (published && !prior) {
      if (managerMode) {
        probe({ caseName: 'manager', oldVersion: published.version, installedVersion: base.version, nextArchive: runningArchive });
        probe({ caseName: 'restart after manager upgrade', oldVersion: base.version });
        assert.deepEqual(await digests(), originalDigests);
        console.log(JSON.stringify({ test: 'native-manager-upgrade', nativeVersion, auto, archive: base.version, from: published.version, status: 'passed' }));
        return;
      }
      probe({ caseName: 'published before cold upgrade', oldVersion: published.version });
      native(addArgs(runningArchive, true));
      probe({ caseName: 'candidate after cold upgrade', oldVersion: base.version });
    }
    probe({ caseName: 'upgrade', oldVersion: base.version, installedVersion: versionAt(1), nextArchive });
    probe({ caseName: 'conflict', oldVersion: versionAt(1), installedVersion: versionAt(2), nextArchive: secondArchive });
    // The competing row and both prior processes are gone. This third generation never owned Retry.
    await seed(false);
    probe({ caseName: 'first-enable', oldVersion: versionAt(2), installedVersion: versionAt(3), nextArchive: thirdArchive });
    assert.deepEqual(await digests(), originalDigests, 'input archives changed');
    console.log(JSON.stringify({ test: 'running-extras-upgrade', nativeVersion, auto, archive: base.version, coldFrom: published?.version, status: 'passed' }));
  } finally {
    assert.equal(dirname(work), parent);
    assert.ok(basename(work).startsWith(cleanupMarker));
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[2] === '--run-profile-probe') {
  // Refuse accidental execution of the internal child mode against a user profile.
  const work = await realpath(process.cwd());
  assert.ok(basename(work).startsWith(cleanupMarker));
  assert.equal(process.env.HOME, join(work, 'home'));
  assert.equal(process.env.DSH_HOME, join(work, 'dsh'));
  assert.equal(process.env.DSH_PROFILE_DIR, join(work, 'dsh', 'profiles', profile));
  await launch(JSON.parse(process.argv[3]));
} else await main(process.argv.slice(2));
