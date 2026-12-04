import { describe, expect, it } from 'vitest';
import { convertSwaggerToHttp } from './swagger-import';

describe('convertSwaggerToHttp', () => {
  it('builds OpenAPI 3 requests with $ref body and {{path}} params', () => {
    const http = convertSwaggerToHttp({
      openapi: '3.0.0',
      servers: [{ url: 'https://api.example.com/v1/' }],
      paths: {
        '/users/{id}': {
          parameters: [{ in: 'path', name: 'id' }],
          get: { summary: 'Get user' },
          post: {
            summary: 'Create user',
            requestBody: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/User' },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          User: {
            type: 'object',
            properties: {
              name: { type: 'string', example: 'Ada' },
              age: { type: 'integer' },
              active: { type: 'boolean' },
              tags: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    });

    expect(http).toBe(
      [
        '@baseUrl = https://api.example.com/v1',
        '',
        '### Get user',
        'GET {{baseUrl}}/users/{{id}}',
        'Content-Type: application/json',
        '',
        '### Create user',
        'POST {{baseUrl}}/users/{{id}}',
        'Content-Type: application/json',
        '',
        '{',
        '  "name": "Ada",',
        '  "age": 0,',
        '  "active": false,',
        '  "tags": [',
        '    "string"',
        '  ]',
        '}',
      ].join('\n'),
    );
  });

  it('reads Swagger 2 host, basePath and body parameter', () => {
    const http = convertSwaggerToHttp({
      swagger: '2.0',
      host: 'petstore.example.com',
      basePath: '/v2',
      schemes: ['https'],
      paths: {
        '/pets': {
          put: {
            description: 'Update pet',
            parameters: [
              { in: 'query', name: 'q' },
              { in: 'body', name: 'body', schema: { $ref: '#/definitions/Pet' } },
            ],
          },
        },
      },
      definitions: {
        Pet: {
          type: 'object',
          properties: { name: { type: 'string' } },
        },
      },
    });

    expect(http).toContain('@baseUrl = https://petstore.example.com/v2');
    expect(http).toContain('### Update pet');
    expect(http).toContain('PUT {{baseUrl}}/pets');
    expect(http).toContain('{\n  "name": "string"\n}');
  });

  it('falls back to localhost and a method title', () => {
    const http = convertSwaggerToHttp({
      paths: { '/health': { get: {} } },
    });
    expect(http).toBe(
      ['@baseUrl = http://localhost:8080', '', '### GET /health', 'GET {{baseUrl}}/health', 'Content-Type: application/json'].join(
        '\n',
      ),
    );
  });

  it('stops on a cyclic $ref instead of looping', () => {
    const http = convertSwaggerToHttp({
      servers: [{ url: 'http://localhost:8080' }],
      paths: {
        '/node': {
          post: {
            summary: 'Create',
            requestBody: {
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/Node' } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: { child: { $ref: '#/components/schemas/Node' } },
          },
        },
      },
    });
    expect(http).toContain('"child": null');
  });

  it('expands additionalProperties and enum defaults in the body', () => {
    const http = convertSwaggerToHttp({
      swagger: '2.0',
      paths: {
        '/ops/features/{uuid}': {
          put: {
            summary: 'PUT /ops/features/:uuid',
            parameters: [
              { name: 'uuid', in: 'path', type: 'string' },
              { name: 'body', in: 'body', schema: { $ref: '#/definitions/protobufStruct' } },
            ],
          },
        },
      },
      definitions: {
        protobufListValue: {
          type: 'object',
          properties: {
            values: { type: 'array', items: { $ref: '#/definitions/protobufValue' } },
          },
        },
        protobufNullValue: {
          type: 'string',
          enum: ['NULL_VALUE'],
          default: 'NULL_VALUE',
        },
        protobufStruct: {
          type: 'object',
          properties: {
            fields: {
              type: 'object',
              additionalProperties: { $ref: '#/definitions/protobufValue' },
            },
          },
        },
        protobufValue: {
          type: 'object',
          properties: {
            bool_value: { type: 'boolean' },
            list_value: { $ref: '#/definitions/protobufListValue' },
            null_value: { $ref: '#/definitions/protobufNullValue' },
            number_value: { type: 'number' },
            string_value: { type: 'string' },
            struct_value: { $ref: '#/definitions/protobufStruct' },
          },
        },
      },
    });

    expect(http).toContain(
      [
        '{',
        '  "fields": {',
        '    "additionalProp1": {',
        '      "bool_value": false,',
        '      "list_value": {',
        '        "values": [',
        '          null',
        '        ]',
        '      },',
        '      "null_value": "NULL_VALUE",',
        '      "number_value": 0,',
        '      "string_value": "string",',
        '      "struct_value": null',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('rejects a spec without requests', () => {
    expect(() => convertSwaggerToHttp({ paths: {} })).toThrow('The specification has no requests');
    expect(() => convertSwaggerToHttp(null)).toThrow('Expected an OpenAPI or Swagger object');
  });
});
