/**
 * Single-flight runner: at most one `run` at a time. A call that arrives while `run` is
 * working does not start a second one; it marks a single trailing rerun and shares the
 * promise. The rerun starts after the current pass returns.
 */
export function createCoalescedRunner(run: () => Promise<void>): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  let queued = false;

  const loop = async (): Promise<void> => {
    try {
      do {
        queued = false;
        await run();
      } while (queued);
    } finally {
      // Cleared in the same tick as the last `queued` check, so no call can slip in between.
      inFlight = null;
    }
  };

  return () => {
    if (inFlight) {
      queued = true;
      return inFlight;
    }
    inFlight = loop();
    return inFlight;
  };
}
