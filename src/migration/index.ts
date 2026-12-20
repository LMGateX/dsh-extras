import { isDeepStrictEqual } from 'node:util';
import { dryRunMigration, moduleConfigAdopted, previewMigration, rollbackMigration, runMigration } from './engine.ts';
import type { BootstrapOptions, MigrationController, MigrationReport, MigrationState, NativeMigrationHost } from './types.ts';
export * from './types.ts';
export { inspectMigration } from './discovery.ts';
export { planMigration, LEGACY_DEFAULTS, LEGACY_PACKAGES } from './planner.ts';
export { dryRunMigration, runMigration, rollbackMigration } from './engine.ts';

/**
 * Synchronous bootstrap. apply must return without awaiting settled.
 * Timers here never call HMR/configEditor/pluginManager; native watchers own reloads.
 * Disposal cancels observers only, not an already-journaled persistence commit.
 */
export function startAutomaticMigration(host: NativeMigrationHost, options: BootstrapOptions): MigrationController {
  let state: MigrationState = { modules: Object.fromEntries(options.moduleIds.map(id => [id, { phase: 'pending', ready: false, enabled: false }])) };
  const listeners = new Set<(state: MigrationState) => void>();
  let closed = false;
  let acknowledged: { id: string; name: string; fiber: boolean }[] | undefined;
  const nativeHost: NativeMigrationHost = Object.create(host) as NativeMigrationHost;
  nativeHost.handoverAcknowledged = (id, source) => host.handoverAcknowledged?.(id, source) ?? (acknowledged !== undefined && !acknowledged.some(entry => entry.fiber && (entry.name === (source.moduleName ?? source.packageName) || entry.id === source.rowId)));
  let active: Promise<MigrationReport> | undefined;
  let refreshRequested = false;
  const policySnapshot = (id: BootstrapOptions['moduleIds'][number]) => {
    try { return structuredClone(host.moduleConfig?.(id)); } catch { return undefined; }
  };
  const seenPolicies = new Map(options.auto === false ? options.moduleIds.map(id => [id, policySnapshot(id)] as const) : []);
  const policyRevisions = new Map(options.moduleIds.map(id => [id, 0]));
  const plannedConfigNotAdopted = 'running Extras configuration has not adopted planned settings';
  const lastEnabled = new Map(options.moduleIds.map(id => [id, moduleConfigAdopted(host, options, id, { enabled: true })]));
  const enableRevision = new Map(options.moduleIds.map(id => [id, 0]));
  const recovering = new Set<BootstrapOptions['moduleIds'][number]>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolve!: (report: MigrationReport) => void;
  const settled = new Promise<MigrationReport>(done => { resolve = done; });
  const publish = (report: MigrationReport) => {
    if (!closed) {
      state = { modules: report.modules, report };
      for (const listener of listeners) { try { listener(structuredClone(state)); } catch { host.logger?.warn('Extras migration observer failed'); } }
      options.onReport?.(report);
    }
    return report;
  };
  const failure = (): MigrationReport => ({ schemaVersion: 1, operationId: '', profileId: '', targetRowId: options.rowId,
    modules: Object.fromEntries(options.moduleIds.map(id => [id, { phase: 'failed', ready: false, enabled: false, reason: 'migration failed closed; inspect private journal and retry' }])), problems: ['migration could not complete safely'] });
  const notify = () => {
    for (const listener of listeners) { try { listener(structuredClone(state)); } catch { host.logger?.warn('Extras migration observer failed'); } }
  };
  /** Root state reads and native notifications share this synchronous admission fence. */
  const invalidateEnabledTransitions = () => {
    if (closed) return false;
    let changed = false;
    const modules = { ...state.modules };
    for (const id of options.moduleIds) {
      const enabled = moduleConfigAdopted(host, options, id, { enabled: true });
      const previous = lastEnabled.get(id);
      lastEnabled.set(id, enabled);
      // A falling edge fences a staged continuation immediately. Outside staged
      // mode, disabled-but-adopted configuration remains ready (without effects).
      if (enabled === previous || !enabled && !modules[id]?.retainCurrent) continue;
      changed = true;
      enableRevision.set(id, enableRevision.get(id)! + 1);
      if (modules[id]?.ready || modules[id]?.retainCurrent) modules[id] = {
        phase: 'pending', ready: false, enabled, reason: enabled ? 'enabled target ownership registration pending' : 'target disabled',
      };
    }
    if (changed) {
      state = { ...state, modules, report: state.report ? { ...state.report, modules } : undefined };
      notify();
    }
    return changed;
  };
  const refresh = () => { if (!closed) { if (active) refreshRequested = true; else void execute(); } };
  const execute = (retry = false) => {
    if (active) return active;
    const scannedEnableRevision = new Map(enableRevision);
    const scannedPolicyRevisions = new Map(policyRevisions);
    active = (options.auto === false ? previewMigration(host, options) : runMigration(nativeHost, options, { retry }))
      .then(report => {
        invalidateEnabledTransitions();
        const modules = { ...report.modules };
        for (const id of options.moduleIds) {
          const next = modules[id], previous = state.modules[id];
          if (recovering.has(id) || scannedEnableRevision.get(id) !== enableRevision.get(id)) {
            if (!recovering.has(id)) refreshRequested = true;
            if (next?.ready || next?.retainCurrent) modules[id] = { phase: 'pending', ready: false, enabled: lastEnabled.get(id) === true, reason: 'target ownership registration pending' };
            continue;
          }
          if (next?.retainCurrent && (!lastEnabled.get(id) || !previous?.ready && !previous?.retainCurrent)) {
            modules[id] = { ...next, retainCurrent: undefined };
          }
          // A newer volatile policy can overtake the scan's persisted snapshot.
          // Keep only an existing, uninterrupted grant across that obsolete comparison;
          // a conflict, real mismatch or new enable never inherits readiness.
          if (options.auto === false && scannedPolicyRevisions.get(id) !== policyRevisions.get(id) &&
              previous?.ready && previous.enabled && lastEnabled.get(id) && next?.enabled &&
              next.phase === 'restart-required' && next.reason === plannedConfigNotAdopted) {
            refreshRequested = true;
            modules[id] = previous;
          }
        }
        return publish({ ...report, modules });
      }).catch(() => { host.logger?.warn('Extras automatic migration failed closed; inspect and retry'); return publish(failure()); }).finally(() => { active = undefined; if (refreshRequested && !closed) { refreshRequested = false; queueMicrotask(() => { void execute(); }); } });
    return active;
  };
  const launch = () => {
    timer = setTimeout(() => { if (closed) { resolve(failure()); return; } void execute().then(report => {
      resolve(report);
      // A bounded observation window catches native teardown after the file watcher runs.
      let remaining = 25;
      const observe = () => {
        if (closed || remaining-- <= 0 || options.auto === false) return;
        if (!Object.entries(state.modules).some(([id, value]) => id !== 'chime' && value?.phase === 'restart-required')) return;
        timer = setTimeout(() => { void execute().then(observe); }, 200);
        timer.unref?.();
      };
      observe();
    }); }, 0);
    timer.unref?.();
  };
  const unacknowledge = host.on?.('app-boot/config-reload', () => {
    // Capture synchronously at the native post-disposal event, not after an async file read.
    acknowledged = [...host.loader.entries()].map(entry => ({ id: entry.options.id, name: entry.options.name, fiber: !!entry.fiber }));
    invalidateEnabledTransitions(); refresh();
  });
  const unvolatile = host.on?.('loader/volatile-update', () => {
    if (options.auto === false) for (const id of options.moduleIds) {
      const previous = seenPolicies.get(id), next = policySnapshot(id);
      seenPolicies.set(id, next);
      if (previous && next && !isDeepStrictEqual(previous, next)) policyRevisions.set(id, policyRevisions.get(id)! + 1);
    }
    invalidateEnabledTransitions(); refresh();
  });
  const unready = host.appReady?.onReady(launch);
  if (!host.appReady) launch();
  return {
    state: () => { if (invalidateEnabledTransitions()) refresh(); return structuredClone(state); },
    // Native notifications maintain the enable fence. An accepted disable is
    // also checked directly by the caller, even before the listener has run.
    isModuleReady: id => !closed && lastEnabled.get(id) === true && state.modules[id]?.ready === true,
    mayRetainCurrent: id => !closed && !recovering.has(id) && lastEnabled.get(id) === true &&
      state.modules[id]?.retainCurrent === true && host.runningDistribution?.() !== undefined,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    settled,
    inspect: () => dryRunMigration(host, options),
    retry: () => execute(true),
    async rollback(input) {
      // Close local feature gates before staging persistent recovery.
      state = { ...state, modules: { ...state.modules } };
      for (const id of input.modules) {
        recovering.add(id);
        enableRevision.set(id, (enableRevision.get(id) ?? 0) + 1);
        state.modules[id] = { phase: 'pending', ready: false, enabled: false, reason: 'selective recovery requested' };
      }
      for (const listener of listeners) listener(structuredClone(state));
      try { return publish(await rollbackMigration(host, options, input)); }
      finally { for (const id of input.modules) recovering.delete(id); }
    },
    dispose() { closed = true; unready?.(); unacknowledge?.(); unvolatile?.(); if (timer) clearTimeout(timer); listeners.clear(); resolve(failure()); },
  };
}
