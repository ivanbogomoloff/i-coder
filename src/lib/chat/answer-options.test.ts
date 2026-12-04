import { describe, expect, it } from 'vitest';
import { formatAskAnswersForCopy, splitAskAnswers } from './answer-options';

describe('splitAskAnswers', () => {
  it('keeps text without tags unchanged', () => {
    const raw = 'Просто ответ.\n\nБез вариантов.';
    expect(splitAskAnswers(raw)).toEqual({ body: raw, options: [] });
  });

  it('extracts closed options and drops them from the body', () => {
    const raw = [
      'Можно сделать так.',
      '<answer>Добавить базовую ритм-связку и анимацию прыжков/вращения</answer>',
      '<answer>Сначала разобрать механику столкновений</answer>',
    ].join('\n');
    expect(splitAskAnswers(raw)).toEqual({
      body: 'Можно сделать так.',
      options: [
        'Добавить базовую ритм-связку и анимацию прыжков/вращения',
        'Сначала разобрать механику столкновений',
      ],
    });
  });

  it('skips empty tags', () => {
    const raw = 'Текст\n<answer>   </answer>\n<answer>Объясни подробнее обработку ошибок</answer>';
    expect(splitAskAnswers(raw)).toEqual({
      body: 'Текст',
      options: ['Объясни подробнее обработку ошибок'],
    });
  });

  it('hides an unclosed streaming tail and does not turn it into a button', () => {
    const raw =
      'Смотрю файл.\n<answer>Уже готовый вариант</answer>\n<answer>ещё печатаю';
    expect(splitAskAnswers(raw)).toEqual({
      body: 'Смотрю файл.',
      options: ['Уже готовый вариант'],
    });
  });

  it('hides a partial opening tag at the end of the stream', () => {
    expect(splitAskAnswers('Ответ готов\n<answer')).toEqual({
      body: 'Ответ готов',
      options: [],
    });
  });
});

describe('formatAskAnswersForCopy', () => {
  it('returns the original text when there are no tags', () => {
    const raw = '  как есть  ';
    expect(formatAskAnswersForCopy(raw)).toBe(raw);
  });

  it('appends option phrases without the tags', () => {
    const raw = 'Суть.\n<answer>Первый вариант продолжения</answer>';
    expect(formatAskAnswersForCopy(raw)).toBe('Суть.\n\nПервый вариант продолжения');
  });
});
