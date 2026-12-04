import { isDesktop } from '../platform/detect';
import { tr } from '../i18n';
import { httpFetch } from '../platform/http';
import { prepareRequestBody } from './body';
import { formatRequestSnapshot } from './export';
import { pushRunResult, updateRunResult } from './history';
import { parseResponseBody, runPostResponseScript, runPreRequestScript } from './script';
import {
  envForSubstitution,
  resolveRequest,
  substituteScript,
  substituteText,
  type SubstituteContext,
  type VarLookup,
} from './substitute';
import { getFileVars, setFileVars } from './vars';
import {
  MAX_RESPONSE_BYTES,
  type HttpRequestBlock,
  type HttpRunResult,
  type ResolvedRequest,
  type ScriptTestResult,
} from './types';
import {
  applyGatewayForwardHeaders,
  effectiveHttpProxy,
  gatewayErrorMessage,
  isGatewayErrorResponse,
  isIcoderHttpClientProxy,
  resolveHttpClientProxyUrl,
} from './web-proxy';

export type RunOptions = {
  projectKey: string;
  httpFilePath: string;
  block: HttpRequestBlock;
  env: Record<string, string>;
  envProxy: string | null;
  proxyOverride: string | null;
  signal?: AbortSignal;
  /** History row id created before the request starts. */
  id?: string;
};

function scriptLookup(
  opts: RunOptions,
  runtimeVars: Record<string, string>,
  requestVars?: Record<string, string>,
): VarLookup {
  return {
    fileVars: opts.block.fileVars,
    runtimeVars,
    env: envForSubstitution(opts.env),
    requestVars,
  };
}

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildResolved(opts: {
  block: HttpRequestBlock;
  env: Record<string, string>;
  envProxy: string | null;
  proxyOverride: string | null;
  runtimeVars: Record<string, string>;
  requestVars?: Record<string, string>;
}): ResolvedRequest {
  const envProxy = opts.envProxy ?? (opts.env.proxy?.trim() || null);
  const ctx: SubstituteContext = {
    env: envForSubstitution(opts.env),
    fileVars: opts.block.fileVars,
    runtimeVars: opts.runtimeVars,
    requestVars: opts.requestVars,
    envProxy,
    proxyOverride: opts.proxyOverride,
  };
  const resolved = resolveRequest(opts.block, ctx);
  const proxy = effectiveHttpProxy(opts.proxyOverride, envProxy);
  return { ...resolved, proxy };
}

async function readLimitedBody(res: Response): Promise<{ text: string; size: number }> {
  const buf = await res.arrayBuffer();
  const size = buf.byteLength;
  const slice = size > MAX_RESPONSE_BYTES ? buf.slice(0, MAX_RESPONSE_BYTES) : buf;
  let text = new TextDecoder().decode(slice);
  if (size > MAX_RESPONSE_BYTES) {
    text += tr('modules.http.truncated', { size, shown: MAX_RESPONSE_BYTES });
  }
  return { text, size };
}

export async function runHttpRequest(opts: RunOptions): Promise<{
  result: HttpRunResult;
  resolved: ResolvedRequest | null;
}> {
  const id = opts.id ?? crypto.randomUUID();
  let runtimeVars = getFileVars(opts.projectKey, opts.httpFilePath);
  let requestVars: Record<string, string> = {};

  let preScriptError: string | null = null;
  let preScriptUnresolved: string[] = [];
  let tests: ScriptTestResult[] = [];
  let logs: string[] = [];
  if (opts.block.preScript) {
    const unresolvedScript: string[] = [];
    const source = substituteScript(opts.block.preScript, scriptLookup(opts, runtimeVars), unresolvedScript);
    if (unresolvedScript.length) {
      preScriptUnresolved = unresolvedScript;
    } else {
      const scriptRes = runPreRequestScript(source, runtimeVars);
      setFileVars(opts.projectKey, opts.httpFilePath, scriptRes.vars);
      runtimeVars = scriptRes.vars;
      requestVars = scriptRes.requestVars;
      preScriptError = scriptRes.error;
      tests = scriptRes.tests;
      logs = scriptRes.logs;
    }
  }

  const resolved = buildResolved({
    block: opts.block,
    env: opts.env,
    envProxy: opts.envProxy,
    proxyOverride: opts.proxyOverride,
    runtimeVars,
    requestVars,
  });

  const base: HttpRunResult = {
    id,
    at: Date.now(),
    method: resolved.method,
    url: resolved.url,
    startLine: opts.block.startLine,
    name: opts.block.name,
    status: null,
    statusText: '',
    durationMs: 0,
    sizeBytes: 0,
    headers: {},
    bodyText: '',
    requestText: formatRequestSnapshot(resolved),
    error: null,
    scriptError: preScriptError,
    tests,
    logs,
    pending: false,
  };

  if (preScriptUnresolved.length) {
    return {
      resolved,
      result: {
        ...base,
        error: tr('modules.http.missingVars', { names: preScriptUnresolved.join(', ') }),
      },
    };
  }

  if (preScriptError) {
    return { resolved, result: base };
  }

  if (resolved.unresolved.length) {
    return {
      resolved,
      result: {
        ...base,
        error: tr('modules.http.missingVars', { names: resolved.unresolved.join(', ') }),
      },
    };
  }

  if (!isHttpUrl(resolved.url)) {
    return {
      resolved,
      result: { ...base, error: tr('modules.http.badUrl', { url: resolved.url }) },
    };
  }

  const proxyUrl = resolved.proxy;
  const useWebGateway = !isDesktop() && !!proxyUrl;
  if (proxyUrl && isDesktop()) {
    try {
      const p = new URL(proxyUrl);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') {
        return { resolved, result: { ...base, error: tr('modules.http.badProxy', { url: proxyUrl }) } };
      }
    } catch {
      return { resolved, result: { ...base, error: tr('modules.http.badProxy', { url: proxyUrl }) } };
    }
  }
  if (useWebGateway && proxyUrl) {
    const absolute = resolveHttpClientProxyUrl(proxyUrl);
    try {
      const p = new URL(absolute);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') {
        return { resolved, result: { ...base, error: tr('modules.http.badProxy', { url: proxyUrl }) } };
      }
    } catch {
      return { resolved, result: { ...base, error: tr('modules.http.badProxy', { url: proxyUrl }) } };
    }
  }

  let headers: { name: string; value: string }[];
  let body: BodyInit | null;
  try {
    const unresolvedExtra: string[] = [];
    const prepared = await prepareRequestBody(opts.httpFilePath, resolved, (text) =>
      substituteText(
        text,
        {
          fileVars: opts.block.fileVars,
          runtimeVars,
          env: envForSubstitution(opts.env),
          requestVars,
        },
        unresolvedExtra,
      ),
    );
    if (unresolvedExtra.length) {
      return {
        resolved,
        result: {
          ...base,
          error: tr('modules.http.missingBodyVars', { names: unresolvedExtra.join(', ') }),
        },
      };
    }
    headers = prepared.headers;
    body = prepared.prepared.body;
  } catch (e) {
    return {
      resolved,
      result: { ...base, error: e instanceof Error ? e.message : String(e) },
    };
  }

  const headerInit = new Headers();
  for (const h of headers) headerInit.set(h.name, h.value);

  const started = performance.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    const onOuter = () => controller.abort();
    opts.signal?.addEventListener('abort', onOuter);
    let res: Response;
    try {
      if (useWebGateway && proxyUrl) {
        applyGatewayForwardHeaders(headerInit);
        headerInit.set('X-Target-URL', resolved.url);
        const gatewayUrl = resolveHttpClientProxyUrl(proxyUrl);
        const ownGateway = isIcoderHttpClientProxy(proxyUrl);
        res = await httpFetch(gatewayUrl, {
          method: resolved.method,
          headers: headerInit,
          body: resolved.method === 'GET' || resolved.method === 'HEAD' ? undefined : (body ?? undefined),
          credentials: ownGateway ? 'include' : 'omit',
          redirect: 'manual',
          signal: controller.signal,
        });
      } else {
        res = await httpFetch(resolved.url, {
          method: resolved.method,
          headers: headerInit,
          body: resolved.method === 'GET' || resolved.method === 'HEAD' ? undefined : (body ?? undefined),
          credentials: 'omit',
          redirect: 'follow',
          signal: controller.signal,
          proxyUrl: isDesktop() ? (proxyUrl ?? undefined) : undefined,
        });
      }
    } finally {
      clearTimeout(timeout);
      opts.signal?.removeEventListener('abort', onOuter);
    }

    const durationMs = Math.round(performance.now() - started);
    const { text, size } = await readLimitedBody(res);
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      respHeaders[k.toLowerCase()] = v;
    });

    if (useWebGateway && isGatewayErrorResponse(res)) {
      return {
        resolved,
        result: {
          ...base,
          status: res.status,
          statusText: res.statusText,
          durationMs,
          sizeBytes: size,
          headers: respHeaders,
          bodyText: text,
          error: await gatewayErrorMessage(res, text),
          tests,
        },
      };
    }

    let scriptError: string | null = null;
    if (resolved.postScript) {
      const unresolvedScript: string[] = [];
      const source = substituteScript(
        resolved.postScript,
        scriptLookup(opts, runtimeVars, requestVars),
        unresolvedScript,
      );
      if (unresolvedScript.length) {
        scriptError = tr('modules.http.missingVars', { names: unresolvedScript.join(', ') });
      } else {
        const scriptRes = runPostResponseScript(
          source,
          {
            status: res.status,
            headers: respHeaders,
            body: parseResponseBody(text, respHeaders['content-type'] ?? null),
            bodyText: text,
            time: durationMs,
          },
          runtimeVars,
        );
        setFileVars(opts.projectKey, opts.httpFilePath, scriptRes.vars);
        scriptError = scriptRes.error;
        tests = [...tests, ...scriptRes.tests];
        logs = [...logs, ...scriptRes.logs];
      }
    }

    return {
      resolved,
      result: {
        ...base,
        status: res.status,
        statusText: res.statusText,
        durationMs,
        sizeBytes: size,
        headers: respHeaders,
        bodyText: text,
        scriptError,
        tests,
        logs,
      },
    };
  } catch (e) {
    const durationMs = Math.round(performance.now() - started);
    const msg = e instanceof Error ? e.message : String(e);
    const corsHint =
      !isDesktop() && !useWebGateway && /failed to fetch|networkerror|cors/i.test(msg)
        ? tr('modules.http.corsHint')
        : '';
    return {
      resolved,
      result: {
        ...base,
        durationMs,
        error: msg + corsHint,
      },
    };
  }
}

/** Show the request in history immediately, then replace that row with the result. */
export async function runVisibleHttpBlock(opts: RunOptions): Promise<HttpRunResult> {
  const id = opts.id ?? crypto.randomUUID();
  const pending: HttpRunResult = {
    id,
    at: Date.now(),
    method: opts.block.method,
    url: opts.block.url,
    startLine: opts.block.startLine,
    name: opts.block.name,
    status: null,
    statusText: '',
    durationMs: 0,
    sizeBytes: 0,
    headers: {},
    bodyText: '',
    requestText: '',
    error: null,
    scriptError: null,
    tests: [],
    logs: [],
    pending: true,
  };
  pushRunResult(opts.httpFilePath, pending);
  try {
    const { result } = await runHttpRequest({ ...opts, id });
    updateRunResult(opts.httpFilePath, result);
    return result;
  } catch (e) {
    const failed: HttpRunResult = {
      ...pending,
      pending: false,
      error: e instanceof Error ? e.message : String(e),
    };
    updateRunResult(opts.httpFilePath, failed);
    return failed;
  }
}
