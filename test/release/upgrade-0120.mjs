// Same-host install/update and native LOOP check in a disposable profile.
// node test/release/upgrade-0120.mjs RC4_GRAPH VERIFIED_0111_COMBINED_TGZ FROZEN_0120_COMBINED_TGZ
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { checkNativeHost } from '../../scripts/native-host.mjs';

assert.equal(process.argv.length, 5, 'expected RC4_GRAPH VERIFIED_0111_COMBINED_TGZ FROZEN_0120_COMBINED_TGZ');
const [graph, oldArchive, newArchive] = process.argv.slice(2).map(path => resolve(path));
const { anchor, nativeVersion } = await checkNativeHost(graph);
const packageName = 'dsh-extras';
const oldVersion = '0.11.1';
const newVersion = '0.12.0';
const oldDigest = 'f891acd790d7c934df2774b28309a5e3f3042aac750f0f793faccb5239f5b983'; // published v0.11.1 SHA256SUMS
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
assert.equal(nativeVersion, '0.3.0-rc.4');
assert.equal(digest(await readFile(oldArchive)), oldDigest, 'not the published v0.11.1 combined archive');
const newDigest = digest(await readFile(newArchive));
const cli = join(dirname(anchor), (await json(anchor)).bin.dsh);
const { parse } = createRequire(anchor)('yaml');

const provider = 'offline-upgrade';
const existing = {
  goalWait: { strategy: 'activation', stopOnCyberPolicy: true, waitForJobs: false, maxHoldMs: 173 },
  retry: { enabled: true, retryEmptyResponse: false, refreshTimeOnRetry: true,
    errorCodes: ['stream_timeout', 'fixture exact code'], providers: [provider],
    refreshErrorCodes: ['EMPTY_RESPONSE', 'CUSTOM_EXACT'], refreshUpstreamCodes: ['stream_timeout'] },
  'compact-context': { retryAttempts: 0 },
  chime: { enabled: false },
};
const parent = await realpath(tmpdir());
const work = await mkdtemp(join(parent, 'extras-release-upgrade-0120-'));
const profile = 'upgrade';
const home = join(work, 'dsh');
const profileDir = join(home, 'profiles', profile);
const patch = join(profileDir, 'cordis.patch.yml');
const env = {
  PATH: process.env.PATH, CI: '1', NO_COLOR: '1', DSH_TELEMETRY_DISABLED: '1',
  HOME: join(work, 'home'), DSH_HOME: home, DSH_PROFILE: profile, DSH_PROFILE_DIR: profileDir,
  TMPDIR: join(work, 'tmp'), XDG_CONFIG_HOME: join(work, 'config'), XDG_DATA_HOME: join(work, 'data'),
  XDG_CACHE_HOME: join(work, 'cache'), XDG_STATE_HOME: join(work, 'state'), npm_config_cache: join(work, 'npm'),
};
function run(exe, args, exits = [0]) {
  const result = spawnSync(exe, args, { cwd: work, env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null, `${args[0]} was terminated`);
  const diagnostic = [result.stdout, result.stderr].join('\n').replace(/([?&]token=)[^\s&]+/g, '$1[redacted]');
  assert.ok(exits.includes(result.status), `failed: ${args[0]} (${result.status})\n${diagnostic}`);
  return result.stdout;
}
const dsh = (args, exits) => run(process.execPath, [cli, ...args], exits);
const archived = (archive, file) => run('tar', ['-xOzf', archive, 'package/' + file]);
const add = archive => dsh(['plugin', '--profile', profile, 'add', archive, '--ignore-scripts']);
const dump = (...args) => parse(dsh(['--profile', profile, ...args, '--dump-config']).toString(),
  { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => value }] });

function assertManifest(pkg, version) {
  assert.equal(pkg.name, packageName);
  assert.equal(pkg.version, version);
  assert.equal(pkg.engines.dsh, nativeVersion);
  assert.equal(pkg.dsh.bundle.patch, 'cordis.patch.yml');
}
async function checkInstalled(archive, version) {
  const installed = join(profileDir, 'node_modules', packageName);
  assertManifest(await json(join(installed, 'package.json')), version);
  const manifest = await json(join(profileDir, 'package.json'));
  const spec = manifest.dependencies[packageName];
  assert.ok(spec);
  assert.equal(manifest.dsh.profile.bundles.filter(name => name === packageName).length, 1);
  const files = run('tar', ['-tzf', archive]).toString().trimEnd().split('\n').map(file => {
    assert.ok(file.startsWith('package/') && !file.split('/').includes('..'), 'unexpected archive path: ' + file);
    return file.slice('package/'.length);
  });
  assert.equal(new Set(files).size, files.length, 'no duplicate archive paths');
  for (const file of ['package.json', 'lib/index.js', 'lib/client.js', 'lib/index.d.ts', 'cordis.patch.yml']) {
    assert.ok(files.includes(file), 'required archive file: ' + file);
  }
  for (const file of files) {
    assert.deepEqual(await readFile(join(installed, file)), archived(archive, file), `${file} must be from the input archive`);
  }
  delete manifest.dependencies[packageName];
  return { manifest, spec, verifiedFiles: files.length };
}
function checkComposition() {
  const extras = dump().filter(row => row.name === packageName || row.id === packageName);
  assert.equal(extras.length, 1);
  assert.equal(extras[0].id, packageName);
  assert.equal(extras[0].name, packageName);
  assert.notEqual(extras[0].disabled, true);
  assert.deepEqual(extras[0].config.modules, existing, 'old settings must survive without a materialized strategy override');
}
function properties(schema) {
  const candidates = [schema, ...(schema.anyOf ?? [])].filter(branch => branch.properties);
  assert.equal(candidates.length, 1, 'expected one object branch in the native Config schema');
  return candidates[0].properties;
}
function retryDefaults() {
  // Stock Web schema projection can be partial; require a working Extras projection.
  const document = JSON.parse(dsh(['--profile', profile, '--dump-config-schema'], [0, 1]));
  const native = document['x-cordis'];
  assert.equal(native.profile, profile);
  const entries = native.entries.filter(entry => entry.id === packageName || entry.name === packageName);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.ok(['schema', 'partial'].includes(entry.status), 'native CLI must load and project installed Extras Config');
  assert.ok(!native.diagnostics.some(item => item.level === 'error' && item.path === entry.path));
  const def = entry.configRef.split('/').at(-1);
  assert.equal(entry.configRef, '#/$defs/' + def);
  assert.ok(Object.hasOwn(document.$defs, def));
  const modules = properties(properties(document.$defs[def]).modules);
  return Object.fromEntries(Object.entries(properties(modules.retry)).map(([name, schema]) => [name, schema.default]));
}

// Serialize into a fresh native process so neither an imported module nor an Agent can
// be inherited across installs. The only model adapter reachable in the probe is synthetic.
async function legacyTimeProbe() {
  const { default: assert } = await import('node:assert/strict');
  const { createRequire } = await import('node:module');
  const { pathToFileURL } = await import('node:url');
  const { setTimeout: delay } = await import('node:timers/promises');
  const [anchor, profile, packageName, provider, version] = process.argv.slice(1);
  const require = createRequire(anchor);
  const load = id => import(pathToFileURL(require.resolve(id)).href);
  globalThis.fetch = async () => { throw new Error('release probe forbids network fetch'); };
  const { runProfile } = await load('@deepseek-ai/dsh/profile-boot');
  const { createLaunchEnvironmentSnapshot } = await load('@deepseek-ai/dsh-launch-environment');
  const { LlmAdapter, createUserMessage, isAgentLoopRequest, resolveRetryPolicy } = await load('@deepseek-ai/dsh-llm');
  const { ctx, shutdown } = await runProfile({
    environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
    profile, patchFiles: [], args: ['--host', '127.0.0.1', '--port', '0', '--no-open'],
  });
  try {
    const installed = [...ctx.loader.entries()].filter(entry => entry.options.id === packageName);
    assert.equal(installed.length, 1, 'native Loader must resolve one installed Extras row');
    assert.equal(installed[0].fiber?.state, 2, 'installed Extras row must be running');
    const activeRetry = () => [...ctx.registry.values()].some(runtime =>
      runtime.name === 'extras-retry' && [...runtime.fibers].some(fiber => fiber.state === 2));
    const deadline = Date.now() + 5000;
    while (!activeRetry() && Date.now() < deadline) await delay(25);
    assert.ok(activeRetry(), 'installed Retry must be running');
    const messages = [];
    class OfflineAdapter extends LlmAdapter {
      providerRetryPolicy() {
        return resolveRetryPolicy({ mode: 'normal', maxRetries: 1, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } }, 'release.upgrade');
      }
      async *stream(options) {
        assert.ok(isAgentLoopRequest(options), 'no auxiliary or summary requests on inherited time mode');
        messages.push(structuredClone(options.messages));
        if (messages.length === 1) {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE', message: 'synthetic empty response' } } };
          return;
        }
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'synthetic success' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'synthetic success' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    ctx.llm.registerAdapter([provider], new OfflineAdapter());
    const handle = await ctx.agents.create({ sessionId: 'release-retry-' + version, agentOptions: { provider, model: 'fixture' } });
    try {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Disposable release upgrade probe.' }], source: { kind: 'user' } }));
      await handle.agent.whenIdle();
      const events = handle.agent.session.snapshotEvents();
      const ends = events.filter(event => event.type === 'turn/end');
      assert.equal(ends.length, 1);
      assert.notEqual(ends[0].data.reason.kind, 'error', JSON.stringify(ends[0].data.reason));
      assert.equal(messages.length, 2, 'one native retry and no other requests');
      assert.deepEqual(messages[1].slice(0, -1), messages[0], "time-only retry preserves the entire original request prefix");
      assert.ok(!JSON.stringify(messages[0]).includes('Current time reported by the harness:'));
      assert.match(JSON.stringify(messages[1].at(-1)), /Current time reported by the harness: \d{4}-\d{2}-\d{2}T[\d:.]+Z/);
      assert.equal(events.filter(event => event.type === 'llm/retry').length, 1);
      assert.ok(!events.some(event => event.type === 'compaction/start'));
    } finally { await handle.dispose(); }
    console.log('observed-legacy-time:' + version);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally { await shutdown.shutdown(process.exitCode ?? 0); }
}
function checkLegacyTime(version) {
  const output = run(process.execPath, ['--input-type=module', '-e', `await (${legacyTimeProbe.toString()})();`, anchor, profile, packageName, provider, version]);
  assert.ok(output.toString().includes('observed-legacy-time:' + version), 'native profile probe must observe inherited Retry time');
}

const seed = JSON.stringify([{ id: packageName, config: { modules: existing } }], null, 2) + '\n';
async function checkPatch() {
  assert.deepEqual(await readFile(patch), Buffer.from(seed), 'profile patch bytes changed');
}

try {
  for (const key of ['HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'npm_config_cache']) {
    await mkdir(env[key], { mode: 0o700 });
  }
  assertManifest(JSON.parse(archived(oldArchive, 'package.json')), oldVersion);
  assertManifest(JSON.parse(archived(newArchive, 'package.json')), newVersion);
  assert.ok(dump('--from-default-profile', 'web').some(row => row.name === '@deepseek-ai/dsh-web-app'));
  add(oldArchive);
  await writeFile(patch, seed); // Explicit synthetic settings on the old release.
  const before = await checkInstalled(oldArchive, oldVersion);
  checkComposition();
  const oldDefaults = retryDefaults();
  assert.ok(!Object.hasOwn(oldDefaults, 'refreshMode'));
  assert.deepEqual([oldDefaults.refreshTimeOnRetry, oldDefaults.refreshErrorCodes, oldDefaults.refreshUpstreamCodes], [false, ['EMPTY_RESPONSE'], []]);
  checkLegacyTime(oldVersion);
  await checkPatch();

  // Same native CLI/profile and bundle selection, with no remove/reinstall gap.
  add(newArchive);
  const after = await checkInstalled(newArchive, newVersion);
  assert.notEqual(after.spec, before.spec, 'installed profile spec must reference the newer archive');
  assert.deepEqual(after.manifest, before.manifest, 'unrelated profile manifest and bundle selection changed');
  checkComposition();
  assert.deepEqual(retryDefaults(), { ...oldDefaults, refreshMode: 'inherit' }, 'existing Retry schema defaults changed');
  checkLegacyTime(newVersion);
  await checkPatch();
  assert.equal(digest(await readFile(oldArchive)), oldDigest);
  assert.equal(digest(await readFile(newArchive)), newDigest);
  console.log(JSON.stringify({ host: nativeVersion, from: oldVersion, to: newVersion,
    oldArchive: oldDigest, newArchive: newDigest, patchSha256: digest(seed),
    verifiedFiles: [before.verifiedFiles, after.verifiedFiles], nativeDefault: 'inherit', effectiveBefore: 'time', effectiveAfter: 'time' }, null, 2));
} finally {
  assert.equal(dirname(work), parent);
  assert.ok(basename(work).startsWith('extras-release-upgrade-0120-'));
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
