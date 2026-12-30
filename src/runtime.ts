import { Context, type Fiber, type Plugin } from '@deepseek-ai/cordis';
import { readFileSync, realpathSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createConfig, plain, validateModule } from './config.ts';
import { startAutomaticMigration } from './migration/index.ts';
import { newerRelease } from './migration/discovery.ts';
import type { MigrationController, NativeMigrationHost, PendingUpgrade } from './migration/types.ts';
import { moduleDefaultEnabled, type Distribution, type ModuleId, type ModuleState, type LegacyAdoptionReceipt } from './types.ts';

interface RunningModule { fiber: Fiber; fingerprint: string; values: Record<string, unknown>; continuityLost?: boolean }

/** One product shell; feature policy stays in independently disposed child fibers. */
export function createExtrasPlugin(distribution: Distribution) {
  return {
    name: distribution.name,
    inject: [],
    Config: createConfig(distribution),
    apply(ctx: Context, config: Record<string, any>) {
      const log = ctx.logger(distribution.name);
      // Native schema metadata cannot express duplicate targets or exact rule fields.
      // Validate before Loader/ConfigEditor commits volatile refs or profile bytes.
      ctx.on('internal/config', (fiber, next) => {
        const candidate = next();
        if (fiber === ctx.fiber) {
          for (const id of distribution.moduleIds) validateModule(distribution, id, candidate?.modules?.[id] ?? {});
        }
        return candidate;
      }, { global: true });
      const scopes = new Map<ModuleId, RunningModule>();
      const statuses: Partial<Record<ModuleId, ModuleState>> = {};
      let closed = false;
      // Retirement starts before asynchronous cleanup; queued work must not register another child.
      const retiring = () => closed || ctx.fiber.isDisposed || !ctx.fiber.isLive;
      let queue: Promise<void> = Promise.resolve();
      let controller: MigrationController;
      let unsubscribe = () => {};
      const root = ctx as unknown as Record<string, any>;
      const moduleConfig = (id: ModuleId) => plain<Record<string, unknown>>(config.modules?.[id] ?? {});
      const moduleEnabled = (id: ModuleId) => plain<boolean | undefined>(config.modules?.[id]?.enabled);
      const enabledSetting = (id: ModuleId) => {
        const enabled = moduleEnabled(id);
        return enabled === undefined ? moduleDefaultEnabled(id) : enabled === true;
      };
      const retains = (id: ModuleId, current: RunningModule | undefined) => current !== undefined &&
        !current.continuityLost && current.fiber.isReady &&
        controller.mayRetainCurrent(id) && current.fingerprint === JSON.stringify(moduleConfig(id));
      for (const id of distribution.moduleIds) distribution.modulePlugins[id]?.mountSettings?.(ctx, distribution.name, () => {
        if (retiring()) return false;
        return enabledSetting(id)
          && controller?.state().modules[id]?.ready === true && statuses[id]?.phase === 'active';
      }, () => moduleConfig(id));
      const get = (name: string) => ctx.get(name);
      const legacyAdoptions = new Map<string, Promise<void>>();
      // The package URL belongs to this JS generation, not the mutable profile link.
      const loadedDir = distribution.releasedVersion && dirname(dirname(fileURLToPath(import.meta.url)));
      let lookupDir: string | undefined;
      let managedManifest: string | undefined;
      const launchUsesLoadedGeneration = () => {
        if (!managedManifest) return true;
        try {
          const manifest = JSON.parse(readFileSync(managedManifest, 'utf8'));
          return manifest.name === distribution.name && manifest.version === distribution.releasedVersion &&
            realpathSync(dirname(managedManifest)) === loadedDir;
        } catch { return false; }
      };
      const migrationHost = {
        profileContext: root.profileContext,
        continuationContext: ctx,
        loader: root.loader,
        appReady: get('appReady'),
        get,
        on: (event: string, listener: (...args: any[]) => void) => (ctx.on as any)(event, listener),
        logger: log,
        moduleConfig,
        moduleEnabled,
        runningDistribution: () => {
          if (closed || !loadedDir || !distribution.releasedVersion || !ctx.fiber.isReady) return;
          const entries = [...root.loader.entries()].filter(entry => entry.options.id === distribution.name && entry.options.name === distribution.name);
          // Loader exposes a traced facade; its own config adapter also unwraps through ctx.fiber.
          if (entries.length !== 1 || entries[0]?.fiber?.ctx.fiber !== ctx.fiber) return;
          if (lookupDir === undefined) {
            try {
              const packages = get('pluginPackages') as {packageOf?(name: string, parent: string): {name: string; version?: string; dir: string} | undefined} | undefined;
              const pkg = packages?.packageOf?.(distribution.name, pathToFileURL(root.profileContext.dir + sep).href);
              if (pkg?.name === distribution.name && pkg.version === distribution.releasedVersion && realpathSync(pkg.dir) === loadedDir) {
                lookupDir = pkg.dir;
                const manifest = join(realpathSync(root.profileContext.dir), 'node_modules', distribution.name, 'package.json');
                if (realpathSync(dirname(manifest)) === loadedDir) managedManifest = manifest;
              }
            } catch { return; }
          }
          if (lookupDir !== undefined) return { name: distribution.name, version: distribution.releasedVersion, packageDir: loadedDir, lookupDir };
        },
        onLegacyAdopted: async (id: ModuleId, accepted: Record<string, unknown>, receipt: LegacyAdoptionReceipt) => {
          const plugin = distribution.modulePlugins[id];
          if (closed || !distribution.moduleIds.includes(id) || !plugin?.onLegacyAdopted) return;
          const key = receipt.operationId + ':' + id;
          const pending = legacyAdoptions.get(key);
          if (pending) return pending;
          const task = Promise.resolve().then(async () => {
            if (!closed) await plugin.onLegacyAdopted!(ctx, structuredClone(accepted), receipt);
          });
          legacyAdoptions.set(key, task);
          try { await task; } catch (error) { legacyAdoptions.delete(key); throw error; }
        },
      } as NativeMigrationHost;

      const setFiberState = (id: ModuleId, fiber: Fiber) => {
        const current = scopes.get(id);
        if (closed || current?.fiber !== fiber) return;
        if (!fiber.isReady && controller?.mayRetainCurrent(id)) {
          current.continuityLost = true;
          schedule();
        }
        if (fiber.isReady) statuses[id] = {phase: 'active'};
        else if (fiber.state === 0) {
          const dependencies = Object.keys(fiber.inject).filter(key => !get(key));
          statuses[id] = {phase: 'missing-dependency', reason: 'Waiting for services: ' + dependencies.join(', ')};
        } else if (fiber.state === 3) statuses[id] = {phase: 'failed', reason: 'Feature activation failed; inspect the host log.'};
        else statuses[id] = {phase: 'migration-pending', reason: 'Feature lifecycle transition in progress.'};
      };

      const reconcile = async () => {
        if (retiring()) return;
        for (const id of distribution.moduleIds) {
          if (retiring()) return;
          const values = moduleConfig(id);
          // A previous sibling may have awaited asynchronous disposal. Never reuse its admission snapshot.
        const handover = controller.state().modules[id];
        const enabled = values.enabled === undefined ? moduleDefaultEnabled(id) : values.enabled === true;
        const current = scopes.get(id);
        if (enabled && current && retains(id, current)) {
          setFiberState(id, current.fiber);
          continue;
        }
        const allowed = handover?.ready === true && enabled;
          const fingerprint = JSON.stringify(values);
          if (current && !allowed) {
            scopes.delete(id);
            await current.fiber.dispose();
            if (retiring()) return;
          }
          if (!allowed) {
            statuses[id] = !enabled && handover?.phase !== 'conflict' && handover?.phase !== 'failed' ? {phase: 'disabled'} : {
              phase: handover?.phase === 'conflict' ? 'conflict' : handover?.phase === 'failed' ? 'failed' : 'migration-pending',
              reason: handover?.reason ?? 'Waiting for safe migration and ownership discovery.',
            };
            continue;
          }
          const existing = scopes.get(id);
          if (existing) {
            if (existing.fingerprint !== fingerprint) {
              try {
                validateModule(distribution, id, values);
                const changed = Object.keys(values).filter(key => JSON.stringify(existing.values[key]) !== JSON.stringify(values[key]));
                existing.values = values;
                existing.fingerprint = fingerprint;
                const receiver = Object.create(existing.fiber.ctx);
                receiver[Context.filter] = (owner: Context) => owner.fiber === existing.fiber;
                (existing.fiber.ctx.emit as any)(receiver, 'loader/volatile-update', changed.map(key => [key]));
              } catch (error) { log.warn('Module %s rejected a live policy update: %s', id, error); }
            }
            setFiberState(id, existing.fiber);
            continue;
          }
          try {
            validateModule(distribution, id, values);
            const plugin = distribution.modulePlugins[id];
            if (!plugin) throw new TypeError('Distribution module implementation missing: ' + id);
            // Validation belongs to the root form. A stable getter view keeps feature live
            // policy updates from destroying in-flight retry classifiers or gate-owned holds.
            const running = {fingerprint, values} as RunningModule;
            const input: Record<string, unknown> = {};
            const fields = (plugin.Config as Schemastery<any>).dict ?? {};
            for (const key of Object.keys(fields)) Object.defineProperty(input, key, {enumerable: true, get: () => running.values[key]});
            const mounted = ctx.use({name: plugin.name, inject: plugin.inject, apply: (scope: Context, settings: Record<string, unknown>) => {
              // Cordis can invoke apply later, or again on this same Fiber, when a
              // dependency returns. Retention never authorizes that new activation.
              if (retiring() || !controller.isModuleReady(id) || !launchUsesLoadedGeneration()) {
                throw new Error('Extras feature activation requires the current installed generation and a fresh ownership grant');
              }
              return plugin.apply(scope, settings, (key, expected) => {
                if (retiring() || scopes.get(id) !== running) return false;
                const live = config.modules?.[id];
                const enabled = plain(live?.enabled) ?? moduleDefaultEnabled(id);
                return enabled === true && plain(live?.[key]) === expected && (controller.isModuleReady(id) || retains(id, running));
              });
            }} as Plugin, input);
            // ctx.use returns a thenable facade; native event filters compare the raw fiber.
            const fiber = mounted.ctx.fiber;
            running.fiber = fiber;
            scopes.set(id, running);
            setFiberState(id, fiber);
            void fiber.await().then(() => setFiberState(id, fiber), () => setFiberState(id, fiber));
          } catch (error) {
            statuses[id] = {phase: 'failed', reason: error instanceof Error ? error.message : 'Feature activation failed'};
            log.warn('Module %s did not activate: %s', id, error);
          }
        }
      };
      const schedule = () => {
        if (retiring()) return;
        queue = queue.then(reconcile).catch(error => { if (!closed) log.warn('Module reconciliation failed: %s', error); });
      };
      const start = () => {
        unsubscribe();
        controller?.dispose();
        controller = startAutomaticMigration(migrationHost, {
          rowId: distribution.name,
          packageName: distribution.name,
          moduleIds: distribution.moduleIds,
          auto: plain<Record<string, unknown>>(config.migration ?? {}).auto !== false,
          validateModule: (id, value) => validateModule(distribution, id, value),
        });
        unsubscribe = controller.subscribe(schedule);
        void controller.settled.catch(error => { if (!closed) log.warn('Migration failed: %s', error); });
        schedule();
      };
      start();
      let previousAuto = plain<Record<string, unknown>>(config.migration ?? {}).auto;
      // Native Loader limits this event to the owning root fiber; child scopes are remounted selectively.
      (ctx.on as any)('loader/volatile-update', () => {
        const auto = plain<Record<string, unknown>>(config.migration ?? {}).auto;
        if (auto !== previousAuto) { previousAuto = auto; start(); }
        schedule();
      });
      ctx.on('internal/status', fiber => {
        for (const [id, current] of scopes) if (current.fiber === fiber) setFiberState(id, fiber);
      });

      // Clock-independent fresh-page proof: generated at index render, never at client hot-load.
      (ctx.on as any)('webserver/index-inject', (table: any[]) => table.push({
        kind: 'global',
        name: '__DSH_EXTRAS_PAGE_' + distribution.name.replace(/[^a-zA-Z0-9_]/g, '_') + '__',
        value: {servedAt: Date.now()},
      }));
      const diagnostics = (id: ModuleId): Pick<ModuleState, 'capabilities' | 'details'> | undefined => {
        const current = scopes.get(id);
        if (!current || !current.fiber.isReady || statuses[id]?.phase !== 'active') return undefined;
        try { return distribution.modulePlugins[id]?.runtimeStatus?.(current.fiber.ctx); }
        catch { return undefined; } // A status reader must never break the authenticated status route.
      };
      // rc.4 emits no config event on a same-selection manifest replacement. This
      // owner-only read reports pending bytes without running migration or changing grants.
      let statusPeek: Promise<PendingUpgrade | undefined> | undefined;
      const peekInstalledUpgrade = (owner: { name: string; version: string }) => statusPeek ??= (async () => {
        try {
          const profileDir = await realpath(migrationHost.profileContext.dir);
          const installedDir = await realpath(join(profileDir, 'node_modules', owner.name));
          if (!installedDir.startsWith(profileDir + sep)) return;
          const manifest = JSON.parse(await readFile(join(installedDir, 'package.json'), 'utf8'));
          if (manifest.name === owner.name && newerRelease(owner.version, manifest.version)) {
            return { runningVersion: owner.version, installedVersion: manifest.version };
          }
        } catch { /* A transient install is not proof of a new version. */ }
      })().finally(() => { statusPeek = undefined; });
      const status = (installedUpgrade: PendingUpgrade | undefined) => {
        const state = controller.state();
        for (const [id, current] of scopes) setFiberState(id, current.fiber);
        return {
          distribution: distribution.name,
          pendingUpgrade: installedUpgrade ?? state.report?.pendingUpgrade,
          modules: Object.fromEntries(distribution.moduleIds.map(id => [id, {
            ...diagnostics(id),
            ...state.modules[id], ...statuses[id],
            ready: (state.modules[id]?.ready === true || retains(id, scopes.get(id))) && statuses[id]?.phase === 'active',
            enabled: enabledSetting(id),
          }])),
          report: state.report,
          browserReloadAfter: state.report?.browserReloadAfter,
        };
      };
      // Native Connection admission applies owner authentication and Host/Origin fences.
      ctx.inject(['webServer', 'connection', 'connection:authentication'], routeCtx => {
        const services = routeCtx as unknown as Record<string, any>;
        const handler = (req: IncomingMessage, res: ServerResponse) => {
          const admission = services.connection.admit(req);
          if ('rejection' in admission) { res.writeHead(admission.rejection); res.end(); return; }
          if (admission.peer.principal.kind !== 'owner') { res.writeHead(403); res.end(); return; }
          if (req.method !== 'GET') { res.writeHead(405, {Allow: 'GET'}); res.end(); return; }
          const send = (upgrade: PendingUpgrade | undefined) => {
            if (closed) { res.writeHead(503); res.end(); return; }
            res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
            res.end(JSON.stringify(status(upgrade)));
          };
          const owner = migrationHost.runningDistribution?.();
          if (!owner) return send(undefined);
          return peekInstalledUpgrade(owner).then(send);
        };
        routeCtx.effect(() => services.webServer.register({kind: 'exact', path: '/extras/' + encodeURIComponent(distribution.name) + '/status', handler}));
      });
      ctx.effect(() => async () => {
        closed = true;
        unsubscribe();
        controller.dispose();
        await queue;
        await Promise.all([...scopes.values()].map(current => current.fiber.dispose()));
        scopes.clear();
      });
    },
  };
}
