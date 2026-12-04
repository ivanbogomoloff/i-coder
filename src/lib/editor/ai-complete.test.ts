import { describe, expect, it } from 'vitest';
import {
  autocompleteTransport,
  completionUserContent,
  qwenFimPrompt,
  remainingCompletion,
  sanitizeCompletion,
  stripEchoedPrefix,
  trimFimStops,
} from './ai-complete';
import { normalizeAutocompletePrefs } from './ai-complete-prefs';
import type { LlmModel, ProviderId } from '../types';

function completeModel(provider: ProviderId, extra: Partial<LlmModel> = {}): LlmModel {
  return {
    id: 'm',
    name: 'M',
    provider,
    baseURL: '',
    modelId: 'id',
    apiKey: '',
    proxyUrl: '',
    ...extra,
  };
}

describe('sanitizeCompletion', () => {
  it('keeps plain code and leading indentation', () => {
    expect(sanitizeCompletion('  return 1;\n')).toBe('  return 1;');
  });

  it('unwraps a fenced block', () => {
    expect(sanitizeCompletion('```ts\nconst x = 1\n```')).toBe('const x = 1');
    expect(sanitizeCompletion('```\nline\n```\n')).toBe('line');
  });

  it('returns empty for whitespace and an empty fence', () => {
    expect(sanitizeCompletion('  \n\t')).toBe('');
    expect(sanitizeCompletion('```\n\n```')).toBe('');
  });
});

describe('stripEchoedPrefix', () => {
  it('drops an echoed current line', () => {
    expect(stripEchoedPrefix('  return 1', 'function f() {\n  return')).toBe(' 1');
  });

  it('drops the whole prefix when the model repeats it', () => {
    expect(stripEchoedPrefix('const x = 1', 'const x = ')).toBe('1');
  });

  it('returns empty when the reply only repeats what is already typed', () => {
    expect(stripEchoedPrefix('const x = ', 'const x = ')).toBe('');
  });
});

describe('remainingCompletion', () => {
  it('shrinks the suggestion as the prefix is typed', () => {
    expect(remainingCompletion('abcd', '')).toBe('abcd');
    expect(remainingCompletion('abcd', 'ab')).toBe('cd');
  });

  it('returns null when the typed text diverges or finishes the suggestion', () => {
    expect(remainingCompletion('abcd', 'abx')).toBeNull();
    expect(remainingCompletion('abcd', 'abcd')).toBeNull();
  });
});

describe('qwen FIM prompt', () => {
  it('places prefix, then suffix, then middle', () => {
    expect(qwenFimPrompt('src/a.ts', 'const x = ', ';\n')).toBe(
      '<|fim_prefix|><|file_sep|>src/a.ts\nconst x = <|fim_suffix|>;\n<|fim_middle|>',
    );
  });

  it('keeps the XML scaffold when FIM is off', () => {
    const text = completionUserContent(false, 'src/a.ts', 'before', 'after');
    expect(text).toContain('<code_before>');
    expect(text).toContain('<code_after>');
    expect(text).not.toContain('<|fim_prefix|>');
  });

  it('uses the FIM string when FIM is on', () => {
    const text = completionUserContent(true, 'src/a.ts', 'before', 'after');
    expect(text).toBe(qwenFimPrompt('src/a.ts', 'before', 'after'));
    expect(text).not.toContain('<code_before>');
  });
});

describe('trimFimStops', () => {
  it('cuts at the earliest stop marker', () => {
    expect(trimFimStops('return 1;<|file_sep|>more<|im_end|>')).toBe('return 1;');
  });

  it('cuts a repeated code_before tag', () => {
    expect(trimFimStops('x = 1\n<code_before>\nagain')).toBe('x = 1\n');
  });

  it('keeps text with no marker', () => {
    expect(trimFimStops('  return 1;')).toBe('  return 1;');
  });
});

describe('autocompleteTransport', () => {
  it('uses native routes for FIM on Ollama and llama.cpp', () => {
    expect(autocompleteTransport(completeModel('ollama'), true)).toBe('ollama-raw');
    expect(autocompleteTransport(completeModel('llamacpp'), true)).toBe('llamacpp-raw');
    expect(autocompleteTransport(completeModel('llamacpp'), false)).toBe('openai-chat');
  });

  it('uses the provider SDK for Anthropic and Gemini', () => {
    expect(autocompleteTransport(completeModel('anthropic'), false)).toBe('native');
    expect(autocompleteTransport(completeModel('gemini'), true)).toBe('native');
  });

  it('keeps OpenAI on the chat completions route', () => {
    expect(autocompleteTransport(completeModel('openai'), false)).toBe('openai-chat');
    expect(autocompleteTransport(completeModel('openai'), true)).toBe('openai-chat');
  });

  it('treats an OpenAI base URL on port 11434 as Ollama FIM', () => {
    expect(
      autocompleteTransport(completeModel('openai', { baseURL: 'http://127.0.0.1:11434/v1' }), true),
    ).toBe('ollama-raw');
  });
});

describe('normalizeAutocompletePrefs', () => {
  it('reads a model id', () => {
    expect(normalizeAutocompletePrefs({ modelId: 'icoder_lite_builtin' })).toEqual({
      modelId: 'icoder_lite_builtin',
    });
  });

  it('treats missing, blank, and garbage as unset', () => {
    expect(normalizeAutocompletePrefs(null)).toEqual({ modelId: null });
    expect(normalizeAutocompletePrefs({})).toEqual({ modelId: null });
    expect(normalizeAutocompletePrefs({ modelId: '  ' })).toEqual({ modelId: null });
    expect(normalizeAutocompletePrefs({ modelId: 1 })).toEqual({ modelId: null });
  });
});
