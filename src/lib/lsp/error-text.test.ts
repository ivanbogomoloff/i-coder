import { describe, expect, it } from 'vitest';
import { lspErrorText } from './error-text';

describe('lspErrorText', () => {
  it('reads the message of a JSON-RPC error object', () => {
    expect(lspErrorText({ code: -32603, message: 'Could not find PHP' })).toBe('Could not find PHP');
  });

  it('reads a nested error or data message', () => {
    expect(lspErrorText({ error: { message: 'Сервер не ответил' } })).toBe('Сервер не ответил');
    expect(lspErrorText({ data: { message: 'Нет artisan' } })).toBe('Нет artisan');
  });

  it('reads a message object with value or message', () => {
    expect(lspErrorText({ message: { value: 'PHP 8.2 required' } })).toBe('PHP 8.2 required');
    expect(lspErrorText({ message: { message: 'Нет vendor/bin/sail' } })).toBe('Нет vendor/bin/sail');
  });

  it('keeps Error and string messages', () => {
    expect(lspErrorText(new Error('Папка проекта не найдена'))).toBe('Папка проекта не найдена');
    expect(lspErrorText('уже текст')).toBe('уже текст');
  });

  it('does not stringify a bare object', () => {
    const text = lspErrorText({ code: -32603 });
    expect(text).toBe('Неизвестная ошибка LSP');
    expect(text).not.toContain('[object Object]');
  });
});
