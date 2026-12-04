import { get } from 'svelte/store';
import { getWorkspace } from '../fs/store';
import { currentProjectKey } from '../stores/project-history';
import { emitToast } from '../toast';
import { clearAutoloadCache } from './jump';
import {
  EMPTY_PHP_DETECT,
  LARAVEL_MARKERS,
  SYMFONY_MARKERS,
  detectPhpProject,
  frameworkNoticeText,
  composerPackages,
  type PhpDetect,
} from './detect';
import {
  frameworkPrefs,
  loadFrameworkNoticeSeen,
  openFrameworkSettings,
  phpDetect,
  saveFrameworkNoticeSeen,
} from './prefs';

/**
 * Read composer.json and the few framework marker files.
 * Updates `phpDetect` and, once per project, offers to enable a matched framework.
 */
export async function refreshPhpProject(): Promise<PhpDetect> {
  clearAutoloadCache();
  const fs = getWorkspace();
  if (!fs) {
    phpDetect.set({ ...EMPTY_PHP_DETECT });
    return { ...EMPTY_PHP_DETECT };
  }

  let hasComposer = false;
  let text: string | null = null;
  try {
    hasComposer = await fs.exists('composer.json');
    if (hasComposer) text = await fs.readFile('composer.json');
  } catch {
    text = null;
  }

  const packages = composerPackages(text);
  const present = new Set<string>();
  const markers = [
    ...(packages.symfony ? SYMFONY_MARKERS : []),
    ...(packages.laravel ? LARAVEL_MARKERS : []),
  ];
  for (const path of markers) {
    try {
      if (await fs.exists(path)) present.add(path);
    } catch {
      /* unreadable marker: treat as absent */
    }
  }

  const detected = detectPhpProject({ hasComposer, composerText: text, present });
  phpDetect.set(detected);
  await maybeFrameworkNotice(detected);
  return detected;
}

const frameworkNoticeSent = new Set<string>();

async function maybeFrameworkNotice(detected: PhpDetect): Promise<void> {
  const text = frameworkNoticeText(detected, get(frameworkPrefs));
  const projectKey = currentProjectKey();
  if (!text || !projectKey || frameworkNoticeSent.has(projectKey)) return;
  if (await loadFrameworkNoticeSeen(projectKey)) {
    frameworkNoticeSent.add(projectKey);
    return;
  }
  frameworkNoticeSent.add(projectKey);
  emitToast(text, {
    sticky: true,
    variant: 'info',
    action: { label: 'Настроить', onClick: openFrameworkSettings },
  });
  await saveFrameworkNoticeSeen(projectKey);
}
