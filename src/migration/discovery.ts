import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Profile, ProfileRuntimeResolution } from '@deepseek-ai/dsh-app-boot';
import type { Discovery, Distribution, LauncherOverlayInput, ModuleId, LegacyModuleId, NativeMigrationHost, Source, Values } from './types.ts';
import { LEGACY_VERSIONS } from './planner.ts';
import { moduleDefaultEnabled } from '../types.ts';
import { inspectNativeGoalOwner } from './native-owner.ts';
import { assertSeparateOverlays, launcherOverlayPaths, MigrationOverlayError } from './storage.ts';

/** Only these read-only native operations are admitted. Never load legacy plugin code. */
export interface NativeDiscoveryFacade {
  resolveBundleDir(binName: string, packageName: string, installAnchor: string, profileDir: string): string;
  loadOverlayPatches(binName: string, file: string): unknown[];
  composeEntries(layers: unknown[][], warn?: (message: string) => void): Values[];
  /** Optional on the injected source-test facade; mandatory on the anchored native helper. */
  assertBundlePlatform?(platforms: unknown, platform: NodeJS.Platform): void;
  evaluatePluginCompatibility?(manifest: Values, exemptions: Record<string, string[]>): {exempted?: boolean} | undefined;
  readProfileVersionExemptions?(profileDir: string): Record<string, string[]>;
  PROFILE_COMPATIBILITY_FILENAME?: string;
  createRuntimeResolution(options: { installAnchor: string; home: string; profile: Profile }): Promise<ProfileRuntimeResolution>;
  bundlePatchPaths?(dir: string, bundle: {patch: string | string[]}): string[];
}

const LEGACY: Record<LegacyModuleId, string> = {
  'compact-context': 'dsh-tool-compact-context', retry: 'dsh-stream-retry',
  chime: 'dsh-session-chime', goalWait: 'dsh-goal-wait-gate',
};
const OLD_ROWS: Record<LegacyModuleId, string[]> = {
  'compact-context': ['dsh-tool-compact-context'], retry: ['stream-retry'],
  chime: ['dsh-session-chime', 'session-chime'], goalWait: ['goal-wait-gate'],
};
const DISTRIBUTIONS: Record<string, readonly ModuleId[]> = {
  'dsh-extras': ['compact-context', 'retry', 'chime', 'goalWait', 'model-policy', 'host-timezone'],
  'dsh-extras-model-policy': ['model-policy'],
  'dsh-extras-host-timezone': ['host-timezone'],
  'dsh-extras-compact-context': ['compact-context'], 'dsh-extras-retry': ['retry'],
  'dsh-extras-chime': ['chime'], 'dsh-extras-goal-wait': ['goalWait'],
};
const record = (value: unknown): value is Values => !!value && typeof value === 'object' && !Array.isArray(value);
const GROUP_PACKAGE = '@deepseek-ai/cordis-plugin-group';
const isGroup = (row: Values) => row.group === true || row.name === 'cordis:group' || row.name === GROUP_PACKAGE;

function barePackageName(name: string): string | undefined {
  if (!name || /^[./\\#]/u.test(name) || name.includes(':') || isBuiltin(name)) return undefined;
  const parts = name.split('/');
  const bare = name.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  return /^(?:@[a-z0-9_~-][a-z0-9._~-]*\/)?[a-z0-9_~-][a-z0-9._~-]*$/iu.test(bare) ? bare : undefined;
}
function expression(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.entries(value).some(([key, child]) => key === '__jsExpr' || expression(child, seen));
}
function own(value: unknown, key: string): unknown {
  // In particular, never invoke LoaderEntry.disabled or interpolated config getters.
  return value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}
interface Row { value: Values; disabled: boolean; dynamic: boolean; ancestors: string[] }
function flatten(rows: unknown[], disabled = false, dynamic = false, ancestors: string[] = []): Row[] {
  return rows.flatMap(value => {
    if (!record(value)) throw new Error('composed loader row must be an object');
    const blocked = disabled || value.disabled === true;
    const uncertain = dynamic || expression(value.disabled);
    const row = { value, disabled: blocked, dynamic: uncertain, ancestors };
    if (isGroup(value)) {
      if (!Array.isArray(value.config)) return [row];
      return [row, ...flatten(value.config, blocked, uncertain, [...ancestors, String(value.id ?? '')])];
    }
    return [row];
  });
}
function patchesTouch(patches: unknown[], ids: Set<string>): boolean {
  return patches.some(patch => record(patch) && (ids.has(String(patch.id ?? '')) ||
    Array.isArray(patch.insert) && flatten(patch.insert).some(row => ids.has(String(row.value.id ?? '')))));
}
function overrideConfig(patches: unknown[], rowId: string, name?: string): unknown {
  let config: unknown;
  for (const patch of patches) {
    if (!record(patch)) continue;
    if (Array.isArray(patch.insert)) for (const row of flatten(patch.insert)) {
      if (row.value.id === rowId) config = row.value.config;
    }
    if (Array.isArray(patch.config) && patch.config.every(record)) for (const row of flatten(patch.config)) {
      if (row.value.id === rowId) config = row.value.config;
    }
    if (patch.id === rowId && Object.hasOwn(patch, 'config') && !patch.insert && (!patch.name || !name || patch.name === name)) config = patch.config;
  }
  return config;
}
function errorCode(error: unknown): string | undefined { return (error as NodeJS.ErrnoException)?.code; }
export function newerRelease(running: string, installed: unknown): installed is string {
  if (typeof installed !== 'string') return false;
  const parseRelease = (value: string) => /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/u.exec(value)?.slice(1).map(Number);
  const a = parseRelease(running), b = parseRelease(installed);
  if (!a || !b) return false;
  const next = b.findIndex((part, i) => part !== a[i]);
  return next >= 0 && b[next]! > a[next]!;
}

/** Inspect only the active profile. All configuration remains inert, detached raw data. */
export async function inspectMigration(host: NativeMigrationHost, target: Distribution): Promise<Discovery> {
  return discover(host, target);
}

/** Prove the hypothetical reselected bundle set without changing disk or consulting stale live routes. */
export async function inspectRestoredBundles(host: NativeMigrationHost, target: Distribution, bundles: readonly string[]): Promise<Discovery> {
  return discover(host, target, bundles);
}

async function discover(host: NativeMigrationHost, target: Distribution, restoredBundles?: readonly string[]): Promise<Discovery> {
  const input = host.profileContext;
  const overlayPaths = launcherOverlayPaths(input);
  const profile = { ...input, overlayPaths, dir: await realpath(input.dir), patchPath: resolve(input.patchPath),
    installAnchor: await realpath(input.installAnchor), home: await realpath(input.home) };
  const homePath = join(profile.home, 'cordis.patch.yml');
  const readOnlyPatches = new Set([homePath, ...overlayPaths]);
  const profileId = createHash('sha256').update(profile.dir).digest('hex');
  const underneath = (file: string, dir: string) => file === dir || file.startsWith(dir + sep);
  const profilesPath = join(profile.home, 'profiles');
  const profilesDir = await realpath(profilesPath).catch(error => { if (errorCode(error) === 'ENOENT') return profilesPath; throw error; });
  const texts = new Map<string, string | null>();
  const problems: string[] = [];
  const moduleProblems: Partial<Record<ModuleId, string[]>> = {};
  const addProblem = (ids: readonly ModuleId[], reason: string) => {
    for (const id of ids) (moduleProblems[id] ??= []).push(reason);
  };
  const text = async (path: string, optional = false): Promise<string> => {
    if (texts.has(path)) return texts.get(path) ?? '';
    try { const value = await readFile(path, 'utf8'); texts.set(path, value); return value; }
    catch (error) { if (!optional || errorCode(error) !== 'ENOENT') throw error; texts.set(path, null); return ''; }
  };
  const json = async (path: string): Promise<Values> => {
    const value: unknown = JSON.parse(await text(path));
    if (!record(value)) throw new Error('package manifest must be a JSON object');
    return value;
  };
  const manifestPath = join(profile.dir, 'package.json');
  await assertSeparateOverlays(profile.dir, profile.patchPath, readOnlyPatches);
  const manifestText = await text(manifestPath);
  const manifest = await json(manifestPath);
  const patchText = await text(profile.patchPath, true);
  let facade = host.nativeMigration;
  if (!facade) {
    const helperPath = createRequire(profile.installAnchor).resolve('@deepseek-ai/dsh-app-boot');
    const native = await import(pathToFileURL(helperPath).href) as NativeDiscoveryFacade;
    facade = native;
    // Include the actual native helper version/code identity in the input revision.
    await text(helperPath);
    const helperManifest = createRequire(profile.installAnchor).resolve('@deepseek-ai/dsh-app-boot/package.json');
    await text(helperManifest);
  }
  for (const key of ['resolveBundleDir', 'loadOverlayPatches', 'composeEntries', 'createRuntimeResolution'] as const) {
    if (typeof facade[key] !== 'function') throw new Error('read-only native migration helper unavailable: ' + key);
  }
  const native = facade;
  if (!host.nativeMigration && (typeof native.bundlePatchPaths !== 'function' || typeof native.assertBundlePlatform !== 'function' || typeof native.evaluatePluginCompatibility !== 'function' || typeof native.readProfileVersionExemptions !== 'function' || typeof native.PROFILE_COMPATIBILITY_FILENAME !== 'string')) {
    throw new Error('read-only native profile package identity helper unavailable');
  }
  const layer = async (path: string, optional = false): Promise<unknown[]> => {
    await text(path, optional);
    if (texts.get(path) === null) return [];
    const patches = native.loadOverlayPatches('dsh-extras migration', path);
    if (await readFile(path, 'utf8') !== texts.get(path)) throw new Error('patch changed during discovery');
    return patches;
  };
  const dsh = record(manifest.dsh) ? manifest.dsh : {};
  const settings = record(dsh.profile) ? dsh.profile : {};
  const selected = restoredBundles ?? settings.bundles ?? [];
  if (!Array.isArray(selected) || selected.some(name => typeof name !== 'string')) throw new Error('dsh.profile.bundles must be a string array');
  const bundles = selected as string[];
  type Package = { dir: string; manifest: Values };
  const packageCache = new Map<string, Package | undefined>();
  const readPackage = async (dir: string): Promise<Package> => {
    const canonical = await realpath(dir);
    if (underneath(canonical, profilesDir) && !underneath(canonical, profile.dir)) throw new Error('package resolves inside a different profile');
    return { dir: canonical, manifest: await json(join(canonical, 'package.json')) };
  };
  const bundleMetadata = async (name: string): Promise<Package | undefined> => {
    if (packageCache.has(name)) return packageCache.get(name);
    try {
      let dir: string;
      if (name.startsWith('file:') || isAbsolute(name)) {
        let path = name.startsWith('file:') ? fileURLToPath(name) : name;
        dir = dirname(path);
        for (;;) {
          try { await text(join(dir, 'package.json')); break; }
          catch (error) { if (errorCode(error) !== 'ENOENT' || dirname(dir) === dir) throw error; dir = dirname(dir); }
        }
      } else {
        if (barePackageName(name) !== name) throw new Error('invalid bundle package name');
        dir = native.resolveBundleDir('dsh-extras migration', name, profile.installAnchor, profile.dir);
      }
      const result = await readPackage(dir);
      packageCache.set(name, result);
      return result;
    } catch { packageCache.set(name, undefined); return undefined; }
  };
  const bundleLayers: unknown[][] = [];
  const namedLayers = new Map<string, unknown[]>();
  const loaded: Profile = { name: basename(profile.dir), dir: profile.dir, patchPath: profile.patchPath, layers: [], patches: [], skippedBundles: [] };
  if (native.PROFILE_COMPATIBILITY_FILENAME) await text(join(profile.dir, native.PROFILE_COMPATIBILITY_FILENAME), true);
  const exemptions = native.readProfileVersionExemptions?.(profile.dir) ?? {};
  for (const name of bundles) {
    const info = await bundleMetadata(name);
    if (!info) {
      const id = (Object.keys(LEGACY) as LegacyModuleId[]).find(id => LEGACY[id] === name);
      if (id) addProblem([id], 'cannot inspect selected legacy bundle: ' + name);
      else problems.push('cannot inspect selected bundle: ' + name);
      loaded.skippedBundles.push({packageName: name, reason: 'bundle identity unavailable'});
      continue;
    }
    try {
      const packageDsh = record(info.manifest.dsh) ? info.manifest.dsh : {};
      const bundle = record(packageDsh.bundle) ? packageDsh.bundle : {};
      native.assertBundlePlatform?.(bundle.platforms, process.platform);
      const issue = native.evaluatePluginCompatibility?.(info.manifest, exemptions);
      if (issue && !issue.exempted) throw new Error('bundle is not admitted by this host version');
      const paths = typeof bundle.patch === 'string' ? [bundle.patch] : bundle.patch;
      if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string')) throw new Error('invalid dsh.bundle.patch');
      const patchPaths = native.bundlePatchPaths?.(info.dir, {patch: paths as string[]}) ?? (paths as string[]).map(path => join(info.dir, path));
      const patches: unknown[] = [];
      for (const file of patchPaths) {
        patches.push(...await layer(file));
        readOnlyPatches.add(file);
      }
      bundleLayers.push(patches); namedLayers.set(name, patches);
      loaded.layers.push({ packageName: name, packageDir: info.dir, patchPaths, patches: patches as Profile['patches'] });
    } catch {
      const id = (Object.keys(LEGACY) as LegacyModuleId[]).find(id => LEGACY[id] === info.manifest.name);
      if (id) addProblem([id], 'cannot inspect legacy bundle patches: ' + name);
      else problems.push('cannot inspect selected bundle patches: ' + name);
      loaded.skippedBundles.push({packageName: name, reason: 'bundle patches not admitted'});
    }
  }
  // The native table computes first-inserting declaring bundles and dependency fallback
  // without loading plugins, installing interception hooks or normalizing the profile on disk.
  await text(profile.installAnchor);
  const resolution = await native.createRuntimeResolution({installAnchor: profile.installAnchor, home: profile.home, profile: loaded});
  const bindings = new Map(resolution.bundlePlugins.map(value => [value.name, value.bundleDir]));
  const entries = new Map(resolution.entries.map(value => [value.name, value]));
  const packageService = (restoredBundles ? undefined : host.get?.('pluginPackages')) as { packageOf?(name: string, parentUrl: string): {dir: string; name: string; version?: string} | undefined } | undefined;
  const parentUrl = pathToFileURL(profile.dir + sep).href;
  const diskPackage = async (directories: readonly string[], name: string): Promise<Package | undefined> => {
    for (const directory of directories) {
      const dir = join(directory, name);
      try { if (!(await stat(dir)).isDirectory()) continue; }
      catch (error) { if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') continue; throw error; }
      return readPackage(dir);
    }
    return undefined;
  };
  const rawRowPackage = async (name: string, binding?: string): Promise<Package | undefined> => {
    const importer = binding ? await realpath(binding) : profile.dir;
    const anchor = join(importer, 'package.json');
    const importerManifest = await json(anchor);
    if (importerManifest.name === name && importerManifest.exports != null) throw new Error('package self-reference cannot be proved');
    const searches = createRequire(anchor).resolve.paths(name) ?? [];
    // ESM does not use CJS's NODE_PATH (which is appended after ancestors).
    const lastAncestor = searches.indexOf(join(parse(importer).root, 'node_modules'));
    if (lastAncestor < 0) throw new Error('no native package lookup paths');
    searches.length = lastAncestor + 1;
    const entry = entries.get(name);
    if (underneath(importer, profile.dir)) {
      // Profile-local packages precede the native interception table; the table
      // supplies fallback before the profile's parent node_modules is consulted.
      const split = searches.findIndex(path => !underneath(path, profile.dir));
      const local = await diskPackage(split < 0 ? searches : searches.slice(0, split), name);
      if (local) return local;
      if (entry) { await text(entry.declarer); return readPackage(entry.packageDir); }
      return split < 0 ? undefined : diskPackage(searches.slice(split), name);
    }
    if (underneath(importer, resolution.profilesDir)) throw new Error('bundle is anchored in another profile');
    // Linked importers can redirect peers at each ancestor; don't infer that
    // route from a normal Node package search if the table can supply the name.
    if (entry && resolution.linkedRoots.some(root => underneath(importer, root.realPath)) &&
        !resolution.entries.some(candidate => candidate.scope === 'installation' && underneath(importer, candidate.packageDir))) {
      for (const path of searches) {
        const manifestPath = join(dirname(path), 'package.json');
        const value = await text(manifestPath, true);
        if (value) {
          const manifest = await json(manifestPath);
          if (record(manifest.peerDependencies) && Object.hasOwn(manifest.peerDependencies, name)) throw new Error('linked bundle peer route cannot be proved');
        }
        const local = await diskPackage([path], name);
        if (local) return local;
      }
      return undefined;
    }
    return diskPackage(searches, name);
  };
  type RowPackage = { missingWebProvider?: boolean; info?: Package; ambiguous: boolean; admissionDenied: boolean; staged?: Discovery['stagedUpgrade'] };
  const rowCache = new Map<string, RowPackage>();
  const rowMetadata = async (name: string): Promise<RowPackage> => {
    const cached = rowCache.get(name); if (cached) return cached;
    let info: Package | undefined;
    let ambiguous = false;
    let missingWebProvider = false;
    let staged: Discovery['stagedUpgrade'];
    try {
      // Package imports can resolve through the live interception. No read-only
      // API resolves that alias against the proposed native package graph.
      const specifier = name;
      const bare = barePackageName(specifier);
      if (bare === undefined) {
        if (specifier && (specifier.startsWith('.') || specifier.startsWith('file:') || isAbsolute(specifier))) {
          const url = process.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(specifier) ? pathToFileURL(specifier) : new URL(specifier, parentUrl);
          if (url.protocol !== 'file:' || url.search || url.hash) throw new Error('unsupported plugin entry URL');
          const actual = await realpath(fileURLToPath(url));
          if (!(await stat(actual)).isFile()) throw new Error('plugin entry is not a regular file');
          if (underneath(actual, profilesDir) && !underneath(actual, profile.dir)) throw new Error('entry resolves inside a different profile');
          info = await bundleMetadata(actual);
          if (!info) ambiguous = true;
        } else if (name.startsWith('#')) ambiguous = true;
      } else {
        const binding = bindings.get(bare);
        info = await rawRowPackage(bare, binding);
        if (packageService?.packageOf) {
          const runtime = packageService.packageOf(specifier!, parentUrl);
          const expected = target.packageName ?? target.rowId;
          const owner = specifier === expected ? host.runningDistribution?.() : undefined;
          const installedVersion = info?.manifest.version;
          // Use the version embedded in the exact loaded root, not metadata that
          // DSH may re-read from a replaced package. Only the selected direct
          // bundle qualifies; aliases and other package problems stay conflicts.
          if (owner?.name === expected && runtime?.name === expected && runtime.dir === owner.lookupDir &&
              info?.manifest.name === expected && underneath(owner.packageDir, profile.dir) && underneath(info.dir, profile.dir) &&
              bundles.filter(name => name === expected).length === 1 && namedLayers.has(expected) &&
              packageCache.get(expected)?.dir === info.dir && newerRelease(owner.version, installedVersion)) {
            staged = { runningDir: owner.packageDir, runningVersion: owner.version, installedVersion };
          }
          // Never substitute either the disk or runtime identity when they
          // disagree: the current host may have a stale resolution generation.
          if (staged || (runtime ? await realpath(runtime.dir) !== info?.dir || runtime.name !== info?.manifest.name || runtime.version !== info?.manifest.version : !!info)) ambiguous = true;
        }
        if (binding && !info) {
          // Stock Web binds both optional CUA drivers even on unsupported platforms.
          // A failed lookup or live/disk mismatch must never count as proven absence.
          const webName = '@deepseek-ai/dsh-web-app';
          const web = packageCache.get(webName);
          const installed = entries.get(webName);
          missingWebProvider = !ambiguous && installed?.scope === 'installation' && !!web
            && web.dir === await realpath(installed.packageDir) && web.dir === await realpath(binding)
            && web.manifest.name === webName && web.manifest.version === '0.4.0-alpha.2'
            && own(web.manifest.optionalDependencies, bare) === '0.4.0-alpha.2';
          ambiguous = true;
        }
      }
      if (info && typeof info.manifest.name !== 'string') ambiguous = true;
    } catch { ambiguous = true; }
    let admissionDenied = false;
    try {
      const issue = info && native.evaluatePluginCompatibility?.(info.manifest, exemptions);
      admissionDenied = !!issue && !issue.exempted;
    } catch { admissionDenied = true; }
    const result = { info, ambiguous, admissionDenied, missingWebProvider, staged };
    rowCache.set(name, result); return result;
  };
  const profilePatches = await layer(profile.patchPath, true);
  const homePatches = await layer(homePath, true);
  const launcherPatches: unknown[] = [];
  const launcherOverlays: LauncherOverlayInput[] = [];
  for (const path of overlayPaths) {
    try {
      const bytes = await readFile(path);
      const patches = native.loadOverlayPatches('dsh-extras migration', path);
      if (!(await readFile(path)).equals(bytes) || texts.has(path) && texts.get(path) !== bytes.toString('utf8')) {
        throw new Error('overlay changed during discovery');
      }
      texts.set(path, bytes.toString('utf8'));
      launcherOverlays.push({ path, hash: createHash('sha256').update(bytes).digest('hex') });
      launcherPatches.push(...patches);
    } catch {
      throw new MigrationOverlayError('launcher overlay is missing, unreadable, invalid, or changed during discovery');
    }
  }
  const higher = [...homePatches, ...launcherPatches];
  const rows = native.composeEntries([...bundleLayers, profilePatches, homePatches, launcherPatches]);
  const flat = flatten(rows);
  if (flat.some(row => isGroup(row.value) && expression(row.value.config) && !Array.isArray(row.value.config))) problems.push('dynamic group configuration prevents safe owner discovery');
  const sources: Source[] = [];
  const peers: Partial<Record<ModuleId, string[]>> = {};
  const explicit: Partial<Record<ModuleId, Values>> = {};
  const targetName = flat.find(row => row.value.id === target.rowId)?.value.name;
  const targetConfig = overrideConfig(profilePatches, target.rowId, typeof targetName === 'string' ? targetName : target.packageName);
  if (record(targetConfig) && record(targetConfig.modules)) {
    for (const id of target.moduleIds) {
      if (record(targetConfig.modules[id])) explicit[id] = structuredClone(targetConfig.modules[id]) as Values;
      else if (Object.hasOwn(targetConfig.modules, id)) addProblem([id], 'target module configuration must be an object');
    }
  } else if (expression(targetConfig)) addProblem(target.moduleIds, 'dynamic target configuration is not imported');
  const live = restoredBundles ? [] : [...host.loader.entries()];
  const active = (rowId: unknown, name: unknown): boolean => live.some(entry => {
    const options = own(entry, 'options');
    return own(options, 'id') === rowId && own(options, 'name') === name && (own(entry, 'fiber') as { state?: number } | undefined)?.state === 2;
  });
  for (const row of flat) {
    const name = row.value.name;
    if (typeof name !== 'string' || isGroup(row.value)) continue;
    const {info, ambiguous, admissionDenied, missingWebProvider, staged} = await rowMetadata(name);
    const identity = info?.manifest.name;
    const requestedLegacy = (Object.keys(LEGACY) as LegacyModuleId[]).find(id => LEGACY[id] === barePackageName(name));
    const moduleId = (Object.keys(LEGACY) as LegacyModuleId[]).find(id => LEGACY[id] === identity) ?? (!info ? requestedLegacy : undefined);
    const rowId = typeof row.value.id === 'string' ? row.value.id : undefined;
    const ids = new Set([...row.ancestors, rowId ?? '']);
    const distribution = typeof identity === 'string' && Object.hasOwn(DISTRIBUTIONS, identity) ? DISTRIBUTIONS[identity] : undefined;
    if (requestedLegacy && info && moduleId !== requestedLegacy) addProblem([requestedLegacy], 'legacy row package has a different identity');
    if (ambiguous && !moduleId && rowId !== target.rowId) {
      const platform = rowId === 'cua-macos' ? 'darwin' : rowId === 'cua-windows' ? 'win32' : undefined;
      if (missingWebProvider && platform && process.platform !== platform && name === `@deepseek-ai/dsh-${rowId}`
          && row.ancestors.at(-1) === 'cua-runtime' && !active(rowId, name)
          && own(row.value.disabled, '__jsExpr') === `process.platform !== '${platform}'`) continue;
      // An unknown alias can still be a legacy or peer distribution; never
      // use an unresolved composed row as proof of unique ownership.
      problems.push('cannot verify package identity for profile row: ' + (rowId ?? name));
    }
    if (moduleId) {
      const rawConfig = rowId ? overrideConfig(profilePatches, rowId, name) : undefined;
      const reasons: string[] = [];
      if (!rowId) reasons.push('legacy instance has no stable row id');
      if (ambiguous) reasons.push('legacy row package resolution cannot be verified');
      if (admissionDenied) reasons.push('legacy row package is not admitted by this DSH runtime');
      if (moduleId !== 'goalWait' && barePackageName(name) !== undefined && name !== barePackageName(name)) reasons.push('unsupported custom legacy entrypoint');
      const rootName = barePackageName(name);
      if (moduleId === 'goalWait' && name !== rootName) reasons.push('unsupported custom startup entrypoint for goal wait');
      if (row.dynamic || expression(row.value.config)) reasons.push('dynamic legacy configuration is not imported');
      if (row.value.config != null && !record(row.value.config)) reasons.push('legacy configuration must be an object');
      if (patchesTouch(higher, ids)) reasons.push('higher-priority HOME or launcher overlay owns this legacy row');
      const version = typeof info?.manifest.version === 'string' ? info.manifest.version : undefined;
      if (!version || !LEGACY_VERSIONS[moduleId].includes(version)) reasons.push('unsupported legacy version: ' + (version ?? 'unknown'));
      const matchingBundles = bundles.filter(bundle => bundle === name || identity !== undefined && packageCache.get(bundle)?.manifest.name === identity);
      const bundle = matchingBundles[0];
      const bundleName = matchingBundles.length === 1 && bundle && namedLayers.has(bundle) && packageCache.get(bundle)?.dir === info?.dir ? bundle : undefined;
      if (matchingBundles.length > 1) reasons.push('multiple selected legacy bundles require explicit recovery');
      else if (bundle && !bundleName) reasons.push('selected legacy bundle and row resolve to different package identities');
      sources.push({ moduleId, packageName: LEGACY[moduleId], moduleName: name, bundleName, version, rowId, resolvedPackageDir: info?.dir,
        raw: record(rawConfig) ? structuredClone(rawConfig) : {},
        effective: record(row.value.config) ? structuredClone(row.value.config) : {},
        disabled: row.disabled, active: active(rowId, name), bundleSelected: bundleName !== undefined,
        ...(reasons.length ? { problem: reasons.join('; ') } : {}) });
    }
    if (distribution) {
      if (rowId === target.rowId && (identity === (target.packageName ?? 'dsh-extras') || name === target.packageName || name === target.rowId)) {
        if (ambiguous && !staged) addProblem(target.moduleIds, 'target row package resolution cannot be verified');
        if (row.dynamic) addProblem(target.moduleIds, 'dynamic target enablement is not migrated');
        if (record(row.value.config) && expression(row.value.config.modules)) {
          const modules = row.value.config.modules;
          if (record(modules)) for (const id of target.moduleIds) {
            if (expression(modules[id])) addProblem([id], 'dynamic target module configuration is not migrated');
          }
          else addProblem(target.moduleIds, 'dynamic target module configuration is not migrated');
        }
        if (patchesTouch(higher, ids)) addProblem(target.moduleIds, 'higher-priority HOME or launcher overlay owns the target row');
        continue;
      }
      const modules = record(row.value.config) && record(row.value.config.modules) ? row.value.config.modules : {};
      for (const id of distribution) {
        const config = modules[id];
        const enabled = record(config) && config.enabled !== undefined ? config.enabled !== false : moduleDefaultEnabled(id);
        if ((!row.disabled && enabled && !admissionDenied) || active(rowId, name) || row.dynamic) {
          (peers[id] ??= []).push(rowId ?? name);
        }
      }
    }
  }
  // The audited latest bundle owns only a native-row disabled override. Deselecting
  // that exact bundle removes the suppression; never append a permanent native edit.
  for (const source of sources) if (source.moduleId === 'goalWait' && source.version === '0.4.23' && source.bundleName) {
    const patches = namedLayers.get(source.bundleName) ?? [];
    const suppression = patches.filter(value => record(value) && value.id === 'goal-round-driver');
    if (!suppression.length) continue; // Manual/alternate bundles need no invented delta.
    const patch = suppression[0];
    const without = flatten(native.composeEntries([...bundles.filter(name => name !== source.bundleName).map(name => namedLayers.get(name) ?? []), profilePatches, homePatches, launcherPatches]));
    const nativeRows = without.filter(row => row.value.id === 'goal-round-driver');
    const row = nativeRows[0];
    if (suppression.length !== 1 || !record(patch) || Object.keys(patch).some(key => !['id', 'disabled'].includes(key)) || patch.disabled !== true || nativeRows.length !== 1 || !row || row.dynamic || row.disabled || row.value.name !== '@deepseek-ai/dsh-goal-round-driver' || expression(row.value.config) || patchesTouch(higher, new Set(['goal-round-driver', ...row.ancestors]))) {
      source.problem = [source.problem, 'native driver suppression delta is ambiguous or owned by another overlay'].filter(Boolean).join('; ');
      continue;
    }
    source.nativeDriverDelta = {rowId:'goal-round-driver',moduleName:'@deepseek-ai/dsh-goal-round-driver',restored:structuredClone(row.value)};
  }
  // Installed, deselected legacy packages still establish migration mode and disabled state.
  // Do not use their shipped bundle config as live effective config: only persisted overrides apply.
  const dependencies = Object.assign({}, record(manifest.dependencies) ? manifest.dependencies : {}, record(manifest.optionalDependencies) ? manifest.optionalDependencies : {});
  for (const name of new Set([...Object.keys(dependencies), ...bundles])) {
    const selectedBundle = bundles.includes(name);
    // A deselected install is not a Loader row. Read its profile dependency
    // directly rather than borrowing any bundle binding for the same name.
    const info = selectedBundle ? await bundleMetadata(name) : await diskPackage([join(profile.dir, 'node_modules')], name).catch(() => undefined);
    const moduleId = (Object.keys(LEGACY) as LegacyModuleId[]).find(id => info?.manifest.name === LEGACY[id] || !info && name === LEGACY[id]);
    if (!moduleId || sources.some(source => source.moduleId === moduleId)) continue;
    const possibleIds = OLD_ROWS[moduleId];
    const configs = possibleIds.map(rowId => ({ rowId, value: overrideConfig([...profilePatches, ...higher], rowId) })).filter(item => item.value !== undefined);
    const config = configs[0];
    const version = typeof info?.manifest.version === 'string' ? info.manifest.version : undefined;
    const reasons: string[] = [];
    if (configs.length > 1) reasons.push('multiple legacy override instances require explicit recovery');
    if (expression(config?.value)) reasons.push('dynamic legacy configuration is not imported');
    if (!version || !LEGACY_VERSIONS[moduleId].includes(version)) reasons.push('unsupported legacy version: ' + (version ?? 'unknown'));
    sources.push({ moduleId, packageName: LEGACY[moduleId], moduleName: name, bundleName: selectedBundle ? name : undefined, version, rowId: config?.rowId, resolvedPackageDir: info?.dir,
      raw: record(config?.value) ? structuredClone(config.value) : {}, effective: record(config?.value) ? structuredClone(config.value) : {},
      disabled: true, active: false, bundleSelected: bundles.includes(name), ...(reasons.length ? { problem: reasons.join('; ') } : {}) });
  }
  // A bundle removal is itself a resolution change. Do not let migration's own
  // manifest write retarget a row, even when both copies claim the same identity.
  const removable = sources.filter(source => source.bundleSelected && !source.problem && source.resolvedPackageDir);
  if (removable.length) {
    const bindingOwners = new Set(await Promise.all([...bindings.values()].map(dir => realpath(dir))));
    const declarers = new Map<string, Set<string>>();
    for (const entry of resolution.entries) if (entry.scope === 'profile') {
      const dir = await realpath(entry.packageDir);
      let values = declarers.get(dir);
      if (!values) declarers.set(dir, values = new Set());
      values.add(dirname(entry.declarer));
    }
    const usedOwners = new Set<string>();
    const trace = (dir: string): void => {
      for (const declarer of declarers.get(dir) ?? []) if (!usedOwners.has(declarer)) {
        usedOwners.add(declarer);
        trace(declarer);
      }
    };
    for (const {info} of rowCache.values()) if (info) trace(info.dir);
    for (const source of removable) {
      const name = source.bundleName!;
      if (bindingOwners.has(source.resolvedPackageDir!) || usedOwners.has(source.resolvedPackageDir!)) {
        source.problem = 'deselecting the legacy bundle can change profile row package resolution';
      } else {
        const retained = Object.hasOwn(dependencies, name) ? await diskPackage([join(profile.dir, 'node_modules')], name).catch(() => undefined) : undefined;
        if (retained?.dir !== source.resolvedPackageDir) source.problem = 'deselecting the legacy bundle would leave no verified installed source for recovery';
      }
    }
  }
  for (const id of Object.keys(LEGACY) as LegacyModuleId[]) {
    const matches = sources.filter(source => source.moduleId === id);
    if (matches.length > 1) for (const source of matches) source.problem = [source.problem, 'multiple legacy instances require explicit recovery'].filter(Boolean).join('; ');
  }
  const goalOwner = !restoredBundles && target.moduleIds.includes('goalWait') ? await inspectNativeGoalOwner(host, target, sources, flat.filter(row => row.value.id === 'goal-round-driver')) : undefined;
  if (goalOwner?.reason) addProblem(['goalWait'], goalOwner.reason);
  if (host.startupOwner && host.startupOwner !== 'native') addProblem(['goalWait'], 'unsupported custom startup owner: ' + host.startupOwner);
  const targetRows = flat.filter(row => row.value.id === target.rowId);
  if (targetRows.length === 0) addProblem(target.moduleIds, 'target row is absent from the active profile');
  let targetPackageDir: string | undefined;
  let stagedUpgrade: Discovery['stagedUpgrade'];
  for (const row of targetRows) {
    const {info, ambiguous, admissionDenied, staged} = typeof row.value.name === 'string' ? await rowMetadata(row.value.name) : {info: undefined, ambiguous: false, admissionDenied: false, staged: undefined};
    const expected = target.packageName ?? target.rowId;
    if (row.value.name !== expected || info?.manifest.name !== expected) addProblem(target.moduleIds, 'target row package identity does not match the requested distribution');
    else if (admissionDenied) addProblem(target.moduleIds, 'target row package is not admitted by this DSH runtime');
    else if (staged && targetRows.length === 1 && !row.disabled && !row.dynamic) stagedUpgrade = staged;
    else if (ambiguous) addProblem(target.moduleIds, 'target row package resolution cannot be verified');
    else targetPackageDir = info.dir;
  }
  if (targetRows.length > 1) addProblem(target.moduleIds, 'multiple target instances require explicit recovery');
  await assertSeparateOverlays(profile.dir, profile.patchPath, readOnlyPatches);
  const rowPackages: Record<string, string | null> = Object.fromEntries(flat.flatMap(row => {
    const name = row.value.name;
    if (typeof name !== 'string' || !rowCache.has(name)) return [];
    const match = rowCache.get(name)!;
    return [[JSON.stringify([...row.ancestors, row.value.id, name]), match.ambiguous ? null : match.info?.dir ?? '']];
  }));
  const revision = createHash('sha256').update(JSON.stringify({ profileId, installAnchor: profile.installAnchor,
    files: [...texts].sort(([a], [b]) => a.localeCompare(b)), launcherOverlays, overlays: launcherPatches,
    rowPackages,
    target: { rowId: target.rowId, packageName: target.packageName, moduleIds: target.moduleIds }, startupOwner: host.startupOwner ?? null,
  })).digest('hex');
  const inputFiles = [...texts].map(([path, value]) => ({ path, hash: value === null ? null : createHash('sha256').update(value).digest('hex') }));
  const environmentIdentity = createHash('sha256').update(JSON.stringify({ profileId, installAnchor: profile.installAnchor, home: profile.home, ...(overlayPaths.length ? {overlayPaths} : {}), overlays: launcherPatches, startupOwner: host.startupOwner ?? null, target: { rowId: target.rowId, packageName: target.packageName, moduleIds: target.moduleIds, packageDir: targetPackageDir } })).digest('hex');
  return { profileId, profile, revision, manifest, patchText, manifestText, rows, sources, target, targetPackageDir, stagedUpgrade, rowPackages, explicit, peers,
    problems, legacyMode: sources.length > 0, moduleProblems, inputFiles, environmentIdentity, launcherOverlays, launcherPatches, goalOwner };
}
