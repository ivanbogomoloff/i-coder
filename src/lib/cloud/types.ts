export type SyncProgress = {
  phase: 'pack' | 'upload' | 'commit' | 'download' | 'extract' | 'done' | 'error';
  doneBytes: number;
  totalBytes: number;
  message: string;
};

export type WorkspaceMode = 'local' | 'cloud';
