import { bindSection, type ConfigForm } from './forms.ts';
import { createSettingsView, type SettingsDescriptor } from './settings-core.ts';
import { capturePageProof, createStatusStore, legacyChimeAtBoot, type StatusStore } from './status.ts';
import { ownScope } from './scope.ts';
import { observeSettingsLocale, type SettingsLocale } from './settings-ui.ts';

export interface ChimeAdapter {
  mount(ctx: any, form: ConfigForm): () => void;
  createView(ctx: any, locale?: SettingsLocale): unknown;
}
export type ChimeAdapterFactory = (React: any) => ChimeAdapter;
export type ExtrasClientDescriptor = SettingsDescriptor;
export type SettingsAdapterFactory = (React: any) => { createView(ctx: any, locale?: SettingsLocale): unknown };
export type RetrySettingsAdapterFactory = (React: any) => ReturnType<SettingsAdapterFactory> & {createRefreshView?(ctx: any, locale?: SettingsLocale): unknown};
export interface RecoveryMountOptions { rowId:string; enabled:()=>boolean; subscribe(listener:()=>void):()=>void; }
export type RecoveryAdapterFactory = (React:any)=>{mount(ctx:any,options:RecoveryMountOptions):()=>void};
/** Unknown accepted configuration is not an explicit disable/revocation. */
export interface HostTimezoneMountOptions { rowId:string; enabled():boolean|undefined; subscribe(listener:()=>void):()=>void; }
export type HostTimezoneAdapterFactory = (React:any)=>{mount(ctx:any,options:HostTimezoneMountOptions):()=>void;createView(ctx:any,locale?:SettingsLocale):unknown};

/** Public build seam: generated entry supplies selected imports and platform React. */
export function createExtrasClient(descriptor: ExtrasClientDescriptor, React: any, makeChime?: ChimeAdapterFactory, makeReasoning?: SettingsAdapterFactory, makeModelPolicy?: SettingsAdapterFactory, makeRetry?: RetrySettingsAdapterFactory, makeRecovery?:RecoveryAdapterFactory, makeHostTimezone?:HostTimezoneAdapterFactory) {
  if (!descriptor.rowId || !descriptor.packageName) throw new TypeError('Distribution identities are required');
  const inject = ['slots', 'configForms'];
  const pageServedAt = capturePageProof(descriptor.rowId);
  const legacyAtBoot = legacyChimeAtBoot((globalThis as any).__DSH_BOOT__);
  function apply(ctx: any): void {
    const root = ctx.configForms.get(descriptor.rowId) as ConfigForm;
    const owned = ownScope(ctx);
    const status = createStatusStore(descriptor.rowId, { pageServedAt, legacyAtBoot });
    owned.ctx.effect(() => status.start(), 'extras: host status');
    const chime = descriptor.moduleIds.includes('chime') ? makeChime?.(React) : undefined;
    const reasoning = descriptor.moduleIds.some(id=>id==='compact-context'||id==='model-policy') ? makeReasoning?.(React) : undefined;
    const modelPolicy=descriptor.moduleIds.includes('model-policy')?makeModelPolicy?.(React):undefined;
    const retry=descriptor.moduleIds.includes('retry')?makeRetry?.(React):undefined;
    const recovery=descriptor.moduleIds.includes('retry')?makeRecovery?.(React):undefined;
    const hostTimezone=descriptor.moduleIds.includes('host-timezone')?makeHostTimezone?.(React):undefined;
    if(hostTimezone) {
      let live=true;
      const options:HostTimezoneMountOptions={rowId:descriptor.rowId,enabled:()=>{
        if(!live)return undefined;
        const accepted=root.getSnapshot();
        const enabled=accepted.status==='ready' ? (accepted.value as any)?.modules?.['host-timezone']?.enabled : undefined;
        return typeof enabled==='boolean' ? enabled : undefined;
      },subscribe:listener=>live ? root.subscribe(listener) : ()=>{}};
      owned.ctx.effect(()=>{const off=hostTimezone.mount(owned.ctx,options);return()=>{live=false;off();};},'extras: current-page host timezone admission');
    }
    if(recovery) {
      let live=true;
      const options:RecoveryMountOptions={rowId:descriptor.rowId,enabled:()=>{
        const accepted=root.getSnapshot();const current=status.getSnapshot().modules.retry;
        return live&&accepted.status==='ready'&&!!accepted.value&&typeof accepted.value==='object'&&(accepted.value as any)?.modules?.retry?.enabled!==false&&current?.enabled===true&&current.ready===true&&current.phase==='active';
      },subscribe(listener){const offForm=root.subscribe(listener);const offStatus=status.subscribe(listener);return()=>{offForm();offStatus();};}};
      owned.ctx.effect(()=>{const off=recovery.mount(owned.ctx,options);return()=>{live=false;off();};},'extras: native failed request recovery');
    }
    // Read the exact served namespace's accepted store; page.mutate remains the only page write endpoint.
    const accepted = { getSnapshot: () => root.getSnapshot(), subscribe: (listener: () => void) => root.subscribe(listener) };
    const locale = observeSettingsLocale(owned.ctx);
    const View = createSettingsView(React, descriptor, chime?.createView(owned.ctx, locale), status, reasoning?.createView(owned.ctx, locale), accepted, locale, modelPolicy?.createView(owned.ctx, locale), retry?.createView(owned.ctx, locale), hostTimezone?.createView(owned.ctx, locale), retry?.createRefreshView?.(owned.ctx, locale));
    owned.ctx.effect(() => ctx.configForms.whileServed([descriptor.rowId], () => {
      const offRow = ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
        name: 'plugins.row.config', key: descriptor.packageName + '#' + descriptor.rowId,
        inject: () => ({ configForm: root }),
      }, View));
      const offBundle = ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config', key: descriptor.packageName,
        inject: () => ({ configForm: root }),
      }, View));
      return () => { offRow(); offBundle(); };
    }), 'extras: unified settings');
    if (chime) {
      owned.ctx.inject(['sessions'], (scope: any) => {
        const form = bindSection(root, ['modules', 'chime']);
        return mountChimeController(scope, form, status, chime);
      });
    }
    ctx.effect(() => owned.dispose, 'extras: distribution lifetime');
  }
  const exported = { inject, apply };
  Object.defineProperty(exported, Symbol.toStringTag, { value: 'Module' });
  return exported;
}

/** Changes one capability lifetime without restarting the package or sibling settings. */
export function mountChimeController(ctx: any, form: ConfigForm, status: StatusStore, chime: ChimeAdapter): () => void {
  let live = true;
  let stop: (() => void) | undefined;
  const sync = () => {
    if (!live) return;
    const config = form.getSnapshot();
    const current = status.getSnapshot().modules.chime;
    const wanted = config.status === 'ready' && !!config.value && (config.value as any).enabled === true && current?.ready === true && current.enabled === true;
    if (wanted && stop === undefined) stop = chime.mount(ctx, form);
    else if (!wanted && stop !== undefined) { const previous = stop; stop = undefined; previous(); }
  };
  const offForm = form.subscribe(sync);
  const offStatus = status.subscribe(sync);
  sync();
  return () => {
    if (!live) return;
    live = false;
    offForm(); offStatus();
    const previous = stop; stop = undefined; previous?.();
  };
}
