import { describe, expect, it } from 'vitest';
import { formatSnapshot } from './browser-tools';

describe('formatSnapshot', () => {
  it('shows page text, canvas size, clickable nodes, and an empty console', () => {
    const text = formatSnapshot({
      url: 'http://localhost:3001/',
      title: 'Зомби-арена 3D FPS',
      text: 'Пистолет\nУбито: 0\nКликните для начала игры',
      canvases: [{ id: 'game', w: 800, h: 600 }],
      clickable: [{ tag: 'div', name: 'Кликните для начала игры', x: 12, y: 40 }],
    });
    expect(text).toContain('интерактивных элементов не видно');
    expect(text).toContain('text:\nПистолет');
    expect(text).toContain('canvas:\n- #game 800x600');
    expect(text).toContain('clickable:\n- div "Кликните для начала игры" @12,40');
    expect(text).toContain('logs: no new entries');
  });

  it('prints console.log lines when the page logged them', () => {
    const text = formatSnapshot({
      url: 'http://localhost:3001/',
      elements: [{ id: 1, tag: 'button', name: 'Старт' }],
      logs: [
        { type: 'log', message: 'Game: Starting initialization...' },
        { type: 'error', message: 'shader failed' },
      ],
    });
    expect(text).toContain('1. button "Старт"');
    expect(text).toContain('- log: Game: Starting initialization...');
    expect(text).toContain('- error: shader failed');
    expect(text).not.toContain('logs: no new entries');
  });
});
