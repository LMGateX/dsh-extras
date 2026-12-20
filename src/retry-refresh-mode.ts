export const refreshModes = ['inherit', 'off', 'time', 'compact'] as const;
export type RefreshMode = typeof refreshModes[number];
export type EffectiveRefreshMode = Exclude<RefreshMode, 'inherit'>;

/** Preserve deployed configurations without writing legacy settings or enabling compaction implicitly. */
export function effectiveRefreshMode(mode: unknown, legacy: unknown): EffectiveRefreshMode {
  if (mode === 'time' || mode === 'compact') return mode;
  if (mode === undefined || mode === 'inherit') return legacy === true ? 'time' : 'off';
  return 'off';
}
