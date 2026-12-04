import { tr } from '../i18n';

/** Упрощённая схема OpenAPI 3 / Swagger 2, достаточная для генерации `.http`. */
export interface OpenAPISchema {
  openapi?: string;
  swagger?: string;
  paths?: Record<string, Record<string, unknown>>;
  servers?: { url?: string }[];
  host?: string;
  basePath?: string;
  schemes?: string[];
  components?: {
    schemas?: Record<string, unknown>;
  };
  definitions?: Record<string, unknown>;
}

const DEFAULT_BASE_URL = 'http://localhost:8080';
const METHODS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'];

interface SchemaObject {
  $ref?: string;
  type?: string;
  example?: unknown;
  default?: unknown;
  enum?: unknown[];
  properties?: Record<string, SchemaObject>;
  items?: SchemaObject;
  additionalProperties?: SchemaObject | boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asSchema(value: unknown): SchemaObject | null {
  return asRecord(value) as SchemaObject | null;
}

/** Базовый URL из `servers`, иначе Swagger 2 `host` + `basePath`, иначе localhost. */
export function baseUrlFromSpec(spec: OpenAPISchema): string {
  const server = spec.servers?.[0]?.url;
  if (typeof server === 'string' && server.trim()) {
    return server.trim().replace(/\/$/, '');
  }
  if (spec.host && spec.host.trim()) {
    const scheme = spec.schemes?.[0] || 'https';
    const base = spec.basePath || '';
    return `${scheme}://${spec.host.trim()}${base}`.replace(/\/$/, '');
  }
  return DEFAULT_BASE_URL;
}

function refName(ref: string): string {
  const name = ref.split('/').pop() ?? '';
  return decodeURIComponent(name);
}

function primitiveMock(schema: SchemaObject): unknown {
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (schema.type === 'string') return 'string';
  if (schema.type === 'number' || schema.type === 'integer') return 0;
  if (schema.type === 'boolean') return false;
  return null;
}

function generateMockBody(
  schema: SchemaObject | null | undefined,
  schemas: Record<string, unknown>,
  stack: string[] = [],
): unknown {
  if (!schema) return null;
  if (schema.$ref) {
    const name = refName(schema.$ref);
    if (!name || stack.includes(name)) return null;
    return generateMockBody(asSchema(schemas[name]), schemas, [...stack, name]);
  }
  const extra = schema.additionalProperties;
  const extraSchema = extra && extra !== true ? asSchema(extra) : null;
  if (schema.type === 'object' || schema.properties || extraSchema) {
    const obj: Record<string, unknown> = {};
    if (schema.properties) {
      for (const [key, prop] of Object.entries(schema.properties)) {
        obj[key] = generateMockBody(asSchema(prop), schemas, stack);
      }
    }
    if (extraSchema && !Object.prototype.hasOwnProperty.call(obj, 'additionalProp1')) {
      obj.additionalProp1 = generateMockBody(extraSchema, schemas, stack);
    }
    return obj;
  }
  if (schema.type === 'array') {
    return [generateMockBody(asSchema(schema.items), schemas, stack)];
  }
  return primitiveMock(schema);
}

function bodySchemaOf(operation: Record<string, unknown>): SchemaObject | null {
  const requestBody = asRecord(operation.requestBody);
  const content = asRecord(requestBody?.content);
  const jsonBody = asRecord(content?.['application/json']);
  if (jsonBody && 'schema' in jsonBody) return asSchema(jsonBody.schema);

  if (!Array.isArray(operation.parameters)) return null;
  for (const param of operation.parameters) {
    const rec = asRecord(param);
    if (rec?.in === 'body' && 'schema' in rec) return asSchema(rec.schema);
  }
  return null;
}

/**
 * Собирает файл JetBrains HTTP Client из OpenAPI 3 или Swagger 2.
 * `defaultBaseUrl` перекрывает адрес из спецификации.
 */
export function convertSwaggerToHttp(spec: unknown, defaultBaseUrl?: string): string {
  const doc = asRecord(spec) as OpenAPISchema | null;
  if (!doc) throw new Error(tr('modules.http.swaggerObject'));

  const baseUrl = (defaultBaseUrl?.trim() || baseUrlFromSpec(doc)).replace(/\/$/, '');
  const blocks: string[] = [`@baseUrl = ${baseUrl}`];
  const schemas = {
    ...(doc.definitions ?? {}),
    ...(doc.components?.schemas ?? {}),
  };
  const paths = doc.paths ?? {};

  for (const [path, methods] of Object.entries(paths)) {
    if (!methods || typeof methods !== 'object') continue;
    for (const [method, raw] of Object.entries(methods)) {
      if (!METHODS.includes(method.toLowerCase())) continue;
      const operation = asRecord(raw);
      if (!operation) continue;

      const currentBlock: string[] = [];
      const title =
        (typeof operation.summary === 'string' && operation.summary.trim()) ||
        (typeof operation.description === 'string' && operation.description.trim()) ||
        '';
      currentBlock.push(title ? `### ${title}` : `### ${method.toUpperCase()} ${path}`);

      const jetBrainsPath = path.replace(/{([^}]+)}/g, '{{$1}}');
      currentBlock.push(`${method.toUpperCase()} {{baseUrl}}${jetBrainsPath}`);
      currentBlock.push('Content-Type: application/json');

      const bodySchema = bodySchemaOf(operation);
      if (bodySchema) {
        const mockObj = generateMockBody(bodySchema, schemas);
        if (mockObj) {
          currentBlock.push('');
          currentBlock.push(JSON.stringify(mockObj, null, 2));
        }
      }
      blocks.push(currentBlock.join('\n'));
    }
  }

  if (blocks.length < 2) throw new Error(tr('modules.http.swaggerEmpty'));
  return blocks.join('\n\n');
}
