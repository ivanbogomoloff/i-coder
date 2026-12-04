import { boundaryFromBody } from './body';
import type { MultipartPart, ResolvedRequest } from './types';

const RAW_FILE_LINE = /^<\s+(\S+)\s*$/;

function shQuote(value: string): string {
  if (value === '') return "''";
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function formatMultipartPart(part: MultipartPart): string {
  if (part.kind === 'text') return `${part.name} = ${part.value}`;
  const type = part.contentType ? ` ; type=${part.contentType}` : '';
  return `${part.name} = < ${part.path}${type}`;
}

/** Request as it was sent: method, headers and body after `{{var}}` substitution. */
export function formatRequestSnapshot(resolved: ResolvedRequest): string {
  const lines = [`${resolved.method} ${resolved.url}`];
  for (const header of resolved.headers) lines.push(`${header.name}: ${header.value}`);
  let body: string | null = null;
  if (resolved.multipartParts?.length) {
    body = resolved.multipartParts.map(formatMultipartPart).join('\n');
  } else if (resolved.bodyFile) {
    body = `< ${resolved.bodyFile}`;
  } else if (resolved.multipartRaw) {
    body = resolved.multipartRaw;
  } else if (resolved.bodyText) {
    body = resolved.bodyText;
  }
  if (body) lines.push('', body);
  return lines.join('\n');
}

/** Build a POSIX curl command from a resolved request. */
export function toCurl(resolved: ResolvedRequest, opts?: { absoluteFileHint?: boolean }): string {
  const forms = formParts(resolved);
  const parts: string[] = ['curl', '-X', resolved.method, shQuote(resolved.url)];
  if (resolved.proxy) {
    parts.push('-x', shQuote(resolved.proxy));
  }
  for (const h of resolved.headers) {
    // Skip multipart content-type when using -F (curl sets it).
    if (forms && h.name.toLowerCase() === 'content-type' && /multipart\/form-data/i.test(h.value)) {
      continue;
    }
    parts.push('-H', shQuote(`${h.name}: ${h.value}`));
  }

  if (forms?.length) {
    for (const part of forms) {
      parts.push('-F', shQuote(formatCurlForm(part)));
    }
  } else if (resolved.bodyFile) {
    const path = opts?.absoluteFileHint ? resolved.bodyFile : resolved.bodyFile;
    parts.push('--data-binary', shQuote(`@${path}`));
  } else if (resolved.multipartRaw) {
    parts.push('--data-binary', shQuote(resolved.multipartRaw));
  } else if (resolved.bodyText) {
    parts.push('--data-raw', shQuote(resolved.bodyText));
  }

  return parts.join(' ');
}

function formatCurlForm(part: MultipartPart): string {
  if (part.kind === 'text') return `${part.name}=${part.value}`;
  const type = part.contentType ? `;type=${part.contentType}` : '';
  const fileName = part.fileName ? `;filename=${part.fileName}` : '';
  return `${part.name}=@${part.path}${type}${fileName}`;
}

function dispositionParam(header: string, key: string): string | undefined {
  const m = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(header);
  if (!m) return undefined;
  return m[1] ?? m[2];
}

/** PhpStorm boundary body → short parts for curl `-F` and fetch `FormData`. */
export function multipartPartsFromRaw(raw: string): MultipartPart[] | null {
  const boundary = boundaryFromBody(raw);
  if (!boundary) return null;
  const open = `--${boundary}`;
  const close = `--${boundary}--`;
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const parts: MultipartPart[] = [];
  let i = 0;
  while (i < lines.length && lines[i].trim() !== open && lines[i].trim() !== close) i++;
  while (i < lines.length) {
    const marker = lines[i].trim();
    if (marker === close) break;
    if (marker !== open) {
      i++;
      continue;
    }
    i++;
    const partHeaders: { name: string; value: string }[] = [];
    while (i < lines.length && lines[i].trim() !== '') {
      const hm = /^([^:]+):\s*(.*)$/.exec(lines[i]);
      if (hm) partHeaders.push({ name: hm[1].trim(), value: hm[2].trim() });
      i++;
    }
    if (i < lines.length && lines[i].trim() === '') i++;
    const bodyLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== open && lines[i].trim() !== close) {
      bodyLines.push(lines[i]);
      i++;
    }
    while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();

    const disposition =
      partHeaders.find((h) => h.name.toLowerCase() === 'content-disposition')?.value ?? '';
    const name = dispositionParam(disposition, 'name') ?? '';
    const meaningful = bodyLines.map((l) => l.trim()).filter(Boolean);
    const file = meaningful.length === 1 ? RAW_FILE_LINE.exec(meaningful[0]) : null;
    if (file) {
      const contentType = partHeaders.find((h) => h.name.toLowerCase() === 'content-type')?.value;
      const fileName =
        dispositionParam(disposition, 'filename') || file[1].split(/[/\\]/).pop() || 'file';
      parts.push({
        kind: 'file',
        name,
        path: file[1],
        contentType,
        fileName,
      });
    } else {
      parts.push({ kind: 'text', name, value: bodyLines.join('\n') });
    }
  }
  return parts.length ? parts : null;
}

function formParts(resolved: ResolvedRequest): MultipartPart[] | null {
  if (resolved.multipartParts?.length) return resolved.multipartParts;
  if (resolved.multipartRaw) return multipartPartsFromRaw(resolved.multipartRaw);
  return null;
}

function fetchFormSnippet(resolved: ResolvedRequest, parts: MultipartPart[]): string {
  const lines: string[] = [];
  if (resolved.proxy) {
    lines.push(
      `// Proxy ${resolved.proxy}: web uses X-Target-URL gateway; desktop/curl use an outbound proxy`,
    );
  }
  lines.push('const form = new FormData();');
  for (const part of parts) {
    if (part.kind === 'text') {
      lines.push(`form.append(${JSON.stringify(part.name)}, ${JSON.stringify(part.value)});`);
    } else {
      lines.push(
        `// form.append(${JSON.stringify(part.name)}, /* File from ${part.path} */, ${JSON.stringify(part.fileName || 'file')});`,
      );
    }
  }
  const headers = resolved.headers.filter((h) => h.name.toLowerCase() !== 'content-type');
  const init: string[] = [`method: ${JSON.stringify(resolved.method)}`, 'body: form'];
  if (headers.length) {
    init.push(`headers: ${JSON.stringify(Object.fromEntries(headers.map((h) => [h.name, h.value])), null, 2)}`);
  }
  lines.push(`await fetch(${JSON.stringify(resolved.url)}, {\n  ${init.join(',\n  ')}\n});`);
  return lines.join('\n');
}

/** Build a JS fetch snippet. */
export function toFetch(resolved: ResolvedRequest): string {
  const forms = formParts(resolved);
  if (forms?.length) return fetchFormSnippet(resolved, forms);

  const lines: string[] = [];
  if (resolved.proxy) {
    lines.push(
      `// Proxy ${resolved.proxy}: web uses X-Target-URL gateway; desktop/curl use an outbound proxy`,
    );
  }

  const headersObj = Object.fromEntries(resolved.headers.map((h) => [h.name, h.value]));
  const init: Record<string, unknown> = { method: resolved.method };
  if (Object.keys(headersObj).length) init.headers = headersObj;
  if (resolved.bodyFile) {
    lines.push(`// Body from file: ${resolved.bodyFile}`);
    init.body = `<contents of ${resolved.bodyFile}>`;
  } else if (resolved.bodyText) {
    init.body = resolved.bodyText;
  } else if (resolved.multipartRaw) {
    init.body = resolved.multipartRaw;
  }

  lines.push(`await fetch(${JSON.stringify(resolved.url)}, ${JSON.stringify(init, null, 2)});`);
  return lines.join('\n');
}
