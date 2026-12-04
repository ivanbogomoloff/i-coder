export type RestoreTarget = 'local' | 'cloud' | 'memory' | 'none';

/**
 * Which workspace to reopen. A local folder and a saved cloud project win over
 * an unsaved in-browser project. A cloud session without auth is left closed.
 */
export function chooseRestoreTarget(input: {
  hasLocalHandle: boolean;
  hasCloudSession: boolean;
  authenticated: boolean;
  hasMemorySession: boolean;
}): RestoreTarget {
  if (input.hasLocalHandle) return 'local';
  if (input.hasCloudSession) return input.authenticated ? 'cloud' : 'none';
  if (input.hasMemorySession) return 'memory';
  return 'none';
}
