import { getWorkspace } from '../fs/store';
import { tr } from '../i18n';
import { storageGet, storageRemove, storageSet } from '../platform/local-store';
import { dirOf } from './paths';

export type HttpEnvFile = Record<string, Record<string, string>>;

function asString(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function parseEnvJson(text: string): HttpEnvFile {
  const raw = JSON.parse(text) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: HttpEnvFile = {};
  for (const [envName, vals] of Object.entries(raw as Record<string, unknown>)) {
    if (!vals || typeof vals !== 'object' || Array.isArray(vals)) continue;
    const map: Record<string, string> = {};
    for (const [k, v] of Object.entries(vals as Record<string, unknown>)) {
      map[k] = asString(v);
    }
    out[envName] = map;
  }
  return out;
}

function mergeEnvFiles(publicFile: HttpEnvFile, privateFile: HttpEnvFile): HttpEnvFile {
  const names = new Set([...Object.keys(publicFile), ...Object.keys(privateFile)]);
  const out: HttpEnvFile = {};
  for (const name of names) {
    out[name] = { ...(publicFile[name] ?? {}), ...(privateFile[name] ?? {}) };
  }
  return out;
}

async function tryRead(rel: string): Promise<string | null> {
  const ws = getWorkspace();
  if (!ws) return null;
  try {
    if (!(await ws.exists(rel))) return null;
    return await ws.readFile(rel);
  } catch {
    return null;
  }
}

/** Walk from http file dir up to project root; nearer files win. */
export async function loadHttpEnvironments(httpFilePath: string): Promise<{
  names: string[];
  byName: HttpEnvFile;
}> {
  const dirs: string[] = [];
  let cur = dirOf(httpFilePath);
  for (;;) {
    dirs.push(cur);
    if (!cur) break;
    const i = cur.lastIndexOf('/');
    cur = i < 0 ? '' : cur.slice(0, i);
  }

  let merged: HttpEnvFile = {};
  // Root first, then nearer — nearer overwrites.
  for (const dir of [...dirs].reverse()) {
    const pubPath = dir ? `${dir}/http-client.env.json` : 'http-client.env.json';
    const privPath = dir ? `${dir}/http-client.private.env.json` : 'http-client.private.env.json';
    let pub: HttpEnvFile = {};
    let priv: HttpEnvFile = {};
    const pubText = await tryRead(pubPath);
    if (pubText) {
      try {
        pub = parseEnvJson(pubText);
      } catch {
        /* ignore broken */
      }
    }
    const privText = await tryRead(privPath);
    if (privText) {
      try {
        priv = parseEnvJson(privText);
      } catch {
        /* ignore broken */
      }
    }
    const layer = mergeEnvFiles(pub, priv);
    merged = mergeEnvFiles(merged, layer);
  }

  const names = Object.keys(merged).sort((a, b) => a.localeCompare(b));
  return { names, byName: merged };
}

export const ENV_TEMPLATE = `{
  "dev": {
    "baseUrl": "http://localhost:3000",
    "email": "user@example.com",
    "password": "secret"
  },
  "prod": {
    "baseUrl": "https://api.example.com"
  }
}
`;

const ENV_NAME_KEY = 'httpClient.envName:';
const PROXY_KEY = 'httpClient.proxy:';

export function storageProjectKey(projectKey: string): string {
  return projectKey || 'default';
}

export function loadSelectedEnvName(projectKey: string): string | null {
  try {
    return storageGet(ENV_NAME_KEY + storageProjectKey(projectKey));
  } catch {
    return null;
  }
}

export function saveSelectedEnvName(projectKey: string, name: string | null): void {
  try {
    const key = ENV_NAME_KEY + storageProjectKey(projectKey);
    if (!name) storageRemove(key);
    else storageSet(key, name);
  } catch {
    /* ignore */
  }
}

export function loadProxyOverride(projectKey: string): string {
  try {
    return storageGet(PROXY_KEY + storageProjectKey(projectKey)) ?? '';
  } catch {
    return '';
  }
}

export function saveProxyOverride(projectKey: string, proxy: string): void {
  try {
    const key = PROXY_KEY + storageProjectKey(projectKey);
    if (!proxy.trim()) storageRemove(key);
    else storageSet(key, proxy);
  } catch {
    /* ignore */
  }
}

export type EnvKeyLocation = {
  /** 1-based line. */
  line: number;
  /** 0-based column of the opening quote. */
  column: number;
  /** 0-based exclusive column of the closing quote. */
  endColumn: number;
};

export type EnvKeyHit = EnvKeyLocation & { path: string };

/** Private then public, from the file's directory up to the project root. */
export function envFilesNearerFirst(httpFilePath: string): string[] {
  const dirs: string[] = [];
  let cur = dirOf(httpFilePath);
  for (;;) {
    dirs.push(cur);
    if (!cur) break;
    const i = cur.lastIndexOf('/');
    cur = i < 0 ? '' : cur.slice(0, i);
  }
  const paths: string[] = [];
  for (const dir of dirs) {
    paths.push(
      dir ? `${dir}/http-client.private.env.json` : 'http-client.private.env.json',
      dir ? `${dir}/http-client.env.json` : 'http-client.env.json',
    );
  }
  return paths;
}

function indexToLineCol(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let column = 0;
  const end = Math.min(Math.max(index, 0), text.length);
  for (let i = 0; i < end; i++) {
    if (text[i] === '\n') {
      line++;
      column = 0;
    } else if (text[i] !== '\r') {
      column++;
    }
  }
  return { line, column };
}

function readJsonString(text: string, start: number): { value: string; end: number } | null {
  if (text[start] !== '"') return null;
  let value = '';
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next == null) return null;
      value += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
      i += 2;
      continue;
    }
    if (ch === '"') return { value, end: i + 1 };
    if (ch === '\n') return null;
    value += ch;
    i++;
  }
  return null;
}

/**
 * Location of `key` inside the top-level object named `envName`.
 * Only direct properties of that object count. The last duplicate wins.
 */
export function locateEnvKey(text: string, envName: string, key: string): EnvKeyLocation | null {
  let depth = 0;
  let inTarget = false;
  let arm: 'none' | 'needColon' | 'needBrace' = 'none';
  let found: EnvKeyLocation | null = null;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (arm === 'needColon') {
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === ':') {
        arm = 'needBrace';
        i++;
        continue;
      }
      arm = 'none';
    }
    if (arm === 'needBrace') {
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === '{') {
        depth++;
        inTarget = true;
        arm = 'none';
        i++;
        continue;
      }
      arm = 'none';
    }

    if (ch === '"') {
      const str = readJsonString(text, i);
      if (!str) return found;
      let j = str.end;
      while (j < text.length && /\s/.test(text[j])) j++;
      const isKey = text[j] === ':';
      if (isKey && depth === 2 && inTarget && str.value === key) {
        const start = indexToLineCol(text, i);
        const end = indexToLineCol(text, str.end);
        found = { line: start.line, column: start.column, endColumn: end.column };
      } else if (isKey && depth === 1 && str.value === envName) {
        arm = 'needColon';
      }
      i = str.end;
      continue;
    }

    if (ch === '{') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      if (inTarget && depth === 2) {
        inTarget = false;
        if (found) return found;
      }
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    i++;
  }
  return found;
}

/** First file in `files` (nearer private first) that defines the key. */
export function firstEnvKeyHit(
  files: { path: string; text: string }[],
  envName: string,
  key: string,
): EnvKeyHit | null {
  for (const file of files) {
    const loc = locateEnvKey(file.text, envName, key);
    if (loc) return { path: file.path, ...loc };
  }
  return null;
}

/** Definition of `key` in the selected environment, nearer files and private files first. */
export async function findEnvKeyDefinition(
  httpFilePath: string,
  envName: string,
  key: string,
): Promise<EnvKeyHit | null> {
  const files: { path: string; text: string }[] = [];
  for (const path of envFilesNearerFirst(httpFilePath)) {
    const text = await tryRead(path);
    if (text == null) continue;
    files.push({ path, text });
  }
  return firstEnvKeyHit(files, envName, key);
}

export async function ensureEnvFile(): Promise<string> {
  const ws = getWorkspace();
  if (!ws) throw new Error(tr('modules.common.projectNotOpen'));
  const path = 'http-client.env.json';
  if (!(await ws.exists(path))) {
    await ws.createFile(path, ENV_TEMPLATE);
  }
  return path;
}
