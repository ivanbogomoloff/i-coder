import type { GitPathKind } from './backend';

/** Staged means the index differs from HEAD (including a staged deletion). */
export function isStagedRow(head: number, stage: number): boolean {
  return stage === 2 || stage === 3 || (head === 1 && stage === 0);
}

/**
 * Вид файла для вкладки. Числа — строка isomorphic-git `statusMatrix`:
 * HEAD 0|1, WORKDIR 0|1|2, STAGE 0|1|2|3.
 * Удаление (нет в рабочей копии или снято с индекса) побеждает добавление и правку.
 */
export function pathKind(head: number, workdir: number, stage: number): GitPathKind | null {
  if (head === 0 && workdir === 0 && stage === 0) return null;
  if (workdir === 0 && (head === 1 || stage !== 0)) return 'deleted';
  if (head === 1 && stage === 0) return 'deleted';
  if (head === 0) return 'added';
  if (workdir !== 1 || stage === 2 || stage === 3) return 'modified';
  return null;
}

/**
 * Unstaged means the worktree differs from the index.
 * Includes an untracked file and a further edit on top of something already staged.
 * Numbers match isomorphic-git `statusMatrix`: workdir !== stage.
 */
export function isModifiedRow(workdir: number, stage: number): boolean {
  return workdir !== stage;
}
