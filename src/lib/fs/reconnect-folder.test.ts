import { describe, expect, it } from 'vitest';
import { pickAndOpenRecentFolder } from './reconnect-folder';

function abortError(): DOMException {
  return new DOMException('The user aborted a request.', 'AbortError');
}

describe('pickAndOpenRecentFolder', () => {
  it('opens the picked folder with the previous project id', async () => {
    const picked = { name: 'pimcore' } as FileSystemDirectoryHandle;
    let openedWith: { handle: FileSystemDirectoryHandle; projectId: string } | null = null;
    const outcome = await pickAndOpenRecentFolder({
      projectId: 'project-pimcore',
      pick: async () => picked,
      open: async (handle, projectId) => {
        openedWith = { handle, projectId };
      },
    });
    expect(outcome).toBe('opened');
    expect(openedWith).toEqual({ handle: picked, projectId: 'project-pimcore' });
  });

  it('does not open anything when the folder dialog is cancelled', async () => {
    let opened = false;
    const outcome = await pickAndOpenRecentFolder({
      projectId: 'project-pimcore',
      pick: async () => {
        throw abortError();
      },
      open: async () => {
        opened = true;
      },
    });
    expect(outcome).toBe('cancelled');
    expect(opened).toBe(false);
  });
});
