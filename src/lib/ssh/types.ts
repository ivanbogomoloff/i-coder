export type SshProtocol = 'ssh' | 'sftp';
export type SshAuth = 'password' | 'key';

export type SshConfig = {
  protocol: SshProtocol;
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
  password: string;
  keyPath: string;
  passphrase: string;
  remoteRoot: string;
};

export type SshConnection = SshConfig & {
  id: string;
  name: string;
  /** When true, local files can be uploaded using localRoot ↔ remoteRoot. */
  mappingEnabled: boolean;
  /** Project-relative local folder. Empty means the project root. */
  localRoot: string;
};

export type SshListEntry = {
  name: string;
  kind: 'file' | 'directory';
};

export type SshStat = {
  size: number;
  mtimeMs: number;
  kind: 'file' | 'directory';
};
