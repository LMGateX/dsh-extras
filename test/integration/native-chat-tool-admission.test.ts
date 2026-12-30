/** Stock npm Web profile, native Agent steps, and an offline model adapter. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type {} from '@deepseek-ai/dsh-agent-preset-registry';
import type {} from '@deepseek-ai/dsh-session-title-llm';
import type { GenerateOptions, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm';
import type { SessionId } from '@deepseek-ai/dsh-session';

const worker = '--isolated-stock-profile';
const compact = 'compact_context';
const status = 'context_status';
const guidance = 'Offline fixture: compact_context guidance is visible only when the native root admits it.';

async function checkStockProfile() {
  const root = await realpath(process.cwd());
  assert.ok(basename(root).startsWith('extras-stock-profile-'));
  assert.equal(process.env.TMPDIR, root);
  assert.equal(process.env.HOME, join(root, 'home'));
  assert.equal(process.env.DSH_HOME, join(root, 'dsh'));
  // Refuse a manually invoked or repeated worker targeting an existing DSH home.
  await mkdir(process.env.DSH_HOME);
  globalThis.fetch = async () => { throw new Error('Stock profile test forbids network fetch'); };
  const { INSTALL_ANCHOR, runProfile } = await import('@deepseek-ai/dsh/profile-boot');
  const { createLaunchEnvironmentSnapshot } = await import('@deepseek-ai/dsh-launch-environment');
  const { createUserMessage, LlmAdapter } = await import('@deepseek-ai/dsh-llm');
  const compactContext = await import('../../src/modules/compact-context/index.ts');
  assert.equal(await realpath(INSTALL_ANCHOR), await realpath(new URL('../../node_modules/@deepseek-ai/dsh/package.json', import.meta.url)));
  assert.equal(JSON.parse(await readFile(INSTALL_ANCHOR, 'utf8')).version, '0.4.1-alpha.1');
  const { ctx } = await runProfile({ profile: 'web', patchFiles: [],
    environment: createLaunchEnvironmentSnapshot([]), args: ['--host', '127.0.0.1', '--port', '0', '--no-open'] });
  try {
    await ctx.use(compactContext, { compactTool: true, statusTool: true, guidance: true, guidanceText: guidance }).await();
    assert.ok(ctx.tools.get(compact), 'Extras is registered in the host native root');
    const captures = new Map<SessionId, GenerateOptions[]>();
    const provider = 'extras-offline-chat-test';
    class OfflineModel extends LlmAdapter {
      async resolveModel(provider: string, model: string) {
        return { provider, id: model, name: model, context: { contextWindow: 1_000_000 }, defaultMaxTokens: 100 };
      }
      async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
        assert.ok(options.sessionId);
        const calls = captures.get(options.sessionId);
        assert.ok(calls, 'only fixture Agents may call the model');
        // The stock title generator can run concurrently and is not a turn step.
        if (options.purpose !== 'session-title') calls.push(options);
        // Probe direct admission first, then use the actual PTC binding during the same turn.
        const nested = options.sessionId === 'native-admission-ptc' && calls.length === 2;
        if (options.purpose === undefined && (calls.length === 1 || nested)) {
          const block = { type: 'tool-call', name: nested ? 'run_code' : compact,
            arguments: nested ? JSON.stringify({
              code: 'inspect(await tools.compact_context({}));', description: 'Check native PTC compaction binding',
            }) : '{}', id: (nested ? 'ptc-compact-probe' : 'compact-probe') as ToolCallId } as const;
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments };
          yield { type: 'block-end', index: 0, block };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
        } else {
          const text = options.purpose === 'compaction' ? 'Synthetic checkpoint.' : 'Synthetic reply.';
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text };
          yield { type: 'block-end', index: 0, block: { type: 'text', text } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        }
      }
    }
    ctx.llm.registerAdapter([provider], new OfflineModel());
    assert.equal(ctx.agentPresets.defaultId, 'ptc');
    for (const preset of ['chat', 'standard', 'ptc'] as const) {
      const sessionId = `native-admission-${preset}` as SessionId;
      const calls: GenerateOptions[] = [];
      captures.set(sessionId, calls);
      const handle = await ctx.agents.create({ sessionId, meta: { cwd: process.cwd(), agentPreset: preset },
        agentOptions: { provider, model: 'fixture' },
        setup: async (scope) => assert.equal((await ctx.agentPresets.mount(scope, preset)).id, preset) });
      try {
        const { agent } = handle;
        const isChat = preset === 'chat';
        const direct = preset === 'standard';
        assert.equal(Boolean(ctx.tools.get(compact, agent)), direct, `${preset} native tool lookup`);
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Synthetic admission probe.' }], source: { kind: 'user' } }));
        await agent.whenIdle();
        const probes = preset === 'ptc' ? 2 : 1;
        assert.deepEqual(calls.map(call => call.purpose), preset === 'ptc'
          ? [undefined, undefined, 'compaction', undefined] : [undefined, undefined],
          `${preset} requested a summary only for nested compaction and resumed the turn`);
        const request = calls[0]!;
        const names = request.tools?.map((tool) => tool.name) ?? [];
        if (isChat) {
          assert.ok(names.includes('web_fetch'), 'the stock Chat root declares an enabled tool');
          assert.ok(names.every((name) => name === 'web_fetch' || name === 'web_search'), 'only native allowlisted tools are visible');
        } else if (preset === 'ptc') {
          assert.deepEqual(names, ['run_code'], 'Extras tools are bindings, not additional model tools');
        } else {
          for (const name of [compact, status]) assert.ok(names.includes(name), `Standard declares ${name}`);
        }
        const system = JSON.stringify(request.messages.filter((message) => message.role === 'system'));
        assert.equal(system.includes(guidance), !isChat, `${preset} prompt guidance`);
        if (preset === 'ptc') {
          for (const name of [compact, status]) assert.ok(system.includes(`tools.${name}: (args:`), `PTC SDK declares ${name}`);
        }
        if (isChat) assert.doesNotMatch(system, /compact_context|context_status/);
        const events = agent.session.snapshotEvents();
        assert.equal(events.filter(event => event.type === 'compaction/summary').length, preset === 'ptc' ? 1 : 0);
        const results = events.filter(event => event.type === 'tool/result');
        assert.equal(results.length, probes, `${preset} recorded each native tool result`);
        const { error, message } = results[0]!.data;
        assert.equal(message.toolCallId, 'compact-probe');
        if (!direct) assert.equal(error?.code, 'UNKNOWN_TOOL');
        if (!isChat) {
          const reply = results[probes - 1]!.data.message;
          assert.equal(reply.toolCallId, direct ? 'compact-probe' : 'ptc-compact-probe');
          assert.equal(reply.isError, false);
          assert.match(JSON.stringify(reply.content), direct
            ? /neither the native pressure policy nor the native retained-tail selector produced a safe compaction/
            : /Compacted [1-9]\d* older history items?.*into one checkpoint/);
        }
      } finally { await handle.dispose(); }
    }
  } finally { await ctx.fiber.dispose(); }
}

if (process.argv[2] === worker) {
  await checkStockProfile();
} else {
  test('stock Web declares PTC bindings but only Standard permits direct Extras calls; Chat hides them', async () => {
    // The boot process must not inherit a live profile, credentials, or launcher options.
    const root = await mkdtemp(join(await realpath(tmpdir()), 'extras-stock-profile-'));
    const home = join(root, 'home');
    try {
      await mkdir(home);
      await promisify(execFile)(process.execPath, ['--expose-internals', fileURLToPath(import.meta.url), worker], {
        cwd: root, timeout: 30_000, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home,
          DSH_HOME: join(root, 'dsh'), DSH_TELEMETRY_DISABLED: '1', TMPDIR: root, TMP: root, TEMP: root,
          XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'),
          XDG_CACHE_HOME: join(root, 'cache'), XDG_STATE_HOME: join(root, 'state') },
      }).catch((error) => {
        // Native Web startup prints the disposable entry token to stdout; never echo it.
        throw new Error(`Stock profile worker failed (${error.code ?? error.signal}): ${error.stderr ?? ''}`);
      });
    } finally {
      assert.equal(dirname(root), await realpath(tmpdir()));
      assert.ok(basename(root).startsWith('extras-stock-profile-'));
      await rm(root, { recursive: true, force: true });
    }
  });
}
