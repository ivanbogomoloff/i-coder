import { beforeEach, describe, expect, it } from 'vitest';
import { get } from 'svelte/store';
import '../stores/app';
import { applyPlanStageEvent, planState, upsertPlanDraft, upsertPlanReady } from '../stores/plan';
import { XML_PLAN_SYSTEM_PROMPT_EN, planExecutionOverlay } from './system-prompt';
import {
  findSectionForStage,
  hasPlanTasks,
  isPlanReplyEmpty,
  extractPlanMarkdown,
  isSearchRefusalDraft,
  parsePlanSections,
  parsePlanTasks,
  planChatPreview,
  planMarkdownForView,
  splitPlanOverview,
} from './plan-checklist';

const markdown = [
  '### Этап 1: Подготовка',
  '- [ ] CREATE (Файл: `src/Foo.php`): Добавить сервис Foo.',
  '- [/] MODIFY (Файл: `src/App.php`): Подключить Foo.',
  '### Этап 10: Финал',
  '- [x] DELETE (Файл: `src/Old.php`): Удалить черновик.',
].join('\n');

describe('parsePlanTasks', () => {
  it('reads pending, in-progress, and completed marks', () => {
    const tasks = parsePlanTasks(markdown);
    expect(tasks.map((t) => t.progress)).toEqual(['pending', 'in_progress', 'completed']);
    expect(tasks.map((t) => t.completed)).toEqual([false, false, true]);
  });

  it('reads ACTION (`path`) without a File label', () => {
    const tasks = parsePlanTasks(
      '- [ ] CREATE (`index.html`): Базовая HTML-страница с canvas и подключением JS.',
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0].action).toBe('CREATE');
    expect(tasks[0].filePath).toBe('index.html');
    expect(tasks[0].description).toBe('Базовая HTML-страница с canvas и подключением JS.');
  });

  it('tolerantly parses non-standard lines like "Implement in `src/game.js`"', () => {
    const tasks = parsePlanTasks(
      '- [ ] Implement in `src/game.js`: Display counter for collected coins, reset functionality',
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0].action).toBe('MODIFY');
    expect(tasks[0].filePath).toBe('src/game.js');
    expect(tasks[0].description).toBe(
      'Display counter for collected coins, reset functionality',
    );
  });

  it('keeps a checkbox line that has no file path', () => {
    const tasks = parsePlanTasks(
      ['В админке будут такие эндпойнты.', '', '- [ ] Описать GET /api/admin/users', '- [x] Проверить авторизацию'].join(
        '\n',
      ),
    );
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({
      action: 'STEP',
      filePath: '',
      description: 'Описать GET /api/admin/users',
      progress: 'pending',
    });
    expect(tasks[1].progress).toBe('completed');
  });

  it('ignores prose and fenced code between checkbox lines', () => {
    const md = [
      '- [ ] Добавить список',
      '',
      '```json',
      '{ "path": "/api/admin/users" }',
      '- [ ] Не шаг внутри кода',
      '```',
      'Ответ — массив пользователей.',
      '- [ ] Добавить карточку',
    ].join('\n');
    expect(parsePlanTasks(md).map((t) => t.description)).toEqual(['Добавить список', 'Добавить карточку']);
  });

  it('normalizes common action verbs in English and Russian', () => {
    const sample = [
      '- [ ] Update in `src/player.js`: Add jump mechanics',
      '- [ ] CREATE `index.html`: Base page',
      '- [ ] Add `src/coins.js`: Coin collection logic',
      '- [ ] Remove `src/old.js`: Obsolete file',
      '- [ ] Реализовать в `src/game.js`: Отображение счетчика',
    ].join('\n');
    const tasks = parsePlanTasks(sample);
    expect(tasks).toHaveLength(5);
    expect(tasks.map((t) => [t.action, t.filePath])).toEqual([
      ['MODIFY', 'src/player.js'],
      ['CREATE', 'index.html'],
      ['CREATE', 'src/coins.js'],
      ['DELETE', 'src/old.js'],
      ['MODIFY', 'src/game.js'],
    ]);
  });
});

describe('splitPlanOverview', () => {
  it('keeps the opening and mermaid before the first stage heading', () => {
    const md = [
      '### Как поняла задачу',
      'Нужна страница и цикл.',
      '',
      '```mermaid',
      'graph TD',
      '  A["a < b"] --> B[Дальше]',
      '```',
      '',
      '### Этап 1: Базовая структура',
      '- [ ] CREATE (Файл: `index.html`): Страница.',
    ].join('\n');
    const { overview, steps } = splitPlanOverview(md);
    expect(overview).toContain('Как поняла задачу');
    expect(overview).toContain('```mermaid');
    expect(overview).not.toContain('Этап 1');
    expect(steps.startsWith('### Этап 1: Базовая структура')).toBe(true);
    const sections = parsePlanSections(steps, parsePlanTasks(md));
    expect(sections.map((s) => s.title)).toEqual(['Этап 1: Базовая структура']);
  });

  it('treats markdown without a checklist as the opening', () => {
    expect(splitPlanOverview('только текст')).toEqual({ overview: 'только текст', steps: '' });
  });

  it('does not treat a checklist-like line inside a mermaid fence as a task', () => {
    const md = [
      '```mermaid',
      '- [ ] CREATE (Файл: `src/fake.ts`): Не шаг.',
      '```',
      '### Этап 1: Настоящий',
      '- [ ] CREATE (Файл: `src/real.ts`): Шаг.',
    ].join('\n');
    expect(parsePlanTasks(md).map((t) => t.filePath)).toEqual(['src/real.ts']);
    expect(splitPlanOverview(md).overview).toContain('src/fake.ts');
  });

  it('leaves a task line without a heading in the steps', () => {
    const task = '- [ ] CREATE (Файл: `a.ts`): Сделать.';
    expect(splitPlanOverview(`Вступление.\n\n${task}`)).toEqual({
      overview: 'Вступление.',
      steps: task,
    });
  });
});

describe('extractPlanMarkdown', () => {
  it('drops a project_structure inventory and keeps the mermaid and checklist', () => {
    const reply = [
      '<thought>Смотрю файлы.</thought>',
      '```json',
      '{ "project_structure": { "index.html": "133 lines", "script.js": "51 lines", "styles.css": "322 lines" } }',
      '```',
      'Задача — перейти на TypeScript.',
      '',
      '```mermaid',
      'graph TD',
      '  A[index.html] --> B[script.ts]',
      '```',
      '',
      '### Этап 1: Настройка',
      '- [ ] CREATE (Файл: `package.json`): Зависимости.',
      '<done />',
    ].join('\n');
    const markdown = extractPlanMarkdown(reply);
    expect(markdown).not.toContain('project_structure');
    expect(markdown).not.toContain('133 lines');
    expect(markdown).toContain('```mermaid');
    expect(markdown).toContain('package.json');
    expect(parsePlanTasks(markdown).map((t) => t.filePath)).toEqual(['package.json']);
  });

  it('drops a bare project_structure object and copied context tags', () => {
    const reply = [
      '{ "project_structure": { "index.html": "10 lines" } }',
      '<project_structure>',
      '  - index.html',
      '</project_structure>',
      '<ide_context>',
      'IDE context',
      '</ide_context>',
      '### Этап 1: Страница',
      '- [ ] MODIFY (Файл: `index.html`): Обновить разметку.',
    ].join('\n');
    const markdown = extractPlanMarkdown(reply);
    expect(markdown).not.toContain('project_structure');
    expect(markdown).not.toContain('ide_context');
    expect(markdown).toContain('Обновить разметку.');
    expect(parsePlanTasks(markdown).map((t) => t.filePath)).toEqual(['index.html']);
  });

  it('drops plan_questions from the plan markdown', () => {
    const reply = [
      '<thought>План.</thought>',
      '- [ ] CREATE (`index.html`): Страница.',
      '<plan_questions>',
      '  <question id="q1"><prompt>Какой объём?</prompt></question>',
      '</plan_questions>',
      '<done />',
    ].join('\n');
    const markdown = extractPlanMarkdown(reply);
    expect(markdown).toContain('index.html');
    expect(markdown).not.toContain('plan_questions');
    expect(markdown).not.toContain('Какой объём?');
  });
});

describe('isSearchRefusalDraft', () => {
  it('matches the refusal sentence, a prefix, and repeats', () => {
    const sentence = 'Я не выполняю поиск. У меня не подключена такая функция.';
    expect(isSearchRefusalDraft(sentence)).toBe(true);
    expect(isSearchRefusalDraft(`${sentence}\n${sentence}`)).toBe(true);
    expect(isSearchRefusalDraft('Я не выполняю')).toBe(true);
    expect(isSearchRefusalDraft('Добавление отрисовки через php')).toBe(false);
    expect(isSearchRefusalDraft('Я не хочу удалять файл')).toBe(false);
  });
});

describe('findSectionForStage', () => {
  const sections = parsePlanSections(markdown, parsePlanTasks(markdown));

  it('matches a heading and does not confuse Этап 1 with Этап 10', () => {
    expect(findSectionForStage(sections, 'Этап 1: Подготовка')?.title).toBe('Этап 1: Подготовка');
    expect(findSectionForStage(sections, 'Этап 1')?.title).toBe('Этап 1: Подготовка');
    expect(findSectionForStage(sections, 'Этап 10')?.title).toBe('Этап 10: Финал');
  });

  it('populates section taskIds for stages with tolerant action lines like Stage 6', () => {
    const stage6Markdown = [
      '### Этап 6: Интерфейс и сброс',
      '- [ ] Implement in `src/game.js`: Display counter for collected coins, reset functionality',
    ].join('\n');
    const tasks = parsePlanTasks(stage6Markdown);
    const stage6Sections = parsePlanSections(stage6Markdown, tasks);
    expect(stage6Sections).toHaveLength(1);
    expect(stage6Sections[0].title).toBe('Этап 6: Интерфейс и сброс');
    expect(stage6Sections[0].taskIds).toEqual(['task-1']);
  });
});

describe('applyPlanStageEvent', () => {
  beforeEach(() => {
    planState.set({
      markdown,
      tasks: parsePlanTasks(markdown),
      status: 'executing',
    });
  });

  it('sets the stage to in progress, then completes it', () => {
    applyPlanStageEvent({ type: 'start_stage', name: 'Этап 1: Подготовка' });
    const started = get(planState)!.tasks;
    expect(started[0].progress).toBe('in_progress');
    expect(started[1].progress).toBe('in_progress');
    expect(started[2].progress).toBe('completed');

    expect(get(planState)!.markdown).toContain('- [/] CREATE (Файл: `src/Foo.php`)');

    applyPlanStageEvent({ type: 'complete_stage', name: '### Этап 1: Подготовка' });
    const done = get(planState)!;
    expect(done.tasks[0].completed).toBe(true);
    expect(done.tasks[1].progress).toBe('completed');
    expect(done.tasks[2].progress).toBe('completed');
    expect(done.markdown).toContain('- [x] CREATE (Файл: `src/Foo.php`)');
    expect(done.markdown).toContain('- [x] MODIFY (Файл: `src/App.php`)');
    expect(done.markdown).toContain('- [x] DELETE (Файл: `src/Old.php`)');
  });
});

describe('hasPlanTasks / isPlanReplyEmpty', () => {
  it('treats a thought plus done as an empty plan reply', () => {
    const reply =
      '<thought>Корень пустой. Планирую создать игру в виде одного HTML-файла.</thought>\n<done />';
    expect(hasPlanTasks(reply)).toBe(false);
    expect(isPlanReplyEmpty(reply)).toBe(true);
  });

  it('detects a checklist outside thought', () => {
    const reply =
      '<thought>План.</thought>\n- [ ] CREATE (`index.html`): Страница.\n<done />';
    expect(hasPlanTasks(reply)).toBe(true);
    expect(isPlanReplyEmpty(reply)).toBe(false);
  });

  it('keeps clarifying markdown as a non-empty reply without tasks', () => {
    const reply =
      '<thought>Слишком абстрактно.</thought>\nКакой жанр игры нужен?\n<done />';
    expect(hasPlanTasks(reply)).toBe(false);
    expect(isPlanReplyEmpty(reply)).toBe(false);
  });
});

describe('upsertPlanReady', () => {
  beforeEach(() => {
    planState.set(null);
  });

  it('marks a done reply in the short checklist format as ready', () => {
    upsertPlanReady(
      '<thought>План.</thought>\n- [ ] CREATE (`index.html`): Страница.\n<done />',
    );
    const plan = get(planState);
    expect(plan?.status).toBe('ready');
    expect(plan?.tasks).toHaveLength(1);
    expect(plan?.tasks[0].filePath).toBe('index.html');
  });

  it('keeps a checklist drafting while clarifying questions are unanswered', () => {
    upsertPlanReady(
      [
        '<thought>План.</thought>',
        '- [ ] CREATE (`index.html`): Страница.',
        '<plan_questions>',
        '  <question id="q1"><prompt>Какой объём?</prompt><option>Прототип</option></question>',
        '</plan_questions>',
        '<done />',
      ].join('\n'),
    );
    const plan = get(planState);
    expect(plan?.status).toBe('drafting');
    expect(plan?.tasks).toHaveLength(1);
    expect(plan?.questions).toEqual([
      { id: 'q1', prompt: 'Какой объём?', options: ['Прототип'] },
    ]);
    expect(plan?.markdown).not.toContain('plan_questions');
  });
});

describe('upsertPlanDraft', () => {
  beforeEach(() => {
    planState.set(null);
  });

  it('keeps plan markdown for preview before checklist tasks exist', () => {
    upsertPlanDraft('<thought>looking</thought>\n\n## Draft\n\nStill writing the plan.');
    const plan = get(planState);
    expect(plan?.status).toBe('drafting');
    expect(plan?.tasks).toEqual([]);
    expect(plan?.markdown).toContain('Still writing the plan.');
  });

  it('keeps the current draft when a reply has no plan text', () => {
    planState.set({
      markdown,
      tasks: parsePlanTasks(markdown),
      status: 'drafting',
    });
    upsertPlanDraft('<thought>list root</thought>\n<list_directory path=""></list_directory>');
    expect(get(planState)?.markdown).toBe(markdown);
  });
});

describe('planChatPreview', () => {
  it('drops a leading code fence and truncates the prose with an ellipsis', () => {
    const fence = '```go\npackage admin\n```\n';
    const prose = 'В админке будут эндпойнты списка пользователей и карточки одного пользователя для операторов поддержки.';
    const preview = planChatPreview(`${fence}${prose}${' ещё'.repeat(40)}`);
    expect(preview.startsWith('В админке будут эндпойнты')).toBe(true);
    expect(preview.endsWith('…')).toBe(true);
    expect(preview).not.toContain('package admin');
    expect(preview.length).toBeLessThanOrEqual(181);
  });

  it('returns a short plan unchanged', () => {
    expect(planChatPreview('Короткий план без кода.')).toBe('Короткий план без кода.');
  });

  it('turns in-progress marks into checkboxes outside fences', () => {
    const view = planMarkdownForView(['- [/] Шаг', '```', '- [/] В коде', '```'].join('\n'));
    expect(view.split('\n')[0]).toBe('- [ ] Шаг');
    expect(view).toContain('- [/] В коде');
  });
});

describe('plan prompts', () => {
  it('lets the plan be free markdown and still documents stage status tags', () => {
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('CODE SNIPPETS ARE ALLOWED');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).not.toContain('MUST NOT exceed 25');
    const overlay = planExecutionOverlay();
    expect(overlay).toContain('start_stage');
    expect(overlay).toContain('complete_stage');
  });
});
