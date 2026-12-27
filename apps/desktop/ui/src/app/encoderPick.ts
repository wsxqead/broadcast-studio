/** Choice from a local encoder trial: ran, skipped nothing; a hardware encoder before x264. */
export function pickEncoder(
  results: readonly { id: string; ok: boolean; frames: number; skippedFrames: number }[],
  encoders: readonly { id: string; kind: string }[],
): string | null {
  const clean = results.filter((r) => r.ok && r.frames > 0 && r.skippedFrames === 0);
  const software = (id: string) => encoders.find((e) => e.id === id)?.kind === 'x264';
  return (clean.find((r) => !software(r.id)) ?? clean[0])?.id ?? null;
}
