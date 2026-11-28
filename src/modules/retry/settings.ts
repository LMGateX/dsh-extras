/** Provider-owned native settings bridge. This module never dispatches model requests. */
import type { Context } from '@deepseek-ai/cordis';
import type { LlmConfigurableProvider, ResolvedRetryPolicy, RetryPolicyConfig } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-settings';
import type {} from '@deepseek-ai/dsh-config-editor';
import type {} from '@deepseek-ai/dsh-app-boot';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';

export interface RetryPolicyDraft {
  mode: 'normal' | 'always'; maxRetries?: number;
  initialDelayMs: number; maxDelayMs: number; jitterRatio: number;
}
export interface RetrySettingsTarget {
  id: string; namespace: string; provider: string; revision: number;
  policy: RetryPolicyDraft;
}
export interface RetrySettingsSnapshot {
  writable: boolean; targets: RetrySettingsTarget[];
  recovery: {phase:'per-session';reason:'native-recovery-checked-per-failed-session'};
  diagnostic?: string;
}
export const RETRY_BODY_LIMIT = 8192;
const HOST_VERSION = '0.2.3-alpha.3';
const deepseekApiKey = '@deepseek-ai/dsh-llm-deepseek-api-key';
const deepseekAccount = '@deepseek-ai/dsh-llm-deepseek-account';
const pi = '@deepseek-ai/dsh-llm-pi-ai';
const piRow = pi + '/provider';
const recovery = {phase:'per-session',reason:'native-recovery-checked-per-failed-session'} as const;
type Fields = Record<string, unknown>;
type Entry = ReturnType<Context['configEditor']['entries']>[number];
type NativeTarget = RetrySettingsTarget & {entry: Entry; path: readonly string[]};
type NativeProviderModule = {Config: unknown; apply: unknown};
const plain = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const staticObject = (v: unknown): v is Fields => plain(v) && !Object.hasOwn(v, '__jsExpr');
const unavailable = 'native-retry-settings-unavailable';
function fail(status: number, code: string): never { throw Object.assign(new Error(code), {status,code}); }
function draft(p: ResolvedRetryPolicy): RetryPolicyDraft {
  return {mode:p.mode,...p.mode === 'normal' ? {maxRetries:p.maxRetries} : {},initialDelayMs:p.initialDelayMs,maxDelayMs:p.maxDelayMs,jitterRatio:p.jitterRatio};
}
async function verifyPackage(manifestPath: string, name: string): Promise<void> {
  const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
  if (manifest?.name !== name || manifest.version !== HOST_VERSION) fail(503,unavailable);
}
async function nativeContract(anchor: string) {
  const manifestPath = createRequire(anchor).resolve('@deepseek-ai/dsh/package.json');
  await verifyPackage(manifestPath,'@deepseek-ai/dsh');
  const requireHost = createRequire(manifestPath);
  const load = async (name: string, subpath = '') => {
    await verifyPackage(requireHost.resolve(name+'/package.json'),name);
    return import(pathToFileURL(requireHost.resolve(name+subpath)).href);
  };
  const llm: typeof import('@deepseek-ai/dsh-llm') = await load('@deepseek-ai/dsh-llm');
  const boot: typeof import('@deepseek-ai/dsh-app-boot') = await load('@deepseek-ai/dsh-app-boot');
  if (typeof llm.resolveRetryPolicy !== 'function' || typeof llm.LlmRuntime !== 'function' ||
      typeof boot.loadOptionalPatches !== 'function' || typeof boot.loadOverlayPatches !== 'function' ||
      boot.PROFILE_PATCH_FILENAME !== 'cordis.patch.yml') fail(503,unavailable);
  const providerModules = new Map<string, NativeProviderModule>();
  for (const [name, subpath] of [[deepseekApiKey, ''], [deepseekAccount, ''], [pi, ''], [pi, '/provider']] as const) {
    try {
      const module = await load(name, subpath);
      if (module.Config && typeof module.apply === 'function') providerModules.set(name+subpath,module);
    } catch { /* absent or unaudited provider: no editable targets */ }
  }
  const piModule = providerModules.get(pi) as {PiAiAdapter?: {prototype: object}} | undefined;
  const seek = await load('@deepseek-ai/dsh-llm-deepseek').catch(() => undefined);
  return {llm,boot,providerModules,piAdapter:piModule?.PiAiAdapter?.prototype,deepseekAdapter:seek?.DeepSeekAdapter?.prototype as object | undefined};
}
type NativeContract = Awaited<ReturnType<typeof nativeContract>>;
type NativeServices = Pick<Context, 'llm' | 'settings' | 'configEditor' | 'profileContext'>;

function overlayRows(boot: NativeContract['boot'], profile: Context['profileContext']): Set<string> {
  if (!Array.isArray(profile.overlayPaths)) fail(503,unavailable);
  const higher = [
    ...boot.loadOptionalPatches('dsh', join(profile.home, boot.PROFILE_PATCH_FILENAME)) ?? [],
    ...profile.overlayPaths.flatMap(path => boot.loadOverlayPatches('dsh', path)),
  ];
  const ids = new Set<string>();
  const visit = (rows: readonly unknown[]): void => {
    for (const row of rows) {
      if (!plain(row)) fail(503,unavailable);
      if (typeof row.id === 'string') ids.add(row.id);
      if (Array.isArray(row.insert)) visit(row.insert);
      if (Array.isArray(row.config)) visit(row.config);
    }
  };
  visit(higher);
  return ids;
}

function addressPath(address: LlmConfigurableProvider, entry: Entry): readonly string[] | undefined {
  const {provider,settingsPath} = address;
  const {name,config} = entry.options;
  if (!provider || ['__proto__','constructor','prototype','__jsExpr'].includes(provider)) return;
  if (name === pi) {
    if (settingsPath.length === 2 && settingsPath[0] === 'providers' && settingsPath[1] === provider &&
        staticObject(config) && staticObject(config.providers) && Object.hasOwn(config.providers, provider) && staticObject(config.providers[provider])) return settingsPath;
  } else if (settingsPath.length === 0) {
    if (name === piRow && staticObject(config) && Object.hasOwn(config, 'provider') && config.provider === provider) return settingsPath;
    if (name === deepseekApiKey && provider === 'deepseek-official' || name === deepseekAccount && provider === 'deepseek-account') return settingsPath;
  }
}

/** Refuse expressions or malformed parents at the exact path rather than replacing them wholesale. */
function retryProfile(config: unknown, path: readonly string[]): Fields | undefined {
  if (config === undefined && path.length === 0) config = {};
  for (const key of path) {
    if (!staticObject(config) || !Object.hasOwn(config, key)) return;
    config = config[key];
  }
  if (!staticObject(config)) return;
  const policy = config.retryPolicy;
  if (policy === undefined) return config;
  if (!staticObject(policy) || (policy.mode !== 'normal' && policy.mode !== 'always')) return;
  if (policy.maxRetries !== undefined && typeof policy.maxRetries !== 'number') return;
  if (policy.retryableCodes !== undefined && (!Array.isArray(policy.retryableCodes) || policy.retryableCodes.some(code => typeof code !== 'string'))) return;
  if (policy.backoff !== undefined && (!staticObject(policy.backoff) || Object.values(policy.backoff).some(value => typeof value !== 'number'))) return;
  return config;
}

function inventory(services: NativeServices, contract: NativeContract): NativeTarget[] {
  const {llm,settings,configEditor,profileContext} = services;
  if (configEditor.documentPath !== profileContext.patchPath) fail(503,unavailable);
  // A dormant pi-ai directory entry can coexist with a foreign active adapter of the same name.
  // The exact alpha.3 runtime's own registration map is read-only evidence on this boundary.
  const adapters: unknown = Object.getOwnPropertyDescriptor(llm, 'adapters')?.value;
  if (Object.getPrototypeOf(llm) !== contract.llm.LlmRuntime.prototype || !(adapters instanceof Map)) fail(503,unavailable);
  const higher = overlayRows(contract.boot, profileContext);
  const descriptors = settings.describe({redactSecrets:true});
  const entries = configEditor.entries();
  const targets: NativeTarget[] = [];
  for (const address of llm.listConfigurableProviders()) {
    const {provider,settingsNs:namespace} = address;
    const matches = entries.filter(entry => entry.options.id === namespace);
    const rows = descriptors.filter(row => row.ns === namespace);
    if (matches.length !== 1 || rows.length !== 1) continue;
    const entry = matches[0]!; const row = rows[0]!;
    const name = entry.options.name;
    const module = contract.providerModules.get(name);
    if (!module || entry.moduleNamespace !== module || entry.fiber?.runtime?.callback !== module.apply) continue;
    const path = addressPath(address, entry);
    if (path === undefined || retryProfile(entry.options.config, path) === undefined) continue;
    const adapter = adapters.get(provider)?.adapter;
    const prototype = name === pi || name === piRow ? contract.piAdapter : contract.deepseekAdapter;
    if (!adapter || !prototype || Object.getPrototypeOf(adapter) !== prototype) continue;
    let cursor: Entry | undefined = entry;
    while (cursor !== undefined && !higher.has(cursor.options.id)) cursor = cursor.parent.ctx.fiber.entry;
    if (cursor !== undefined) continue;
    const configured = retryProfile(row.value, path);
    if (configured === undefined) continue;
    const active = llm.providerRetryPolicy(provider);
    let resolved: ResolvedRetryPolicy;
    try { resolved = contract.llm.resolveRetryPolicy(configured.retryPolicy as RetryPolicyConfig | undefined, 'retryPolicy'); }
    catch { continue; }
    if (!isDeepStrictEqual(active, resolved)) continue;
    targets.push({id:JSON.stringify([namespace,provider]),namespace,provider,revision:row.revision,path,entry,policy:draft(active)});
  }
  return targets;
}

function updatePolicy(config: Fields, path: readonly string[], policy: RetryPolicyDraft): Fields {
  const profile = retryProfile(config, path);
  if (profile === undefined) fail(409,'retry-settings-conflict');
  const current = profile.retryPolicy as Fields | undefined;
  const update = (node: Fields, remaining: readonly string[]): Fields => {
    const [key, ...rest] = remaining;
    if (key !== undefined) return {...node, [key]:update(node[key] as Fields, rest)};
    const {mode,maxRetries,initialDelayMs,maxDelayMs,jitterRatio} = policy;
    return {...node,retryPolicy:{...current,mode,...mode === 'normal' ? {maxRetries} : {},
      backoff:{...(current?.backoff as Fields | undefined),initialDelayMs,maxDelayMs,jitterRatio}}};
  };
  return update(config, path);
}
/** Root-level hook keeps provider settings editable when the classifier is disabled. */
export function mountRetrySettings(ctx: Context, distribution: string): void {
  // Connection.admit delegates to the registered alpha.3 authentication service.
  ctx.inject(['webServer','connection','connection.authentication','settings','configEditor','profileContext','llm'], routeCtx => {
    const services = routeCtx as any;
    let live = true;
    routeCtx.effect(() => () => {live=false;});
    const contract = nativeContract(services.profileContext.installAnchor);
    // Do not allow an optional unsupported contract to become an unhandled rejection.
    void contract.catch(() => {});
    const handler = async (req: IncomingMessage, res: ServerResponse) => {
      const json = (status:number, value:unknown) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}); res.end(JSON.stringify(value)); };
      try {
        const admission = services.connection.admit(req);
        if ('rejection' in admission) {res.writeHead(admission.rejection);res.end();return;}
        if (admission.peer.principal.kind !== 'owner') {res.writeHead(403);res.end();return;}
        if (req.method !== 'GET' && req.method !== 'PUT') {res.writeHead(405,{Allow:'GET, PUT'});res.end();return;}
        const native = await contract;
        const snapshot = ():RetrySettingsSnapshot => ({writable:routeCtx.settings.writable===true,
          targets:inventory(routeCtx,native).map(({path,entry,...target})=>target),recovery});
        if (!live) fail(503,'retry-settings-disposed');
        if (req.method==='GET') {json(200,snapshot());return;}
        if (services.settings.writable!==true) fail(403,'retry-settings-readonly');
        if (String(req.headers['content-type']??'').split(';')[0]!.trim().toLowerCase()!=='application/json') fail(415,'retry-settings-content-type');
        const declared=Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared>RETRY_BODY_LIMIT) fail(413,'retry-settings-body-too-large');
        let bytes=0;const chunks:Buffer[]=[];
        for await (const chunk of req) {const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);bytes+=b.length;if(bytes>RETRY_BODY_LIMIT) fail(413,'retry-settings-body-too-large');chunks.push(b);}
        let body:unknown;try {body=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {fail(400,'invalid-retry-settings');}
        if (!plain(body) || Object.keys(body).some(k=>!['targetId','expectedRevision','policy'].includes(k)) || typeof body.targetId!=='string' || typeof body.expectedRevision!=='number' || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision<0 || !plain(body.policy)) fail(400,'invalid-retry-settings');
        const {targetId,expectedRevision,policy:p}=body;
        const {mode,maxRetries,initialDelayMs,maxDelayMs,jitterRatio}=p;
        const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
        if (Object.keys(p).some(k=>!['mode','maxRetries','initialDelayMs','maxDelayMs','jitterRatio'].includes(k)) ||
            (mode!=='normal' && mode!=='always') || (mode==='always' && Object.hasOwn(p,'maxRetries')) ||
            (mode==='normal' && (typeof maxRetries!=='number' || !Number.isSafeInteger(maxRetries) || maxRetries<0)) ||
            !finite(initialDelayMs) || !finite(maxDelayMs) || !finite(jitterRatio)) fail(400,'invalid-retry-policy');
        const target=inventory(routeCtx,native).find(t=>t.id===targetId);
        if (!target) fail(404,'retry-target-unavailable');
        const backoff={initialDelayMs,maxDelayMs,jitterRatio};
        const policy: RetryPolicyConfig = mode==='normal' ? {mode,maxRetries:maxRetries as number,backoff} : {mode,backoff};
        let next: ResolvedRetryPolicy;
        try {next=native.llm.resolveRetryPolicy(policy,'retryPolicy');} catch {fail(400,'invalid-retry-policy');}
        if (!live) fail(503,'retry-settings-disposed');
        // The namespace CAS alone cannot see another row take over this route. Native edit
        // reconciles the composition under its lock before invoking this change callback.
        await routeCtx.configEditor.edit(target.entry, current => {
          if (!live) fail(503,'retry-settings-disposed');
          if (routeCtx.settings.writable!==true) fail(403,'retry-settings-readonly');
          const fresh=inventory(routeCtx,native).find(t=>t.id===targetId);
          if (fresh?.entry!==target.entry || !isDeepStrictEqual(fresh.path,target.path) || fresh.revision!==expectedRevision) fail(409,'retry-settings-conflict');
          // Edit only the known retry leaves; keep credentials, retryableCodes, unknown fields and siblings.
          return updatePolicy(current,fresh.path,draft(next));
        });
        json(200,snapshot());
      } catch(error:any) {
        const conflict=error?.code==='SETTINGS_CONFLICT';
        json(conflict?409:error?.status??503,{error:conflict?'retry-settings-conflict':error?.status?error.code:'native-retry-settings-unavailable',recovery});
      }
    };
    routeCtx.effect(() => services.webServer.register({kind:'exact',path:'/extras/'+encodeURIComponent(distribution)+'/retry-policy',handler}));
  });
}
export const mountSettings = mountRetrySettings;
