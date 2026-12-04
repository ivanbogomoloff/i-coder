/** Staged means the index differs from HEAD (including a staged deletion). */
export function isStagedRow(head: number, stage: number): boolean {
  return stage === 2 || stage === 3 || (head === 1 && stage === 0);
}

/**
 * Unstaged means the worktree differs from the index.
 * Includes an untracked file and a further edit on top of something already staged.
 * Numbers match isomorphic-git `statusMatrix`: workdir !== stage.
 */
export function isModifiedRow(workdir: number, stage: number): boolean {
  return workdir !== stage;
}
