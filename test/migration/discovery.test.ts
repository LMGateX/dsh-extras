import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import { inspectMigration, type NativeDiscoveryFacade } from '../../src/migration/discovery.ts';
import { dryRunMigration, rollbackMigration, runMigration } from '../../src/migration/engine.ts';
import { profilePaths } from '../../src/migration/storage.ts';
import type { Distribution, LoaderEntry, NativeMigrationHost, Values } from '../../src/migration/types.ts';

const target: Distribution = { rowId: 'dsh-extras', packageName: 'dsh-extras', moduleIds: ['compact-context', 'retry', 'chime', 'goalWait'] };
const targetRow = { id: target.rowId, name: 'dsh-extras', config: { modules: {} } };
// A deliberately small JSON-only native facade. Real native YAML coverage is separate below.
const facade: NativeDiscoveryFacade = {
  async createRuntimeResolution(options) { return (await nativeBoot()).createRuntimeResolution(options); },
  resolveBundleDir(_bin, name, anchor, profile) {
    for (const base of [dirname(anchor), profile]) {
      const dir = join(base, 'node_modules', name);
      if (existsSync(join(dir, 'package.json'))) return dir;
    }
    throw new Error('fixture package not installed: ' + name);
  },
  loadOverlayPatches(_bin, file) { const value = JSON.parse(readFileSync(file, 'utf8')); if (!Array.isArray(value)) throw new Error('patch list required'); return value; },
  composeEntries(layers) {
    const rows: Values[] = [];
    const index = new Map<string, Values>();
    const add = (entries: Values[]) => { for (const entry of entries) { if (typeof entry.id === 'string') index.set(entry.id, entry); if (entry.group && Array.isArray(entry.config)) add(entry.config); } };
    for (const patch of structuredClone(layers.flat()) as Values[]) {
      if (Array.isArray(patch.insert)) {
        const parent = patch.id ? index.get(String(patch.id)) : undefined;
        if (patch.id && !parent?.group) continue;
        if (parent) { if (!Array.isArray(parent.config)) parent.config = []; (parent.config as Values[]).push(...patch.insert); }
        else rows.push(...patch.insert);
        add(patch.insert);
      } else {
        const row = index.get(String(patch.id));
        if (!row || patch.name && patch.name !== row.name) continue;
        for (const [key, value] of Object.entries(patch)) if (key !== 'id' && key !== 'name') row[key] = value;
      }
    }
    return rows;
  },
};
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'extras-discovery-'));
  const home = join(root, 'HOME');
  const dshHome = join(home, 'DSH_HOME');
  const dir = join(dshHome, 'profiles', 'explicit-test-profile');
  const installAnchor = join(root, 'installation', 'package.json');
  await mkdir(dir, { recursive: true });
  await mkdir(dirname(installAnchor), { recursive: true });
  await writeFile(installAnchor, '{}');
  const previous = { HOME: process.env.HOME, DSH_HOME: process.env.DSH_HOME };
  process.env.HOME = home; process.env.DSH_HOME = dshHome;
  t.after(async () => {
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.DSH_HOME === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous.DSH_HOME;
    await rm(root, { recursive: true, force: true });
  });
  const manifest: Values = { name: 'disposable-profile', dependencies: {}, dsh: { profile: { bundles: [] } } };
  const patchPath = join(dir, 'cordis.patch.yml');
  const host: NativeMigrationHost = { profileContext: { dir, patchPath, installAnchor, home: dshHome, overlayPaths: [] }, nativeMigration: facade, loader: { entries: () => [] } };
  const save = async () => writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  const patch = async (patches: unknown[]) => writeFile(patchPath, JSON.stringify(patches, null, 2) + '\n');
  const pkg = async (name: string, version: string, patches: unknown[] = [], options: { identity?: string; installed?: boolean; selected?: boolean; installation?: boolean; base?: string; declares?: Values } = {}) => {
    const base = options.base ?? (options.installation ? dirname(installAnchor) : dir);
    const path = join(base, 'node_modules', name);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'package.json'), JSON.stringify({ name: options.identity ?? name, version, type: 'module', exports: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } }, ...options.declares }));
    await writeFile(join(path, 'index.js'), 'throw new Error("discovery must never import legacy plugins");');
    await writeFile(join(path, 'cordis.patch.yml'), JSON.stringify(patches));
    if (options.installed !== false) (manifest.dependencies as Values)[name] = version;
    if (options.selected) ((manifest.dsh as any).profile.bundles as string[]).push(name);
    await save();
    return path;
  };
  await save();
  await pkg('dsh-extras', '0.8.1');
  await patch([{ insert: [targetRow] }]);
  return { root, home, dshHome, dir, host, manifest, save, patch, pkg };
}
test('Stock Web ignores only an absent platform-disabled optional CUA binding', async t => {
  const f = await fixture(t);
  const [id, platform] = process.platform === 'darwin' ? ['cua-windows', 'win32'] : ['cua-macos', 'darwin'];
  const name = `@deepseek-ai/dsh-${id}`;
  const disabled = { __jsExpr: `process.platform !== '${platform}'` };
  const driver = { id, name, disabled };
  const group = { id: 'cua-runtime', name: '@deepseek-ai/dsh-cua/runtime-group', group: true, config: [driver] };
  const web = '@deepseek-ai/dsh-web-app';
  await writeFile(f.host.profileContext.installAnchor, JSON.stringify({name: 'fixture-dsh', dependencies: { [web]: '0.4.1-alpha.2' } }));
  await f.pkg(web, '0.4.1-alpha.2', [{ insert: [group] }], { selected: true, installation: true,
    declares: { optionalDependencies: { [name]: '0.4.1-alpha.2' } } });
  const problems = async () => (await inspectMigration(f.host, target)).problems;
  assert.deepEqual(await problems(), []);
  const conflict = 'cannot verify package identity for profile row: ' + id;
  for (const value of [false, { __jsExpr: 'true' }]) {
    await f.patch([{ insert: [targetRow] }, { id, disabled: value }]);
    assert.ok((await problems()).includes(conflict));
  }
  await f.patch([{ insert: [targetRow] }]);
  f.host.loader.entries = () => [{id, options: driver, fiber: {state: 2}}];
  assert.ok((await problems()).includes(conflict));
  f.host.loader.entries = () => [];
  f.host.get = () => ({ packageOf: () => ({dir: f.dir, name}) });
  assert.ok((await problems()).includes(conflict));
  f.host.get = () => ({ packageOf() { throw new Error('resolution failure'); } });
  assert.ok((await problems()).includes(conflict));
  delete f.host.get;
  for (const [webVersion, driverVersion] of [
    ['0.4.1-alpha.2', '0.3.0-rc.1'],
    ['0.4.1-alpha.2', '0.4.0-alpha.1'],
    ['0.4.0-alpha.1', '0.4.1-alpha.2'],
    ['0.4.1-alpha.2', '0.4.0-alpha.2'],
    ['0.4.0-alpha.2', '0.4.1-alpha.2'],
    ['0.4.0-rc.1', '0.4.1-alpha.2'],
    ['0.4.1-alpha.2', '0.4.0-rc.1'],
    ['0.4.1-alpha.1', '0.4.1-alpha.2'],
    ['0.4.1-alpha.2', '0.4.1-alpha.1'],
  ] as const) {
    await f.pkg(web, webVersion, [{ insert: [group] }], { installation: true,
      declares: { optionalDependencies: { [name]: driverVersion } } });
    assert.ok((await problems()).includes(conflict), `Web ${webVersion} with optional driver ${driverVersion}`);
  }
});

test('a profile-local Web lookalike cannot waive optional row identity', async t => {
  const f = await fixture(t);
  const [id, platform] = process.platform === 'darwin' ? ['cua-windows', 'win32'] : ['cua-macos', 'darwin'];
  const name = `@deepseek-ai/dsh-${id}`;
  const group = { id: 'cua-runtime', name: '@deepseek-ai/dsh-cua/runtime-group', group: true,
    config: [{ id, name, disabled: { __jsExpr: `process.platform !== '${platform}'` } }] };
  await f.pkg('@deepseek-ai/dsh-web-app', '0.4.1-alpha.2', [{ insert: [group] }], { selected: true,
    declares: { optionalDependencies: { [name]: '0.4.1-alpha.2' } } });
  assert.ok((await inspectMigration(f.host, target)).problems.includes('cannot verify package identity for profile row: ' + id));
});
test('new model-policy peer is off by omission and explicit enable creates a conflict', async t => {
  const f = await fixture(t);
  const modelTarget: Distribution = {rowId:'dsh-extras-model-policy',packageName:'dsh-extras-model-policy',moduleIds:['model-policy']};
  const rows = (enabled?: boolean) => [{id:modelTarget.rowId,name:modelTarget.rowId,config:{}},{id:'combined-upgrade',name:'dsh-extras',config:{modules:enabled === undefined ? {} : {'model-policy':{enabled}}}}];
  await f.patch([{insert:rows()}]);
  assert.equal((await inspectMigration(f.host,modelTarget)).peers['model-policy'], undefined);
  await f.patch([{insert:rows(true)}]);
  assert.deepEqual((await inspectMigration(f.host,modelTarget)).peers['model-policy'], ['combined-upgrade']);
});

test('new host-timezone peer is off by omission and explicit enable creates a conflict', async t => {
  const f = await fixture(t);
  const hostTarget: Distribution = {rowId:'dsh-extras-host-timezone',packageName:'dsh-extras-host-timezone',moduleIds:['host-timezone']};
  const rows = (enabled?: boolean) => [{id:hostTarget.rowId,name:hostTarget.rowId,config:{}},{id:'combined-upgrade',name:'dsh-extras',config:{modules:enabled === undefined ? {} : {'host-timezone':{enabled}}}}];
  await f.patch([{insert:rows()}]);
  assert.equal((await inspectMigration(f.host,hostTarget)).peers['host-timezone'], undefined);
  await f.patch([{insert:rows(true)}]);
  assert.deepEqual((await inspectMigration(f.host,hostTarget)).peers['host-timezone'], ['combined-upgrade']);
});

async function snapshot(root: string): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) Object.assign(values, await snapshot(path));
    else if (entry.isFile()) values[path] = await readFile(path, 'utf8');
  }
  return values;
}

test('public discovery admits exact latest goal row and preserves disabled effective strategy', async t => {
  const f = await fixture(t);
  await f.pkg('dsh-goal-wait-gate', '0.4.23', [{ insert: [{ id: 'goal-wait-gate', name: 'dsh-goal-wait-gate', disabled: true, config: { strategy: 'replacement', waitForJobs: false } }] }], { selected: true });
  const input = await inspectMigration(f.host, target);
  assert.equal(input.sources[0].problem, undefined);
  assert.equal(input.sources[0].disabled, true);
  assert.deepEqual(input.sources[0].effective, {strategy:'replacement',waitForJobs:false});
});
test('composes raw inherited config; preserves groups, disabled rows, exact text and profile scope', async t => {
  const f = await fixture(t);
  await f.pkg('dsh-stream-retry', '0.1.9', [{ insert: [{ id: 'disabled-group', name: 'cordis:group', group: true, disabled: true, config: [{ id: 'my-retry', name: 'dsh-stream-retry', config: { providers: ['old'], retryEmptyResponse: true } }] }] }], { selected: true });
  await f.pkg('dsh-session-chime', '0.6.0', [{ insert: [{ id: 'session-chime', name: 'dsh-session-chime', config: { volume: 0, soundDone: '', banner: false } }] }], { selected: true });
  await f.patch([{ insert: [targetRow] }, { id: 'my-retry', config: { providers: [], retryEmptyResponse: false } }]);
  const other = join(f.dshHome, 'profiles', 'never-read'); await mkdir(other); await writeFile(join(other, 'package.json'), 'malformed!');
  const before = await snapshot(f.root);
  const result = await inspectMigration(f.host, target);
  assert.deepEqual(await snapshot(f.root), before);
  assert.equal(result.patchText, before[f.host.profileContext.patchPath]);
  assert.equal(result.manifestText, before[join(f.dir, 'package.json')]);
  assert.equal(result.sources.length, 2);
  assert.deepEqual(result.sources[0].effective, { providers: [], retryEmptyResponse: false });
  assert.equal(result.sources[0].disabled, true);
  assert.equal(result.sources[0].bundleSelected, true);
  assert.deepEqual(result.sources[1].effective, { volume: 0, soundDone: '', banner: false });
  assert.equal(Object.hasOwn(result.sources[1].effective, 'debounceMs'), false, 'defaults belong to planner');
  assert.deepEqual(result.problems, []);
});

test('profile-only explicit target fields exclude bundle defaults and higher layers', async t => {
  const f = await fixture(t);
  await f.pkg('dsh-extras', '0.1.0', [{ insert: [{ ...targetRow, config: { modules: { retry: { enabled: true, providers: ['bundle'] }, 'compact-context': { enabled: true } } } }] }], { selected: true });
  await f.patch([{ id: target.rowId, config: { modules: { retry: { enabled: false, providers: [] } } } }]);
  await writeFile(join(f.dshHome, 'cordis.patch.yml'), JSON.stringify([{ id: target.rowId, config: { modules: { retry: { providers: ['home'] } } } }]));
  const result = await inspectMigration(f.host, target);
  assert.deepEqual(result.explicit, { retry: { enabled: false, providers: [] } });
  assert.match(result.moduleProblems?.retry?.join(';') ?? '', /higher-priority/);
});

test('bundle -> profile -> HOME -> launcher order and revision include every layer/version', async t => {
  const f = await fixture(t);
  const packageDir = await f.pkg('dsh-stream-retry', '0.1.9', [{ insert: [{ id: 'stream-retry', name: 'dsh-stream-retry', config: { providers: ['bundle'] } }] }], { selected: true });
  await f.patch([{ insert: [targetRow] }, { id: 'stream-retry', config: { providers: ['profile'] } }]);
  const homePatch = join(f.dshHome, 'cordis.patch.yml');
  await writeFile(homePatch, JSON.stringify([{ id: 'stream-retry', config: { providers: ['home'] } }]));
  const launcher = join(f.dshHome, 'launcher.patch.yml');
  await writeFile(launcher, JSON.stringify([{ id: 'stream-retry', config: { providers: ['launcher'] } }]));
  f.host.profileContext.overlayPaths = [launcher];
  const first = await inspectMigration(f.host, target);
  assert.deepEqual(first.sources[0].effective, { providers: ['launcher'] });
  assert.match(first.sources[0].problem ?? '', /higher-priority/);
  const stable = await inspectMigration(f.host, target); assert.equal(first.revision, stable.revision);
  await writeFile(homePatch, (await readFile(homePatch, 'utf8')) + '\n');
  const second = await inspectMigration(f.host, target); assert.notEqual(first.revision, second.revision);
  const path = join(packageDir, 'package.json'); const pkg = JSON.parse(await readFile(path, 'utf8')); pkg.version = '0.1.99'; await writeFile(path, JSON.stringify(pkg));
  const third = await inspectMigration(f.host, target); assert.notEqual(second.revision, third.revision); assert.match(third.sources[0].problem ?? '', /unsupported legacy version/);
  await writeFile(launcher, '[]');
  const fourth = await inspectMigration(f.host, target);
  assert.notEqual(third.revision, fourth.revision);
  assert.deepEqual(fourth.sources[0].effective, { providers: ['home'] });
  await rm(launcher);
  await assert.rejects(inspectMigration(f.host, target), /launcher overlay is missing/);
  f.host.profileContext.overlayPaths = ['relative.patch.yml'];
  await assert.rejects(inspectMigration(f.host, target), /must be absolute/);
  f.host.profileContext.overlayPaths = [];
  Object.assign(f.host.profileContext, {overlays: [{id: 'stream-retry', disabled: false}]});
  await assert.rejects(inspectMigration(f.host, target), /legacy launcher overlay snapshot/);
});

test('installed but deselected packages migrate disabled raw overrides; row ids alone never identify packages', async t => {
  const f = await fixture(t);
  await f.pkg('dsh-stream-retry', '0.1.9', [{ insert: [{ id: 'stream-retry', name: 'dsh-stream-retry', config: { providers: ['not-selected'] } }] }]);
  await f.pkg('alias-for-chime', '0.6.0', [], { identity: 'dsh-session-chime' });
  await f.pkg('unrelated', '1.0.0');
  await f.patch([{ insert: [targetRow, { id: 'dsh-tool-compact-context', name: 'unrelated' }] }, { id: 'stream-retry', config: { providers: [], retryEmptyResponse: false } }, { id: 'session-chime', config: { volume: 0 } }]);
  const result = await inspectMigration(f.host, target);
  assert.equal(result.legacyMode, true); assert.equal(result.sources.length, 2);
  assert.deepEqual(result.sources.map(source => [source.moduleId, source.disabled, source.bundleSelected]), [['retry', true, false], ['chime', true, false]]);
  assert.deepEqual(result.sources[0].effective, { providers: [], retryEmptyResponse: false });
  assert.deepEqual(result.sources[1].effective, { volume: 0 });
});

test('dynamic expressions, plural instances and custom startup ownership fail closed locally without evaluating getters', async t => {
  const f = await fixture(t);
  await f.pkg('dsh-stream-retry', '0.1.9');
  await f.pkg('dsh-goal-wait-gate', '0.3.0');
  const row = { id: 'first', name: 'dsh-stream-retry', disabled: { __jsExpr: 'throw new Error("never evaluate")' }, config: { providers: [] } };
  await f.patch([{ insert: [targetRow, row, { ...row, id: 'second', disabled: false }, { id: 'gate', name: 'dsh-goal-wait-gate', config: {} }] }]);
  const entry = { id: 'first', options: { id: 'first', name: 'dsh-stream-retry' }, fiber: { state: 2 }, get disabled(): boolean { throw new Error('getter was evaluated'); } } satisfies LoaderEntry;
  f.host.loader.entries = () => [entry]; f.host.startupOwner = 'experimental-pinned-driver';
  const result = await inspectMigration(f.host, target);
  assert.match(result.sources[0].problem ?? '', /dynamic.*multiple legacy instances/);
  assert.equal(result.sources[0].active, true);
  assert.match(result.moduleProblems?.goalWait?.join(';') ?? '', /custom startup/);
  assert.equal(result.moduleProblems?.['compact-context'], undefined); assert.deepEqual(result.problems, []);
});

test('distinct split owners coexist while duplicate module peers are detected', async t => {
  const f = await fixture(t);
  await f.pkg('dsh-extras-compact-context', '0.1.0'); await f.pkg('dsh-extras-retry', '0.1.0'); await f.pkg('dsh-extras-chime', '0.1.0');
  await f.patch([{ insert: [{ id: 'context-target', name: 'dsh-extras-compact-context', config: { modules: {} } }, { id: 'retry-peer', name: 'dsh-extras-retry', config: { modules: {} } }, { id: 'chime-peer', name: 'dsh-extras-chime', config: { modules: {} } }] }]);
  const split: Distribution = { rowId: 'context-target', packageName: 'dsh-extras-compact-context', moduleIds: ['compact-context'] };
  const first = await inspectMigration(f.host, split); assert.equal(first.peers['compact-context'], undefined); assert.deepEqual(first.peers.retry, ['retry-peer']);
  await f.patch([{ insert: [{ id: 'context-target', name: 'dsh-extras-compact-context' }, { id: 'duplicate-context', name: 'dsh-extras-compact-context' }] }]);
  const second = await inspectMigration(f.host, split); assert.deepEqual(second.peers['compact-context'], ['duplicate-context']);
});

test('canonical profile identity survives symlinks and absent target is diagnosed', async t => {
  const f = await fixture(t);
  const first = await inspectMigration(f.host, target);
  const alias = join(f.root, 'profile-alias'); await symlink(f.dir, alias, 'dir');
  f.host.profileContext.dir = alias;
  const second = await inspectMigration(f.host, target); assert.equal(first.profileId, second.profileId);
  await f.patch([]); const third = await inspectMigration(f.host, target); assert.match(third.moduleProblems?.retry?.join(';') ?? '', /target row is absent/);
});

test('all four verified packages are found and installation-native version resolution wins', async t => {
  const f = await fixture(t);
  const items = [
    ['dsh-tool-compact-context', '0.4.7', 'compact-context'], ['dsh-stream-retry', '0.1.9', 'retry'],
    ['dsh-session-chime', '0.6.0', 'chime'], ['dsh-goal-wait-gate', '0.3.0', 'goalWait'],
  ] as const;
  for (const [name, version] of items) await f.pkg(name, version, [{ insert: [{ id: name, name, config: {} }] }], { selected: true });
  await f.pkg('dsh-stream-retry', '0.1.8-unsupported', [{insert:[{id:'retry-base',name:'dsh-stream-retry'}]}], { installation: true, installed: false });
  const result = await inspectMigration(f.host, target);
  assert.deepEqual(result.sources.map(source => source.moduleId).sort(), items.map(item => item[2]).sort());
  const retry = result.sources.find(source => source.moduleId === 'retry')!;
  assert.equal(retry.rowId, 'retry-base', 'selected bundle patch came from the installation');
  assert.equal(retry.version, '0.1.9', 'row loaded the separate profile-local copy');
  assert.match(retry.problem ?? '', /selected legacy bundle and row resolve to different package identities/);
  assert.equal(result.sources[0].problem, undefined);
});

test('name assertions do not create explicit target fields and foreign target identities fail closed', async t => {
  const f = await fixture(t);
  await f.patch([{ insert: [targetRow] }, { id: target.rowId, name: 'not-the-extras', config: { modules: { retry: { enabled: false } } } }]);
  const first = await inspectMigration(f.host, target);
  assert.deepEqual(first.explicit, {});
  await f.pkg('foreign-package', '1.0.0');
  await f.patch([{ insert: [{ id: target.rowId, name: 'foreign-package' }] }]);
  const second = await inspectMigration(f.host, target);
  assert.match(second.moduleProblems?.retry?.join(';') ?? '', /package identity/);
});

test('verified npm aliases retain actual bundle/module identities and startup subpaths are unsupported', async t => {
  const f = await fixture(t);
  await f.pkg('renamed-chime', '0.6.0', [{ insert: [{ id: 'custom-chime', name: 'renamed-chime', config: { volume: 0 } }] }], { identity: 'dsh-session-chime', selected: true });
  await f.pkg('dsh-goal-wait-gate', '0.3.0');
  await f.patch([{ insert: [targetRow, { id: 'custom-startup', name: 'dsh-goal-wait-gate/startup', config: {} }] }]);
  const result = await inspectMigration(f.host, target);
  const chime = result.sources.find(source => source.moduleId === 'chime')!;
  assert.equal(chime.packageName, 'dsh-session-chime'); assert.equal(chime.moduleName, 'renamed-chime'); assert.equal(chime.bundleName, 'renamed-chime');
  const gate = result.sources.find(source => source.moduleId === 'goalWait')!;
  assert.match(gate.problem ?? '', /custom startup entrypoint/);
});

const nativeBoot = () => import(pathToFileURL(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-app-boot')).href);

for (const [priorExtras, priorHost] of [['0.10.1', '0.3.0-rc.1'], ['0.15.0', '0.4.0-alpha.1'], ['0.16.0', '0.4.0-alpha.2'], ['0.16.1', '0.4.0-rc.1'], ['0.16.2', '0.4.1-alpha.1']] as const)
test(`prior exact-version split ${priorExtras} cannot mount on the new host, but a live prior owner still blocks handover`, async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const retryTarget: Distribution = {...target, moduleIds: ['retry']};
  const split = { id: 'old-split-row', name: 'dsh-extras-retry' };
  await f.pkg('dsh-extras', '0.16.3', [], {declares:{engines:{dsh:'0.4.1-alpha.2'}}});
  await f.pkg(split.name, priorExtras, [], {declares:{engines:{dsh:priorHost}}});
  await f.patch([{insert:[targetRow, split]}]);
  const before = await snapshot(f.root);
  assert.equal((await dryRunMigration(f.host, retryTarget)).decisions[0]?.phase, 'fresh');
  f.host.loader.entries = () => [{id: split.id, options: split, fiber: {state: 2}}];
  const blocked = (await dryRunMigration(f.host, retryTarget)).decisions[0];
  assert.equal(blocked?.phase, 'conflict');
  assert.match(blocked?.reason ?? '', /another Extras distribution/);
  assert.deepEqual(await snapshot(f.root), before);
});

test('offline preflight leaves the retired chat-import selection for native boot to normalize', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const retired = '@deepseek-ai/dsh-deepseek-chat-import';
  (f.manifest.dsh as {profile: {bundles: string[]}}).profile.bundles.push(retired);
  await f.save();
  const before = await snapshot(f.root);
  const retryTarget: Distribution = {...target, moduleIds: ['retry']};
  const plan = await dryRunMigration(f.host, retryTarget);
  assert.equal(plan.decisions[0]?.phase, 'conflict');
  assert.ok(plan.problems.some(problem => problem.includes(retired)));
  assert.deepEqual(await snapshot(f.root), before);
  // Only the native launcher is allowed to normalize even an obsolete selection.
  const boot = await nativeBoot();
  boot.loadProfileDirectory('test', f.dir, f.host.profileContext.installAnchor);
  const after = JSON.parse(await readFile(join(f.dir, 'package.json'), 'utf8'));
  assert.deepEqual(after.dsh.profile.bundles, []);
  assert.equal((await dryRunMigration(f.host, retryTarget)).decisions[0]?.phase, 'fresh');
});

test('first declared bundle insertion fixes the version and immutable inputs of every bare row', async t => {
  const f = await fixture(t);
  f.host.nativeMigration = await nativeBoot();
  const legacy = 'dsh-stream-retry';
  await f.pkg(legacy, '0.1.8-profile-shadow');
  const preset = (id: string) => [{ insert: [{ id, name: 'cordis:preset-fixture', config: { plugins: [{ name: legacy }] } }] }];
  // Peer-only declarations are not bindings; the winning insertion need not itself be a profile row.
  const peerOnly = await f.pkg('peer-only', '1.0.0', preset('peer-only'), { selected: true, declares: { peerDependencies: { [legacy]: '*' } } });
  await f.pkg(legacy, '0.1.7-peer-only', [], { base: peerOnly, installed: false });
  const first = await f.pkg('first-bundle', '1.0.0', preset('first'), { selected: true, declares: { optionalDependencies: { [legacy]: '0.1.9' } } });
  const later = await f.pkg('later-bundle', '1.0.0', preset('later'), { selected: true, declares: { dependencies: { [legacy]: '0.1.8' } } });
  const firstCopy = await f.pkg(legacy, '0.1.9', [], { base: first, installed: false });
  const laterCopy = await f.pkg(legacy, '0.1.8', [], { base: later, installed: false });
  await f.patch([{ insert: [targetRow, { id: 'manually-added-retry', name: legacy, config: { providers: [] } }] }]);
  const current = await inspectMigration(f.host, target);
  const source = current.sources.find(value => value.moduleId === 'retry')!;
  assert.equal(source.version, '0.1.9');
  assert.equal(source.bundleSelected, false, 'the declaring bundle is not the legacy package to deselect');
  assert.equal(source.problem, undefined);
  assert.ok(current.inputFiles?.some(file => file.path === join(firstCopy, 'package.json') && file.hash));
  const bundles = (f.manifest.dsh as any).profile.bundles as string[];
  [bundles[1], bundles[2]] = [bundles[2]!, bundles[1]!];
  await f.save();
  const reordered = await inspectMigration(f.host, target);
  assert.equal(reordered.sources.find(value => value.moduleId === 'retry')?.version, '0.1.8');
  assert.notEqual(reordered.revision, current.revision);
  assert.ok(reordered.inputFiles?.some(file => file.path === join(laterCopy, 'package.json') && file.hash));
});

test('an unbound profile row follows the native installation table, not a bundle probe', async t => {
  const f = await fixture(t);
  f.host.nativeMigration = await nativeBoot();
  const carrier = await f.pkg('installed-carrier', '1.0.0', [], {installation: true, installed:false, declares:{dependencies:{'legacy-alias':'*'}}});
  await writeFile(f.host.profileContext.installAnchor, JSON.stringify({name:'fixture-dsh',dependencies:{'installed-carrier':'*'}}));
  const effective = await f.pkg('legacy-alias', '0.1.9', [], {base:carrier, installed:false, identity:'dsh-stream-retry'});
  await f.patch([{ insert: [targetRow, { id: 'carried-retry', name: 'legacy-alias' }] }]);
  const current = await inspectMigration(f.host, target);
  assert.equal(current.sources.find(source => source.rowId === 'carried-retry')?.version, '0.1.9');
  assert.ok(current.inputFiles?.some(file => file.path === join(effective, 'package.json') && file.hash));
});

test('journal and selective rollback identify the exact bound legacy copy, not a byte-identical profile shadow', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const legacy = 'dsh-stream-retry';
  await f.pkg(legacy, '0.1.9');
  const bundled = await f.pkg('manual-carrier', '1.0.0', [{insert:[{id:'carrier-preset',name:'cordis:preset-fixture',config:{plugins:[{name:legacy}]}}]}], {selected:true,declares:{dependencies:{[legacy]:'0.1.9'}}});
  const effective = await f.pkg(legacy, '0.1.9', [], {base:bundled,installed:false});
  await f.patch([{insert:[targetRow,{id:'manual-retry',name:legacy,config:{providers:[]}}]}]);
  const retryTarget = {...target,moduleIds:['retry'] as const};
  const committed = await runMigration(f.host,retryTarget);
  const paths = await profilePaths(f.host,target.rowId);
  const journal = JSON.parse(await readFile(paths.journal,'utf8'));
  assert.equal(journal.rollbackEvidence.retry.packageDir,effective);
  const options = {operationId:committed.operationId,modules:['retry'] as const};
  assert.equal((await rollbackMigration(f.host,retryTarget,options)).modules.retry?.phase,'restart-required');
  const order = (f.manifest.dsh as any).profile.bundles as string[];
  order.length = 0;
  await f.save();
  const refused = await rollbackMigration(f.host,retryTarget,options);
  assert.equal(refused.modules.retry?.phase,'conflict');
  assert.match(refused.modules.retry?.reason ?? '', /source resolution changed/);
  order.push('manual-carrier');
  await f.save();
  assert.equal((await rollbackMigration(f.host,retryTarget,options)).modules.retry?.phase,'rolled-back');
});

test('migration refuses to deselect a legacy bundle that supplies the current target package route', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const legacy = 'dsh-stream-retry';
  const bundle = await f.pkg(legacy,'0.1.9',[{insert:[{id:'legacy',name:legacy},{id:'legacy-preset',name:'cordis:preset-fixture',config:{plugins:[{name:target.packageName}]}}]}],{selected:true,declares:{dependencies:{[target.packageName!]:'*'}}});
  await f.pkg(target.packageName!,'0.8.1',[],{base:bundle,installed:false});
  const before = await readFile(join(f.dir,'package.json'),'utf8');
  const result = await runMigration(f.host,{...target,moduleIds:['retry']});
  assert.equal(result.modules.retry?.phase,'conflict');
  const input = await inspectMigration(f.host,target);
  assert.match(input.sources.find(source => source.moduleId === 'retry')?.problem ?? '', /deselecting.*package resolution/);
  assert.equal(await readFile(join(f.dir,'package.json'),'utf8'),before);
});

test('rollback cannot disable a target row now resolved to a byte-identical package copy', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const legacy = 'dsh-stream-retry';
  await f.pkg(legacy,'0.1.9',[{insert:[{id:'stream-retry',name:legacy}]}],{selected:true});
  const carrier = await f.pkg('target-carrier','1.0.0',[{insert:[{id:'carrier-config',name:'cordis:preset-fixture',config:{plugins:[{name:target.packageName}]}}]}],{selected:true,declares:{dependencies:{[target.packageName!]:'*'}}});
  await f.pkg(target.packageName!,'0.8.1',[],{base:carrier,installed:false});
  const retryTarget = {...target,moduleIds:['retry'] as const};
  const result = await runMigration(f.host,retryTarget);
  const paths = await profilePaths(f.host,target.rowId);
  const manifest = JSON.parse(await readFile(paths.manifest,'utf8'));
  assert.deepEqual(manifest.dsh.profile.bundles,['target-carrier']);
  manifest.dsh.profile.bundles = [];
  await writeFile(paths.manifest,JSON.stringify(manifest));
  const snapshot = () => Promise.all([paths.patch,paths.manifest,paths.journal].map(path => readFile(path,'utf8')));
  const before = await snapshot();
  await assert.rejects(rollbackMigration(f.host,retryTarget,{operationId:result.operationId,modules:['retry']}), /target package resolution changed/);
  assert.deepEqual(await snapshot(),before);
});

test('resumed rollback rejects reselecting a source shadowed by a surviving declaring bundle', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const legacy = 'dsh-stream-retry';
  await f.pkg(legacy,'0.1.9',[{insert:[{id:'stream-retry',name:legacy}]}],{selected:true});
  const retryTarget = {...target,moduleIds:['retry'] as const};
  const result = await runMigration(f.host,retryTarget);
  const options = {operationId:result.operationId,modules:['retry'] as const};
  const paths = await profilePaths(f.host,target.rowId);
  assert.equal((await rollbackMigration(f.host,retryTarget,options)).modules.retry?.phase,'restart-required');
  const owned = await readFile(paths.patch,'utf8');
  const interrupted = {...f.host,loader:{entries: () => {
    if (JSON.parse(readFileSync(paths.journal,'utf8')).recoveryWrites && readFileSync(paths.patch,'utf8') !== owned) throw new Error('interrupted before manifest write');
    return [];
  }}};
  await assert.rejects(rollbackMigration(interrupted,retryTarget,options),/interrupted before manifest write/);
  const blocker = await f.pkg('shadow-carrier','1.0.0',[{insert:[{id:'carrier-config',name:'cordis:preset-fixture',config:{plugins:[{name:legacy}]}}]}],{declares:{dependencies:{[legacy]:'*'}}});
  await f.pkg(legacy,'0.1.9',[],{base:blocker,installed:false});
  ((f.manifest.dsh as any).profile.bundles as string[]).splice(0,1,'shadow-carrier');
  await f.save();
  const refused = await rollbackMigration(f.host,retryTarget,options);
  assert.match(refused.modules.retry?.reason ?? '',/reselecting.*legacy row package resolution/);
  assert.equal(refused.modules.retry?.phase,'conflict');
  assert.match(await readFile(paths.patch,'utf8'), /dsh-extras-migration:/, 'owned disabled marker restored before leaving the interrupted operation');
  assert.deepEqual(JSON.parse(await readFile(paths.manifest,'utf8')).dsh.profile.bundles,['shadow-carrier']);
});

test('reselecting a legacy bundle may not retarget an unrelated surviving row', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  const legacy = 'dsh-stream-retry', survivor = 'fixture-survivor';
  const legacyDir = await f.pkg(legacy,'0.1.9',[{insert:[{id:'stream-retry',name:legacy}]}],{selected:true,declares:{dependencies:{[survivor]:'*'}}});
  await f.pkg(survivor,'1.0.0',[],{base:legacyDir,installed:false});
  await f.pkg('retained-tail','1.0.0',[],{selected:true});
  const local = await f.pkg(survivor,'1.0.0',[],{installed:false});
  await f.patch([{insert:[targetRow,{id:'surviving-row',name:survivor}]}]);
  const retryTarget = {...target,moduleIds:['retry'] as const};
  const result = await runMigration(f.host,retryTarget);
  const options = {operationId:result.operationId,modules:['retry'] as const};
  assert.equal((await rollbackMigration(f.host,retryTarget,options)).modules.retry?.phase,'restart-required');
  assert.equal(await realpath(local),join(f.dir,'node_modules',survivor));
  await rm(local,{recursive:true});
  const replacement = await f.pkg('later-carrier','1.0.0',[],{declares:{dependencies:{[survivor]:'*'}}});
  await f.pkg(survivor,'1.0.0',[],{base:replacement,installed:false});
  ((f.manifest.dsh as any).profile.bundles as string[]).splice(0,2,'retained-tail','later-carrier');
  await f.save();
  const refused = await rollbackMigration(f.host,retryTarget,options);
  assert.equal(refused.modules.retry?.phase,'conflict');
  assert.match(refused.modules.retry?.reason ?? '',/surviving row package resolution/);
  assert.deepEqual(JSON.parse(await readFile(join(f.dir,'package.json'),'utf8')).dsh.profile.bundles,['retained-tail','later-carrier']);
});

test('selected legacy without a durable profile install cannot enter unrecoverable deselection', async t => {
  const f = await fixture(t);
  f.host.nativeMigration = await nativeBoot();
  const legacy = 'dsh-stream-retry';
  await f.pkg(legacy,'0.1.9',[{insert:[{id:'stream-retry',name:legacy}]}],{selected:true,installation:true,installed:false});
  await writeFile(f.host.profileContext.installAnchor,JSON.stringify({name:'fake-dsh',dependencies:{[legacy]:'*'}}));
  const source = (await inspectMigration(f.host,target)).sources.find(value => value.moduleId === 'retry');
  assert.equal(source?.version,'0.1.9');
  assert.match(source?.problem ?? '',/no verified installed source for recovery/);
});

test('relative and absolute row identities use Loader file URL decoding', async t => {
  const f = await fixture(t);
  const legacy = 'dsh-stream-retry';
  const decoded = await f.pkg('legacy copy','0.1.9',[],{installed:false,identity:legacy});
  await f.pkg('legacy%20copy','0.1.9',[],{installed:false,identity:'foreign-copy'});
  const relative = './node_modules/legacy%20copy/index.js';
  const absolute = process.platform === 'win32' ? join(decoded,'index.js') : new URL(relative,pathToFileURL(f.dir + '/')).pathname;
  for (const name of [relative, absolute]) {
    await f.patch([{insert:[targetRow,{id:'file-retry',name}]}]);
    const source = (await inspectMigration(f.host,target)).sources.find(value => value.moduleId === 'retry');
    assert.equal(source?.resolvedPackageDir,decoded, name);
  }
});

test('manual rows with unsupported native DSH requirements are not migrated', async t => {
  const f = await fixture(t);
  f.host.nativeMigration = await nativeBoot();
  const legacy = 'dsh-stream-retry';
  await f.pkg(legacy,'0.1.9',[],{declares:{engines:{dsh:'>=99.0.0'}}});
  await f.patch([{insert:[targetRow,{id:'manual-retry',name:legacy}]}]);
  const input = await inspectMigration(f.host,target);
  assert.match(input.sources.find(source => source.moduleId === 'retry')?.problem ?? '', /not admitted by this DSH runtime/);
  assert.equal(input.moduleProblems?.['compact-context'],undefined);
});

test('running native packageOf must agree with the disk package route before handover', async t => {
  const f = await fixture(t);
  const native = await nativeBoot();
  f.host.nativeMigration = native;
  const legacy = 'dsh-stream-retry';
  const preset = (id: string) => [{insert:[{id,name:'cordis:preset-fixture',config:{plugins:[{name:legacy}]}}]}];
  const first = await f.pkg('first-carrier','1.0.0',preset('first-carrier'),{selected:true,declares:{dependencies:{[legacy]:'*'}}});
  const next = await f.pkg('next-carrier','1.0.0',preset('next-carrier'),{selected:true,declares:{dependencies:{[legacy]:'*'}}});
  const activeDir = await f.pkg(legacy,'0.1.9',[],{base:first,installed:false});
  await f.pkg(legacy,'0.1.9',[],{base:next,installed:false});
  await f.patch([{insert:[targetRow,{id:'manual-retry',name:legacy}]}]);
  const resolution = await native.createRuntimeResolution({installAnchor:f.host.profileContext.installAnchor,home:f.dshHome,profile:native.loadProfileDirectory('test',f.dir,f.host.profileContext.installAnchor)});
  const {Context} = await import('@deepseek-ai/cordis');
  const ctx = new Context();
  const running = ctx.plugin(native.PluginPackages,{resolution});
  t.after(() => running.ctx.fiber.dispose());
  await running;
  f.host.get = name => name === 'pluginPackages' ? ctx.get('pluginPackages') : undefined;
  const active = await inspectMigration(f.host,target);
  assert.equal(active.sources.find(source => source.moduleId === 'retry')?.resolvedPackageDir,activeDir);
  assert.equal(active.sources.find(source => source.moduleId === 'retry')?.problem,undefined);
  ((f.manifest.dsh as any).profile.bundles as string[]).reverse();
  await f.save();
  const stale = await inspectMigration(f.host,target);
  assert.match(stale.sources.find(source => source.moduleId === 'retry')?.problem ?? '', /resolution cannot be verified/);
});

test('bound peer identity wins over the profile alias and foreign bound targets are refused', async t => {
  const f = await fixture(t);
  f.host.nativeMigration = await nativeBoot();
  const alias = 'local-alias';
  await f.pkg(alias, '1.0.0');
  const owner = await f.pkg('alias-owner', '1.0.0', [{ insert: [{ id: 'owner', name: 'cordis:preset-fixture', config: { plugins: [{ name: alias }, { name: target.packageName }] } }] }], { selected: true, declares: {dependencies: {[alias]:'*',[target.packageName!]:'*'}} });
  await f.pkg(alias, '0.8.1', [], { base: owner, installed: false, identity: 'dsh-extras-retry' });
  await f.pkg(target.packageName!, '1.0.0', [], { base: owner, installed: false, identity: 'foreign-owner' });
  await f.patch([{ insert: [targetRow, { id: 'manually-added-alias', name: alias }] }]);
  const current = await inspectMigration(f.host, target);
  assert.deepEqual(current.peers.retry, ['manually-added-alias']);
  assert.match(current.moduleProblems?.retry?.join(';') ?? '', /target row package identity/);
});

test('malformed input fails without filesystem writes', async t => {
  const f = await fixture(t); await writeFile(f.host.profileContext.patchPath, 'not json');
  const before = await snapshot(f.root); await assert.rejects(inspectMigration(f.host, target)); assert.deepEqual(await snapshot(f.root), before);
});

test('native helper resolves only from explicit installation; retired bundles and !!js remain read-only', async t => {
  const f = await fixture(t);
  f.host.profileContext.installAnchor = process.env.DSH_TEST_INSTALL_ANCHOR ?? createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  delete f.host.nativeMigration;
  await f.pkg('dsh-session-chime', '0.6.0', [{ insert: [{ id: 'session-chime', name: 'dsh-session-chime', config: { volume: 0 } }] }], { selected: true });
  await writeFile(f.host.profileContext.patchPath, `- insert:
    - id: dsh-extras
      name: dsh-extras
- id: session-chime
  disabled: !!js '(() => { throw new Error("MUST NOT RUN") })()'
`);
  await chmod(join(f.dir, 'package.json'), 0o400); await chmod(f.host.profileContext.patchPath, 0o400);
  const before = await snapshot(f.root);
  const result = await inspectMigration(f.host, target);
  assert.equal(result.sources[0].rowId, 'session-chime'); assert.match(result.sources[0].problem ?? '', /dynamic/);
  assert.equal(result.sources[0].version, '0.6.0'); assert.deepEqual(await snapshot(f.root), before);
  const req = createRequire(f.host.profileContext.installAnchor);
  assert.ok(req.resolve('@deepseek-ai/dsh-app-boot'));
});
