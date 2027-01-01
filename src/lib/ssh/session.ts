import { tr } from '../i18n';
import { sshConfigOf } from './connections';
import { sshConnect, sshTest, type SshConnectArgs } from './api';
import { askSshHostTrust } from './host-trust';
import { knownFingerprint, saveKnownHost } from './known-hosts';
import type { SshConnection } from './types';

const UNKNOWN_PREFIX = 'UNKNOWN_HOST:';
const CHANGED_PREFIX = 'HOST_KEY_CHANGED:';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fingerprintOf(message: string, prefix: string): string | null {
  const i = message.indexOf(prefix);
  if (i < 0) return null;
  return message.slice(i + prefix.length).trim() || null;
}

async function withHostTrust(
  conn: SshConnection,
  run: (args: SshConnectArgs) => Promise<void>,
): Promise<void> {
  const known = await knownFingerprint(conn.host, conn.port);
  const base: SshConnectArgs = {
    id: conn.id,
    config: sshConfigOf(conn),
    knownFingerprint: known,
  };
  try {
    await run(base);
    return;
  } catch (err) {
    const message = errorText(err);
    const changed = fingerprintOf(message, CHANGED_PREFIX);
    if (changed) {
      await askSshHostTrust({
        host: conn.host,
        port: conn.port,
        fingerprint: changed,
        changed: true,
      });
      throw new Error(tr('modules.ssh.hostKeyChanged', { host: conn.host }));
    }
    const unknown = fingerprintOf(message, UNKNOWN_PREFIX);
    if (!unknown) throw err instanceof Error ? err : new Error(message);
    const ok = await askSshHostTrust({
      host: conn.host,
      port: conn.port,
      fingerprint: unknown,
      changed: false,
    });
    if (!ok) throw new Error(tr('modules.ssh.hostKeyRejected'));
    await run({ ...base, acceptFingerprint: unknown });
    await saveKnownHost(conn.host, conn.port, unknown);
  }
}

export async function testSshConnection(conn: SshConnection): Promise<void> {
  await withHostTrust(conn, sshTest);
}

export async function connectSsh(conn: SshConnection): Promise<void> {
  await withHostTrust(conn, sshConnect);
}
