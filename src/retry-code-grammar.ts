/** Inert retry config grammar shared by migration admission and selected editors. */
export const upstreamCodePattern = /^[^:\s"'`\u0000-\u001f\u007f](?:[^:"'`\u0000-\u001f\u007f]*[^:\s"'`\u0000-\u001f\u007f])?$/u;
export const dshCodePattern = /^[^:\s"'`\p{Cc}]+$/u;
