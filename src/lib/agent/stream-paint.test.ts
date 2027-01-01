import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStreamPainter, STREAM_UI_MS } from './stream-paint';

describe('createStreamPainter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('paints the first chunk immediately and coalesces the burst', () => {
    const seen: string[] = [];
    const painter = createStreamPainter((text) => seen.push(text));
    painter.paint('a');
    painter.paint('ab');
    painter.paint('abc');
    expect(seen).toEqual(['a']);
    vi.advanceTimersByTime(STREAM_UI_MS);
    expect(seen).toEqual(['a', 'abc']);
    painter.cancel();
  });

  it('paints immediately when forced', () => {
    const seen: string[] = [];
    const painter = createStreamPainter((text) => seen.push(text));
    painter.paint('a');
    painter.paint('ab');
    painter.paint('abc', true);
    expect(seen).toEqual(['a', 'abc']);
    painter.cancel();
  });

  it('drops a pending trailing paint on cancel', () => {
    const seen: string[] = [];
    const painter = createStreamPainter((text) => seen.push(text));
    painter.paint('a');
    painter.paint('ab');
    painter.cancel();
    vi.advanceTimersByTime(STREAM_UI_MS);
    expect(seen).toEqual(['a']);
  });
});
