import type { ProjectFs } from './workspace';

export function isLocalDisk(
  fs: ProjectFs | null | undefined,
): fs is ProjectFs & { readBytes(relPath: string): Promise<Uint8Array> } {
  return !!fs && (fs.backend === 'fsa' || fs.backend === 'native');
}
