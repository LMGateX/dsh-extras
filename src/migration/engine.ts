import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { isAbsolute, join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { NativeDiscoveryFacade } from './discovery.ts';
import { isDeepStrictEqual } from 'node:util';
import { isMap, isSeq, parseDocument } from 'yaml';
import { inspectMigration, inspectRestoredBundles } from './discovery.ts';
import { resolveCompactionReasoning } from '../modules/compact-context/reasoning-policy.ts';
import { containsExpression, isRecord, planMigration, validateKnownConfig, LEGACY_PACKAGES, LEGACY_VERSIONS } from './planner.ts';
import { digest, MigrationOverlayError, profilePaths, readOptional, withProfileLock, writePrivate } from './storage.ts';
import type { Decision, Discovery, Distribution, LauncherOverlayInput, MigrationPlan, MigrationReport, ModuleId, NativeMigrationHost, Source, Values } from './types.ts';
import type { LegacyAdoptionReceipt } from '../types.ts';

interface Step { kind: 'target' | 'disable' | 'bundles'; before: string; after: string; done: boolean }
interface JournalEnvironment { identity: string; files: { path: string; hash: string | null }[]; paths: string[]; launcherOverlays?: readonly LauncherOverlayInput[] }
interface RollbackEvidence { packageDir?: string; files?: { path: string; hash: string }[]; patchPaths?: string[]; problem?: string }
interface Journal { targetPackageDir?: string; nativeDriverVerifiedOrigin?: string; rollbackEvidence?: Partial<Record<ModuleId, RollbackEvidence>>; environment?: JournalEnvironment; ownershipVersion?: 1; owners?: Partial<Record<ModuleId, string[]>>; schemaVersion: 1; operationId: string; profileId: string; targetRowId: string; runtimeObserved?: boolean; browserFenceFinalized?: boolean; browserReloadAfter?: number; origin: string; phase: 'prepared' | 'saved'; plan: MigrationPlan; steps: Step[]; backup: string; previous: Partial<Record<ModuleId, unknown>>; rollback?: Partial<Record<ModuleId, { origin: string; done: boolean; conflict?: string }>>; recoveryWrites?: { patchBefore: string; patchAfter: string; manifestBefore: string; manifestAfter: string; restoreModules?: ModuleId[]; selectedModules: ModuleId[] } }

export class RecoverySelectionError extends Error {}
/** Stable across HMR but different after a genuine process restart, without process-global state. */
const processOrigin = () => process.pid + ':' + performance.timeOrigin;
// Durable process evidence is diagnostic, not a transferable root-realm grant.
const nativeDriverVerifications = new WeakMap<object, Set<string>>();
// Exact Cordis 4.2.2-alpha.3 adapter: mirror Context.root without loading an optional
// host peer at standalone startup. This key is not runtime ownership proof.
const cordisRoot: typeof Context.root = Symbol.for('cordis.root') as typeof Context.root;
function verifiedStockInRoot(host: NativeMigrationHost, journal: Journal): boolean {
  const root = host.continuationContext?.[cordisRoot];
  return !!root && journal.nativeDriverVerifiedOrigin === processOrigin() && nativeDriverVerifications.get(root)?.has(journal.operationId) === true;
}
const document = (text: string) => {
  const doc = parseDocument(text, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }] });
  if (doc.errors.length || !isSeq(doc.contents)) throw new Error('profile patch must be a valid YAML sequence');
  return doc as typeof doc & { contents: import('yaml').YAMLSeq };
};
function targetIndex(doc: ReturnType<typeof document>, target: Distribution): number {
  return doc.contents!.items.findLastIndex((row, index) => isMap(row) && doc.getIn([index, 'id']) === target.rowId && !row.has('insert') && (!row.has('name') || doc.getIn([index, 'name']) === (target.packageName ?? target.rowId)));
}
function targetConfig(doc: ReturnType<typeof document>, target: Distribution, fallback: Values): { index: number; config: Values } {
  let index = targetIndex(doc, target);
  if (index < 0) { doc.add(doc.createNode({ id: target.rowId, name: target.packageName ?? target.rowId, config: fallback })); index = doc.contents!.items.length - 1; }
  const raw = doc.getIn([index, 'config'], true);
  const config = raw && 'toJSON' in Object(raw) ? (raw as { toJSON(): unknown }).toJSON() : raw;
  return { index, config: isRecord(config) ? config : structuredClone(fallback) };
}
function renderSteps(input: Discovery, plan: MigrationPlan, operationId: string): { steps: Step[]; previous: Journal['previous'] } {
  const targetRow = input.rows.find(row => row.id === plan.target.rowId && row.name === (plan.target.packageName ?? plan.target.rowId));
  if (!targetRow) throw new Error('Extras target row is not addressable in the active profile');
  const fallback = isRecord(targetRow.config) ? targetRow.config : {};
  if (containsExpression(fallback)) throw new Error('dynamic target configuration cannot be rewritten safely');
  const doc = document(input.patchText || '[]\n');
  const { index, config } = targetConfig(doc, plan.target, fallback);
  const modules = isRecord(config.modules) ? config.modules : {};
  const previous: Journal['previous'] = {};
  for (const decision of plan.decisions) if (decision.config && decision.phase !== 'conflict') { previous[decision.moduleId] = modules[decision.moduleId] ?? null; modules[decision.moduleId] = decision.config; }
  config.modules = modules;
  doc.setIn([index, 'config'], config);
  const imported = String(doc);
  for (const decision of plan.decisions) if (decision.source?.rowId && decision.phase === 'prepared') {
    // Native management semantics: a final literal override, not another insert.
    const node = doc.createNode({ id: decision.source.rowId, name: decision.source.moduleName ?? decision.source.packageName, disabled: true });
    node.commentBefore = 'dsh-extras-migration:' + operationId + ':' + decision.moduleId;
    doc.add(node);
  }
  const disabled = String(doc);
  const manifest = structuredClone(input.manifest);
  const dsh = isRecord(manifest.dsh) ? manifest.dsh : {};
  const profile = isRecord(dsh.profile) ? dsh.profile : {};
  const bundles = Array.isArray(profile.bundles) ? profile.bundles : [];
  const removed = new Set(plan.decisions.filter(d => d.phase === 'prepared' && d.source?.bundleSelected).map(d => d.source!.bundleName ?? d.source!.packageName));
  profile.bundles = bundles.filter(name => !removed.has(String(name)));
  dsh.profile = profile; manifest.dsh = dsh;
  const manifestAfter = removed.size ? JSON.stringify(manifest, null, 2) + '\n' : input.manifestText;
  return { previous, steps: [
    { kind: 'target', before: input.patchText, after: imported, done: false },
    { kind: 'disable', before: imported, after: disabled, done: false },
    { kind: 'bundles', before: input.manifestText, after: manifestAfter, done: false },
  ] };
}
export interface ExecutionOptions { retry?: boolean; /** Fault injection at durable stage seams, never emitted in a report. */ checkpoint?: (stage: string) => void | Promise<void> }
async function loadJournal(host: NativeMigrationHost, target: Distribution): Promise<Journal | null> {
  const paths = await profilePaths(host, target.rowId);
  const text = await readOptional(paths.journal);
  if (!text) return null;
  const value = JSON.parse(text) as Journal;
  if (value.schemaVersion !== 1 || value.targetRowId !== target.rowId || !Array.isArray(value.steps)) throw new Error('unrecognized migration journal');
  return value;
}
function journalEnvironment(input: Discovery): JournalEnvironment {
  if (!input.environmentIdentity || !input.inputFiles || !input.launcherOverlays) throw new Error('immutable discovery input evidence unavailable');
  const writable = new Set([join(input.profile.dir, 'package.json'), input.profile.patchPath]);
  return { identity: input.environmentIdentity, files: input.inputFiles.filter(file => !writable.has(file.path)), paths: input.inputFiles.map(file => file.path), launcherOverlays: input.launcherOverlays };
}
function assertTargetReplay(journal: Journal, current: Discovery): void {
  if (!journal.targetPackageDir || current.targetPackageDir !== journal.targetPackageDir) {
    throw new Error('target package resolution changed or was not recorded; recovery refused');
  }
}
function assertLauncherReplay(journal: Journal, current: Discovery): void {
  const recorded = journal.environment?.launcherOverlays;
  if (!Array.isArray(recorded) || !current.launcherOverlays) {
    throw new MigrationOverlayError('launcher overlay provenance is missing; replay refused');
  }
  if (!isDeepStrictEqual(recorded, current.launcherOverlays)) {
    throw new MigrationOverlayError('launcher overlay provenance changed; replay requires the same ordered input paths and bytes');
  }
}
/** Validate every participating input, not merely the two profile documents we own. */
async function validateJournalInputs(host: NativeMigrationHost, target: Distribution, journal: Journal): Promise<Discovery> {
  const current = await inspectMigration(host, target);
  const evidence = journal.environment;
  if (!evidence || !current.environmentIdentity || !current.inputFiles) throw new Error('journal has no immutable input evidence; unsafe retry refused');
  assertLauncherReplay(journal, current);
  assertTargetReplay(journal, current);
  if (current.profileId !== journal.profileId || current.environmentIdentity !== evidence.identity) throw new Error('migration environment identity changed');
  const knownPaths = new Set(evidence.paths);
  if (current.inputFiles.some(file => !knownPaths.has(file.path))) throw new Error('migration input resolution changed');
  for (const file of evidence.files) {
    const value = await readOptional(file.path);
    if ((value === null ? null : digest(value)) !== file.hash) throw new Error('migration environment input changed');
  }
  // An interrupted write may be at its recorded before OR after image, never an arbitrary earlier stage.
  const paths = await profilePaths(host, target.rowId);
  const firstPending = journal.steps.findIndex(step => !step.done);
  const allowed = new Map<string, Set<string>>();
  for (let i = 0; i < journal.steps.length; i++) {
    const step = journal.steps[i]!;
    const path = step.kind === 'bundles' ? paths.manifest : paths.patch;
    if (!allowed.has(path)) allowed.set(path, new Set([step.before]));
    if (step.done) {
      if (firstPending >= 0 && i > firstPending) throw new Error('journal step ordering is invalid');
      allowed.set(path, new Set([step.after]));
    } else if (i === firstPending) allowed.get(path)!.add(step.after);
  }
  for (const [path, values] of allowed) if (!values.has(await readOptional(path) ?? '')) throw new Error('concurrent profile edit; migration paused without overwrite');
  if (current.problems.length) throw new Error('current profile ownership cannot be validated');
  for (const decision of journal.plan.decisions) {
    if (decision.phase === 'conflict') continue;
    if (current.moduleProblems?.[decision.moduleId]?.length || current.peers[decision.moduleId]?.length) throw new Error('current module ownership changed');
    const sources = current.sources.filter(source => source.moduleId === decision.moduleId);
    if (sources.some(source => source.problem) || sources.length !== (decision.source ? 1 : 0)) throw new Error('current legacy ownership changed');
    if (decision.source) {
      const source = decision.source, found = sources[0]!;
      const bundleName = source.bundleName ?? source.packageName;
      const dormant = source.bundleSelected && !profileBundleNames(current.manifest).includes(bundleName) && found.disabled && !found.active && found.moduleName === bundleName;
      if (found.packageName !== source.packageName || found.version !== source.version ||
          !dormant && (found.moduleName ?? found.packageName) !== (source.moduleName ?? source.packageName) ||
          found.resolvedPackageDir !== (source.resolvedPackageDir ?? journal.rollbackEvidence?.[decision.moduleId]?.packageDir)) throw new Error('current legacy identity, resolution or version changed');
    }
    if (decision.config) { validateKnownConfig(decision.moduleId, decision.config); target.validateModule?.(decision.moduleId, decision.config); }
  }
  return current;
}
function liveLegacySource(host: NativeMigrationHost, source: Source): boolean {
  return [...host.loader.entries()].some(entry => (entry.options.name === (source.moduleName ?? source.packageName) || entry.options.id === source.rowId) && !!entry.fiber && (entry.fiber.state !== undefined || !!entry.fiber.inertia));
}
function liveLegacy(host: NativeMigrationHost, decision: Decision): boolean {
  return !!decision.source && liveLegacySource(host, decision.source);
}
function unwrap(value: unknown): unknown {
  if (value && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') return unwrap((value as { get(): unknown }).get());
  return value;
}
function plain(value: unknown): unknown {
  value = unwrap(value);
  if (Array.isArray(value)) return value.map(plain);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plain(child)]));
  return value;
}
// Match plain()’s own enumerable fields without walking sibling policies.
function loaderField(parent: unknown, key: string): unknown {
  return isRecord(parent) && Object.prototype.propertyIsEnumerable.call(parent, key) ? unwrap(parent[key]) : undefined;
}
function loaderModule(host: NativeMigrationHost, target: Distribution, id: ModuleId): Values | undefined {
  for (const entry of host.loader.entries()) {
    if (entry.options.id !== target.rowId || entry.options.name !== (target.packageName ?? target.rowId)) continue;
    const root = unwrap(entry.fiber?.effectiveConfig);
    const value = loaderField(loaderField(root, 'modules'), id);
    return isRecord(value) ? value : undefined;
  }
}
function runningModuleConfig(host: NativeMigrationHost, target: Distribution, id: ModuleId): Values | undefined {
  const value = host.moduleConfig?.(id) ?? plain(loaderModule(host, target, id));
  return isRecord(value) ? value : undefined;
}
export function runningModuleEnabled(host: NativeMigrationHost, target: Distribution, id: ModuleId): unknown {
  if (host.moduleEnabled) return host.moduleEnabled(id);
  const direct = host.moduleConfig?.(id);
  if (direct != null) return isRecord(direct) ? direct.enabled : undefined;
  return loaderField(loaderModule(host, target, id), 'enabled');
}
export function moduleConfigAdopted(host: NativeMigrationHost, target: Distribution, id: ModuleId, desired: Values): boolean {
  const actual = runningModuleConfig(host, target, id);
  return !!actual && Object.entries(desired).every(([key, value]) => {
    // This policy has documented nested defaults. Compare its resolved values, not
    // a partial ConfigInput with a native ConfigOutput; arrays still replace exactly.
    if (key === 'compactionReasoning') {
      try { return isDeepStrictEqual(resolveCompactionReasoning(actual[key]), resolveCompactionReasoning(value)); } catch { return false; }
    }
    return isDeepStrictEqual(actual[key], value);
  });
}
function runningConfigMatches(host: NativeMigrationHost, journal: Journal, decision: Decision, current?: Discovery): boolean {
  const row = current?.rows.find(value => value.id === journal.targetRowId);
  const desiredRoot = isRecord(row?.config) ? row.config : {};
  const desiredModules = isRecord(desiredRoot.modules) ? desiredRoot.modules : {};
  const desired = desiredModules[decision.moduleId] ?? decision.config;
  return isRecord(desired) && moduleConfigAdopted(host, journal.plan.target, decision.moduleId, desired);
}
/** Register before any ready result can authorize mounting; keep previous owners until proven exited. */
async function observeOwners(host: NativeMigrationHost, journal: Journal, current: Discovery): Promise<void> {
  if (journal.ownershipVersion !== 1) return;
  const target = [...host.loader.entries()].find(entry => entry.options.id === journal.targetRowId && entry.options.name === (journal.plan.target.packageName ?? journal.targetRowId));
  if (!target?.fiber) return; // A CLI process is not a target runtime owner.
  let changed = journal.runtimeObserved !== true;
  if (journal.plan.decisions.some(decision => decision.source?.moduleId === 'goalWait' && decision.source.version === '0.4.23' && !liveLegacy(host, decision)) && current.goalOwner?.verified && current.goalOwner.stockActive) {
    const root = host.continuationContext?.[cordisRoot];
    if (root) {
      let operations = nativeDriverVerifications.get(root);
      if (!operations) nativeDriverVerifications.set(root, operations = new Set());
      operations.add(journal.operationId);
    }
    if (journal.nativeDriverVerifiedOrigin !== processOrigin()) { journal.nativeDriverVerifiedOrigin = processOrigin(); changed = true; }
  }
  journal.runtimeObserved = true;
  journal.owners ??= {};
  for (const decision of journal.plan.decisions) {
    if (!decision.config || decision.phase === 'conflict' || journal.rollback?.[decision.moduleId]?.done) continue;
    const enabled = runningModuleEnabled(host, journal.plan.target, decision.moduleId);
    const requested = current.explicit[decision.moduleId]?.enabled ?? decision.enabled;
    // Disabled startup owns no feature. An unknown config with an enabled request is conservative.
    if (enabled === false || enabled !== true && requested !== true) continue;
    const owners = journal.owners[decision.moduleId] ??= [];
    if (!owners.includes(processOrigin())) { owners.push(processOrigin()); changed = true; }
  }
  if (changed) {
    const paths = await profilePaths(host, journal.targetRowId);
    await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
  }
}
function hasLiveOwners(journal: Journal, id: ModuleId): boolean {
  return (journal.owners?.[id] ?? []).some(owner => !originExited(owner));
}
/** Observe actual native ownership; persisted values are never proof of live application. */
export function reportJournal(host: NativeMigrationHost, journal: Journal, current?: Discovery, additions: Decision[] = []): MigrationReport {
  const modules: MigrationReport['modules'] = {};
  for (const decision of [...journal.plan.decisions, ...additions]) {
    const id = decision.moduleId;
    if (journal.recoveryWrites) { modules[id] = { phase: 'prepared', ready: false, enabled: false, reason: 'recovery write replay requires explicit retry' }; continue; }
    if (journal.rollback?.[id]?.conflict) { modules[id] = { phase: 'conflict', enabled: false, ready: false, reason: journal.rollback[id]!.conflict }; continue; }
    if (journal.rollback?.[id]) {
      if (journal.rollback[id]!.done && decision.source?.nativeDriverDelta && (!current?.goalOwner?.verified || current.goalOwner.stockActive || !current.sources.some(source => source.moduleId === id && source.active && !source.disabled && !source.problem))) {
        modules[id] = {phase:'restart-required',enabled:false,ready:false,reason:'legacy native driver composition restored in storage; actual runtime verification required'}; continue;
      }
      modules[id] = { phase: journal.rollback[id]!.done ? 'rolled-back' : 'restart-required', enabled: false, ready: false, reason: journal.rollback[id]!.done ? 'selectively restored legacy settings' : 'restart host, then repeat rollback to restore old ownership' }; continue;
    }
    const enabled = current?.explicit[id]?.enabled === undefined ? decision.enabled : current.explicit[id]!.enabled === true;
    if (current && journal.targetPackageDir && current.targetPackageDir !== journal.targetPackageDir || current?.peers[id]?.length || current?.moduleProblems?.[id]?.length || current?.sources.some(source => source.moduleId === id && !!source.problem) || current?.problems.length) { modules[id] = { phase: 'conflict', ready: false, enabled, reason: 'current profile ownership changed; inspect before retry' }; continue; }
    if (!decision.source && current?.sources.some(source => source.moduleId === id && !source.disabled)) { modules[id] = { phase: 'conflict', ready: false, enabled, reason: 'new legacy ownership was added after migration' }; continue; }
    if (decision.phase === 'conflict') { modules[id] = { phase: 'conflict', ready: false, enabled: false, reason: decision.reason }; continue; }
    if (journal.phase !== 'saved') { modules[id] = { phase: 'prepared', ready: false, enabled, reason: 'migration interrupted; retry validates durable steps' }; continue; }
    if (decision.config && !runningConfigMatches(host, journal, decision, current)) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'running Extras configuration has not adopted imported settings' }; continue; }
    if (decision.source && journal.origin === processOrigin() && !host.handoverAcknowledged?.(id, decision.source)) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'native post-disposal configuration acknowledgment required' }; continue; }
    if (decision.source && journal.origin !== processOrigin() && journal.runtimeObserved && !originExited(journal.origin)) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'original profile host is still alive or cannot be verified stopped' }; continue; }
    if (decision.source && liveLegacy(host, decision)) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'legacy runtime has not stopped' }; continue; }
    if (decision.source && id === 'chime' && (!journal.browserFenceFinalized || journal.origin === processOrigin())) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'fresh host and page required to discard legacy audio work' }; continue; }
    if (decision.source && host.get?.('hmr') === undefined && journal.origin === processOrigin()) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'no native reload acknowledgment; restart required' }; continue; }
    if (decision.source?.moduleId === 'goalWait' && decision.source.version === '0.4.23' && !verifiedStockInRoot(host, journal)) { modules[id] = { phase: 'restart-required', ready: false, enabled, reason: 'native driver restoration requires an actual active stock callback after legacy disposal' }; continue; }
    modules[id] = { phase: decision.source ? 'applied' : 'fresh', ready: true, enabled };
  }
  return { browserReloadAfter: journal.browserReloadAfter, schemaVersion: 1, operationId: journal.operationId, profileId: journal.profileId, targetRowId: journal.targetRowId, modules, problems: [...journal.plan.problems] };
}

const plannedConfigNotAdopted = 'running Extras configuration has not adopted planned settings';
function stagedConfigMatches(host: NativeMigrationHost, target: Distribution, input: Discovery, decision: Decision): boolean {
  const rows = sourceRows(input.rows).filter(({row}) => row.id === target.rowId && row.name === (target.packageName ?? target.rowId));
  if (rows.length !== 1) return false;
  const config = rows[0]!.row.config;
  if (config !== undefined && !isRecord(config)) return false;
  const modules = config?.modules;
  if (modules !== undefined && !isRecord(modules)) return false;
  const desired = modules && Object.hasOwn(modules, decision.moduleId) ? modules[decision.moduleId] : decision.config;
  const explicit = input.explicit[decision.moduleId];
  return isRecord(desired) && moduleConfigAdopted(host, target, decision.moduleId, desired)
    && (!explicit || moduleConfigAdopted(host, target, decision.moduleId, explicit));
}
/** A staged install is never readiness. Only the runtime may retain a previously admitted fiber. */
function stagedMigrationReport(host: NativeMigrationHost, target: Distribution, input: Discovery, staged: NonNullable<Discovery['stagedUpgrade']>, journal: Journal | null, auto: boolean): MigrationReport {
  const { runningDir, runningVersion, installedVersion } = staged;
  // Check independent conflicts even when the new target copy cannot be admitted. The running directory
  // is only used in this read-only view; it never substitutes for the writable/replay target identity.
  const current = { ...input, stagedUpgrade: undefined, targetPackageDir: runningDir };
  const plan = planMigration(current);
  const previous = journal ? reportJournal(host, journal, current) : undefined;
  const live = [...host.loader.entries()].filter(entry => entry.fiber && (entry.fiber.state !== undefined || !!entry.fiber.inertia));
  const packageName = target.packageName ?? target.rowId;
  const rootEntries = live.filter(entry => entry.options.id === target.rowId && entry.options.name === packageName);
  const ownEntry = rootEntries.length === 1 ? rootEntries[0] : undefined;
  // The runtime adapter proves exact native fiber identity. Loader entries may contain a fiber
  // facade, so recheck the adapter proof instead of comparing its raw reference to Context.fiber.
  const owner = host.runningDistribution?.();
  const rootIsActive = ownEntry?.fiber?.state === 2 && owner?.name === packageName &&
    owner.version === runningVersion && owner.packageDir === runningDir;
  const modules: MigrationReport['modules'] = {};
  for (const id of target.moduleIds) {
    const desired = plan.decisions.find(decision => decision.moduleId === id);
    const recorded = journal?.plan.decisions.find(decision => decision.moduleId === id);
    const result = previous?.modules[id];
    const enabled = result?.enabled ?? desired?.enabled ?? false;
    // Preserve real conflicts and recovery states; a staged install must not make them look healthy.
    if (result && !result.ready) { modules[id] = result; continue; }
    if (desired?.phase === 'conflict') {
      modules[id] = { phase: 'conflict', ready: false, enabled, reason: desired.reason };
      continue;
    }
    if (live.some(entry => entry !== ownEntry && PEER_MODULES[entry.options.name.split('/')[0]!]?.includes(id))) {
      modules[id] = { phase: 'conflict', ready: false, enabled, reason: 'another live Extras distribution owns this module' };
      continue;
    }
    const legacy = Object.hasOwn(LEGACY_PACKAGES, id) ? LEGACY_PACKAGES[id as keyof typeof LEGACY_PACKAGES] : undefined;
    if (input.sources.some(source => source.moduleId === id && (source.active || !source.disabled || liveLegacySource(host, source)))
        || legacy && live.some(entry => entry.options.name === legacy || entry.options.name.startsWith(legacy + '/'))) {
      modules[id] = { phase: 'conflict', ready: false, enabled, reason: 'legacy runtime or requested legacy ownership is still present' };
      continue;
    }
    const decision = journal ? recorded : desired;
    const actuallyEnabled = runningModuleEnabled(host, target, id) === true;
    const matches = !!decision?.config && stagedConfigMatches(host, target, input, decision);
    const retain = rootIsActive && enabled && actuallyEnabled && matches && (journal ? result?.ready === true : desired?.phase === 'fresh')
      && (auto || !desired?.source);
    modules[id] = { phase: 'restart-required', ready: false, enabled,
      reason: 'newer Extras version is installed; restart to activate it', ...(retain ? { retainCurrent: true as const } : {}) };
  }
  return {
    ...(previous?.browserReloadAfter === undefined ? {} : { browserReloadAfter: previous.browserReloadAfter }),
    schemaVersion: 1, operationId: previous?.operationId ?? '', profileId: input.profileId, targetRowId: target.rowId,
    pendingUpgrade: { runningVersion, installedVersion }, modules, problems: [...input.problems],
  };
}

/** Read-only controller report when automatic migration is disabled. */
export async function previewMigration(host: NativeMigrationHost, target: Distribution): Promise<MigrationReport> {
  const input = await inspectMigration(host, target);
  if (input.stagedUpgrade) {
    const journal = await loadJournal(host, target);
    if (journal && journal.profileId !== input.profileId) throw new Error('journal belongs to another profile');
    return stagedMigrationReport(host, target, input, input.stagedUpgrade, journal, false);
  }
  const plan = planMigration(input);
  return { schemaVersion: 1, operationId: '', profileId: plan.profileId, targetRowId: target.rowId,
    modules: Object.fromEntries(plan.decisions.map(decision => {
      const adopted = !!decision.config && moduleConfigAdopted(host, target, decision.moduleId, decision.config);
      const ready = !decision.source && decision.phase !== 'conflict' && adopted;
      return [decision.moduleId, { phase: decision.source ? 'pending' : decision.phase === 'conflict' ? 'conflict' : ready ? decision.phase : 'restart-required',
        ready, enabled: decision.enabled, reason: decision.phase === 'conflict' ? decision.reason : decision.source ? 'automatic migration disabled' : !adopted ? plannedConfigNotAdopted : decision.reason }];
    })), problems: plan.problems };
}

export async function dryRunMigration(host: NativeMigrationHost, target: Distribution): Promise<MigrationPlan> { return planMigration(await inspectMigration(host, target)); }
/** Persistence only. The host's existing file watcher owns all Loader/HMR reconciliation. */
export async function runMigration(host: NativeMigrationHost, target: Distribution, options: ExecutionOptions = {}): Promise<MigrationReport> {
  const adoptions: {id: ModuleId; config: Values; receipt: LegacyAdoptionReceipt}[] = [];
  const adoptedReport = async (journal: Journal, report: MigrationReport): Promise<MigrationReport> => {
    if (!host.onLegacyAdopted || journal.phase !== 'saved' || journal.recoveryWrites || journal.ownershipVersion !== 1 || !journal.environment || !/^[0-9a-f-]{36}$/i.test(journal.operationId) || journal.steps.length !== 3 || journal.steps.some((step,i) => !step.done || step.kind !== ['target','disable','bundles'][i])) return report;
    const imported = journal.plan.decisions.filter(d => d.phase === 'prepared' && d.source && d.config && report.modules[d.moduleId]?.phase === 'applied' && report.modules[d.moduleId]?.ready);
    if (!imported.length) return report;
    try {
      const current = await validateJournalInputs(host, journal.plan.target, journal);
      const paths = await profilePaths(host, journal.targetRowId);
      if (journal.backup !== join(paths.root,journal.operationId+'.backup.json')) return report;
      const backup = JSON.parse(await readOptional(journal.backup) ?? 'null');
      if (backup?.schemaVersion !== 1 || backup.profileId !== journal.profileId || backup.patch !== journal.steps[0]!.before || backup.manifest !== journal.steps[2]!.before) return report;
      const doc = document(current.patchText);
      for (const decision of imported) {
        const source = decision.source!;
        if (source.moduleId !== decision.moduleId || source.packageName !== LEGACY_PACKAGES[source.moduleId] || !source.version || !LEGACY_VERSIONS[source.moduleId].includes(source.version) || !source.rowId) continue;
        const marked = doc.contents.items.some((row,i) => isMap(row) && row.items.length === 3 && row.commentBefore === ownedMarker(journal,decision.moduleId) && doc.getIn([i,'id']) === source.rowId && doc.getIn([i,'name']) === (source.moduleName ?? source.packageName) && doc.getIn([i,'disabled']) === true);
        if (!marked || !runningConfigMatches(host,journal,decision,current)) continue;
        adoptions.push({id:decision.moduleId,config:structuredClone(decision.config!),receipt:Object.freeze({operationId:journal.operationId,sourceModuleId:source.moduleId})});
      }
    } catch { host.logger?.warn('Legacy adoption receipt withheld: immutable migration provenance could not be verified'); }
    return report;
  };
  const report = await withProfileLock(host, async () => {
    const paths = await profilePaths(host, target.rowId);
    const input = await inspectMigration(host, target);
    let journal = await loadJournal(host, target);
    if (journal && journal.profileId !== input.profileId) throw new Error('journal belongs to another profile');
    if (input.stagedUpgrade) {
      if (options.retry && journal) assertLauncherReplay(journal, input);
      return stagedMigrationReport(host, target, input, input.stagedUpgrade, journal, true);
    }
    if (journal?.phase === 'saved') {
      if (options.retry) assertLauncherReplay(journal, input);
      if (journal.targetPackageDir && input.targetPackageDir !== journal.targetPackageDir) return reportJournal(host, journal, input);
      // Completed older releases retain their exact import/recovery provenance. New
      // capabilities have no legacy owner: append only a safely validated fresh gate,
      // never replace the old operation, backup, input evidence or target identity.
      const completed = journal;
      const missing = target.moduleIds.filter(id => !Object.hasOwn(LEGACY_PACKAGES, id) && !completed.plan.decisions.some(d => d.moduleId === id));
      const additions = missing.length ? planMigration({...input,target:{...target,moduleIds:missing}}).decisions : [];
      const admitted = additions.filter(d => d.phase === 'fresh' && !d.source && !completed.recoveryWrites && completed.ownershipVersion === 1);
      if (admitted.length) {
        journal.plan.decisions.push(...admitted);
        await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
      }
      const pending = additions.filter(d => !admitted.includes(d)).map(d => completed.ownershipVersion !== 1
        ? {...d,phase:'conflict' as const,enabled:false,reason:'journal has no complete target owner registry; additive admission refused'} : d);
      await observeOwners(host, journal, input);
      // Finalize the page fence only on a genuinely fresh host, never a page opened during the old handover.
      if (journal.browserReloadAfter && !journal.browserFenceFinalized && performance.timeOrigin >= journal.browserReloadAfter && [...host.loader.entries()].some(entry => entry.options.id === target.rowId && !!entry.fiber) && (!journal.runtimeObserved || originExited(journal.origin))) {
        journal.browserReloadAfter = performance.timeOrigin;
        journal.browserFenceFinalized = true;
        await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
      }
      return adoptedReport(journal, reportJournal(host, journal, input, pending));
    }
    if (journal && !options.retry) return reportJournal(host, journal, input);
    if (!journal) {
      const plan = planMigration(input);
      // A conflict-only/fresh plan needs no writes, yet still has an inspectable report.
      if (!plan.legacyMode || plan.decisions.every(d => d.phase === 'conflict')) {
        const ephemeral: Journal = { schemaVersion: 1, operationId: randomUUID(), profileId: input.profileId, targetRowId: target.rowId, origin: processOrigin(), phase: 'saved', plan, steps: [], backup: '', previous: {} };
        return reportJournal(host, ephemeral, input);
      }
      const operationId = randomUUID();
      const rendered = renderSteps(input, plan, operationId);
      const backup = join(paths.root, operationId + '.backup.json');
      journal = { schemaVersion: 1, operationId, profileId: input.profileId, targetRowId: target.rowId, targetPackageDir: input.targetPackageDir, runtimeObserved: [...host.loader.entries()].some(entry => entry.options.id === target.rowId && !!entry.fiber), browserReloadAfter: plan.decisions.some(d => d.moduleId === 'chime' && d.source && d.phase === 'prepared') ? Date.now() : undefined, origin: processOrigin(), phase: 'prepared', environment: journalEnvironment(input), rollbackEvidence: await captureRollbackEvidence(plan), ownershipVersion: 1, owners: {}, plan: { ...plan, target: { ...target, validateModule: undefined } }, steps: rendered.steps, previous: rendered.previous, backup };
      await options.checkpoint?.('before-backup');
      await writePrivate(backup, JSON.stringify({ schemaVersion: 1, profileId: input.profileId, manifest: input.manifestText, patch: input.patchText }) + '\n');
      await options.checkpoint?.('after-backup');
      await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
      await options.checkpoint?.('after-journal');
      if ((await inspectMigration(host, target)).revision !== input.revision) throw new Error('profile changed before migration commit');
    }
    await validateJournalInputs(host, target, journal);
    for (const step of journal.steps) {
      if (step.done) continue;
      const path = step.kind === 'bundles' ? paths.manifest : paths.patch;
      let actual = await readOptional(path) ?? '';
      if (actual !== step.before && actual !== step.after) throw new Error('concurrent profile edit; migration paused without overwrite');
      await options.checkpoint?.('before-' + step.kind);
      await validateJournalInputs(host, target, journal);
      actual = await readOptional(path) ?? '';
      if (actual !== step.before && actual !== step.after) throw new Error('concurrent profile edit; migration paused without overwrite');
      if (actual !== step.after) await writePrivate(path, step.after);
      await options.checkpoint?.('after-' + step.kind);
      step.done = true;
      await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
    }
    journal.phase = 'saved';
    await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
    await options.checkpoint?.('after-saved');
    const current = await inspectMigration(host, target);
    if (current.stagedUpgrade) return stagedMigrationReport(host, target, current, current.stagedUpgrade, journal, true);
    await observeOwners(host, journal, current);
    const report = reportJournal(host, journal, current);
    await writePrivate(join(paths.root, target.rowId + '.report.json'), JSON.stringify(report, null, 2) + '\n');
    return adoptedReport(journal, report);
  });
  // Feature storage must never run inside native profile/HMR's writer lock.
  for (const adoption of adoptions) if (moduleConfigAdopted(host,target,adoption.id,adoption.config)) await host.onLegacyAdopted?.(adoption.id,adoption.config,adoption.receipt);
  return report;
}

const PEER_MODULES: Record<string, readonly ModuleId[]> = {
  'dsh-extras': ['compact-context', 'retry', 'chime', 'goalWait', 'model-policy', 'host-timezone'],
  'dsh-extras-model-policy': ['model-policy'],
  'dsh-extras-host-timezone': ['host-timezone'],
  'dsh-extras-compact-context': ['compact-context'], 'dsh-extras-retry': ['retry'],
  'dsh-extras-chime': ['chime'], 'dsh-extras-goal-wait': ['goalWait'],
};
async function rollbackNative(host: NativeMigrationHost): Promise<NativeDiscoveryFacade> {
  return host.nativeMigration ?? await import(pathToFileURL(createRequire(host.profileContext.installAnchor).resolve('@deepseek-ai/dsh-app-boot')).href) as NativeDiscoveryFacade;
}
async function sourcePackage(decision: Decision, dir: string) {
  const source = decision.source!;
  if (!isAbsolute(dir) || await realpath(dir) !== dir) throw new Error('source package resolution changed');
  const path = join(dir, 'package.json');
  const manifest = JSON.parse(await readOptional(path) ?? 'null') as Values | null;
  if (!manifest || manifest.name !== source.packageName || manifest.version !== source.version) throw new Error('source package identity or version changed');
  return { dir, path, manifest };
}
async function captureRollbackEvidence(plan: MigrationPlan): Promise<Partial<Record<ModuleId, RollbackEvidence>>> {
  const result: Partial<Record<ModuleId, RollbackEvidence>> = {};
  for (const decision of plan.decisions) if (decision.source && decision.phase !== 'conflict') {
    try {
      const info = await sourcePackage(decision, decision.source.resolvedPackageDir ?? '');
      const bundle = isRecord(info.manifest.dsh) && isRecord(info.manifest.dsh.bundle) ? info.manifest.dsh.bundle : undefined;
      const declared = typeof bundle?.patch === 'string' ? [bundle.patch] : bundle?.patch ?? [];
      if (!Array.isArray(declared) || declared.some(value => typeof value !== 'string')) throw new Error('source bundle paths unavailable');
      const patchPaths = await Promise.all(declared.map(value => realpath(join(info.dir, value as string))));
      const files = [];
      for (const path of [info.path, ...patchPaths]) {
        const text = await readOptional(path); if (text === null) throw new Error('source layer unavailable');
        files.push({ path, hash: digest(text) });
      }
      result[decision.moduleId] = { packageDir: info.dir, files, patchPaths };
    } catch { result[decision.moduleId] = { problem: 'original source provenance could not be recorded; automatic restoration refused' }; }
  }
  return result;
}
function ownedMarker(journal: Journal, id: ModuleId): string { return 'dsh-extras-migration:' + journal.operationId + ':' + id; }
function sourceRows(rows: unknown[], ancestors: string[] = []): { row: Values; ancestors: string[] }[] {
  return rows.flatMap(row => !isRecord(row) ? [] : [{ row, ancestors }, ...(row.group === true || row.name === 'cordis:group' || row.name === '@deepseek-ai/cordis-plugin-group') && Array.isArray(row.config) ? sourceRows(row.config, [...ancestors, String(row.id ?? '')]) : []]);
}
async function peerJournalConflict(host: NativeMigrationHost, target: Distribution, id: ModuleId, profileId: string): Promise<string | undefined> {
  for (const [rowId, ids] of Object.entries(PEER_MODULES)) {
    if (rowId === target.rowId || !ids.includes(id)) continue;
    const paths = await profilePaths(host, rowId), text = await readOptional(paths.journal);
    if (text === null) continue;
    try {
      const peer = JSON.parse(text) as Journal;
      if (peer.schemaVersion !== 1 || peer.profileId !== profileId || peer.targetRowId !== rowId) return 'peer distribution ownership journal is ambiguous';
      if (peer.ownershipVersion !== 1 && peer.runtimeObserved && !originExited(peer.origin)) return 'peer distribution runtime ownership cannot be verified';
      const owners = peer.owners?.[id] ?? [];
      if (!Array.isArray(owners) || owners.some(origin => typeof origin !== 'string' || !originExited(origin))) return 'another profile host still owns this module through a peer distribution';
    } catch { return 'peer distribution ownership journal cannot be verified'; }
  }
  return undefined;
}
function profileBundleNames(manifest: Values): string[] {
  const dsh = isRecord(manifest.dsh) ? manifest.dsh : {}, profile = isRecord(dsh.profile) ? dsh.profile : {};
  return Array.isArray(profile.bundles) ? [...profile.bundles] : [];
}
/** Insert at the original position relative to surviving original bundles; do not reorder later user choices. */
function reselectBundle(journal: Journal, names: string[], bundle: string): string[] {
  if (names.includes(bundle)) return names;
  const operation = journal.steps.find(step => step.kind === 'bundles');
  const original = operation ? profileBundleNames(JSON.parse(operation.before)) : [];
  const index = original.indexOf(bundle);
  if (index < 0) throw new Error('original bundle order was not recorded');
  const successor = original.slice(index + 1).find(name => names.includes(name));
  const at = successor === undefined ? names.length : names.indexOf(successor);
  return [...names.slice(0, at), bundle, ...names.slice(at)];
}

/** Inspect a fresh module ownership boundary; unrelated package/profile edits are allowed. */
async function rollbackConflict(host: NativeMigrationHost, target: Distribution, journal: Journal, decision: Decision, current: Discovery, restoredBundles?: readonly string[]): Promise<string | undefined> {
  const id = decision.moduleId, source = decision.source;
  if (current.problems.length) return 'profile discovery is ambiguous; legacy restoration refused';
  if (current.moduleProblems?.[id]?.length) return current.moduleProblems[id]!.join('; ');
  if (current.peers[id]?.length) return 'another selected Extras distribution owns this module';
  for (const entry of host.loader.entries()) {
    const options = entry.options;
    if (options.id === target.rowId && options.name === (target.packageName ?? target.rowId)) continue;
    const ids = PEER_MODULES[options.name] ?? PEER_MODULES[options.id];
    if (ids?.includes(id) && entry.fiber && (entry.fiber.state !== undefined || entry.fiber.inertia)) return 'another live Extras distribution owns this module';
  }
  const remotePeer = await peerJournalConflict(host, target, id, current.profileId);
  if (remotePeer) return remotePeer;
  if (!source) return undefined;
  if (source.moduleId === 'goalWait' && source.version === '0.4.23' && source.bundleSelected) {
    const delta = source.nativeDriverDelta;
    if (!delta) return 'journal lacks native driver composition provenance; restoration refused';
    const selected = current.sources.find(value => value.moduleId === id && value.bundleSelected);
    const rows = sourceRows(current.rows).filter(value => value.row.id === delta.rowId);
    const actual = selected ? selected.nativeDriverDelta?.restored : rows.length === 1 ? rows[0]!.row : undefined;
    if (!actual || !isDeepStrictEqual(actual, delta.restored)) return 'native driver row changed after migration; owned suppression restoration refused';
  }
  const candidates = current.sources.filter(value => value.moduleId === id);
  if (candidates.length !== 1 || candidates[0]!.problem) return 'current legacy source is ambiguous or unsupported';
  if (candidates[0]!.packageName !== source.packageName || candidates[0]!.version !== source.version) return 'legacy package identity or version changed';
  const evidence = journal.rollbackEvidence?.[id];
  if (!evidence?.packageDir || !evidence.files || !evidence.patchPaths) return evidence?.problem ?? 'journal lacks per-module source provenance; restoration refused';
  if (candidates[0]!.resolvedPackageDir !== evidence.packageDir || source.resolvedPackageDir && source.resolvedPackageDir !== evidence.packageDir) return 'legacy source resolution changed';
  try {
    const native = await rollbackNative(host);
    await sourcePackage(decision, evidence.packageDir);
    for (const file of evidence.files) {
      const text = await readOptional(file.path);
      if (text === null || digest(text) !== file.hash) return 'legacy source package or bundle configuration changed';
    }
    const homePath = join(current.profile.home, 'cordis.patch.yml');
    const home = await readOptional(homePath) === null ? [] : native.loadOverlayPatches('dsh-extras rollback', homePath);
    const higher = [...home, ...current.launcherPatches ?? []];
    let base: unknown[] = current.rows;
    if (source.bundleSelected || restoredBundles) {
      const order = restoredBundles ?? reselectBundle(journal, profileBundleNames(current.manifest), source.bundleName ?? source.packageName);
      const proposed = await inspectRestoredBundles(host, target, order);
      if (proposed.targetPackageDir !== journal.targetPackageDir) return 'reselecting the legacy bundle would change target package resolution';
      const routes = proposed.rowPackages ?? {};
      if (Object.entries(current.rowPackages ?? {}).some(([row, dir]) => Object.hasOwn(routes, row) && routes[row] !== dir)) {
        return 'reselecting the legacy bundle would change a surviving row package resolution';
      }
      if (proposed.problems.length || proposed.moduleProblems?.[id]?.length || proposed.peers[id]?.length) return 'restored bundle composition would change module ownership';
      const restored = proposed.sources.filter(value => value.moduleId === id);
      if (restored.length !== 1 || restored[0]!.problem || restored[0]!.resolvedPackageDir !== evidence.packageDir || restored[0]!.rowId !== source.rowId || restored[0]!.bundleSelected !== source.bundleSelected) return 'reselecting the legacy bundle would change legacy row package resolution';
      base = proposed.rows;
    }
    const matches = sourceRows(base).filter(value => value.row.id === source.rowId && value.row.name === (source.moduleName ?? source.packageName));
    if (source.rowId && matches.length !== 1) return 'legacy source row identity or instance count changed';
    const ids = new Set([source.rowId, ...matches.flatMap(value => value.ancestors)]);
    if (higher.some(value => isRecord(value) && (ids.has(String(value.id ?? '')) || Array.isArray(value.insert) && sourceRows(value.insert).some(child => ids.has(String(child.row.id ?? '')))))) return 'higher-priority HOME or launcher overlay controls the legacy source';
    const config = source.rowId ? matches[0]!.row.config ?? {} : candidates[0]!.effective;
    if (!isRecord(config) || containsExpression(config)) return 'legacy source configuration is dynamic or malformed';
    validateKnownConfig(id, config);
    if (!isDeepStrictEqual(config, source.effective)) return 'legacy source configuration changed after migration';
  } catch { return 'legacy source provenance or configuration could not be verified'; }
  return undefined;
}

function markerIndex(doc: ReturnType<typeof document>, journal: Journal, decision: Decision): number {
  const source = decision.source;
  if (!source?.rowId) return -1;
  return doc.contents.items.findLastIndex((row, i) => isMap(row) && row.commentBefore === ownedMarker(journal, decision.moduleId) && row.items.length === 3 &&
    doc.getIn([i, 'id']) === source.rowId && doc.getIn([i, 'name']) === (source.moduleName ?? source.packageName) && doc.getIn([i, 'disabled']) === true);
}
function restoreIntent(journal: Journal): ModuleId[] {
  const writes = journal.recoveryWrites!;
  if (writes.restoreModules) return writes.restoreModules;
  // Older recovery intents have no explicit module list. Infer only the owned enabling deltas.
  const before = document(writes.patchBefore), after = document(writes.patchAfter);
  const bundles = (text: string): string[] => JSON.parse(text).dsh?.profile?.bundles ?? [];
  const beforeBundles = bundles(writes.manifestBefore), afterBundles = bundles(writes.manifestAfter);
  return journal.plan.decisions.filter(decision => journal.rollback?.[decision.moduleId]?.done &&
    (markerIndex(before, journal, decision) >= 0 && markerIndex(after, journal, decision) < 0 ||
      decision.source?.bundleSelected && !beforeBundles.includes(decision.source.bundleName ?? decision.source.packageName) && afterBundles.includes(decision.source.bundleName ?? decision.source.packageName)))
    .map(decision => decision.moduleId);
}
/** Rebase only exact owned disables and restores; never replay an old whole-profile image. */
async function rebaseRecovery(host: NativeMigrationHost, target: Distribution, journal: Journal, ids: ModuleId[]): Promise<void> {
  const current = await inspectMigration(host, target), old = journal.recoveryWrites!;
  assertLauncherReplay(journal, current);
  assertTargetReplay(journal, current);
  if (ids.some(id => !old.selectedModules.includes(id))) throw new Error('unrecognized recovery restore intent');
  const doc = document(current.patchText), manifest = structuredClone(current.manifest);
  const { index, config } = targetConfig(doc, target, {});
  const modules = isRecord(config.modules) ? config.modules : {};
  const pending = old.selectedModules.filter(id => !ids.includes(id) && !journal.rollback?.[id]?.done);
  if (pending.length) {
    const before = targetConfig(document(old.patchBefore), target, {}).config.modules;
    const after = targetConfig(document(old.patchAfter), target, {}).config.modules;
    if (!isRecord(before) || !isRecord(after)) throw new Error('unrecognized recovery disable intent');
    for (const id of pending) {
      const decision = journal.plan.decisions.find(value => value.moduleId === id);
      if (!decision?.config || journal.rollback?.[id]?.done !== false) throw new Error('unrecognized recovery disable intent');
      const disabled = { ...decision.config, enabled: false };
      if (!isDeepStrictEqual(after[id], disabled) ||
          !isDeepStrictEqual(before[id], decision.config) && !isDeepStrictEqual(before[id], disabled)) throw new Error('unrecognized recovery disable intent');
      if (!isDeepStrictEqual(modules[id], disabled)) {
        if (!isDeepStrictEqual(modules[id], before[id])) throw new Error('newer module edit prevents recovery replay');
        doc.setIn([index, 'config', 'modules', id, 'enabled'], false);
      }
    }
  }
  const dsh = isRecord(manifest.dsh) ? manifest.dsh : {}, profile = isRecord(dsh.profile) ? dsh.profile : {};
  let bundles = profileBundleNames(manifest);
  const proposed = ids.reduce((names, id) => {
    const source = journal.plan.decisions.find(value => value.moduleId === id)?.source;
    return source?.bundleSelected ? reselectBundle(journal, names, source.bundleName ?? source.packageName) : names;
  }, bundles);
  for (const id of ids) {
    const decision = journal.plan.decisions.find(value => value.moduleId === id);
    if (!decision?.config || !journal.rollback?.[id]) throw new Error('unrecognized recovery restore intent');
    if (!isDeepStrictEqual(modules[id], { ...decision.config, enabled: false })) throw new Error('newer module edit prevents recovery replay');
    const state = journal.rollback[id]!;
    const conflict = hasLiveOwners(journal, id) ? 'current target runtime owner has not stopped; restoration refused' : await rollbackConflict(host, target, journal, decision, current, proposed);
    const matching = markerIndex(doc, journal, decision), source = decision.source;
    if (conflict) {
      state.done = false; state.conflict = conflict;
      if (source?.rowId && matching < 0) {
        // A crash may have removed our marker before enabling its bundle. Restore that exact
        // owned disable operation, but do not guess after an unrelated patch edit.
        if (current.patchText !== old.patchAfter) throw new Error('legacy override changed during recovery; restoration refused');
        const row = doc.createNode({ id: source.rowId, name: source.moduleName ?? source.packageName, disabled: true });
        row.commentBefore = ownedMarker(journal, id); doc.add(row);
      }
      if (source?.bundleSelected) bundles = bundles.filter(name => name !== (source.bundleName ?? source.packageName));
      continue;
    }
    delete state.conflict;
    if (source?.rowId) {
      if (matching >= 0) doc.deleteIn([matching]);
      else if (current.patchText !== old.patchAfter) throw new Error('legacy override changed during recovery; restoration refused');
    }
    if (source?.bundleSelected) bundles = reselectBundle(journal, bundles, source.bundleName ?? source.packageName);
    state.done = true;
  }
  profile.bundles = bundles; dsh.profile = profile; manifest.dsh = dsh;
  journal.recoveryWrites = { patchBefore: current.patchText, patchAfter: String(doc), manifestBefore: current.manifestText,
    manifestAfter: JSON.stringify(manifest, null, 2) + '\n', restoreModules: ids, selectedModules: old.selectedModules };
  const paths = await profilePaths(host, target.rowId);
  await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
}
async function finishRecovery(host: NativeMigrationHost, target: Distribution, journal: Journal, attempt = 0): Promise<void> {
  const paths = await profilePaths(host, target.rowId), ids = restoreIntent(journal);
  if (ids.length) await rebaseRecovery(host, target, journal, ids);
  const writes = journal.recoveryWrites!;
  for (const [path, before, after] of [[paths.patch, writes.patchBefore, writes.patchAfter], [paths.manifest, writes.manifestBefore, writes.manifestAfter]]) {
    const fresh = await inspectMigration(host, target);
    assertLauncherReplay(journal, fresh);
    assertTargetReplay(journal, fresh);
    if (ids.length) {
      let changed = false;
      for (const id of ids) if (journal.rollback?.[id]?.done) {
        const decision = journal.plan.decisions.find(value => value.moduleId === id)!;
        if (hasLiveOwners(journal, id) || await rollbackConflict(host, target, journal, decision, fresh, profileBundleNames(JSON.parse(writes.manifestAfter)))) changed = true;
      }
      if (changed) {
        if (attempt >= 2) throw new Error('ownership changed repeatedly during recovery; restore refused');
        return finishRecovery(host, target, journal, attempt + 1);
      }
    }
    const current = await readOptional(path) ?? '';
    if (current !== before && current !== after) throw new Error('newer edit prevents recovery replay');
    if (current !== after) await writePrivate(path, after);
  }
  delete journal.recoveryWrites;
  await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
}
function originExited(origin: string): boolean {
  const pid = Number(origin.split(':')[0]);
  if (!Number.isSafeInteger(pid) || pid < 1 || pid === process.pid) return false;
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}
/** Selective two-stage recovery. New ownership is disabled before any old owner may return. */
export async function rollbackMigration(host: NativeMigrationHost, target: Distribution, options: { operationId: string; modules: readonly ModuleId[] }): Promise<MigrationReport> {
  const selectedModules = [...new Set(options.modules)];
  if (!selectedModules.length) throw new RecoverySelectionError('select at least one rollback module');
  return withProfileLock(host, async () => {
    const journal = await loadJournal(host, target);
    const input = await inspectMigration(host, target);
    if (!journal || journal.operationId !== options.operationId || journal.profileId !== input.profileId) throw new Error('unknown migration operation for this profile');
    if (journal.phase !== 'saved') throw new Error('finish or explicitly repair interrupted migration before selective rollback');
    if (journal.ownershipVersion !== 1) throw new Error('journal has no complete target owner registry; recovery refused');
    assertLauncherReplay(journal, input);
    assertTargetReplay(journal, input);
    if (journal.recoveryWrites) {
      const recorded = journal.recoveryWrites.selectedModules;
      if (!Array.isArray(recorded) || !isDeepStrictEqual(new Set(recorded), new Set(selectedModules))) {
        throw new RecoverySelectionError('interrupted rollback requires the same selected modules as the original request; replay refused');
      }
    }
    await observeOwners(host, journal, input);
    if (journal.recoveryWrites) { await finishRecovery(host, target, journal); return reportJournal(host, journal); }
    const paths = await profilePaths(host, target.rowId);
    const doc = document(input.patchText);
    const { index, config } = targetConfig(doc, target, {});
    const values = isRecord(config.modules) ? config.modules : {};
    journal.rollback ??= {};
    const restoreModules: ModuleId[] = [];
    for (const id of selectedModules) {
      const decision = journal.plan.decisions.find(d => d.moduleId === id);
      if (!decision?.config || decision.phase === 'conflict') throw new Error('module was not imported by this operation');
      const pending = journal.rollback[id];
      const expected = pending ? { ...decision.config, enabled: false } : decision.config;
      if (!pending?.done && !isDeepStrictEqual(values[id], expected)) throw new Error('newer module edit prevents rollback');
      if (!pending) {
        journal.rollback[id] = { origin: (journal.owners?.[id] ?? []).includes(processOrigin()) ? processOrigin() : '', done: false };
        values[id] = { ...decision.config, enabled: false };
      }
      const state = journal.rollback[id]!;
      if (!state.done) {
        const conflict = await rollbackConflict(host, target, journal, decision, input);
        if (conflict) { state.conflict = conflict; continue; }
        delete state.conflict;
      }
      if (pending && !pending.done && !hasLiveOwners(journal, id)) {
        // Only remove this operation's literal disabled override, preserving any later rows.
        if (decision.source?.rowId) {
          const rows = doc.contents!.items;
          const matching = rows.findLastIndex((row, i) => isMap(row) && doc.getIn([i, 'id']) === decision.source!.rowId && doc.getIn([i, 'name']) === (decision.source!.moduleName ?? decision.source!.packageName) && doc.getIn([i, 'disabled']) === true && row.items.length === 3 && row.commentBefore === 'dsh-extras-migration:' + journal.operationId + ':' + id);
          if (matching < 0) throw new Error('legacy override changed; rollback refused');
          doc.deleteIn([matching]);
        }
        pending.done = true;
        restoreModules.push(id);
      }
    }
    config.modules = values;
    // Locate again: removing a legacy row may shift indices.
    doc.setIn([targetIndex(doc, target), 'config'], config);
    const manifestBefore = await readOptional(paths.manifest) ?? '{}';
    const manifest = JSON.parse(manifestBefore) as Values;
    const dsh = isRecord(manifest.dsh) ? manifest.dsh : {};
    const profile = isRecord(dsh.profile) ? dsh.profile : {};
    let bundles = profileBundleNames(manifest);
    for (const id of restoreModules) {
      const source = journal.plan.decisions.find(d => d.moduleId === id)?.source;
      if (source?.bundleSelected) bundles = reselectBundle(journal, bundles, source.bundleName ?? source.packageName);
    }
    profile.bundles = bundles; dsh.profile = profile; manifest.dsh = dsh;
    const manifestAfter = restoreModules.length ? JSON.stringify(manifest, null, 2) + '\n' : manifestBefore;
    journal.recoveryWrites = { patchBefore: input.patchText, patchAfter: String(doc), manifestBefore, manifestAfter, restoreModules, selectedModules };
    await writePrivate(paths.journal, JSON.stringify(journal) + '\n');
    await finishRecovery(host, target, journal);
    return reportJournal(host, journal);
  });
}
