import { describe, expect, it } from 'vitest';
import {
  PLAN_MENTION_MAX_CHARS,
  PLAN_MENTION_PATH,
  planChatMention,
  planLinesMention,
  planMentionBody,
  planWholeMention,
  slicePlanLines,
} from './mention';

const markdown = ['# План', '', 'curl http://localhost:8080', 'curl http://localhost:8080', '', '- [ ] STEP: Проверить.'].join(
  '\n',
);

describe('plan mentions', () => {
  it('slices a line range and returns the whole plan without one', () => {
    expect(slicePlanLines(markdown, 3, 3)).toBe('curl http://localhost:8080');
    expect(slicePlanLines(markdown, 1, 2)).toBe('# План\n');
    expect(slicePlanLines(markdown)).toBe(markdown);
    expect(slicePlanLines(markdown, 40, 41)).toBe('');
  });

  it('turns a unique fragment into a line range', () => {
    expect(planChatMention(markdown, '  # План  ')).toEqual(planLinesMention(1, 1));
    expect(planChatMention(markdown, '- [ ] STEP: Проверить.')).toEqual(planLinesMention(6, 6));
  });

  it('snapshots a fragment that occurs more than once', () => {
    expect(planChatMention(markdown, 'curl http://localhost:8080')).toEqual({
      kind: 'plan',
      path: PLAN_MENTION_PATH,
      text: 'curl http://localhost:8080',
    });
  });

  it('treats an empty selection as the whole plan', () => {
    expect(planChatMention(markdown, '   ')).toEqual(planWholeMention());
  });

  it('cuts a long snapshot', () => {
    const text = 'z'.repeat(PLAN_MENTION_MAX_CHARS + 20);
    const mention = planChatMention('', text);
    expect(mention.text?.endsWith('[обрезано]')).toBe(true);
    expect(mention.text?.length).toBeLessThan(text.length);
  });

  it('re-reads line ranges from the current markdown and keeps snapshots', () => {
    const lines = planLinesMention(6, 6);
    expect(planMentionBody(lines, markdown)).toBe('- [ ] STEP: Проверить.');
    expect(planMentionBody(lines, markdown.replace('Проверить', 'Готово'))).toBe('- [ ] STEP: Готово.');
    expect(planMentionBody(planWholeMention(), markdown)).toBe(markdown);
    expect(planMentionBody({ text: 'снимок' }, 'другое')).toBe('снимок');
  });
});
