export function isDirectoryPickerAbort(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

/**
 * Pick a folder and open it as an existing recent project.
 * `pick` runs before `open`, so the click can show the system folder dialog.
 * Cancelling the dialog does not open or change the current project.
 */
export async function pickAndOpenRecentFolder(opts: {
  projectId: string;
  pick: () => Promise<FileSystemDirectoryHandle>;
  open: (handle: FileSystemDirectoryHandle, projectId: string) => Promise<void>;
}): Promise<'cancelled' | 'opened'> {
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await opts.pick();
  } catch (error) {
    if (isDirectoryPickerAbort(error)) return 'cancelled';
    throw error;
  }
  await opts.open(handle, opts.projectId);
  return 'opened';
}
