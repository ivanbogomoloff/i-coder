import type { ScriptTestResult } from './types';
import { tr } from '../i18n';
import { valueToStored, type FileVarMap } from './vars';

export type ScriptResponse = {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  bodyText: string;
  /** Round-trip time in milliseconds, same value as `HttpRunResult.durationMs`. */
  time: number;
};

export type ScriptRunResult = {
  vars: FileVarMap;
  /** Pre-request only: `request.variables` for this run (not persisted). */
  requestVars: FileVarMap;
  error: string | null;
  tests: ScriptTestResult[];
  logs: string[];
};

const MAX_LOG_LINES = 200;
const MAX_LOG_CHARS = 2000;

type ClientApi = {
  global: {
    set: (n: string, v: unknown) => void;
    get: (n: string) => string | undefined;
    clear: (n?: string) => void;
  };
  test: (name: unknown, fn: unknown) => void;
  assert: (condition: unknown, message?: unknown) => void;
  log: (...args: unknown[]) => void;
};

type RequestApi = {
  variables: {
    set: (n: string, v: unknown) => void;
    get: (n: string) => string | undefined;
  };
};

function assertionMessage(message: unknown): string {
  return typeof message === 'string' && message.trim() ? message : 'Assertion failed';
}

function testTitle(name: unknown): string {
  if (typeof name === 'string' && name.trim()) return name;
  return name == null || name === '' ? 'test' : String(name);
}

function failedTestLine(test: ScriptTestResult): string {
  if (!test.message) return test.name;
  return `${test.name}: ${assertionMessage(test.message)}`;
}

/** Failed `client.test` / `client.assert` calls, one per line. */
export function scriptErrorFromTests(tests: ScriptTestResult[]): string | null {
  const failed = tests.filter((t) => !t.ok);
  if (!failed.length) return null;
  return failed.map(failedTestLine).join('\n');
}

function logArg(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message;
  if (value === undefined) return 'undefined';
  if (typeof value === 'bigint') return value.toString();
  try {
    const json = JSON.stringify(value);
    if (typeof json === 'string') return json;
  } catch {
    /* circular or otherwise not serializable */
  }
  return String(value);
}

function clipLog(line: string): string {
  if (line.length <= MAX_LOG_CHARS) return line;
  return `${line.slice(0, MAX_LOG_CHARS)}…`;
}

/** Text for the Script response tab. Test lines are not repeated as `scriptError`. */
export function formatScriptResult(
  tests: ScriptTestResult[],
  scriptError: string | null,
  logs: string[] = [],
): string {
  const lines = [...logs, ...tests.map((t) => (t.ok ? `✓ ${t.name}` : `✗ ${failedTestLine(t)}`))];
  const fromTests = scriptErrorFromTests(tests);
  if (scriptError && scriptError !== fromTests) lines.push(scriptError);
  if (!lines.length) return tr('modules.http.scriptOk');
  return lines.join('\n');
}

function buildClient(initial: FileVarMap): {
  api: ClientApi;
  vars: FileVarMap;
  tests: ScriptTestResult[];
  logs: string[];
} {
  const vars: FileVarMap = { ...initial };
  const tests: ScriptTestResult[] = [];
  const logs: string[] = [];
  let inTest = false;
  const api: ClientApi = {
    global: {
      set(name: string, value: unknown) {
        if (!name || typeof name !== 'string') return;
        vars[name] = valueToStored(value);
      },
      get(name: string) {
        if (!Object.prototype.hasOwnProperty.call(vars, name)) return undefined;
        return vars[name];
      },
      clear(name?: string) {
        if (name) delete vars[name];
        else {
          for (const k of Object.keys(vars)) delete vars[k];
        }
      },
    },
    test(name, fn) {
      const title = testTitle(name);
      if (typeof fn !== 'function') {
        tests.push({ name: title, ok: false, message: tr('modules.http.testExpectsFn') });
        return;
      }
      inTest = true;
      try {
        fn();
        tests.push({ name: title, ok: true, message: null });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        tests.push({ name: title, ok: false, message });
      } finally {
        inTest = false;
      }
    },
    assert(condition, message) {
      const text = assertionMessage(message);
      if (!inTest) tests.push({ name: text, ok: !!condition, message: null });
      if (condition) return;
      throw new Error(text);
    },
    log(...args: unknown[]) {
      if (logs.length >= MAX_LOG_LINES) return;
      logs.push(clipLog(args.map(logArg).join(' ')));
    },
  };
  return { api, vars, tests, logs };
}

function buildRequestApi(): { api: RequestApi; requestVars: FileVarMap } {
  const requestVars: FileVarMap = {};
  const api: RequestApi = {
    variables: {
      set(name: string, value: unknown) {
        if (!name || typeof name !== 'string') return;
        requestVars[name] = valueToStored(value);
      },
      get(name: string) {
        if (!Object.prototype.hasOwnProperty.call(requestVars, name)) return undefined;
        return requestVars[name];
      },
    },
  };
  return { api, requestVars };
}

function executeScript(
  source: string,
  extraNames: string[],
  extraArgs: unknown[],
  initialVars: FileVarMap,
  timeoutMs: number,
  requestVars: FileVarMap = {},
): ScriptRunResult {
  const { api, vars, tests, logs } = buildClient(initialVars);
  let error: string | null = null;
  try {
    const fn = new Function('client', ...extraNames, `"use strict";\n${source}`) as (
      client: ClientApi,
      ...rest: unknown[]
    ) => void;

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
    }, timeoutMs);

    try {
      fn(api, ...extraArgs);
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) {
      error = tr('modules.http.scriptTimeout', { ms: timeoutMs });
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  if (!error) error = scriptErrorFromTests(tests);
  return { vars, requestVars, error, tests, logs };
}

/** Run a pre-request script. Binds `client` and `request`; `response` is not available. */
export function runPreRequestScript(
  source: string,
  initialVars: FileVarMap,
  timeoutMs = 2000,
): ScriptRunResult {
  const { api: request, requestVars } = buildRequestApi();
  return executeScript(source, ['request'], [request], initialVars, timeoutMs, requestVars);
}

/** Run post-response script; returns updated var map (or previous on error before any set — still applies sets made before throw). */
export function runPostResponseScript(
  source: string,
  response: ScriptResponse,
  initialVars: FileVarMap,
  timeoutMs = 2000,
): ScriptRunResult {
  return executeScript(source, ['response'], [response], initialVars, timeoutMs);
}

export function parseResponseBody(bodyText: string, contentType: string | null): unknown {
  const ct = (contentType ?? '').toLowerCase();
  if (ct.includes('json') || /^\s*[{[]/.test(bodyText)) {
    try {
      return JSON.parse(bodyText) as unknown;
    } catch {
      return bodyText;
    }
  }
  return bodyText;
}
