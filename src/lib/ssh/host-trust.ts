import { writable } from 'svelte/store';

export type SshHostPrompt = {
  host: string;
  port: number;
  fingerprint: string;
  changed: boolean;
};

export const sshHostPrompt = writable<(SshHostPrompt & { resolve: (ok: boolean) => void }) | null>(null);

export function askSshHostTrust(prompt: SshHostPrompt): Promise<boolean> {
  return new Promise((resolve) => {
    sshHostPrompt.set({ ...prompt, resolve });
  });
}

export function settleSshHostTrust(ok: boolean): void {
  sshHostPrompt.update((cur) => {
    cur?.resolve(ok);
    return null;
  });
}
