/** Read-only proof of this exact tool in the assembly’s native routing root. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { symbols, type Context } from '@deepseek-ai/cordis';
import type { AssembleContext, PromptSection } from '@deepseek-ai/dsh-system-prompt';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';

const VERSION = '0.2.3-alpha.3';
const fingerprints = {
  'dsh-tools': 'e380e48e4c7bf1a73a969b683dc37050f73522810b1a937bdf00c3bc1f2f1925',
  'dsh-tool-registry-ptc': '0a3856b14f43017b12e569c16a47c8f30aa066e5f5e57378bf623f66a7f1ee17',
} as const;
type Scope = AssembleContext['scope'];
type Step = AssembleContext['toolStep'];
interface PtcRoot {
  bindings(scope: Scope): readonly ToolDefinition[];
  declaredBy(step: Step): boolean;
}
interface RootProof {
  select(receiver: object, scope: Scope): unknown;
  admits(root: unknown, scope: Scope, step: Step, tool: ToolDefinition): boolean;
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
    admits: (root, scope, step, tool) => {
      if (!root || Object.getPrototypeOf(root) !== PtcToolRegistry.prototype) return false;
      const ptc = root as PtcRoot & { get: unknown; getAll: unknown };
      if (ptc.get !== get || ptc.getAll !== getAll || ptc.bindings !== bindings || ptc.declaredBy !== declaredBy) return false;
      if (step !== undefined) {
        if (declaredBy.call(ptc, step) !== true) return false;
        // Passing the step to bindings() would create the native snapshot.
        // Only the SDK or program dispatch may choose its binding membership.
        const pinned = Object.getOwnPropertyDescriptor(ptc, 'stepBindings')?.value;
        if (!(pinned instanceof WeakMap) || Object.getPrototypeOf(pinned) !== WeakMap.prototype) return false;
        const declared = WeakMap.prototype.get.call(pinned, step);
        if (!(declared instanceof Map) || Object.getPrototypeOf(declared) !== Map.prototype
          || Map.prototype.get.call(declared, tool.name) !== tool) return false;
      }
      // Even a declared binding may have been withdrawn. A scope-only lookup
      // observes current membership without consulting or changing a snapshot.
      return (bindings.call(ptc, scope) as readonly ToolDefinition[]).includes(tool);
    },
  };
}

const declares = ToolStep.prototype.declares;
function scopeOf(context: AssembleContext): { scope: Scope; step: Step } | undefined {
  const scope = context.scope ?? context.agent;
  const step = context.toolStep;
  if (context.agent !== undefined && scope !== context.agent) return undefined;
  // Native step-backed schema providers select by the explicit scope, not by
  // the optional Agent field used in older diagnostic previews.
  if (step !== undefined && (!(step instanceof ToolStep) || Object.getPrototypeOf(step) !== ToolStep.prototype
    || step.declares !== declares || step.agent !== context.scope)) return undefined;
  return { scope, step };
}

/** Observe declarations without changing native root selection or step capture. */
export function toolAdmission(ctx: Context) {
  let proof: RootProof | undefined;
  let checked = false;
  const direct = (scope: Scope, step: Step, tool: ToolDefinition): boolean =>
    ctx.tools.get(tool.name, scope) === tool && (step === undefined || declares.call(step, tool) === true);
  const ptc = (scope: Scope, step: Step, tool: ToolDefinition): boolean => {
    if (!checked) { checked = true; proof = verifyPtcProof(ctx); }
    if (!proof) return false;
    const tools = ctx.tools;
    const raw = (tools as unknown as Record<symbol, object>)[symbols.original] ?? tools;
    return proof.admits(proof.select(raw, scope), scope, step, tool);
  };
  const allows = (context: AssembleContext, tool: ToolDefinition): boolean => {
    try {
      const value = scopeOf(context);
      return !!value && (direct(value.scope, value.step, tool) || ptc(value.scope, value.step, tool));
    } catch { return false; }
  };

  /** Keep the original section name/order. Only step-backed PTC guidance
   * defers to the native assembly waterfall, after the SDK can pin its map. */
  const guidance = (section: PromptSection & { text: string }, tool: ToolDefinition): (() => void) => {
    // Invocation bookkeeping is only plugin-local. If a context is concurrently
    // reused before the waterfall can consume it, refuse both pending observations.
    const pending = new WeakMap<AssembleContext, boolean>();
    let live = true;
    const off = typeof ctx.on === 'function' ? ctx.on('system-prompt/assemble', (assembly, context, next) => {
      const owned = pending.get(context);
      pending.delete(context);
      if (owned !== true) return next();
      const matches = (row: typeof assembly.sections[number]) => row.name === section.name && row.order === section.order
        && row.interpolate === section.interpolate && row.text === '' && !row.retire && !row.complete;
      const placeholders = assembly.sections.filter(matches);
      if (placeholders.length !== 1) return next();
      const placeholder = placeholders[0]!;
      return next().then(result => {
        if (!live || !matches(placeholder) || !result.sections.includes(placeholder)
          || result.sections.filter(row => row.name === section.name).length !== 1) return result;
        try {
          const value = scopeOf(context);
          if (!value?.step || !ptc(value.scope, value.step, tool)) return result;
          return { ...result, sections: result.sections.map(row => row === placeholder ? { ...row, text: section.text } : row) };
        } catch { return result; }
      });
    }, { prepend: true }) : undefined;
    let dispose: (() => void) | undefined;
    try {
      dispose = ctx.systemPrompt.section({ ...section, text: context => {
        if (!live) return '';
        try {
          const value = scopeOf(context);
          if (!value) return '';
          if (value.step === undefined) return allows(context, tool) ? section.text : '';
          if (direct(value.scope, value.step, tool)) return section.text;
          if (off) pending.set(context, !pending.has(context));
        } catch { /* Unrecognized admission must not advertise guidance. */ }
        return '';
      } });
    } catch (error) { off?.(); throw error; }
    return () => { live = false; off?.(); dispose?.(); };
  };
  return { allows, guidance };
}
