import { tr } from '../i18n';
import type { ProjectFs } from './workspace';
import { joinAbsPath } from './preview';

const PREVIEW_DIR_NAME = 'icoder-preview';

/** Open a project file in the OS browser by its absolute path. */
export async function openDesktopPreview(fs: ProjectFs, relPath: string): Promise<void> {
  const abs =
    fs.backend === 'native' && fs.rootPath
      ? joinAbsPath(fs.rootPath, relPath)
      : await materializePreviewFile(fs, relPath);
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_preview_path', { path: abs });
}

/** Copy a file that has no disk path into the temp directory, keeping its relative path. */
async function materializePreviewFile(fs: ProjectFs, relPath: string): Promise<string> {
  if (!fs.readBytes) throw new Error(tr('lib.fs.unsupportedFs'));
  const bytes = await fs.readBytes(relPath);
  const { invoke } = await import('@tauri-apps/api/core');
  const temp = await invoke<string>('temp_dir');
  const sep = temp.includes('\\') ? '\\' : '/';
  const previewRoot = `${temp.replace(/[\\/]+$/, '')}${sep}${PREVIEW_DIR_NAME}`;
  const abs = joinAbsPath(previewRoot, relPath);
  const parent = abs.slice(0, Math.max(abs.lastIndexOf('/'), abs.lastIndexOf('\\')));
  const { allowNativeRoot } = await import('./tauri-workspace');
  const { mkdir, writeFile } = await import('@tauri-apps/plugin-fs');
  await allowNativeRoot(previewRoot);
  if (parent) await mkdir(parent, { recursive: true });
  await allowNativeRoot(previewRoot);
  await writeFile(abs, bytes);
  return abs;
}
