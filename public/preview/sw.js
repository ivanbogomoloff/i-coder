/* Virtual file server for HTML preview. Scope is /preview/fs/ only.
   Path parser matches parsePreviewFsPath in client/src/lib/fs/preview.ts.
   File bytes come from the IDE window (PREVIEW_FS_CHANNEL); the stored handle is a fallback. */

const PREFIX = '/preview/fs/s/';
const CHANNEL = 'icoder-preview-fs';
const IDE_READ_TIMEOUT_MS = 4000;
const sessions = new Map();
const pendingReads = new Map();
const ideState = new Map();
const channel = new BroadcastChannel(CHANNEL);

channel.onmessage = (event) => {
  const data = event.data;
  if (!data || data.type !== 'read-result' || typeof data.id !== 'string') return;
  const waiter = pendingReads.get(data.id);
  if (!waiter) return;
  pendingReads.delete(data.id);
  waiter(data);
};

const MIME = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  wasm: 'application/wasm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  txt: 'text/plain; charset=utf-8',
  xml: 'application/xml',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  map: 'application/json',
};

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'launch') return;
  if (typeof data.sessionId !== 'string') return;
  if (data.rootHandle) {
    sessions.set(data.sessionId, data.rootHandle);
  }
  event.ports[0]?.postMessage({ type: 'ack' });
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(PREFIX)) return;
  if (event.request.method !== 'GET' && event.request.method !== 'HEAD') return;
  event.respondWith(serve(event.request, url));
});

function parsePath(pathname) {
  if (!pathname.startsWith(PREFIX)) return null;
  const rest = pathname.slice(PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  let sessionId;
  try {
    sessionId = decodeURIComponent(rest.slice(0, slash));
  } catch {
    return null;
  }
  if (!sessionId) return null;
  const decoded = [];
  for (const part of rest.slice(slash + 1).split('/')) {
    if (!part) continue;
    let seg;
    try {
      seg = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\')) return null;
    decoded.push(seg);
  }
  if (!decoded.length) return null;
  return { sessionId, parts: decoded };
}

function mimeFor(name) {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return MIME[ext] || 'application/octet-stream';
}

async function fileFrom(root, parts) {
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i]);
  }
  return dir.getFileHandle(parts[parts.length - 1]);
}

function cacheHeaders(extra) {
  return {
    'Cache-Control': 'no-store, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    Vary: '*',
    ...extra,
  };
}

function notFound() {
  return new Response('Not found', { status: 404, headers: cacheHeaders() });
}

function readFromIde(sessionId, parts, request) {
  if (ideState.get(sessionId) === 'down') return Promise.resolve(null);
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingReads.delete(id);
      if (ideState.get(sessionId) !== 'up') ideState.set(sessionId, 'down');
      resolve(null);
    }, IDE_READ_TIMEOUT_MS);
    pendingReads.set(id, (data) => {
      clearTimeout(timer);
      ideState.set(sessionId, 'up');
      resolve(data);
    });
    try {
      channel.postMessage({
        type: 'read',
        id,
        sessionId,
        parts,
        range: request.headers.get('Range'),
        method: request.method,
      });
    } catch {
      clearTimeout(timer);
      pendingReads.delete(id);
      if (ideState.get(sessionId) !== 'up') ideState.set(sessionId, 'down');
      resolve(null);
    }
  });
}

function responseFromIde(result, method, name) {
  if (!result || result.ok !== true) {
    if (result && result.ok === false && result.status === 404) return notFound();
    return null;
  }
  const headers = cacheHeaders({
    'Content-Type': mimeFor(name),
    'Accept-Ranges': 'bytes',
  });
  if (result.status === 416) {
    headers['Content-Range'] = result.contentRange || `bytes */${result.size ?? '*'}`;
    return new Response(null, { status: 416, headers });
  }
  if (method === 'HEAD') {
    if (typeof result.size !== 'number') return null;
    headers['Content-Length'] = String(result.size);
    return new Response(null, { status: 200, headers });
  }
  const body = bytesOf(result.body);
  if (!body) return null;
  headers['Content-Length'] = String(body.byteLength);
  if (result.status === 206) {
    if (typeof result.contentRange !== 'string') return null;
    headers['Content-Range'] = result.contentRange;
    return new Response(body, { status: 206, headers });
  }
  return new Response(body, { status: 200, headers });
}

function bytesOf(body) {
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) {
    return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  }
  return null;
}

/* One HTML line. preview-errors.ts PREVIEW_HTML_LINE_SHIFT must stay 1. */
const PREVIEW_BRIDGE_LINE = '<script>!function(){var S="icoder-preview-error";function send(k,m,f,l,c){try{parent.postMessage({source:S,kind:k,message:String(m==null?"":m).slice(0,500),filename:String(f||""),lineno:+l||0,colno:+c||0,page:location.href},"*")}catch(e){}}send("reset","","",0,0);window.addEventListener("error",function(e){var t=e.target;if(t&&t!==window){var tag=t.tagName;if(tag==="SCRIPT"||tag==="LINK"||tag==="IMG"){var url=t.src||t.href||"";send("resource","Не удалось загрузить "+url,url,0,0);return}}send("error",e.message||"Ошибка",e.filename,e.lineno,e.colno)},true);window.addEventListener("unhandledrejection",function(e){var r=e.reason;var msg=r&&(r.stack||r.message)?(r.stack||r.message):String(r);send("unhandledrejection",msg,"",0,0)});var orig=console.error;console.error=function(){var parts=[];for(var i=0;i<arguments.length;i++){var x=arguments[i];if(x instanceof Error)parts.push(x.stack||x.message);else{try{parts.push(typeof x==="string"?x:JSON.stringify(x))}catch(err){parts.push(String(x))}}}send("error",parts.join(" "),"",0,0);return orig.apply(console,arguments)}}();</script>\n';

function isHtmlFile(name) {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return ext === 'html' || ext === 'htm';
}

function injectPreviewBridge(buffer) {
  const bytes = new Uint8Array(buffer);
  let bom = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bom = 3;
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(bom));
  } catch {
    return buffer;
  }
  if (text.startsWith('<script>!function(){var S="icoder-preview-error"')) return buffer;
  const encoded = new TextEncoder().encode(PREVIEW_BRIDGE_LINE + text);
  if (!bom) return encoded;
  const out = new Uint8Array(bom + encoded.byteLength);
  out.set(bytes.subarray(0, bom), 0);
  out.set(encoded, bom);
  return out;
}

async function decorateHtml(response, name, method) {
  if (method === 'HEAD' || response.status !== 200 || !isHtmlFile(name)) return response;
  const body = await response.arrayBuffer();
  const next = injectPreviewBridge(body);
  const headers = new Headers(response.headers);
  headers.set('Content-Length', String(next.byteLength));
  return new Response(next, { status: 200, headers });
}

async function serve(request, url) {
  const parsed = parsePath(url.pathname);
  if (!parsed) return notFound();
  const name = parsed.parts[parsed.parts.length - 1];
  const fromIde = responseFromIde(await readFromIde(parsed.sessionId, parsed.parts, request), request.method, name);
  const response = fromIde || (await serveFromHandle(request, parsed, name));
  return decorateHtml(response, name, request.method);
}

async function serveFromHandle(request, parsed, name) {
  const root = sessions.get(parsed.sessionId);
  if (!root) return notFound();
  let handle;
  try {
    handle = await fileFrom(root, parsed.parts);
  } catch {
    return notFound();
  }
  const file = await handle.getFile();
  const mime = mimeFor(name);
  const headers = cacheHeaders({
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
  });
  if (request.method === 'HEAD') {
    headers['Content-Length'] = String(file.size);
    return new Response(null, { status: 200, headers });
  }
  const range = request.headers.get('Range');
  const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
  if (match) {
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : file.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= file.size || start > end) {
      return new Response(null, {
        status: 416,
        headers: cacheHeaders({ 'Content-Range': `bytes */${file.size}` }),
      });
    }
    const last = Math.min(end, file.size - 1);
    const slice = file.slice(start, last + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        ...headers,
        'Content-Range': `bytes ${start}-${last}/${file.size}`,
        'Content-Length': String(slice.size),
      },
    });
  }
  headers['Content-Length'] = String(file.size);
  return new Response(file.stream(), { status: 200, headers });
}
