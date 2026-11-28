/** Read-only proof of this exact tool in the assembly’s native routing root. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { symbols, type Context } from '@deepseek-ai/cordis';
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';

const VERSION = '0.2.3-alpha.3';
const fingerprints = {
  'dsh-tools': 'e380e48e4c7bf1a73a969b683dc37050f73522810b1a937bdf00c3bc1f2f1925',
  'dsh-tool-registry-ptc': '0a3856b14f43017b12e569c16a47c8f30aa066e5f5e57378bf623f66a7f1ee17',
} as const;
type Scope = AssembleContext['scope'];
type Step = AssembleContext['toolStep'];
interface PtcRoot {
  bindings(scope: Scope, step?: Step): readonly ToolDefinition[];
  declaredBy(step: Step): boolean;
}
interface RootProof {
  select(receiver: object, scope: Scope): unknown;
  bindings(root: unknown, scope: Scope, step?: Step): readonly ToolDefinition[] | undefined;
}

function verifyPtcProof(ctx: Context): RootProof | undefined {
  const local = createRequire(import.meta.url);
  const requireHost = createRequire(ctx.get('profileContext')?.installAnchor ?? local.resolve('@deepseek-ai/dsh/package.json'));
  function load(name: keyof typeof fingerprints) {
    const id = '@deepseek-ai/' + name;
    const manifest = requireHost(id + '/package.json');
    const hash = createHash('sha256').update(readFileSync(requireHost.resolve(id))).digest('hex');
    if (manifest.name !== id || manifest.version !== VERSION || hash !== fingerprints[name]) throw new Error('unverified tool registry bytes');
    return requireHost(id);
  }
  const { ToolsService } = load('dsh-tools');
  const { PtcToolRegistry } = load('dsh-tool-registry-ptc');
  const { selectRoot } = ToolsService.prototype;
  const { bindings, declaredBy, get, getAll } = PtcToolRegistry.prototype;
  if (typeof selectRoot !== 'function' || typeof bindings !== 'function' || typeof declaredBy !== 'function') return undefined;
  return {
    select: (receiver, scope) => receiver instanceof ToolsService && (receiver as { selectRoot?: unknown }).selectRoot === selectRoot
      ? Reflect.apply(selectRoot, receiver, [scope]) : undefined,
    bindings: (root, scope, step) => {
      if (!root || Object.getPrototypeOf(root) !== PtcToolRegistry.prototype) return undefined;
      const ptc = root as PtcRoot & { get: unknown; getAll: unknown };
      if (ptc.get !== get || ptc.getAll !== getAll) return undefined;
      if (ptc.bindings !== bindings || ptc.declaredBy !== declaredBy || step && !declaredBy.call(ptc, step)) return undefined;
      return bindings.call(ptc, scope, step);
    },
  };
}

/** The public root face proves direct declarations but cannot list program bindings.
 * Use one exact-artifact read of the selected root for stock PTC only; never
 * intercept or dispatch a tool, and do not advertise an unknown root’s binding. */
export function toolAdmission(ctx: Context): (context: AssembleContext, tool: ToolDefinition) => boolean {
  let proof: RootProof | undefined;
  let checked = false;
  return (context, tool) => {
    const scope = context.scope ?? context.agent;
    const step = context.toolStep;
    if (context.agent !== undefined && scope !== context.agent || step && step.agent !== scope) return false;
    try {
      const tools = ctx.tools;
      if (tools.get(tool.name, scope) === tool) return step?.declares(tool) ?? true;
      if (!checked) { checked = true; proof = verifyPtcProof(ctx); }
      if (!proof) return false;
      const raw = (tools as unknown as Record<symbol, object>)[symbols.original] ?? tools;
      const selected = proof.select(raw, scope);
      // A declaration can later be withdrawn. Both the captured and current
      // exact definitions must be the one we are advertising.
      return proof.bindings(selected, scope, step)?.includes(tool) === true
        && proof.bindings(selected, scope)?.includes(tool) === true;
    } catch { return false; }
  };
}
