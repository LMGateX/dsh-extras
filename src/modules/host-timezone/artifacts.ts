/** Exact 0.4.0-alpha.2 served-artifact adapter. Native files and global browser APIs stay untouched. */
import { createHash } from 'node:crypto';

export const HOST_TIMEZONE_TARGET_IDS = [
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-client-ui-schedule',
] as const;

export interface ArtifactPatch {
  readonly before: string;
  readonly after: string;
}

export interface PreparedArtifact {
  readonly id: string;
  readonly patches: readonly ArtifactPatch[];
}

const SESSION_SAMPLER = 'function resolvedClientTimeZone(){const timeZone=new Intl.DateTimeFormat().resolvedOptions().timeZone;if(typeof timeZone!==`string`||timeZone.length===0)throw new Error(`browser time zone is unavailable`);return timeZone}';

const SCHEDULE_DEFAULT = "function defaultTiming(){const date=new Date(Date.now()+60*6e4);const start=`${new Date(date.getTime()-date.getTimezoneOffset()*6e4).toISOString().slice(0,16)}:00`;const day=Number(start.slice(8,10));const weekday=(new Date(`${start.slice(0,10)}T00:00:00Z`).getUTCDay()+6)%7+1;return{frequency:`once`,interval:`1`,start,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,rrule:``,weekdays:[weekday],monthDay:day,dailyTime:start.slice(11,16)}}";

function requireSingleAnchor(body: string, anchor: string): void {
  if (!anchor || body.split(anchor).length !== 2) {
    throw new Error('host-timezone: expected exactly one artifact anchor');
  }
}

function requireHostTimeZone(timeZone: string): void {
  try {
    if (typeof timeZone !== 'string' || timeZone.length > 128
      || !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/u.test(timeZone)) throw new Error();
    // Explicit input validation only: never sample this runtime's default zone.
    new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions();
  } catch {
    throw new Error('host-timezone: host time zone is unavailable');
  }
}

export interface VerifiedArtifact {
  readonly id: string;
  readonly source: string;
  readonly fingerprint: string;
  prepare(timeZone: string, sourceEpoch: string): PreparedArtifact;
}

export function verifySourceIdentity(timeZone: string, sourceEpoch: string): void {
  requireHostTimeZone(timeZone);
  if (typeof sourceEpoch !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/u.test(sourceEpoch)) throw new Error('host-timezone: source epoch is unavailable');
}

const SESSION_MARKER = 'exports.createSessionControlStream=createSessionControlStream;exports.inject=inject;exports.scopeOf=scopeOf;return module.exports';
const SCHEDULE_MARKER = 'SessionScheduleHover))})}exports.apply=apply;exports.inject=inject;return module.exports';

/** Verify fresh native bytes and both anchors without constructing a replacement. */
export function verifyArtifact(id: string, source: string, version: string): VerifiedArtifact {
  if (version !== '0.4.0-alpha.2') throw new Error('host-timezone: unsupported native version');
  const isSession = id === HOST_TIMEZONE_TARGET_IDS[0];
  if (!isSession && id !== HOST_TIMEZONE_TARGET_IDS[1]) throw new Error('host-timezone: unsupported native artifact');
  const expected = isSession
    ? 'fb4c040aaafa8a0105655cf23a030e021862918c732f175a82e5026b97d01600'
    : '704ccae033687f526cce36c5f058a3b1d85069c35ef4e749274bc04641b4bc30';
  const fingerprint = createHash('sha256').update(source, 'utf8').digest('hex');
  if (fingerprint !== expected) {
    throw new Error('host-timezone: native artifact fingerprint mismatch');
  }
  requireSingleAnchor(source, isSession ? SESSION_SAMPLER : SCHEDULE_DEFAULT);
  requireSingleAnchor(source, isSession ? SESSION_MARKER : SCHEDULE_MARKER);
  return Object.freeze({
    id, source, fingerprint,
    prepare: (zone: string, epoch: string) => buildPatches(id, zone, epoch),
  });
}

/** Only the immutable generation needs replacement text, never a proof request. */
function buildPatches(id: string, timeZone: string, sourceEpoch: string): PreparedArtifact {
  verifySourceIdentity(timeZone, sourceEpoch);
  const isSession = id === HOST_TIMEZONE_TARGET_IDS[0];
  const before = isSession ? SESSION_SAMPLER : SCHEDULE_DEFAULT;
  const markerBefore = isSession ? SESSION_MARKER : SCHEDULE_MARKER;
  const zone = JSON.stringify(timeZone);
  const after = isSession
    ? 'function resolvedClientTimeZone(){return ' + zone + '}'
    : 'function defaultTiming(){const timeZone=' + zone + ';const start=startInZone(timeZone,Date.now()+3600000).slice(0,16)+":00";const day=Number(start.slice(8,10));const weekday=(new Date(`${start.slice(0,10)}T00:00:00Z`).getUTCDay()+6)%7+1;return{frequency:`once`,interval:`1`,start,timeZone,rrule:``,weekdays:[weekday],monthDay:day,dailyTime:start.slice(11,16)}}';
  const markerValue = JSON.stringify({ protocol: 'dsh-extras.host-timezone.v1', epoch: sourceEpoch });
  const markerAfter = markerBefore.replace('return module.exports', 'Object.defineProperty(exports,"__dshExtrasHostTimezoneSource",{value:Object.freeze(' + markerValue + ')});return module.exports');
  return Object.freeze({ id, patches: Object.freeze([Object.freeze({ before, after }), Object.freeze({ before: markerBefore, after: markerAfter })]) });
}

export function prepareArtifact(id: string, source: string, version: string, timeZone: string, sourceEpoch: string): PreparedArtifact {
  return verifyArtifact(id, source, version).prepare(timeZone, sourceEpoch);
}

/** Apply exact anchors to a native single-entry or combo body; absent/duplicate anchors fail closed. */
export function applyArtifactPatches(body: string, prepareds: readonly PreparedArtifact[]): string {
  for (const prepared of prepareds) {
    for (const patch of prepared.patches) requireSingleAnchor(body, patch.before);
  }
  let result = body;
  for (const prepared of prepareds) {
    for (const patch of prepared.patches) {
      requireSingleAnchor(result, patch.before);
      result = result.replace(patch.before, () => patch.after);
    }
  }
  return result;
}
