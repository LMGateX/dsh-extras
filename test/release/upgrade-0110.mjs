// Same-host release gate; no running host, real profile, browser, or version exemption.
// node test/release/upgrade-0110.mjs RC4_GRAPH VERIFIED_0103_COMBINED_TGZ FROZEN_0110_COMBINED_TGZ
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { checkNativeHost } from '../../scripts/native-host.mjs';

assert.equal(process.argv.length, 5, 'expected RC4_GRAPH VERIFIED_0103_COMBINED_TGZ FROZEN_0110_COMBINED_TGZ');
const [graph, oldArchive, newArchive] = process.argv.slice(2).map(path => resolve(path));
const { anchor, nativeVersion } = await checkNativeHost(graph);
const packageName = 'dsh-extras';
const oldVersion = '0.10.3';
const newVersion = '0.11.0';
const oldDigest = '7a2f3743d7c5e892cb38012c2e94b26dc122118f64c0a34acfacf68d1631f465'; // published v0.10.3 SHA256SUMS
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
assert.equal(nativeVersion, '0.3.0-rc.4');
assert.equal(digest(await readFile(oldArchive)), oldDigest, 'not the published v0.10.3 combined archive');
const cli = join(dirname(anchor), (await json(anchor)).bin.dsh);
const { parse } = createRequire(anchor)('yaml');

const existing = {
  goalWait: { strategy: 'activation', stopOnCyberPolicy: true, waitForJobs: false, maxHoldMs: 173 },
  retry: { enabled: true, retryEmptyResponse: false, errorCodes: ['stream_timeout', 'fixture exact code'], providers: [] },
  'compact-context': { retryAttempts: 0 },
  chime: { enabled: false },
};
const newDefaults = { refreshTimeOnRetry: false, refreshErrorCodes: ['EMPTY_RESPONSE'], refreshUpstreamCodes: [] };
const parent = await realpath(tmpdir());
const work = await mkdtemp(join(parent, 'extras-release-upgrade-0110-'));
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
  assert.equal(result.signal, null, `${args.join(' ')} was terminated`);
  assert.ok(exits.includes(result.status), `failed: ${args.join(' ')}: ${result.stderr}`);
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
}
async function checkInstalled(archive, version) {
  const installed = join(profileDir, 'node_modules', packageName);
  assertManifest(await json(join(installed, 'package.json')), version);
  const manifest = await json(join(profileDir, 'package.json'));
  assert.ok(manifest.dependencies[packageName]);
  assert.equal(manifest.dsh.profile.bundles.filter(name => name === packageName).length, 1);
  for (const file of ['package.json', 'lib/index.js', 'lib/client.js', 'cordis.patch.yml']) {
    assert.equal(digest(await readFile(join(installed, file))), digest(archived(archive, file)), `${file} must be from the input archive`);
  }
  delete manifest.dependencies[packageName];
  return manifest;
}
function checkComposition() {
  const rows = dump();
  const extras = rows.filter(row => row.name === packageName || row.id === packageName);
  assert.equal(extras.length, 1);
  assert.equal(extras[0].id, packageName);
  assert.equal(extras[0].name, packageName);
  assert.notEqual(extras[0].disabled, true);
  assert.deepEqual(extras[0].config.modules, existing, 'old settings must survive without any materialized override of the new settings');
}
function properties(schema) {
  const candidates = [schema, ...(schema.anyOf ?? [])].filter(branch => branch.properties);
  assert.equal(candidates.length, 1, 'expected one object branch in the native Config schema');
  return candidates[0].properties;
}
function retryDefaults() {
  // rc.4 marks stock Web schema projection partial (e.g. custom Loader carriers).
  // Require a projected Extras schema, with no error for this row; do not certify stock schemas here.
  const document = JSON.parse(dsh(['--profile', profile, '--dump-config-schema'], [0, 1]));
  const native = document['x-cordis'];
  assert.equal(native.profile, profile);
  const entries = native.entries.filter(entry => entry.id === packageName || entry.name === packageName);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.ok(['schema', 'partial'].includes(entry.status), 'native CLI must load and project the installed Extras Config');
  assert.ok(!native.diagnostics.some(item => item.level === 'error' && item.path === entry.path));
  const def = entry.configRef.split('/').at(-1);
  assert.equal(entry.configRef, '#/$defs/' + def);
  assert.ok(Object.hasOwn(document.$defs, def));
  const modules = properties(properties(document.$defs[def]).modules);
  return Object.fromEntries(Object.entries(properties(modules.retry)).map(([name, schema]) => [name, schema.default]));
}

try {
  for (const key of ['HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'npm_config_cache']) {
    await mkdir(env[key], { mode: 0o700 });
  }
  assertManifest(JSON.parse(archived(oldArchive, 'package.json')), oldVersion);
  assertManifest(JSON.parse(archived(newArchive, 'package.json')), newVersion);
  assert.ok(dump('--from-default-profile', 'web').some(row => row.name === '@deepseek-ai/dsh-web-app'));
  add(oldArchive);
  const seed = JSON.stringify([{ id: packageName, config: { modules: existing } }], null, 2) + '\n';
  await writeFile(patch, seed); // Synthetic disposable user settings, not a live ConfigForm write.
  const oldSelection = await checkInstalled(oldArchive, oldVersion);
  checkComposition();
  const oldDefaults = retryDefaults();
  for (const key of Object.keys(newDefaults)) assert.ok(!Object.hasOwn(oldDefaults, key), `${key} already existed in the old artifact`);

  // Same native CLI and profile, no remove/reinstall gap, no host started.
  add(newArchive);
  assert.deepEqual(await checkInstalled(newArchive, newVersion), oldSelection, 'unrelated profile manifest and bundle selection changed');
  checkComposition();
  assert.deepEqual(retryDefaults(), { ...oldDefaults, ...newDefaults }, 'Retry defaults changed or refresh is not off by default');
  assert.equal(await readFile(patch, 'utf8'), seed, 'profile patch bytes changed');
  console.log(JSON.stringify({ host: nativeVersion, from: oldVersion, to: newVersion,
    oldArchive: oldDigest, newArchive: digest(await readFile(newArchive)),
    patchSha256: digest(seed), refreshTimeOnRetry: false }, null, 2));
} finally {
  assert.equal(dirname(work), parent);
  assert.ok(basename(work).startsWith('extras-release-upgrade-0110-'));
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
