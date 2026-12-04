import { Context, type Fiber, type Plugin } from '@deepseek-ai/cordis';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createConfig, plain, validateModule } from './config.ts';
import { startAutomaticMigration } from './migration/index.ts';
import type { MigrationController, NativeMigrationHost } from './migration/types.ts';
import { moduleDefaultEnabled, type Distribution, type ModuleId, type ModuleState, type LegacyAdoptionReceipt } from './types.ts';

interface RunningModule { fiber: Fiber; fingerprint: string; values: Record<string, unknown> }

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
      let queue: Promise<void> = Promise.resolve();
      let controller: MigrationController;
      let unsubscribe = () => {};
      const root = ctx as unknown as Record<string, any>;
      const moduleConfig = (id: ModuleId) => plain<Record<string, unknown>>(config.modules?.[id] ?? {});
      for (const id of distribution.moduleIds) distribution.modulePlugins[id]?.mountSettings?.(ctx, distribution.name, () => {
        if (closed) return false;
        const enabled = moduleConfig(id).enabled;
        return (enabled === undefined ? moduleDefaultEnabled(id) : enabled === true)
          && controller?.state().modules[id]?.ready === true && statuses[id]?.phase === 'active';
      }, () => moduleConfig(id));
      const get = (name: string) => ctx.get(name);
      const legacyAdoptions = new Map<string, Promise<void>>();
      const migrationHost = {
        profileContext: root.profileContext,
        continuationContext: ctx,
        loader: root.loader,
        appReady: get('appReady'),
        get,
        on: (event: string, listener: (...args: any[]) => void) => (ctx.on as any)(event, listener),
        logger: log,
        moduleConfig,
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
        if (closed || scopes.get(id)?.fiber !== fiber) return;
        if (fiber.state === 2) statuses[id] = {phase: 'active'};
        else if (fiber.state === 0) {
          const dependencies = Object.keys(fiber.inject).filter(key => !get(key));
          statuses[id] = {phase: 'missing-dependency', reason: 'Waiting for services: ' + dependencies.join(', ')};
        } else if (fiber.state === 3) statuses[id] = {phase: 'failed', reason: 'Feature activation failed; inspect the host log.'};
        else statuses[id] = {phase: 'migration-pending', reason: 'Feature lifecycle transition in progress.'};
      };

      const reconcile = async () => {
        if (closed) return;
        for (const id of distribution.moduleIds) {
          if (closed) return;
          const values = moduleConfig(id);
          // A previous sibling may have awaited asynchronous disposal. Never reuse its admission snapshot.
          const handover = controller.state().modules[id];
          const enabled = values.enabled === undefined ? moduleDefaultEnabled(id) : values.enabled === true;
          const allowed = handover?.ready === true && enabled;
          const current = scopes.get(id);
          const fingerprint = JSON.stringify(values);
          if (current && !allowed) {
            scopes.delete(id);
            await current.fiber.dispose();
            if (closed) return;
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
            const mounted = ctx.plugin({name: plugin.name, inject: plugin.inject, apply: (scope: Context, settings: Record<string, unknown>) =>
              plugin.apply(scope, settings, (key, expected) => {
                if (closed || scopes.get(id) !== running || controller.state().modules[id]?.ready !== true) return false;
                const live = config.modules?.[id];
                const enabled = plain(live?.enabled) ?? moduleDefaultEnabled(id);
                return enabled === true && plain(live?.[key]) === expected;
              }),
            } as Plugin, input);
            // ctx.plugin returns a thenable facade; native event filters compare the raw fiber.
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
        if (closed) return;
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
        if (!current || current.fiber.state !== 2 || statuses[id]?.phase !== 'active') return undefined;
        try { return distribution.modulePlugins[id]?.runtimeStatus?.(current.fiber.ctx); }
        catch { return undefined; } // A status reader must never break the authenticated status route.
      };
      const status = () => {
        const state = controller.state();
        for (const [id, current] of scopes) setFiberState(id, current.fiber);
        return {
          distribution: distribution.name,
          modules: Object.fromEntries(distribution.moduleIds.map(id => [id, {
            ...diagnostics(id),
            ...state.modules[id], ...statuses[id],
            ready: state.modules[id]?.ready === true && statuses[id]?.phase === 'active',
            enabled: moduleConfig(id).enabled === undefined ? moduleDefaultEnabled(id) : moduleConfig(id).enabled === true,
          }])),
          report: state.report,
          browserReloadAfter: state.report?.browserReloadAfter,
        };
      };
      // Native Connection admission applies owner authentication and Host/Origin fences.
      ctx.inject(['webServer', 'connection', 'connection.authentication'], routeCtx => {
        const services = routeCtx as unknown as Record<string, any>;
        const handler = (req: IncomingMessage, res: ServerResponse) => {
          const admission = services.connection.admit(req);
          if ('rejection' in admission) { res.writeHead(admission.rejection); res.end(); return; }
          if (admission.peer.principal.kind !== 'owner') { res.writeHead(403); res.end(); return; }
          if (req.method !== 'GET') { res.writeHead(405, {Allow: 'GET'}); res.end(); return; }
          res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
          res.end(JSON.stringify(status()));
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
