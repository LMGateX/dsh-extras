// Adapted from dsh-stream-retry; original MIT license retained in NOTICE.txt.
/**
 * Classification of one normalized model-request failure. The public seam is the
 * plugin's llm/stream hook; this module owns only the matching rules.
 * @module dsh-stream-retry/matcher
 */
import { LLM_FAILURE_CODES, RETRY_CODE_CHOICES } from '@deepseek-ai/dsh-llm';

/** Serialized failure facts attached to a terminal error finish chunk. */
export interface FailureFact {
  /** Stable provider-neutral machine-routing code. */
  code: string;
  /** Human-readable provider or transport failure text. */
  message: string;
  /** HTTP status returned by the provider, when available. */
  status?: number;
}

/** Generic carriers, including closed streams with an explicit vendor marker.
 * Plain STREAM_CLOSED and every other specific native failure stay native.
 */
const CARRIERS = new Set(['PI_AI_ERROR', 'UNKNOWN', 'STREAM_CLOSED']);

/** Failures that stay permanent even when their text carries a retryable marker. */
const PROTECTED = new Set([
  'INVARIANT', 'INVALID_API_KEY',
  'AUTHENTICATION_ERROR', 'PERMISSION_DENIED', 'INSUFFICIENT_QUOTA',
  'QUOTA_EXCEEDED', 'INVALID_REQUEST_ERROR', 'CONTEXT_LENGTH_EXCEEDED',
  'BILLING_HARD_LIMIT_REACHED',
]);

/** Known native failures retain their identity and native retry eligibility. */
const isNative = (code: string): boolean => Object.hasOwn(LLM_FAILURE_CODES, code) || /^HTTP_\d{3}$/.test(code);

/** Client errors are permanent except timeout and rate-limit statuses. */
const RETRYABLE_STATUS = new Set([408, 429]);

const REFRESH_NATIVE = new Set<string>(RETRY_CODE_CHOICES.filter(code => code !== 'QUOTA'));

/** The opt-in list cannot override explicit permanent/native errors. */
export function allowsRefresh(failure: FailureFact): boolean {
  if (failure.status !== undefined && failure.status >= 400 && failure.status < 500 && !RETRYABLE_STATUS.has(failure.status)) return false;
  const code = failure.code.toUpperCase();
  if (PROTECTED.has(code)) return false;
  if (code === 'PI_AI_ERROR' || code === 'UNKNOWN') {
    // These native carriers alone cannot establish whether the cause is permanent.
    const status = failure.status;
    return status !== undefined && (RETRYABLE_STATUS.has(status) || status >= 500 && status < 600);
  }
  if (/^HTTP_\d{3}$/u.test(code)) {
    const status = Number(code.slice(5));
    return RETRYABLE_STATUS.has(status) || status >= 500 && status < 600;
  }
  return !isNative(code) || REFRESH_NATIVE.has(code);
}

const isRecognized = (code: string): boolean => {
  const upper = code.toUpperCase();
  return PROTECTED.has(upper) || isNative(upper);
};

/** Trim only horizontal padding; never normalize inside an identifier. */
const trimHorizontal = (text: string): string => text.replace(/^[ \t]+|[ \t]+$/g, '');

/**
 * Decide whether one terminal failure carries a configured upstream identifier.
 * Matches a structured code first, then the two known outer message formats, and
 * never searches the descriptive text after the code.
 * @param failure - normalized failure facts from the terminal finish chunk.
 * @param errorCodes - configured identifiers, matched case-sensitively.
 * @returns the matched identifier, or undefined to leave the failure unchanged.
 */
export function findErrorCode(failure: FailureFact, errorCodes: readonly string[]): string | undefined {
  const carrier = CARRIERS.has(failure.code);
  if (!carrier && isRecognized(failure.code)) return undefined;
  const status = failure.status;
  if (status !== undefined && status >= 400 && status < 500 && !RETRYABLE_STATUS.has(status)) return undefined;
  const allowed = new Set(errorCodes);
  if (!carrier) return allowed.has(failure.code) ? failure.code : undefined;
  const message = trimHorizontal(failure.message);
  if (!isRecognized(message) && allowed.has(message)) return message;
  const outer = message.replace(/^Error Code[ \t]+/, '');
  const colon = outer.indexOf(':');
  if (colon < 0) return undefined;
  const code = trimHorizontal(outer.slice(0, colon));
  return !isRecognized(code) && allowed.has(code) ? code : undefined;
}
