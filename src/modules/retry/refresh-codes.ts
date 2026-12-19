/** Shared host and client grammar for explicitly configured retry identifiers. */
export const upstreamCodePattern = /^[^:\s"'`\u0000-\u001f\u007f](?:[^:"'`\u0000-\u001f\u007f]*[^:\s"'`\u0000-\u001f\u007f])?$/u;
export const dshCodePattern = /^[^:\s"'`\p{Cc}]+$/u;

export function parseRefreshCodes(text: string, kind: 'dsh' | 'upstream'): string[] {
  const pattern = kind === 'dsh' ? dshCodePattern : upstreamCodePattern;
  const codes = new Set<string>();
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    const code = line.replace(/^[ \t]+|[ \t]+$/gu, '');
    if (!code) continue;
    if (code.length > 200 || !pattern.test(code)) throw new TypeError(`Invalid error code at line ${index + 1}`);
    codes.add(code);
    if (codes.size > 100) throw new TypeError(`At most 100 error codes (line ${index + 1})`);
  }
  return [...codes];
}
