import { invoke } from '@tauri-apps/api/core';
import type { SshConfig, SshListEntry, SshStat } from './types';

export type SshConnectArgs = {
  id: string;
  config: SshConfig;
  knownFingerprint?: string | null;
  acceptFingerprint?: string | null;
};

export function sshTest(args: SshConnectArgs): Promise<void> {
  return invoke('ssh_test', { args });
}

export function sshConnect(args: SshConnectArgs): Promise<void> {
  return invoke('ssh_connect', { args });
}

export function sshList(id: string, relPath: string): Promise<SshListEntry[]> {
  return invoke('ssh_list', { id, relPath });
}

export function sshRead(id: string, relPath: string): Promise<string> {
  return invoke('ssh_read', { id, relPath });
}

export function sshWrite(id: string, relPath: string, data: string, create: boolean): Promise<void> {
  return invoke('ssh_write', { id, relPath, data, create });
}

export function sshStat(id: string, relPath: string): Promise<SshStat> {
  return invoke('ssh_stat', { id, relPath });
}

export function sshMkdir(id: string, relPath: string): Promise<void> {
  return invoke('ssh_mkdir', { id, relPath });
}

export function sshRename(id: string, from: string, to: string): Promise<void> {
  return invoke('ssh_rename', { id, from, to });
}

export function sshRemove(id: string, relPath: string, recursive: boolean): Promise<void> {
  return invoke('ssh_remove', { id, relPath, recursive });
}

export function sshClose(id: string): Promise<void> {
  return invoke('ssh_close', { id });
}

export function sshMockReset(): Promise<void> {
  return invoke('ssh_mock_reset');
}

export function sshMockSeed(args: {
  host: string;
  port: number;
  remoteRoot?: string;
  fingerprint?: string;
  files: { path: string; content?: string; kind?: 'file' | 'directory' }[];
}): Promise<void> {
  return invoke('ssh_mock_seed', { args });
}

export function sshMockRead(args: {
  host: string;
  port: number;
  remoteRoot?: string;
  relPath: string;
}): Promise<string> {
  return invoke('ssh_mock_read', { args });
}
