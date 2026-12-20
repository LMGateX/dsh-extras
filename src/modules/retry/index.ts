// Adapted from dsh-stream-retry; original MIT license retained in NOTICE.txt.
/**
 * Configurable stream interruption classification for the built-in DSH request
 * retry. Extras classifies and optionally contributes context: the official
 * `@deepseek-ai/dsh-llm-retry` plugin still owns budgets, backoff, cancellation,
 * and durable retry events.
 * @module dsh-stream-retry
 */
export {mountRetrySettings} from './settings.ts';
import {mountRetrySettings} from './settings.ts';
import {mountRequestRecovery} from './recovery.ts';

/** Management remains editable while native execution requires current module admission. */
export function mountSettings(ctx:Context,distribution:string,isActive:()=>boolean=()=>false):void {
  mountRetrySettings(ctx,distribution);
  mountRequestRecovery(ctx,distribution,isActive);
}
import Schema from '@deepseek-ai/schemastery';
import type { Context } from '@deepseek-ai/cordis';
// Side-effect type import: declares `ctx.llm` and the `llm/stream` event on Context.
import type { LlmFailure } from '@deepseek-ai/dsh-llm';
import type { FeatureAdmission } from '../../types.ts';
import { mountRetryRefresh } from './refresh.ts';
import { dshCodePattern, upstreamCodePattern } from '../../retry-code-grammar.ts';
import { effectiveRefreshMode, refreshModes, type RefreshMode } from '../../retry-refresh-mode.ts';
import { findErrorCode, type FailureFact } from './matcher.ts';
import type { Volatile } from './types.ts';
import { chunkIsVisible } from './visibility.ts';

/** Cordis plugin name used by loader diagnostics. */
export const name = 'extras-retry';

/** The classification seam requires the LLM service. */
export const inject = ['llm'];

/** User-editable configuration; each array replaces the schema default entirely. */
export interface Config {
  /** Upstream identifiers to reclassify as TRANSPORT. */
  errorCodes: Volatile<readonly string[]> | readonly string[];
  /** Provider routes to act on; empty means every route in this process. */
  providers: Volatile<readonly string[]> | readonly string[];
  /** Reclassify a completed response with no visible content as EMPTY_RESPONSE. */
  retryEmptyResponse: Volatile<boolean> | boolean;
  refreshTimeOnRetry: Volatile<boolean> | boolean;
  refreshMode: Volatile<RefreshMode> | RefreshMode;
  refreshErrorCodes: Volatile<readonly string[]> | readonly string[];
  refreshUpstreamCodes: Volatile<readonly string[]> | readonly string[];
}

const identifier = Schema.string()
  .min(1)
  .max(200)
  .pattern(upstreamCodePattern);
const provider = Schema.string().min(1).max(200).pattern(/^\S+$/u);

/** Read a live configuration reference without caching its snapshot. */
function readLive<T>(field: Volatile<T> | T): T {
  const read = (field as Volatile<T> | undefined)?.get;
  return typeof read === 'function' ? (read.call(field) as T) : (field as T);
}

/**
 * Live plugin configuration. Arrays are volatile so a saved settings change applies
 * to the next terminal failure without remounting this plugin.
 */
export const Config = Schema.object({
  errorCodes: Schema.array(identifier)
    .max(100)
    .description('可重试的上游错误标识。区分大小写、完整字面匹配；不要填写冒号后的描述。可增删预设；空列表关闭兼容映射。')
    .default(['upstream_stream_read_error', 'stream_timeout', 'stream error'])
    .volatile(),
  providers: Schema.array(provider)
    .max(100)
    .description('生效的 provider 路由，精确匹配。空列表表示所有同进程 provider；不支持通配符。')
    .default([])
    .volatile(),
  retryEmptyResponse: Schema.boolean()
    .description('模型正常结束但没有任何可见内容（只有思考或空白文本、没有工具调用）时，改判为 EMPTY_RESPONSE，交给 DSH 官方重试。')
    .default(true)
    .volatile(),
  refreshTimeOnRetry: Schema.boolean().default(false).volatile(),
  refreshMode: Schema.union([...refreshModes]).default('inherit').volatile(),
  refreshErrorCodes: Schema.array(Schema.string().min(1).max(200).pattern(dshCodePattern)).max(100).default(['EMPTY_RESPONSE']).volatile(),
  refreshUpstreamCodes: Schema.array(identifier).max(100).default([]).volatile(),
});

/** Observe native retries without making any retry decisions. */
export function apply(ctx: Context, config: Config, admits?: FeatureAdmission): void {
  let active = true;
  ctx.effect(() => () => { active = false; }, 'stream-retry: stop captured classifiers');
  const refresh = mountRetryRefresh(ctx, () => ({
    mode: (() => {
      const configured = readLive(config.refreshMode) ?? 'inherit';
      if (admits && !admits('refreshMode', configured)) return 'off';
      const legacy = readLive(config.refreshTimeOnRetry);
      return effectiveRefreshMode(configured, legacy === true && (admits?.('refreshTimeOnRetry', true) ?? true));
    })(),
    providers: readLive(config.providers),
    codes: readLive(config.refreshErrorCodes),
    upstream: readLive(config.refreshUpstreamCodes),
    mappings: readLive(config.errorCodes),
  }));
  ctx.on('llm/stream', async function* (options, next) {
    const attempt = refresh.begin(options);
    // Visible content is a property of the whole stream, so the tracker spans
    // chunks; it is one boolean and never buffers or joins text.
    let visible = false;
    for await (const chunk of next()) {
      if (!visible && chunkIsVisible(chunk)) visible = true;
      if (!active || options.signal?.aborted || chunk.type !== 'finish') {
        yield chunk;
        continue;
      }
      const providers = readLive(config.providers);
      if (providers.length > 0 && !providers.includes(options.provider)) {
        // Classification is scoped now; refresh admission is read after native
        // backoff and may include this route by then. Record only native errors.
        if (attempt && chunk.reason.kind === 'error') attempt.failure = chunk.reason.failure;
        yield chunk;
        continue;
      }
      if (chunk.reason.kind === 'stop') {
        if (visible || readLive(config.retryEmptyResponse) === false) {
          yield chunk;
          continue;
        }
        ctx.logger.info('stream-retry: provider=%s empty completion classified=EMPTY_RESPONSE', options.provider);
        const failure: LlmFailure = {
          code: 'EMPTY_RESPONSE', message: 'provider returned a completed response with no visible content',
        };
        if (attempt) attempt.failure = failure;
        yield {
          ...chunk,
          reason: {
            kind: 'error',
            failure,
          },
        };
        continue;
      }
      if (chunk.reason.kind !== 'error') {
        yield chunk;
        continue;
      }
      const failure = chunk.reason.failure as FailureFact;
      const matched = findErrorCode(failure, readLive(config.errorCodes));
      if (matched === undefined) {
        if (attempt) attempt.failure = failure;
        yield chunk;
        continue;
      }
      ctx.logger.info(
        'stream-retry: provider=%s originalCode=%s matchedCode=%s classified=TRANSPORT',
        options.provider,
        failure.code,
        matched,
      );
      const classified = { ...failure, code: 'TRANSPORT' };
      if (attempt) { attempt.failure = classified; attempt.upstream = matched; }
      yield { ...chunk, reason: { ...chunk.reason, failure: classified } };
    }
  });
}
