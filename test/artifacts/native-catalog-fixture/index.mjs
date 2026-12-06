import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const name = 'extras-artifact-catalog-fixture';
export const inject = ['llm'];

/** Seed the real Web model controller through its LLM registry, without any provider I/O. */
export function apply(ctx, { provider, model, effort }) {
  const info = { provider, id: model, name: 'Offline fixture model' };
  const adapter = new class extends LlmAdapter {
    async listModels() { return [info]; }
    async resolveModel(route, id) {
      if (route !== provider || id !== model) return super.resolveModel(route, id);
      return { ...info, reasoning: { efforts: [effort] } };
    }
    async *stream() { throw new Error('The offline catalog fixture cannot dispatch model requests'); }
  }();
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter));
}
