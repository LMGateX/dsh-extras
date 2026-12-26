import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { HOST_TIMEZONE_TARGET_IDS, verifyArtifact, verifySourceIdentity, type PreparedArtifact, type VerifiedArtifact } from './artifacts.ts';
import { compute, type ComboResult, type ProofResult, type Script } from './compute-task.ts';
import { ComputeDisposed, runCompute } from '../../compute/dispatch.ts';

/** The only user policy is opt-in: there is deliberately no fixed zone input. */
export interface Config { enabled: boolean }
export const Config: Schemastery<any, any, any> = z.object({ enabled: z.boolean().default(false).volatile() });
export const name = 'extras-host-timezone';
export const inject = ['clientModules', 'webServer', 'profileContext'];
const VERSION = '0.4.0-alpha.2';
const PREFIX = '/extras/host-timezone';
// The pinned session script alone is ~100 KiB. Batch only schedule-sized work.
const MIN_SCRIPT_CHARS = 384 * 1024;
const MAX_TASK_BYTES = 16 * 1024 * 1024;
const TARGETS = new Set<string>(HOST_TIMEZONE_TARGET_IDS);
// None of the protected page's proof participants may run in another Realm.
const SAME_REALM_REQUIRED = new Set([...HOST_TIMEZONE_TARGET_IDS, '@deepseek-ai/dsh-client-connection', 'dsh-extras', 'dsh-extras-host-timezone']);

type Capability = { phase: 'disabled' | 'standby' | 'unavailable'; reason?: string };
type FailureStage = 'source-generation-expired' | 'host-and-artifact-verification' | 'native-source-advertisement' | 'native-resource-fetch' | 'native-resource-response' | 'native-resource-body' | 'native-response-fingerprint' | 'target-patch-anchors';
interface Details { requested: boolean; status: 'disabled' | 'needs-full-reload' | 'unavailable'; adapterVersion: string; timeZone?: string; reason?: string; failureStage?: FailureStage }
interface State { capabilities: { hostTimezone: Capability }; details: { hostTimezone: Details } }
interface Entry { id: string; url: string; rev: string; [key: string]: unknown }
interface Batch { url: string; rev: string; entries: string[]; [key: string]: unknown }
interface Graph { rev: string; release?: { version: string }; entries: Entry[]; batches: Batch[]; [key: string]: unknown }
interface ClientModules { graph(): Graph; graphFor(principal: unknown): Graph; clientPath(id: string): string | undefined; fetchBundle(request: Request): Promise<Response>; onGraphChanged(listener: () => void): () => void; onRebuilt(listener: (id: string, rev: string) => void): () => void }
interface Artifact extends VerifiedArtifact { readonly prepared: PreparedArtifact }
interface Mapping { readonly source: string; readonly targetIds: readonly string[] }
interface SourceGeneration {
  readonly epoch: string;
  readonly zone: string;
  readonly artifacts: readonly Artifact[];
  readonly stamp: string;
  readonly mappings: ReadonlyMap<string, Mapping>;
  readonly references: ReadonlyMap<string, string>;
}
interface Mount { active: boolean; artifacts: readonly VerifiedArtifact[]; source?: SourceGeneration }
const PAGE_DESCRIPTOR = '__DSH_EXTRAS_HOST_TIMEZONE_PAGE__';
const PROTOCOL = 'dsh-extras.host-timezone.v1';
const states = new WeakMap<object, State>();
const disabled = (): State => ({ capabilities: { hostTimezone: { phase: 'disabled' } }, details: { hostTimezone: { requested: false, status: 'disabled', adapterVersion: VERSION } } });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Status describes the serving adapter, never claims an already-open page was refreshed. */
export function runtimeStatus(ctx: Context): State { return structuredClone(states.get(ctx.fiber) ?? disabled()); }

function requested(config: Partial<Config>): boolean {
  const field: unknown = config.enabled;
  return (field && typeof field === 'object' && 'get' in field && typeof field.get === 'function' ? field.get() : field) === true;
}
function hostZone(): string {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (typeof zone !== 'string' || !zone || zone.length > 128 || !(zone === 'UTC' || zone.includes('/'))) throw new Error('host-time-zone-unavailable');
  return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
}
function graphOf(value: Graph): Graph {
  if (!value || value.release?.version !== VERSION || typeof value.rev !== 'string' || !Array.isArray(value.entries) || !Array.isArray(value.batches)) throw new Error('unsupported-native-graph');
  const ids = new Set<string>();
  const isolated = new Set<string>();
  for (const entry of value.entries) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.url !== 'string' || typeof entry.rev !== 'string' || ids.has(entry.id)) throw new Error('unsupported-native-graph');
    ids.add(entry.id);
    const mode = entry.isolation;
    if (mode !== undefined && mode !== 'style' && mode !== 'script' && mode !== 'scriptandstyle') throw new Error('unsupported-native-graph');
    if (mode === 'script' || mode === 'scriptandstyle') {
      if (entry.immediately === true || SAME_REALM_REQUIRED.has(entry.id)) throw new Error('unsupported-native-host-timezone-realm');
      isolated.add(entry.id);
    }
  }
  if (!ids.has(HOST_TIMEZONE_TARGET_IDS[0])) throw new Error('session-client-artifact-unavailable');
  const covered = new Set<string>();
  for (const batch of value.batches) {
    if (!batch || (batch.phase !== 'bootstrap' && batch.phase !== 'application') || typeof batch.url !== 'string' || typeof batch.rev !== 'string' || !Array.isArray(batch.entries) || !batch.entries.length) throw new Error('unsupported-native-graph');
    for (const id of batch.entries) {
      if (!ids.has(id) || isolated.has(id) || covered.has(id)) throw new Error('unsupported-native-graph');
      covered.add(id);
    }
  }
  if (covered.size + isolated.size !== ids.size) throw new Error('unsupported-native-graph');
  return value;
}
/** Only native, advertised JS combos are delegated; never a user-supplied proxy URL. */
function combo(source: string, graph: Graph): { source: string; ids: string[] } {
  const normalized = source.startsWith('/') ? source : '/' + source;
  const match = /^[/]plugins[/][?][?]([^?#]+)&rev=([A-Za-z0-9._-]+)$/u.exec(normalized);
  if (!match) throw new Error('unsupported-native-resource');
  const ids = match[1]!.split(',').map(file => {
    if (!/^(@[A-Za-z0-9_.-]+[/][A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+)[/]client[.]js$/u.test(file)) throw new Error('unsupported-native-resource');
    return file.slice(0, -'/client.js'.length);
  });
  if (new Set(ids).size !== ids.length || ids.some(id => !graph.entries.some(entry => entry.id === id))) throw new Error('unsupported-native-resource');
  return { source: normalized, ids };
}
async function verifyHost(anchor: unknown): Promise<void> {
  if (typeof anchor !== 'string' || !isAbsolute(anchor)) throw new Error('native-install-anchor-unavailable');
  const require = createRequire(anchor);
  await Promise.all(['@deepseek-ai/dsh', '@deepseek-ai/dsh-client-modules', '@deepseek-ai/dsh-host-webserver', '@deepseek-ai/dsh-client-connection'].map(async id => {
    const manifestPath = require.resolve(id + '/package.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { name?: string; version?: string };
    if (manifest.name !== id || manifest.version !== VERSION) throw new Error('unsupported-native-host-version');
    if (id === '@deepseek-ai/dsh-client-connection') {
      // Verify the unmodified browser implementation and its closed-over support, not a transformed target.
      const source = await readFile(join(dirname(manifestPath), 'lib/client.browser.js'));
      if (createHash('sha256').update(source).digest('hex') !== '46e64ab672cb3ca611d23dccf579e005a93d96d4cad41b3696c809df0bcbe9cc') throw new Error('unsupported-native-connection-artifact');
    }
  }));
}
async function readScripts(native: ClientModules, graph: Graph): Promise<Script[]> {
  return Promise.all(graph.entries.filter(entry => TARGETS.has(entry.id)).map(async ({ id }) => {
    const path = native.clientPath(id);
    if (!path || basename(path) !== 'client.js' || basename(dirname(path)) !== 'lib') throw new Error('unsupported-native-client-path');
    const [source, manifestText] = await Promise.all([readFile(path, 'utf8'), readFile(join(dirname(path), '..', 'package.json'), 'utf8')]);
    const manifest = JSON.parse(manifestText) as { name?: string; version?: string };
    if (manifest.name !== id || manifest.version !== VERSION) throw new Error('unsupported-native-package');
    return { id, source, version: manifest.version };
  }));
}
function unavailable(state: State, reason: string): void {
  state.capabilities.hostTimezone = { phase: 'unavailable', reason };
  state.details.hostTimezone = { requested: true, status: 'unavailable', adapterVersion: VERSION, reason };
}
function reply(status: number): Response { return new Response(null, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } }); }

function targetStamp(native: ClientModules, graph: Graph): string {
  return JSON.stringify(graph.entries.filter(entry => TARGETS.has(entry.id)).map(entry => [entry.id, entry.url, entry.rev, native.clientPath(entry.id)]));
}
/** Finalize all mappings before publishing a generation; no native graph or prior generation is mutated. */
function sourceGeneration(native: ClientModules, graph: Graph, baseline: readonly VerifiedArtifact[], zone: string, epoch = randomUUID()): SourceGeneration {
  const artifacts = Object.freeze(graph.entries.filter(entry => TARGETS.has(entry.id)).map(({ id }) => {
    const artifact = baseline.find(item => item.id === id);
    if (!artifact) throw new Error('unverified-new-target-artifact');
    return Object.freeze({ ...artifact, prepared: artifact.prepare(zone, epoch) });
  }));
  const mappings = new Map<string, Mapping>();
  const references = new Map<string, string>();
  const sources = [...graph.entries.filter(entry => TARGETS.has(entry.id)), ...graph.batches.filter(batch => batch.entries.some(id => TARGETS.has(id)))];
  for (const row of sources) {
    if (references.has(row.url)) continue;
    const parsed = combo(row.url, graph);
    const targetIds = parsed.ids.filter(id => TARGETS.has(id));
    if (!targetIds.length || targetIds.some(id => !artifacts.some(artifact => artifact.id === id))) throw new Error('unsupported-native-target-combo');
    const key = PREFIX + '/' + epoch + '/' + hash(JSON.stringify([parsed.source, zone, artifacts.map(artifact => artifact.fingerprint)])) + '.js';
    mappings.set(key, Object.freeze({ source: parsed.source, targetIds: Object.freeze(targetIds) }));
    references.set(row.url, key.slice(1));
  }
  return Object.freeze({ epoch, zone, artifacts, stamp: targetStamp(native, graph), mappings, references });
}

/** A single effect-owned resource adapter; no /api interception, time hooks or native-file writes. */
export async function apply(ctx: Context, config: Partial<Config> = {}): Promise<void> {
  const c = ctx as any;
  const state = disabled();
  states.set(ctx.fiber, state);
  let live = true;
  let revision = 0;
  let mounted: Mount | undefined;
  let close: (() => void) | undefined;
  const withdraw = () => {
    if (mounted) { mounted.active = false; mounted.source = undefined; }
    mounted = undefined;
    close?.(); close = undefined;
  };
  ctx.effect(() => () => { live = false; revision++; withdraw(); states.delete(ctx.fiber); });

  const refresh = async () => {
    const ticket = ++revision;
    withdraw();
    if (!requested(config)) { Object.assign(state, disabled()); return; }
    unavailable(state, 'initializing-needs-full-reload');
    const native = c.get('clientModules') as ClientModules | undefined;
    const server = c.get('webServer') as { register(route: unknown): () => void } | undefined;
    if (!native?.graph || !native.graphFor || !native.clientPath || !native.fetchBundle || !native.onGraphChanged || !native.onRebuilt || !server?.register) { unavailable(state, 'native-resource-seam-unavailable'); return; }
    const mount: Mount = { active: false, artifacts: [] };
    try {
      await verifyHost(c.get('profileContext')?.installAnchor);
      const graph = graphOf(native.graph());
      const zone = hostZone();
      const epoch = randomUUID();
      const scripts = await readScripts(native, graph);
      mount.artifacts = Object.freeze(scripts.map(({ id, source, version }) => verifyArtifact(id, source, version)));
      mount.source = sourceGeneration(native, graph, mount.artifacts, zone, epoch);
      if (!live || ticket !== revision || !requested(config)) return;
      const current = (generation: SourceGeneration): boolean => live && mount.active && mounted === mount && mount.source === generation && requested(config);
      const assertCurrent = (generation: SourceGeneration): Graph => {
        if (!current(generation) || hostZone() !== generation.zone) throw new Error('source-generation-expired');
        const graph = graphOf(native.graph());
        if (targetStamp(native, graph) !== generation.stamp) throw new Error('source-generation-expired');
        return graph;
      };
      const ready = (generation: SourceGeneration) => {
        state.capabilities.hostTimezone = { phase: 'standby', reason: 'needs-full-reload' };
        state.details.hostTimezone = { requested: true, status: 'needs-full-reload', adapterVersion: VERSION, timeZone: generation.zone };
      };
      const ensureGeneration = (graph: Graph, force = false): SourceGeneration => {
        const zone = hostZone();
        let generation = mount.source;
        const stamp = targetStamp(native, graph);
        const sources = [...graph.entries.filter(entry => TARGETS.has(entry.id)), ...graph.batches.filter(batch => batch.entries.some(id => TARGETS.has(id)))];
        if (force || !generation || generation.zone !== zone || generation.stamp !== stamp || sources.some(row => !generation!.references.has(row.url))) {
          generation = sourceGeneration(native, graph, mount.artifacts, zone);
          mount.source = generation;
          ready(generation);
        }
        return generation;
      };
      const validate = async (generation: SourceGeneration, signal: AbortSignal): Promise<void> => {
        const graph = assertCurrent(generation);
        // Independent reads, fresh for each request. Fence both completions: neither
        // a rebuild nor a host-zone change can authorize the captured generation.
        const [scripts] = await Promise.all([
          readScripts(native, graph).then(items => { assertCurrent(generation); return items; }),
          verifyHost(c.get('profileContext')?.installAnchor).then(() => assertCurrent(generation)),
        ]);
        assertCurrent(generation);
        signal.throwIfAborted();
        const chars = scripts.reduce((n, script) => n + script.source.length, 0);
        const bytes = 2 * chars + 4096; // Two pinned IDs, versions, and fixed-size SHA-256 results.
        const result = chars >= MIN_SCRIPT_CHARS && bytes <= MAX_TASK_BYTES
          ? await runCompute<ProofResult>(ctx, 'timezone', { scripts }, { bytes, signal })
          : undefined;
        signal.throwIfAborted();
        assertCurrent(generation);
        const artifacts = result?.value ?? compute({ scripts });
        verifySourceIdentity(generation.zone, generation.epoch);
        if (artifacts.length !== generation.artifacts.length || artifacts.some(item => item.fingerprint !== generation.artifacts.find(old => old.id === item.id)?.fingerprint)) throw new Error('native-artifact-changed');
      };
      const resource = async (request: Request): Promise<Response> => {
        const generation = mount.source;
        if (!generation || !current(generation)) return reply(503);
        const url = new URL(request.url);
        if (url.search || url.hash || !['GET', 'HEAD'].includes(request.method)) return reply(request.method === 'GET' || request.method === 'HEAD' ? 404 : 405);
        const proof = url.pathname === PREFIX + '/' + generation.epoch + '/proof';
        if (proof && request.method !== 'GET') return reply(405);
        const mapping = generation.mappings.get(url.pathname);
        if (!proof && !mapping) return reply(404);
        let failureStage: FailureStage = 'host-and-artifact-verification';
        try {
          await validate(generation, request.signal);
          if (request.signal.aborted) return reply(503);
          if (proof) { assertCurrent(generation); return reply(204); }
          failureStage = 'native-source-advertisement';
          const nativeSource = mapping!.source;
          const assertAdvertised = () => {
            const graph = assertCurrent(generation);
            if (![...graph.entries, ...graph.batches].some(row => (row.url.startsWith('/') ? row.url : '/' + row.url) === nativeSource)) {
              failureStage = 'native-source-advertisement';
              throw new Error('native-graph-changed');
            }
          };
          assertAdvertised();
          failureStage = 'native-resource-fetch';
          const response = await native.fetchBundle(new Request(new URL(nativeSource, url.origin), { method: 'GET', signal: request.signal }));
          assertCurrent(generation);
          failureStage = 'native-resource-response';
          if (response.status !== 200 || !/^(?:text|application)[/]javascript(?:;|$)/u.test(response.headers.get('content-type') ?? '')) throw new Error('native-resource-unavailable');
          failureStage = 'native-resource-body';
          const body = await response.text();
          if (request.signal.aborted) return reply(503);
          assertAdvertised();
          const selected = generation.artifacts.filter(item => mapping!.targetIds.includes(item.id));
          failureStage = 'native-response-fingerprint';
          const targets = selected.map(({ source, prepared }) => ({ source, prepared }));
          const input = { body, targets };
          // UTF-16 input + output, pinned native targets and room for both marker patches.
          const bytes = 4 * body.length + 2 * targets.reduce((n, target) => n + target.source.length, 0) + 32 * 1024;
          const result = body.length >= MIN_SCRIPT_CHARS && bytes <= MAX_TASK_BYTES
            ? await runCompute<ComboResult>(ctx, 'timezone', input, { bytes, signal: request.signal })
            : undefined;
          if (request.signal.aborted) return reply(503);
          assertAdvertised();
          const output = result?.value ?? compute(input);
          if ('failure' in output) {
            failureStage = output.failure;
            throw new Error(output.failure);
          }
          const { patched, digest } = output;
          if (!result) assertAdvertised(); // Recheck even after a long local fallback.
          const headers = { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', etag: '"host-timezone-' + digest + '"' };
          return new Response(request.method === 'HEAD' ? null : patched, { status: 200, headers });
        } catch (error) {
          // The pool lease can be released before Cordis runs the mount disposer.
          if (error instanceof ComputeDisposed) return reply(503);
          if (!request.signal.aborted && current(generation)) {
            unavailable(state, 'native-artifact-or-host-zone-changed-needs-full-reload');
            // Only fixed native-stage identifiers escape; never publish raw errors or filesystem paths.
            state.details.hostTimezone.failureStage = error instanceof Error && error.message === 'source-generation-expired' ? 'source-generation-expired' : failureStage;
          }
          return reply(503);
        }
      };
      const listener = (table: any[], peer: { principal: unknown }) => {
        if (!mount.active || mounted !== mount || !requested(config)) return;
        try {
          const rows = table.filter(row => row?.kind === 'global' && row.name === '__DSH_BOOT__');
          if (rows.length !== 1 || table.some(row => row?.kind === 'global' && row.name === PAGE_DESCRIPTOR)) throw new Error('unsupported-native-boot-table');
          const sourceGraph = graphOf(rows[0].value);
          // The owner and other peers may receive different synced config. Verify
          // this peer's projection; clone the admitted row without substituting graph().
          if (!peer?.principal || !isDeepStrictEqual(sourceGraph, native.graphFor(peer.principal))) throw new Error('foreign-native-boot-graph');
          const generation = ensureGeneration(sourceGraph);
          const graphCopy = structuredClone(sourceGraph);
          for (const entry of graphCopy.entries) if (TARGETS.has(entry.id)) entry.url = generation.references.get(entry.url)!;
          for (const batch of graphCopy.batches) if (batch.entries.some(id => TARGETS.has(id))) batch.url = generation.references.get(batch.url)!;
          const next = table.map(row => {
            if (row === rows[0]) return { ...row, value: graphCopy };
            if ((row?.kind === 'script-preload' || row?.kind === 'script-src') && generation.references.has(row.src)) return { ...row, src: generation.references.get(row.src) };
            return row;
          });
          next.push({ kind: 'global', name: PAGE_DESCRIPTOR, value: Object.freeze({ protocol: PROTOCOL, epoch: generation.epoch, proofUrl: (PREFIX + '/' + generation.epoch + '/proof').slice(1), targets: Object.freeze(generation.artifacts.map(artifact => artifact.id)) }) });
          // JSON rendering loses server Object.freeze; finalize only our own metadata in the page realm.
          next.push({ kind: 'script', placement: 'head', text: '(()=>{const key=' + JSON.stringify(PAGE_DESCRIPTOR) + ';const page=globalThis[key];Object.freeze(page.targets);Object.freeze(page);Object.defineProperty(globalThis,key,{value:page,writable:false,configurable:false});})()' });
          table.splice(0, table.length, ...next);
        } catch { mount.source = undefined; unavailable(state, 'unsupported-native-boot-or-host-zone-needs-full-reload'); throw new Error('host-timezone: protected boot unavailable; full reload required'); }
      };
      // Disposers are idempotently wrapped: repeat cleanup cannot remove a later foreign owner.
      const releases: (() => void)[] = [];
      let released = false;
      const release = () => { if (!released) { released = true; for (const dispose of releases.reverse()) dispose(); } };
      try {
        releases.push(server.register({ kind: 'prefix', path: PREFIX, resource }));
        releases.push(server.register({ kind: 'exact', path: '/plugins/', auth: 'anonymous', resource: (request: Request) => {
          if (!mount.active || mounted !== mount || !requested(config)) return Promise.resolve(reply(503));
          const url = new URL(request.url);
          if (HOST_TIMEZONE_TARGET_IDS.some(id => url.search.includes(id + '/'))) return Promise.resolve(reply(503));
          return native.fetchBundle(request);
        } }));
        releases.push(c.on('webserver/index-inject', listener));
        const changed = (force: boolean) => {
          if (!mount.active || mounted !== mount || !requested(config)) return;
          try {
            const graph = graphOf(native.graph());
            if (force || mount.source?.stamp !== targetStamp(native, graph)) ensureGeneration(graph, true);
          } catch {
            mount.source = undefined;
            unavailable(state, 'native-target-lifecycle-changed-needs-full-reload');
          }
        };
        releases.push(native.onGraphChanged(() => changed(false)));
        releases.push(native.onRebuilt(id => { if (TARGETS.has(id)) changed(true); }));
      } catch (error) { release(); throw error; }
      close = () => { mount.active = false; mount.source = undefined; release(); };
      ctx.effect(() => () => { if (mounted === mount) close?.(); else release(); });
      mount.active = true; mounted = mount;
      ready(mount.source);
    } catch (error) {
      if (live && ticket === revision) unavailable(state, error instanceof Error && error.message === 'unsupported-native-host-timezone-realm'
        ? 'unsupported-native-script-isolation' : 'unsupported-native-artifact-host-zone-or-route-owner');
    }
  };
  c.on('loader/volatile-update', refresh);
  await refresh();
}
