import type { Context } from '@deepseek-ai/cordis';
import type { NativeDiscoveryFacade } from './discovery.ts';
/** Public migration seam. Native lifecycle is observed, never entered recursively. */
export { MODULE_IDS, LEGACY_MODULE_IDS } from '../types.ts';
import type { ModuleId, LegacyModuleId, LegacyAdoptionReceipt } from '../types.ts';
export type { ModuleId, LegacyModuleId } from '../types.ts';
export type Values = Record<string, unknown>;
export interface Distribution { rowId: string; packageName?: string; moduleIds: readonly ModuleId[]; validateModule?: (id: ModuleId, value: Values) => void }
export interface ProfileFacts {
  dir: string; patchPath: string; installAnchor: string; home: string; name?: string;
  /** Native launcher order. An explicit [] means no overlays; omission is unknown, not writable. */
  overlayPaths: readonly string[];
}
export interface LauncherOverlayInput { path: string; hash: string }
export interface LoaderEntry { id: string; options: { id: string; name: string; config?: unknown; disabled?: unknown; group?: unknown }; disabled?: boolean; fiber?: { state?: number; inertia?: Promise<unknown>; effectiveConfig?: unknown; ctx?: Context }; moduleNamespace?: { apply?: unknown }; parent?: unknown }
export interface NativeMigrationHost {
  profileContext: ProfileFacts;
  nativeMigration?: NativeDiscoveryFacade;
  loader: { entries(): Iterable<LoaderEntry> };
  get?(name: string): unknown;
  on?(event: string, listener: () => void): () => void;
  /** Native post-reconciliation acknowledgment, never inferred from missing entries. */
  handoverAcknowledged?(id: ModuleId, source: Source): boolean;
  /** Optional direct view of the running root module configuration (volatile refs unwrapped). */
  moduleConfig?(id: ModuleId): Values | undefined;
  /** Authoritative live scalar when provided. Unknown is not a grant or a request for Loader fallback. */
  moduleEnabled?(id: ModuleId): boolean | undefined;
  /** Internal journal-backed handoff, outside the profile writer lock; never part of status JSON. */
  onLegacyAdopted?(id: ModuleId, acceptedModuleConfig: Values, receipt: LegacyAdoptionReceipt): unknown;
  appReady?: { onReady(listener: () => void): () => void };
  logger?: { warn(...args: unknown[]): void; debug?(...args: unknown[]): void };
  /** Fail closed if a nonstandard startup owner cannot be excluded. */
  startupOwner?: string | null;
  /** Actual host realm, absent in offline CLI. Never fabricated from profile rows. */
  continuationContext?: Context;
  /** Loaded distribution identity, only for the exact active Loader fiber. */
  runningDistribution?(): { name: string; version: string; packageDir: string; lookupDir: string } | undefined;
}
export interface NativeDriverDelta { rowId: string; moduleName: string; restored: Values }
export interface Source {
  /** Canonical package supplying the row, distinct from the selected bundle lookup. */
  resolvedPackageDir?: string;
  nativeDriverDelta?: NativeDriverDelta; moduleId: LegacyModuleId; packageName: string; moduleName?: string; bundleName?: string; version?: string; rowId?: string; raw: Values; effective: Values; disabled: boolean; active: boolean; bundleSelected: boolean; problem?: string }
export interface Discovery {
  /** Canonical package that supplies the verified writable target row. */
  targetPackageDir?: string;
  /** Verified pending disk generation, never a grant to mount or write. */
  stagedUpgrade?: PendingUpgrade & { runningDir: string };
  /** Detached package routes of composed rows, used to fence prospective recovery. */
  rowPackages?: Record<string, string | null>;
  goalOwner?: { verified: boolean; stockActive: boolean; reason?: string };
  profileId: string; profile: ProfileFacts; revision: string; manifest: Values; patchText: string; manifestText: string;
  moduleProblems?: Partial<Record<ModuleId, string[]>>;
  /** Detached immutable input evidence, including absent optional files. */
  inputFiles?: { path: string; hash: string | null }[];
  environmentIdentity?: string;
  /** Required for replay: absolute Native argv paths and exact content hashes, in order. */
  launcherOverlays?: readonly LauncherOverlayInput[];
  launcherPatches?: readonly unknown[];
  rows: Values[]; sources: Source[]; target: Distribution; explicit: Partial<Record<ModuleId, Values>>;
  peers: Partial<Record<ModuleId, string[]>>; problems: string[]; legacyMode: boolean;
}
export type Phase = 'pending' | 'fresh' | 'prepared' | 'saved' | 'applied' | 'restart-required' | 'conflict' | 'failed' | 'rolled-back';
export interface Decision { moduleId: ModuleId; phase: Phase; enabled: boolean; config?: Values; source?: Source; reason?: string }
export interface MigrationPlan { profileId: string; revision: string; target: Distribution; legacyMode: boolean; decisions: Decision[]; problems: string[] }
export interface PendingUpgrade { runningVersion: string; installedVersion: string }
export interface ModuleResult { phase: Phase; ready: boolean; enabled: boolean; reason?: string; retainCurrent?: true }
export interface MigrationReport { browserReloadAfter?: number; pendingUpgrade?: PendingUpgrade; schemaVersion: 1; operationId: string; profileId: string; targetRowId: string; modules: Partial<Record<ModuleId, ModuleResult>>; problems: string[] }
export interface MigrationState { modules: Partial<Record<ModuleId, ModuleResult>>; report?: MigrationReport }
export interface MigrationController {
  state(): MigrationState;
  isModuleReady(id: ModuleId): boolean;
  mayRetainCurrent(id: ModuleId): boolean;
  subscribe(listener: (state: MigrationState) => void): () => void;
  settled: Promise<MigrationReport>;
  inspect(): Promise<MigrationPlan>;
  retry(): Promise<MigrationReport>;
  rollback(options: { operationId: string; modules: readonly ModuleId[] }): Promise<MigrationReport>;
  dispose(): void;
}
export interface BootstrapOptions extends Distribution { auto?: boolean; onReport?: (report: MigrationReport) => void }
