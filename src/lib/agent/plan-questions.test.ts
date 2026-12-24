import { describe, expect, it } from 'vitest';
import {
  formatPlanAnswersMessage,
  hasPlanQuestions,
  normalizePlanQuestions,
  parsePlanQuestions,
  planAnswersComplete,
  stripPlanQuestions,
} from './plan-questions';

const reply = [
  '<thought>Нужен выбор.</thought>',
  'Черновик.',
  '- [ ] CREATE (`index.html`): Страница.',
  '<plan_questions>',
  '  <question id="q1">',
  '    <prompt>Какой объём нужен?</prompt>',
  '    <option>Прототип</option>',
  '    <option>Полная версия</option>',
  '  </question>',
  '  <question id="q2">',
  '    <prompt>Нужна ли авторизация?</prompt>',
  '  </question>',
  '</plan_questions>',
  '<done />',
].join('\n');

describe('parsePlanQuestions', () => {
  it('reads prompts and optional choices from plan_questions', () => {
    expect(parsePlanQuestions(reply)).toEqual([
      {
        id: 'q1',
        prompt: 'Какой объём нужен?',
        options: ['Прототип', 'Полная версия'],
      },
      {
        id: 'q2',
        prompt: 'Нужна ли авторизация?',
        options: [],
      },
    ]);
    expect(hasPlanQuestions(reply)).toBe(true);
  });

  it('returns an empty list when the reply has no question tags', () => {
    expect(parsePlanQuestions('Какой объём нужен?')).toEqual([]);
    expect(hasPlanQuestions('<thought>План.</thought>\n- [ ] Шаг')).toBe(false);
  });
});

describe('stripPlanQuestions', () => {
  it('removes the question block and keeps the draft plan', () => {
    const stripped = stripPlanQuestions(reply);
    expect(stripped).toContain('index.html');
    expect(stripped).not.toContain('<plan_questions>');
    expect(stripped).not.toContain('Какой объём нужен?');
  });
});

describe('formatPlanAnswersMessage', () => {
  it('asks the model to complete the plan after the answers', () => {
    const questions = parsePlanQuestions(reply);
    const text = formatPlanAnswersMessage(
      questions,
      { q1: 'Прототип', q2: 'Нет' },
      true,
    );
    expect(text).toContain('Дополни план после этих уточнений');
    expect(text).toContain('Какой объём нужен?');
    expect(text).toContain('Прототип');
    expect(text).toContain('Нужна ли авторизация?');
    expect(text).toContain('Нет');
    expect(planAnswersComplete(questions, { q1: 'Прототип', q2: 'Нет' })).toBe(true);
    expect(planAnswersComplete(questions, { q1: 'Прототип' })).toBe(false);
  });
});

describe('normalizePlanQuestions', () => {
  it('keeps valid questions and drops broken rows', () => {
    expect(
      normalizePlanQuestions([
        { id: 'q1', prompt: 'Стек?', options: ['Svelte', 1, ''] },
        { id: '', prompt: '' },
        null,
      ]),
    ).toEqual([{ id: 'q1', prompt: 'Стек?', options: ['Svelte'] }]);
    expect(normalizePlanQuestions([])).toBeUndefined();
  });
});
