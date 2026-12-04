import { describe, expect, it } from 'vitest';
import { parseHttpFile, requestAtLine } from './parse';
import { resolveRequest } from './substitute';
import { toCurl, toFetch } from './export';
import { formatScriptResult, runPostResponseScript, runPreRequestScript } from './script';

const SAMPLE = `
@host = {{baseUrl}}

### Auth
POST {{host}}/auth/login
Content-Type: application/json

{ "email": "{{email}}" }

> {%
client.global.set("token", response.body.token);
%}

### List
GET {{host}}/users
Authorization: Bearer {{token}}

### Upload
POST {{host}}/upload
Content-Type: multipart/form-data

title = hello
file = < ./photo.png ; type=image/png

### From file
POST {{host}}/users
Content-Type: application/json

< ./fixtures/user.json
`.trim();

describe('parseHttpFile', () => {
  it('parses multiple requests, scripts, multipart and file body', () => {
    const blocks = parseHttpFile(SAMPLE);
    expect(blocks).toHaveLength(4);
    expect(blocks[0].name).toBe('Auth');
    expect(blocks[0].method).toBe('POST');
    expect(blocks[0].postScript).toContain('client.global.set');
    expect(blocks[0].preScript).toBeNull();
    expect(blocks[0].body).toContain('email');
    expect(blocks[0].bodyStartLine).not.toBeNull();
    expect(blocks[0].fileVars.host).toBe('{{baseUrl}}');

    expect(blocks[1].name).toBe('List');
    expect(blocks[1].headers[0].name).toBe('Authorization');

    expect(blocks[2].multipartParts).toEqual([
      { kind: 'text', name: 'title', value: 'hello' },
      {
        kind: 'file',
        name: 'file',
        path: './photo.png',
        contentType: 'image/png',
        fileName: 'photo.png',
      },
    ]);

    expect(blocks[3].bodyFile).toBe('./fixtures/user.json');
  });

  it('keeps a PhpStorm boundary body as multipartRaw', () => {
    const [block] = parseHttpFile(`
### start — не .txt
# @name startNotTxt
POST {{markingHost}}/marking/v1/processes/status-check-bulk/start
Authorization: Bearer {{accessToken}}
Accept: application/json
Accept-Language: ru
Content-Type: multipart/form-data; boundary=Boundary

--Boundary
Content-Disposition: form-data; name="activityId"

{{markingActivityId}}
--Boundary
Content-Disposition: form-data; name="file"; filename="codes.csv"
Content-Type: text/csv

< ./samples/codes.csv
--Boundary--
`);
    expect(block.multipartParts).toBeNull();
    expect(block.body).toBe('');
    expect(block.bodyFile).toBeNull();
    expect(block.multipartRaw).toContain('--Boundary');
    expect(block.multipartRaw).toContain('name="activityId"');
    expect(block.multipartRaw).toContain('< ./samples/codes.csv');
    expect(block.multipartRaw).toContain('--Boundary--');
    expect(block.headers.find((h) => h.name === 'Content-Type')?.value).toBe(
      'multipart/form-data; boundary=Boundary',
    );
  });

  it('keeps the run block when @name is JetBrains request metadata', () => {
    const [block] = parseHttpFile(`
### Получить JWT токен (admin:admin123)
@name loginRequest
POST {{baseUrl}}/api/auth/login
Content-Type: application/json

{
  "username": "admin",
  "password": "admin123"
}
`);
    expect(block.method).toBe('POST');
    expect(block.url).toBe('{{baseUrl}}/api/auth/login');
    expect(block.name).toBe('Получить JWT токен (admin:admin123)');
    expect(block.body).toContain('"password": "admin123"');
    expect(block.fileVars).not.toHaveProperty('name');
  });

  it('uses bare @name as the request name when there is no ### title', () => {
    const [untitled] = parseHttpFile('@name loginRequest\nPOST /api/auth/login\n');
    expect(untitled.name).toBe('loginRequest');
    expect(untitled.method).toBe('POST');

    const [emptyHeading] = parseHttpFile('###\n@name loginRequest\nGET /health\n');
    expect(emptyHeading.name).toBe('loginRequest');
    expect(emptyHeading.method).toBe('GET');
  });

  it('keeps @name = value as a file variable', () => {
    const [block] = parseHttpFile('@name = loginRequest\nGET /health\n');
    expect(block.name).toBeNull();
    expect(block.method).toBe('GET');
    expect(block.fileVars.name).toBe('loginRequest');
  });

  it('skips unknown @ directives so they do not drop the request', () => {
    const blocks = parseHttpFile('### A\nGET /a\n\n### B\n@name bReq\n@no-redirect\n@timeout 30\nGET /b\n');
    expect(blocks).toHaveLength(2);
    expect(blocks[1].name).toBe('B');
    expect(blocks[1].url).toBe('/b');
    expect(blocks[1].fileVars).not.toHaveProperty('no-redirect');
  });

  it('requestAtLine finds the block under the caret', () => {
    const blocks = parseHttpFile(SAMPLE);
    const line = SAMPLE.split('\n').findIndex((l) => l.startsWith('GET {{host}}/users'));
    expect(requestAtLine(blocks, line)?.name).toBe('List');
  });
});

describe('resolveRequest', () => {
  it('substitutes with runtime over env and collects unresolved', () => {
    const [auth] = parseHttpFile(SAMPLE);
    const resolved = resolveRequest(auth, {
      env: { baseUrl: 'https://api.test', email: 'a@b.c' },
      fileVars: auth.fileVars,
      runtimeVars: {},
      envProxy: 'http://127.0.0.1:8888',
    });
    expect(resolved.url).toBe('https://api.test/auth/login');
    expect(resolved.bodyText).toContain('a@b.c');
    expect(resolved.proxy).toBe('http://127.0.0.1:8888');
    expect(resolved.unresolved).toEqual([]);
  });

  it('prefers runtime vars over env', () => {
    const blocks = parseHttpFile(SAMPLE);
    const list = blocks[1];
    const resolved = resolveRequest(list, {
      env: { baseUrl: 'https://api.test', token: 'from-env' },
      fileVars: list.fileVars,
      runtimeVars: { token: 'from-script' },
    });
    expect(resolved.headers.find((h) => h.name === 'Authorization')?.value).toBe(
      'Bearer from-script',
    );
  });
});

describe('export', () => {
  it('builds curl with -x and -F', () => {
    const blocks = parseHttpFile(SAMPLE);
    const upload = resolveRequest(blocks[2], {
      env: { baseUrl: 'https://api.test' },
      fileVars: blocks[2].fileVars,
      runtimeVars: {},
      proxyOverride: 'http://proxy:8080',
    });
    const curl = toCurl(upload);
    expect(curl).toContain("-x 'http://proxy:8080'");
    expect(curl).toContain("-F 'title=hello'");
    expect(curl).toContain("-F 'file=@./photo.png;type=image/png");
  });

  it('builds fetch snippet', () => {
    const blocks = parseHttpFile(SAMPLE);
    const list = resolveRequest(blocks[1], {
      env: { baseUrl: 'https://api.test' },
      fileVars: blocks[1].fileVars,
      runtimeVars: { token: 'abc' },
    });
    const snippet = toFetch(list);
    expect(snippet).toContain('fetch("https://api.test/users"');
    expect(snippet).toContain('Bearer abc');
  });
});

const responseOk = {
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: { token: 'xyz', accessToken: 'tok' },
  bodyText: '{"token":"xyz","accessToken":"tok"}',
  time: 42,
};

describe('runPostResponseScript', () => {
  it('sets globals from JSON body', () => {
    const { vars, error, tests } = runPostResponseScript(
      'client.global.set("token", response.body.token);',
      responseOk,
      {},
    );
    expect(error).toBeNull();
    expect(tests).toEqual([]);
    expect(vars.token).toBe('xyz');
  });

  it('runs client.test, keeps sets made before a failed assert, and continues', () => {
    const { vars, error, tests } = runPostResponseScript(
      `client.test("Токен получен", function() {
         client.assert(response.status === 200, "Ожидался статус 200");
         client.global.set("auth_token", response.body.accessToken);
         client.assert(response.time < 10, "Слишком медленно: " + response.time);
       });
       client.test("скорость", function() {
         client.global.set("seen_time", String(response.time));
         client.assert(response.time === 42, "time");
       });`,
      responseOk,
      {},
    );
    expect(tests).toEqual([
      { name: 'Токен получен', ok: false, message: 'Слишком медленно: 42' },
      { name: 'скорость', ok: true, message: null },
    ]);
    expect(error).toBe('Токен получен: Слишком медленно: 42');
    expect(vars.auth_token).toBe('tok');
    expect(vars.seen_time).toBe('42');
    expect(formatScriptResult(tests, error)).toBe(
      '✗ Токен получен: Слишком медленно: 42\n✓ скорость',
    );
  });

  it('records client.assert outside client.test and stops on failure', () => {
    const failed = runPostResponseScript(
      'client.assert(response.status === 201, "Ожидался статус 201");',
      responseOk,
      {},
    );
    expect(failed.tests).toEqual([{ name: 'Ожидался статус 201', ok: false, message: null }]);
    expect(failed.error).toBe('Ожидался статус 201');
    expect(formatScriptResult(failed.tests, failed.error)).toBe('✗ Ожидался статус 201');

    const passed = runPostResponseScript(
      'client.assert(response.status === 200, "статус"); client.assert(response.body.token, "токен");',
      responseOk,
      {},
    );
    expect(passed.error).toBeNull();
    expect(passed.tests).toEqual([
      { name: 'статус', ok: true, message: null },
      { name: 'токен', ok: true, message: null },
    ]);
  });

  it('keeps client.log lines, including those written before a throw', () => {
    const res = runPostResponseScript(
      `client.log("токен", response.body.token);
       client.log({ ok: true });
       client.log(new Error("скрыто"));
       throw new Error("boom");`,
      responseOk,
      {},
    );
    expect(res.logs).toEqual(['токен xyz', '{"ok":true}', 'скрыто']);
    expect(res.error).toBe('boom');
    expect(formatScriptResult(res.tests, res.error, res.logs)).toBe(
      'токен xyz\n{"ok":true}\nскрыто\nboom',
    );
  });
});

const PRE_REQUEST = `
### Дописать в settings причины инвентаризации и ячейку потерь
< {%
const settings = JSON.parse(client.global.get("activitySettings"));
settings.loss_location_id = client.global.get("lossLocationId");
client.global.set("activitySettings", JSON.stringify(settings));
%}
# @name patchActivitySettings
PATCH {{whHost}}/wh/v1/activities/{{activityId}}
Authorization: Bearer {{accessToken}}
Accept: application/vnd.api+json
Content-Type: application/vnd.api+json

{{activitySettings}}
`.trim();

describe('pre-request script', () => {
  it('parses < {% %} before the method and keeps # @name as a comment', () => {
    const [block] = parseHttpFile(PRE_REQUEST);
    expect(block.name).toBe('Дописать в settings причины инвентаризации и ячейку потерь');
    expect(block.method).toBe('PATCH');
    expect(block.url).toBe('{{whHost}}/wh/v1/activities/{{activityId}}');
    expect(block.preScript).toContain('client.global.set("activitySettings"');
    expect(block.preScript).not.toContain('# @name');
    expect(block.headers.map((h) => h.name)).toEqual([
      'Authorization',
      'Accept',
      'Content-Type',
    ]);
    expect(block.body).toBe('{{activitySettings}}');
    expect(block.postScript).toBeNull();
  });

  it('parses a one-line pre-request script without a space', () => {
    const [block] = parseHttpFile('<{% client.global.set("t", "1"); %}\nGET /health\n');
    expect(block.preScript).toBe('client.global.set("t", "1");');
    expect(block.method).toBe('GET');
  });
});

describe('runPreRequestScript', () => {
  it('updates globals from existing client.global values', () => {
    const { vars, error, requestVars } = runPreRequestScript(
      `const settings = JSON.parse(client.global.get("activitySettings"));
       settings.loss_location_id = client.global.get("lossLocationId");
       client.global.set("activitySettings", JSON.stringify(settings));`,
      { activitySettings: '{"a":1}', lossLocationId: 'cell-9' },
    );
    expect(error).toBeNull();
    expect(JSON.parse(vars.activitySettings)).toEqual({ a: 1, loss_location_id: 'cell-9' });
    expect(requestVars).toEqual({});
  });

  it('sets request.variables without writing to client.global', () => {
    const { vars, error, requestVars } = runPreRequestScript(
      `const activityId = client.global.get("markingActivityId");
       request.variables.set("cisesInfoOverLimitBody", JSON.stringify({
         activityId: activityId,
         cises: ["CIS-0", "CIS-1"]
       }));
       request.variables.set("fromGet", request.variables.get("cisesInfoOverLimitBody"));`,
      { markingActivityId: 'act-1' },
    );
    expect(error).toBeNull();
    expect(vars).toEqual({ markingActivityId: 'act-1' });
    expect(Object.keys(vars)).not.toContain('cisesInfoOverLimitBody');
    expect(JSON.parse(requestVars.cisesInfoOverLimitBody)).toEqual({
      activityId: 'act-1',
      cises: ['CIS-0', 'CIS-1'],
    });
    expect(requestVars.fromGet).toBe(requestVars.cisesInfoOverLimitBody);
  });

  it('collects client.log and stops after the line cap', () => {
    const { logs, error } = runPreRequestScript(
      `client.log("pre", 1);
       for (let i = 0; i < 250; i++) client.log("n" + i);`,
      {},
    );
    expect(error).toBeNull();
    expect(logs).toHaveLength(200);
    expect(logs[0]).toBe('pre 1');
    expect(logs[199]).toBe('n198');
    expect(formatScriptResult([], null, logs.slice(0, 1))).toBe('pre 1');
  });
});
