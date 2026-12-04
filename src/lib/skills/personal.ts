import { invoke } from '@tauri-apps/api/core';

export type PersonalSkillFile = {
  root: string;
  relative: string;
  text: string;
};

export type PersonalSkillScan = {
  files: PersonalSkillFile[];
  issues: string[];
};

export async function scanPersonalRoots(roots: string[]): Promise<PersonalSkillScan> {
  return invoke<PersonalSkillScan>('skill_scan', { roots });
}
