import { describe, expect, it } from 'vitest';
import {
  billableInputTokens,
  buildCompactionInstructionPrompt,
  compactModelMessages,
  COMPACTION_INSTRUCTION_MARKER,
  contextTrimShrinksEnough,
  estimateInputTokens,
  extractContextTag,
  formatContextTag,
  injectCompactionInstruction,
  replaceContextTag,
  inputTokenBudget,
  isCompactionThresholdReached,
  trimModelMessagesOldest,
} from './context-budget';

describe('estimateInputTokens', () => {
  it('counts content text and a flat 12 tokens per message', () => {
    const got = estimateInputTokens([
      { content: 'hi' },
    ]);
    expect(got).toBe(13);
  });

  it('ignores non-text fields and sums array parts', () => {
    const got = estimateInputTokens(
      [
        { content: [{ type: 'text', text: 'cd' }, { type: 'text', text: 'ef' }] },
        { content: null },
      ],
      'ab',
    );
    expect(got).toBe(39);
  });

  it('matches the server sizes used by the functional test', () => {
    expect(estimateInputTokens([{ content: 'a'.repeat(20_000) }])).toBe(10_012);
    expect(estimateInputTokens([{ content: 'a'.repeat(600_000) }])).toBe(300_012);
  });
});

describe('billableInputTokens', () => {
  it('keeps the full estimate until the session is warm', () => {
    expect(billableInputTokens(9588, 4600, false)).toBe(9588);
    expect(billableInputTokens(9588, 4600, true)).toBe(7288);
  });

  it('clamps the prefix to the estimate and ignores a missing prefix', () => {
    expect(billableInputTokens(100, 0, true)).toBe(100);
    expect(billableInputTokens(100, -5, true)).toBe(100);
    expect(billableInputTokens(100, 500, true)).toBe(50);
  });
});

describe('inputTokenBudget', () => {
  it('reserves a slice of the balance for the completion', () => {
    expect(inputTokenBudget(282)).toBe(226);
    expect(inputTokenBudget(1000)).toBe(800);
    expect(inputTokenBudget(4)).toBe(3);
  });

  it('returns 0 when nothing can be reserved', () => {
    expect(inputTokenBudget(0)).toBe(0);
    expect(inputTokenBudget(1)).toBe(0);
  });
});

describe('trimModelMessagesOldest', () => {
  const messages = [
    { content: 'a'.repeat(100) },
    { content: 'b'.repeat(100) },
    { content: 'c'.repeat(20) },
  ];

  it('drops the oldest messages and keeps the latest one', () => {
    expect(trimModelMessagesOldest(messages, '', 40)).toEqual([messages[2]]);
  });

  it('keeps a recent tail once it fits', () => {
    expect(trimModelMessagesOldest(messages, '', 90)).toEqual([messages[1], messages[2]]);
  });

  it('counts the system prompt toward the budget', () => {
    const short = [{ content: 'a'.repeat(10) }, { content: 'b'.repeat(10) }];
    expect(trimModelMessagesOldest(short, 'c'.repeat(100), 80)).toEqual([short[1]]);
  });

  it('returns null when the last message still exceeds the budget', () => {
    expect(trimModelMessagesOldest(messages, '', 20)).toBeNull();
  });

  it('returns null when the request already fits', () => {
    expect(trimModelMessagesOldest([{ content: 'hi' }], '', 1000)).toBeNull();
  });

  it('keeps a longer tail when the cached prefix is discounted', () => {
    const bulky = [
      { content: 'a'.repeat(200) },
      { content: 'b'.repeat(200) },
      { content: 'c'.repeat(80) },
    ];
    const estimate = (msgs: { content: string }[], system: string) =>
      billableInputTokens(estimateInputTokens(msgs, system), 200, true);
    expect(trimModelMessagesOldest(bulky, '', 100)).toEqual([bulky[2]]);
    expect(trimModelMessagesOldest(bulky, '', 100, estimate)).toEqual([bulky[1], bulky[2]]);
  });
});

describe('contextTrimShrinksEnough', () => {
  it('requires at least a 15 percent drop', () => {
    expect(contextTrimShrinksEnough(100, 85)).toBe(true);
    expect(contextTrimShrinksEnough(100, 86)).toBe(false);
    expect(contextTrimShrinksEnough(0, 0)).toBe(false);
  });
});

describe('isCompactionThresholdReached', () => {
  it('caps large windows at the absolute compaction ceiling', () => {
    expect(isCompactionThresholdReached(32_000, 128_000)).toBe(true);
    expect(isCompactionThresholdReached(31_999, 128_000)).toBe(false);
    expect(isCompactionThresholdReached(32_000, 256_000)).toBe(true);
    expect(isCompactionThresholdReached(31_999, 256_000)).toBe(false);
    expect(isCompactionThresholdReached(32_000, 400_000)).toBe(true);
    expect(isCompactionThresholdReached(31_999, 400_000)).toBe(false);
  });

  it('uses 85 percent when that is below the absolute ceiling', () => {
    expect(isCompactionThresholdReached(27_200, 32_000)).toBe(true);
    expect(isCompactionThresholdReached(27_199, 32_000)).toBe(false);
  });

  it('ignores an empty estimate or an unusable window', () => {
    expect(isCompactionThresholdReached(0, 128_000)).toBe(false);
    expect(isCompactionThresholdReached(10_000, 0)).toBe(false);
    expect(isCompactionThresholdReached(10_000, -1)).toBe(false);
  });
});

describe('extractContextTag', () => {
  it('returns null when the tag is missing or empty', () => {
    expect(extractContextTag('just text')).toBeNull();
    expect(extractContextTag('<context_tag>   </context_tag>')).toBeNull();
  });

  it('keeps the latest summary and strips every tag from the reply', () => {
    const got = extractContextTag(
      '<context_tag>first</context_tag>\n<context_tag>\nlatest\n</context_tag>\n<thought>go</thought>',
    );
    expect(got).toEqual({
      summary: 'latest',
      cleanContent: '<thought>go</thought>',
    });
  });
});

describe('compaction message helpers', () => {
  it('inserts the summary request immediately before the latest user message', () => {
    const messages = [
      { role: 'user', content: 'old' },
      { role: 'assistant', content: 'ack' },
      { role: 'user', content: 'task' },
    ];
    const next = injectCompactionInstruction(messages, true);
    expect(next).toHaveLength(4);
    expect(next[2].content).toContain(COMPACTION_INSTRUCTION_MARKER);
    expect(next[2].content).toContain('<context_tag>');
    expect(next[3]).toEqual({ role: 'user', content: 'task' });
    expect(buildCompactionInstructionPrompt(false)).toContain(COMPACTION_INSTRUCTION_MARKER);
    expect(buildCompactionInstructionPrompt(true)).toContain('browser_type');
    expect(buildCompactionInstructionPrompt(false)).toContain('filled or empty');
  });

  it('rewrites the stored summary and keeps the rest of the reply', () => {
    const next = replaceContextTag(
      '<context_tag>\nold\n</context_tag>\n<thought>go</thought>',
      'new summary',
    );
    expect(next).toContain('<context_tag>\nnew summary\n</context_tag>');
    expect(next).toContain('<thought>go</thought>');
    expect(next).not.toContain('old');
  });

  it('keeps the summary and the latest messages, dropping the instruction', () => {
    const messages = [
      { role: 'user', content: 'bulk' },
      { role: 'assistant', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'assistant', content: 'c' },
      { role: 'user', content: 'task' },
      { role: 'user', content: buildCompactionInstructionPrompt(true) },
    ];
    expect(compactModelMessages(messages, 'short summary')).toEqual([
      { role: 'user', content: formatContextTag('short summary') },
      { role: 'assistant', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'assistant', content: 'c' },
      { role: 'user', content: 'task' },
    ]);
  });
});
