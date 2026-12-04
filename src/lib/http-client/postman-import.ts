import { tr } from '../i18n';

/** Коллекция Postman v2.1, достаточная для генерации `.http`. */
export interface PostmanCollection {
  info?: {
    name?: string;
    description?: string;
  };
  item?: PostmanItem[];
}

interface PostmanItem {
  name?: string;
  request?: PostmanRequest;
  item?: PostmanItem[];
}

interface PostmanRequest {
  method?: string;
  url?:
    | string
    | {
        raw?: string;
        host?: string[];
        path?: string[];
        variable?: Array<{ key?: string; value?: string }>;
      };
  header?: Array<{ key?: string; value?: string; disabled?: boolean }>;
  body?: {
    mode?: string;
    raw?: string;
  };
  description?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asRequest(value: unknown): PostmanRequest | null {
  return asRecord(value) as PostmanRequest | null;
}

/**
 * Собирает файл JetBrains HTTP Client из коллекции Postman v2.1.
 * Папки обходятся рекурсивно, path-переменные `:id` становятся `{{id}}`.
 */
export function convertPostmanToHttp(collection: unknown): string {
  const doc = asRecord(collection) as PostmanCollection | null;
  if (!doc) throw new Error(tr('modules.http.postmanObject'));

  const info = asRecord(doc.info);
  const name = typeof info?.name === 'string' && info.name.trim() ? info.name.trim() : 'Postman';
  const blocks: string[] = [`###\n# Collection: ${name}\n###\n`];
  let requests = 0;

  function parseItems(items: unknown) {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      const item = asRecord(raw) as PostmanItem | null;
      if (!item) continue;
      if (Array.isArray(item.item)) {
        parseItems(item.item);
        continue;
      }
      const req = asRequest(item.request);
      if (!req) continue;

      const currentBlock: string[] = [];
      const itemName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Request';
      const description = typeof req.description === 'string' ? req.description.trim() : '';
      currentBlock.push(description ? `### ${itemName} - ${description}` : `### ${itemName}`);

      let rawUrl = '';
      if (typeof req.url === 'string') {
        rawUrl = req.url;
      } else if (req.url && typeof req.url.raw === 'string') {
        rawUrl = req.url.raw;
      }
      if (req.url && typeof req.url === 'object' && Array.isArray(req.url.variable)) {
        for (const variable of req.url.variable) {
          const key = variable?.key;
          if (!key) continue;
          rawUrl = rawUrl.replaceAll(`:${key}`, `{{${key}}}`);
        }
      }

      const method = (typeof req.method === 'string' && req.method.trim() ? req.method : 'GET').toUpperCase();
      currentBlock.push(`${method} ${rawUrl}`);

      let hasContentType = false;
      if (Array.isArray(req.header)) {
        for (const header of req.header) {
          if (!header || header.disabled) continue;
          if (typeof header.key !== 'string' || typeof header.value !== 'string') continue;
          currentBlock.push(`${header.key}: ${header.value}`);
          if (header.key.toLowerCase() === 'content-type') hasContentType = true;
        }
      }

      const rawBody = req.body?.mode === 'raw' && typeof req.body.raw === 'string' ? req.body.raw : '';
      if (rawBody) {
        const trimmed = rawBody.trim();
        if (!hasContentType && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
          currentBlock.push('Content-Type: application/json');
        }
        currentBlock.push('');
        currentBlock.push(rawBody);
      }

      blocks.push(currentBlock.join('\n'));
      requests += 1;
    }
  }

  parseItems(doc.item);
  if (requests === 0) throw new Error(tr('modules.http.postmanEmpty'));
  return blocks.join('\n\n');
}
