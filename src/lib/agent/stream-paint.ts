/** Minimum interval between streaming UI paints. */
export const STREAM_UI_MS = 300;

export type StreamPainter = {
  paint(text: string, force?: boolean): void;
  cancel(): void;
};

/**
 * Leading + trailing throttle for streaming text.
 * The first paint is immediate; later chunks wait, and the latest text still lands.
 */
export function createStreamPainter(
  onPaint: (text: string) => void,
  intervalMs = STREAM_UI_MS,
): StreamPainter {
  let lastAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = '';

  const flush = (text: string) => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    lastAt = Date.now();
    onPaint(text);
  };

  return {
    paint(text: string, force = false) {
      pending = text;
      if (force || Date.now() - lastAt >= intervalMs) {
        flush(text);
        return;
      }
      if (timer !== null) return;
      const wait = Math.max(0, intervalMs - (Date.now() - lastAt));
      timer = setTimeout(() => {
        timer = null;
        flush(pending);
      }, wait);
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
