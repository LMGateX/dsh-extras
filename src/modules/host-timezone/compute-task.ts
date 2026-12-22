import { createHash } from 'node:crypto';
import { applyArtifactPatches, verifyArtifact, type PreparedArtifact } from './artifacts.ts';

export interface Script { readonly id: string; readonly source: string; readonly version: string }
interface ProofInput { readonly scripts: readonly Script[] }
export type ProofResult = { id: string; fingerprint: string }[];

export interface ComboInput {
  readonly body: string;
  readonly targets: readonly { source: string; prepared: PreparedArtifact }[];
}

export type ComboResult =
  | { failure: 'native-response-fingerprint' | 'target-patch-anchors' }
  | { patched: string; digest: string };

function stripTrailer(source: string): string {
  return source.replace(/(?:\r?\n)?[/][/][#] sourceMappingURL=[^\r\n]*(?:\r?\n)?$/u, '');
}
function nativeBody(source: string): string {
  let result = stripTrailer(source.replace(/(?:\r?\n)?[/][/][#] sourceURL=[^\r\n]*(?:\r?\n)?$/u, ''));
  if (!result.endsWith('\n')) result += '\n';
  return result;
}

/** Plain served scripts only. No native graph, request, live verification object or callback. */
export function compute(input: ProofInput): ProofResult;
export function compute(input: ComboInput): ComboResult;
export function compute(input: ComboInput | ProofInput): ComboResult | ProofResult {
  if ('scripts' in input) {
    return input.scripts.map(({ id, source, version }) => {
      const { fingerprint } = verifyArtifact(id, source, version);
      return { id, fingerprint };
    });
  }
  const { body, targets } = input;
  for (const { source } of targets) {
    const expected = nativeBody(source);
    const offset = body.indexOf(expected);
    if (offset < 0 || body.indexOf(expected, offset + expected.length) >= 0) {
      return { failure: 'native-response-fingerprint' };
    }
  }
  try {
    const patched = stripTrailer(applyArtifactPatches(body, targets.map(target => target.prepared)));
    return { patched, digest: createHash('sha256').update(patched).digest('hex') };
  } catch {
    return { failure: 'target-patch-anchors' };
  }
}
