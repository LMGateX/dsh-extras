// Release gate (not a live Host upgrade): run with isolated HOME/TMPDIR and provisioned
// npm ci graphs. No DSH executable from PATH, inherited profile, server, or exemption.
// Provision OLD_GRAPH with v0.9.1's package.json and package-lock.json (not a fresh
// npm install of the CLI: its transitive Cordis range also admits newer alphas).
// node test/release/upgrade.mjs OLD_GRAPH NEW_GRAPH OLD_COMBINED_TGZ NEW_COMBINED_TGZ
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

assert.equal(process.argv.length, 6, 'expected OLD_GRAPH NEW_GRAPH OLD_COMBINED_TGZ NEW_COMBINED_TGZ');
const [oldGraph, newGraph, oldArchive, newArchive] = process.argv.slice(2).map(p => resolve(p));
const hash = data => createHash('sha256').update(data).digest('hex');
const json = async p => JSON.parse(await readFile(p, 'utf8'));
const name = 'dsh-extras';
const historical = '22b177795500ac02d6fce11de70ed332ad06846e176faec6e8d80898f7a83bee'; // v0.9.1 release SHA256SUMS

async function release(graph, archive, extras, version, cordis) {
  const modules = await realpath(join(graph, 'node_modules'));
  const manifest = join(modules, '@deepseek-ai/dsh/package.json');
  const cli = await json(manifest);
  assert.equal(cli.name, '@deepseek-ai/dsh');
  assert.equal(cli.version, version);
  const require = createRequire(manifest);
  for (const [pkg, expected] of [['dsh-app-boot',version], ['cordis',cordis]]) {
    const file = require.resolve('@deepseek-ai/' + pkg + '/package.json');
    assert.equal(await realpath(file), join(modules, '@deepseek-ai', pkg, 'package.json'));
    assert.equal((await json(file)).version, expected);
  }
  const digest = hash(await readFile(archive));
  return { cli: join(dirname(manifest), cli.bin.dsh), archive, extras, version, digest, parse: require('yaml').parse };
}
const before = await release(oldGraph, oldArchive, '0.9.1', '0.2.3-alpha.4', '4.2.0-alpha.3');
const after = await release(newGraph, newArchive, '0.10.0', '0.3.0-alpha.1', '4.2.0-alpha.4');
assert.equal(before.digest, historical, 'not the published old combined archive');

const parent = await realpath(tmpdir());
const work = await mkdtemp(join(parent, 'extras-release-upgrade-'));
const profile = 'upgrade';
const home = join(work, 'dsh');
const dir = join(home, 'profiles', profile);
const patch = join(dir, 'cordis.patch.yml');
const env = { PATH: process.env.PATH, CI: '1', NO_COLOR: '1', DSH_TELEMETRY_DISABLED: '1',
  HOME: join(work,'home'), DSH_HOME: home, DSH_PROFILE: profile, DSH_PROFILE_DIR: dir,
  TMPDIR: join(work,'tmp'), XDG_CONFIG_HOME: join(work,'config'), XDG_DATA_HOME: join(work,'data'),
  XDG_CACHE_HOME: join(work,'cache'), XDG_STATE_HOME: join(work,'state'), npm_config_cache: join(work,'npm') };
function invoke(exe, args) {
  const result = spawnSync(exe, args, {cwd:work, env, timeout:120_000, maxBuffer:16 * 1024 * 1024});
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}
function ok(exe, args) {
  const result = invoke(exe, args);
  assert.equal(result.status, 0, `failed: ${args.join(' ')}\n${result.stderr}`);
  return result.stdout;
}
const argsForAdd = (host, archive) => [host.cli,'plugin','--profile',profile,'add',archive,
  '--ignore-scripts','--no-optional','--config.auto-install-peers=false'];
function dump(host, ...args) {
  return host.parse(String(ok(process.execPath, [host.cli, '--profile', profile, ...args, '--dump-config'])),
    {customTags:[{tag:'tag:yaml.org,2002:js',resolve: value => value}]});
}
const settings = {
  goalWait: {strategy:'replacement', stopOnCyberPolicy:true, waitForJobs:false, waitForSubagents:false, maxHoldMs:173},
  retry: {retryEmptyResponse:false, providers:[]}, 'compact-context': {retryAttempts:0},
  chime: {enabled:false},
};
function checkRows(host) {
  const rows = dump(host);
  const ours = rows.filter(row => row.id === name);
  assert.equal(ours.length, 1);
  assert.equal(ours[0].name, name);
  assert.notEqual(ours[0].disabled, true);
  assert.deepEqual(ours[0].config.modules, settings);
  const stock = rows.filter(row => row.id === 'goal-round-driver');
  assert.equal(stock.length, 1);
  assert.equal(stock[0].name, '@deepseek-ai/dsh-goal-round-driver');
  assert.notEqual(stock[0].disabled, true, 'temporary Goal replacement must not persist native disable intent');
}
async function checkInstalled(host) {
  const installed = join(dir,'node_modules',name);
  const pkg = await json(join(installed,'package.json'));
  assert.equal(pkg.name, name); assert.equal(pkg.version, host.extras); assert.equal(pkg.engines.dsh, host.version);
  const profileManifest = await json(join(dir, 'package.json'));
  assert.ok(profileManifest.dependencies[name]);
  assert.equal(profileManifest.dsh.profile.bundles.filter(bundle => bundle === name).length, 1);
  for (const file of ['lib/index.js','lib/client.js','cordis.patch.yml']) {
    const archived = ok('tar',['-xzOf',host.archive,'package/' + file]);
    assert.equal(hash(await readFile(join(installed,file))), hash(archived), file + ' must come from the supplied archive');
  }
}
function checkIncompatible(host, other, diagnostics) {
  assert.ok(diagnostics.includes(`${name}@${other.extras} is incompatible with dsh ${host.version}`), diagnostics);
  assert.ok(diagnostics.includes(JSON.stringify({'engines.dsh': other.version})), diagnostics);
  assert.ok(diagnostics.includes('Exact-version exemption: not active'), diagnostics);
}
function checkSkipped(host, installed) {
  // Profile selection persists across the Host switch; the incompatible bundle cannot contribute a row.
  const result = invoke(process.execPath, [host.cli,'--profile',profile,'--dump-default-config']);
  assert.equal(result.status, 0, String(result.stderr));
  assert.ok(String(result.stderr).includes(`skipping profile bundle "${name}"`));
  checkIncompatible(host, installed, String(result.stderr));
  const rows = host.parse(String(result.stdout), {customTags:[{tag:'tag:yaml.org,2002:js',resolve: value => value}]});
  assert.ok(!rows.some(row => row.id === name || row.name === name));
}
async function checkRefusal(host, other) {
  const result = invoke(process.execPath, argsForAdd(host, other.archive));
  const diagnostics = String(result.stdout) + String(result.stderr);
  assert.equal(result.status, 1, diagnostics);
  checkIncompatible(host, other, diagnostics);
  await checkInstalled(host); // rejected update did not displace the accepted version
  checkRows(host);
}
try {
  for (const key of ['HOME','TMPDIR','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','npm_config_cache'])
    await mkdir(env[key], {recursive:true});
  assert.ok(dump(before, '--from-default-profile', 'web').some(row => row.name === '@deepseek-ai/dsh-web-app'));
  ok(process.execPath, argsForAdd(before, before.archive));
  // Seed explicit user overrides on the old profile before switching binaries.
  const seed = JSON.stringify([{id:name,config:{modules:settings}}],null,2) + '\n';
  await writeFile(patch, seed);
  await checkInstalled(before);
  checkRows(before);
  await checkRefusal(before, after);
  checkSkipped(after, before);
  ok(process.execPath, argsForAdd(after, after.archive));
  await checkInstalled(after);
  checkRows(after);
  await checkRefusal(after, before);
  checkSkipped(before, after);
  assert.equal(await readFile(patch, 'utf8'), seed, 'profile patch bytes changed');
  console.log(JSON.stringify({oldHost:before.version,oldArchive:before.digest,newHost:after.version,newArchive:after.digest,
    patchSha256:hash(seed),compositions:2,rejectedIncompatibleInstalls:2,skippedIncompatibleBundles:2}, null, 2));
} finally {
  assert.equal(dirname(work),parent); assert.ok(basename(work).startsWith('extras-release-upgrade-'));
  await rm(work,{recursive:true,force:true,maxRetries:3});
}
