import { get } from 'svelte/store';
import { isDesktop } from '../platform/detect';
import { isImageEditDirty } from './image-edit';
import { isBinaryMediaPath, isSvgPath } from './preview';
import { isPasteTab } from './paste-tab';
import { getWorkspace, type AnyWorkspaceFs } from './store';
import {
  getAllFileTabPaths,
  isVirtualTab,
  mediaPreviewEpoch,
  openFiles,
  reloadCleanFileFromDisk,
  svgPreviewPaths,
} from './editor';

const INTERVAL_MS = 5000;

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let generation = 0;
/** Last seen `size:mtimeMs` for an open path. Absent until the first stat. */
const signatures = new Map<string, string>();
/** Missing paths already reported, so a deleted tab does not run `git status` on every tick. */
const reportedMissing = new Set<string>();

function diskSignature(stat: { size: number; mtimeMs: number }): string | null {
  if (!(stat.mtimeMs > 0)) return null;
  return `${stat.size}:${stat.mtimeMs}`;
}

/** Start the 5s poll for a desktop folder. No-op in the web app and for cloud projects. */
export function startDesktopOpenFileWatch(): void {
  stopDesktopOpenFileWatch();
  if (!isDesktop()) return;
  const fs = getWorkspace();
  if (!fs || fs.backend !== 'native') return;
  timer = setInterval(() => {
    void pollDesktopOpenFiles();
  }, INTERVAL_MS);
}

export function stopDesktopOpenFileWatch(): void {
  generation += 1;
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  ticking = false;
  signatures.clear();
  reportedMissing.clear();
}

function refreshGitStatus(): void {
  void import('../git/repo')
    .then((mod) => mod.refreshStagedPaths())
    .catch(() => {});
}

/** One pass over open tabs. Exported for tests. */
export async function pollDesktopOpenFiles(): Promise<void> {
  if (ticking) return;
  if (!isDesktop()) return;
  const fs = getWorkspace();
  if (!fs || fs.backend !== 'native') return;
  ticking = true;
  const gen = generation;
  try {
    const openPaths = getAllFileTabPaths();
    const openSet = new Set(openPaths);
    for (const path of signatures.keys()) {
      if (!openSet.has(path)) signatures.delete(path);
    }
    for (const path of openPaths) {
      if (gen !== generation) return;
      await watchOpenPath(fs, path, gen);
    }
  } finally {
    if (gen === generation) ticking = false;
  }
}

async function watchOpenPath(fs: AnyWorkspaceFs, path: string, gen: number): Promise<void> {
  if (isVirtualTab(path) || isPasteTab(path) || isImageEditDirty(path)) return;
  const existing = get(openFiles).find((file) => file.path === path);

  let stat: { size: number; mtimeMs: number } | null = null;
  try {
    stat = await fs.fileStat(path);
  } catch {
    stat = null;
  }
  if (gen !== generation) return;

  if (!stat) {
    signatures.delete(path);
    if (!reportedMissing.has(path)) {
      reportedMissing.add(path);
      refreshGitStatus();
    }
    return;
  }
  reportedMissing.delete(path);

  const sig = diskSignature(stat);
  const prev = sig ? signatures.get(path) : undefined;
  if (sig && prev === sig) return;
  // First sighting records the signature. The tab was just read from disk.
  if (sig && prev == null) {
    signatures.set(path, sig);
    return;
  }

  // Dirty buffer stays. The disk copy still changed, so the tab color follows git.
  if (existing?.dirty) {
    if (sig) signatures.set(path, sig);
    refreshGitStatus();
    return;
  }

  const binary = isBinaryMediaPath(path);
  const preview = isSvgPath(path) && get(svgPreviewPaths).has(path);
  if (!binary && existing) {
    try {
      await reloadCleanFileFromDisk(path);
    } catch {
      return;
    }
    if (gen !== generation) return;
  }
  if ((binary || preview) && sig) {
    mediaPreviewEpoch.update((cur) => ({ ...cur, [path]: (cur[path] ?? 0) + 1 }));
  }
  if (sig) signatures.set(path, sig);
  refreshGitStatus();
}
