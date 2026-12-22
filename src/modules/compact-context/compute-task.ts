type Input = Float64Array | { length: number; delta(index: number): number };

/** Carry open calls across slices; never treat a slice boundary as a safe cut. */
export function fold(input: Input, start: number, end: number, { open, balanced }: { open: number; balanced: number }) {
  const local = 'delta' in input;
  for (let i = start; i < end; i++) {
    open += local ? input.delta(i) : input[i]!;
    if (open < 0) return { open, balanced: -1 };
    if (open === 0) balanced = i + 1;
  }
  return { open, balanced };
}

/** Only numeric deltas cross the worker boundary. */
export function compute(input: Input): number {
  return fold(input, 0, input.length, { open: 0, balanced: 0 }).balanced;
}
