/** Read-only metadata from the optional native Cordis Remote namespace. */
export interface NativeModelCatalogSource { load(): Promise<unknown> | undefined; }

export function createNativeModelCatalog(ctx: any): NativeModelCatalogSource {
  let models: { catalog(): Promise<unknown> } | undefined;
  // Cordis traces each Remote namespace independently of the root `remote` service.
  ctx.inject(['remote.models'], (scope: any) => {
    const namespace = scope.get('remote.models');
    models = namespace;
    return () => { if (models === namespace) models = undefined; };
  });
  return { load: () => models?.catalog() };
}
