import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import {
  MD_ZOOM_DEFAULT,
  MD_ZOOM_MAX,
  MD_ZOOM_MIN,
  markdownZoom,
  markdownZooms,
  nextMarkdownZoom,
  zoomMarkdown,
} from './markdown-zoom';

describe('nextMarkdownZoom', () => {
  it('steps by a tenth and stays inside the bounds', () => {
    expect(nextMarkdownZoom(MD_ZOOM_DEFAULT, 0.1)).toBe(1.1);
    expect(nextMarkdownZoom(MD_ZOOM_DEFAULT, -0.1)).toBe(0.9);
    expect(nextMarkdownZoom(MD_ZOOM_MAX, 0.1)).toBe(MD_ZOOM_MAX);
    expect(nextMarkdownZoom(MD_ZOOM_MIN, -0.1)).toBe(MD_ZOOM_MIN);
  });
});

describe('markdownZoom', () => {
  it('stores a scale per file path', () => {
    markdownZooms.set({});
    expect(markdownZoom('docs/a.md', get(markdownZooms))).toBe(MD_ZOOM_DEFAULT);
    zoomMarkdown('docs/a.md', 0.1);
    zoomMarkdown('docs/a.md', 0.1);
    zoomMarkdown('docs/b.md', -0.1);
    const map = get(markdownZooms);
    expect(markdownZoom('docs/a.md', map)).toBe(1.2);
    expect(markdownZoom('docs/b.md', map)).toBe(0.9);
  });
});
