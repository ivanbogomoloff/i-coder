import { describe, expect, it } from 'vitest';
import {
  appendBrowserChainToSummary,
  formatBrowserTypeResult,
  formatSnapshot,
  lastSuccessfulBrowserChain,
} from './browser-tools';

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

  it('shows field values and hides password secrets', () => {
    const text = formatSnapshot({
      url: 'http://localhost:8080/login',
      elements: [
        { id: 2, tag: 'input', role: 'textbox', filled: true, value: 'admin' },
        { id: 3, tag: 'input', role: 'textbox', inputType: 'password', secret: true, filled: true },
        { id: 4, tag: 'input', role: 'textbox', filled: false },
      ],
    });
    expect(text).toContain('2. input role=textbox value="admin"');
    expect(text).toContain('3. input password role=textbox filled');
    expect(text).toContain('4. input role=textbox empty');
    expect(text).not.toContain('secret');
  });
});

describe('formatBrowserTypeResult', () => {
  it('repeats a normal field value and only filled for a password', () => {
    expect(formatBrowserTypeResult(2, { ok: true, filled: true, value: 'admin' })).toBe(
      'РЕЗУЛЬТАТ browser_type id=2: ok value="admin"',
    );
    expect(
      formatBrowserTypeResult(3, {
        ok: true,
        inputType: 'password',
        secret: true,
        filled: true,
        value: 'admin',
      }),
    ).toBe('РЕЗУЛЬТАТ browser_type id=3: ok filled');
  });
});

describe('lastSuccessfulBrowserChain', () => {
  it('keeps the latest browser results after a file or shell step', () => {
    const chain = lastSuccessfulBrowserChain([
      { content: 'РЕЗУЛЬТАТ read_file для admin.html' },
      { content: '<thought>login</thought><browser_type id="2" text="admin"/>' },
      { content: 'РЕЗУЛЬТАТ browser_type id=2: ok value="admin"' },
      { content: 'РЕЗУЛЬТАТ browser_type id=3: ok filled' },
      { content: 'Повтор того же вызова с тем же результатом.' },
    ]);
    expect(chain).toEqual([
      'РЕЗУЛЬТАТ browser_type id=2: ok value="admin"',
      'РЕЗУЛЬТАТ browser_type id=3: ok filled',
    ]);
    expect(
      appendBrowserChainToSummary('Проверить админку.', [{ content: chain[0] }], true),
    ).toContain('Последние успешные действия браузера:');
  });
});
