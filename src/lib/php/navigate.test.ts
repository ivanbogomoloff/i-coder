import { describe, expect, it } from 'vitest';
import {
  configKeyFromDiagnostic,
  frameworkHitAt,
  frameworkHoverRange,
  laravelAuthMethodKnown,
  laravelConfigCandidates,
  laravelViewPaths,
  phpConfigKeyAt,
  phpDeclarationAt,
  phpImportedClassAt,
  phpMethodAt,
  resolveLaravelConfig,
  symfonyTemplatePaths,
} from './navigate';

const symfony = { symfony: true, laravel: false };
const laravel = { symfony: false, laravel: true };
const both = { symfony: true, laravel: true };
const off = { symfony: false, laravel: false };

function at(doc: string, needle: string): number {
  const index = doc.indexOf(needle);
  if (index < 0) throw new Error(`missing ${needle}`);
  return index + Math.floor(needle.length / 2);
}

describe('phpImportedClassAt', () => {
  const php = `<?php

namespace App\\Http\\Controllers;

use Illuminate\\Http\\Request;
use Illuminate\\View\\View;
use Illuminate\\Support\\{Arr, Str as Stringy};

class DemoController extends Controller
{
    public function __invoke(Request $request): View
    {
    }
}
`;

  function endOf(needle: string): number {
    const index = php.indexOf(needle);
    if (index < 0) throw new Error(needle);
    return index + needle.length - 1;
  }

  it('resolves a use import and a class in the same namespace', () => {
    expect(phpImportedClassAt(php, endOf('(Request'))).toBe('Illuminate\\Http\\Request');
    expect(phpImportedClassAt(php, endOf(': View'))).toBe('Illuminate\\View\\View');
    expect(phpImportedClassAt(php, endOf('extends Controller'))).toBe('App\\Http\\Controllers\\Controller');
    expect(phpImportedClassAt(php, endOf('Stringy'))).toBe('Illuminate\\Support\\Str');
    expect(phpImportedClassAt(php, endOf('{Arr'))).toBe('Illuminate\\Support\\Arr');
  });

  it('ignores the variable and the method call', () => {
    expect(phpImportedClassAt(php, endOf('$request'))).toBeNull();
    expect(phpImportedClassAt(php, endOf('__invoke'))).toBeNull();
  });
});

describe('phpMethodAt', () => {
  it('points at the method name', () => {
    const src = `<?php\ninterface Guard\n{\n    public function user();\n    public function id();\n}\n`;
    expect(phpMethodAt(src, 'user')).toEqual({ line: 4, column: 20 });
    expect(phpMethodAt(src, 'missing')).toBeNull();
    expect(phpMethodAt(src, 'user(); evil')).toBeNull();
  });
});

describe('template paths', () => {
  it('maps Symfony logical names into templates/', () => {
    expect(symfonyTemplatePaths('admin/dashboard')).toEqual(['templates/admin/dashboard.html.twig']);
    expect(symfonyTemplatePaths('admin/dashboard.html.twig')).toEqual(['templates/admin/dashboard.html.twig']);
    expect(symfonyTemplatePaths('@Admin/dashboard.html.twig')).toEqual(['templates/dashboard.html.twig']);
    expect(symfonyTemplatePaths('../secret')).toEqual([]);
  });

  it('maps Laravel dotted names into resources/views/', () => {
    expect(laravelViewPaths('users.index')).toEqual(['resources/views/users/index.blade.php']);
    expect(laravelViewPaths('layouts.app')).toEqual(['resources/views/layouts/app.blade.php']);
    expect(laravelViewPaths('users/index.blade.php')).toEqual(['resources/views/users/index.blade.php']);
    expect(laravelViewPaths('../secret')).toEqual([]);
  });
});

describe('frameworkHitAt', () => {
  it('jumps from render and twig include to a template name', () => {
    const php = `<?php\nreturn $this->render('admin/dashboard.html.twig');\n`;
    expect(frameworkHitAt(php, at(php, 'admin/dashboard'), 'src/DashboardController.php', symfony)).toEqual({
      kind: 'symfony-template',
      name: 'admin/dashboard.html.twig',
    });
    const view = `<?php\n$this->renderView(\n    'admin/dashboard'\n);\n`;
    expect(frameworkHitAt(view, at(view, 'admin/dashboard'), 'src/A.php', symfony)?.kind).toBe('symfony-template');

    const twig = `{% extends 'base.html.twig' %}\n{{ include('partials/nav.html.twig') }}\n`;
    expect(frameworkHitAt(twig, at(twig, 'base.html'), 'templates/page.html.twig', symfony)).toEqual({
      kind: 'symfony-template',
      name: 'base.html.twig',
    });
    expect(frameworkHitAt(twig, at(twig, 'partials/nav'), 'templates/page.html.twig', symfony)).toEqual({
      kind: 'symfony-template',
      name: 'partials/nav.html.twig',
    });
  });

  it('jumps from view(), View::make and blade directives', () => {
    const php = `<?php\nreturn view('users.index');\nView::make('layouts.app');\n`;
    expect(frameworkHitAt(php, at(php, 'users.index'), 'app/Http/Controllers/UserController.php', laravel)).toEqual({
      kind: 'laravel-view',
      name: 'users.index',
    });
    expect(frameworkHitAt(php, at(php, 'layouts.app'), 'app/Http/Controllers/UserController.php', laravel)).toEqual({
      kind: 'laravel-view',
      name: 'layouts.app',
    });
    const blade = `@extends('layouts.app')\n@includeWhen($ready, 'users.partial')\n@include('a', ['k' => 'nope'])\n`;
    expect(frameworkHitAt(blade, at(blade, 'layouts.app'), 'resources/views/page.blade.php', laravel)).toEqual({
      kind: 'laravel-view',
      name: 'layouts.app',
    });
    expect(frameworkHitAt(blade, at(blade, 'users.partial'), 'resources/views/page.blade.php', laravel)).toEqual({
      kind: 'laravel-view',
      name: 'users.partial',
    });
    expect(frameworkHitAt(blade, at(blade, 'nope'), 'resources/views/page.blade.php', laravel)).toBeNull();
  });

  it('jumps from auth()->user() to the guard method, not from Request::user()', () => {
    const php = `<?php\n$user = $request->user() ?? auth()->user();\nauth('web')->logout();\n`;
    const on = (needle: string) => php.indexOf(needle) + needle.length - 1;
    const user = frameworkHitAt(php, on('auth()->user'), 'app/Http/Controllers/DemoController.php', laravel);
    expect(user).toEqual({ kind: 'laravel-auth', method: 'user' });
    expect(user?.kind === 'laravel-auth' && laravelAuthMethodKnown(user.method)).toBe(true);
    const logout = frameworkHitAt(php, on('->logout'), 'app/Http/Controllers/DemoController.php', laravel);
    expect(logout).toEqual({ kind: 'laravel-auth', method: 'logout' });
    expect(logout?.kind === 'laravel-auth' && laravelAuthMethodKnown(logout.method)).toBe(true);
    expect(frameworkHitAt(php, on('$request->user'), 'app/Http/Controllers/DemoController.php', laravel)).toBeNull();
    expect(laravelAuthMethodKnown('missing')).toBe(false);
    expect(frameworkHitAt(php, on('auth()->user'), 'app/Http/Controllers/DemoController.php', off)).toBeNull();
  });

  it('jumps from a service class name, quoted or not', () => {
    const yaml = `services:\n    App\\Service\\Mailer: ~\n`;
    expect(frameworkHitAt(yaml, at(yaml, 'Mailer'), 'config/services.yaml', symfony)).toEqual({
      kind: 'class',
      fqcn: 'App\\Service\\Mailer',
    });
    const xml = `<service class="App\\Service\\Mailer"/>`;
    expect(frameworkHitAt(xml, at(xml, 'Mailer'), 'config/services.xml', symfony)).toEqual({
      kind: 'class',
      fqcn: 'App\\Service\\Mailer',
    });
    const quoted = `<?php\n'App\\\\Service\\\\Mailer'::class;\n`;
    expect(frameworkHitAt(quoted, at(quoted, 'Mailer'), 'config/services.php', symfony)).toEqual({
      kind: 'class',
      fqcn: 'App\\Service\\Mailer',
    });
    const php = `<?php\nApp\\Service\\Mailer::class;\n`;
    expect(frameworkHitAt(php, at(php, 'Mailer'), 'config/services.php', symfony)?.kind).toBe('class');
  });

  it('leaves ordinary strings and disabled integrations alone', () => {
    const php = `<?php\nreturn $this->render('admin/dashboard');\nview('users.index');\n`;
    expect(frameworkHitAt(php, at(php, 'admin/dashboard'), 'src/A.php', off)).toBeNull();
    expect(frameworkHitAt(php, at(php, 'admin/dashboard'), 'src/A.php', laravel)).toBeNull();
    expect(frameworkHitAt(php, at(php, 'users.index'), 'src/A.php', symfony)).toBeNull();
    expect(frameworkHitAt(php, at(php, 'users.index'), 'src/A.php', both)?.kind).toBe('laravel-view');
    const note = `<?php\n$a = 'just a string';\n`;
    expect(frameworkHitAt(note, at(note, 'just'), 'src/A.php', both)).toBeNull();
    const yaml = `services:\n    App\\Service\\Mailer: ~\n`;
    expect(frameworkHitAt(yaml, at(yaml, 'Mailer'), 'src/services.yaml', symfony)).toBeNull();
  });

  it('jumps from config(), Config::get and config()->string, not from the default argument', () => {
    const php = `<?php
$driver = config('database.connections.pgsql.driver');
$from = config('app.name', 'fallback');
$name = Config::get('app.name');
$full = \\Illuminate\\Support\\Facades\\Config::string('mail.from.address');
$typed = config()->integer('app.limit');
$other = route('users.index');
`;
    const on = (needle: string) => {
      const index = php.indexOf(needle);
      if (index < 0) throw new Error(needle);
      return index + needle.length - 1;
    };
    expect(frameworkHitAt(php, on("config('database"), 'app/Models/Post.php', laravel)).toEqual({
      kind: 'laravel-config',
      key: 'database.connections.pgsql.driver',
    });
    expect(frameworkHitAt(php, on("config('app.name"), 'app/Models/Post.php', laravel)).toEqual({
      kind: 'laravel-config',
      key: 'app.name',
    });
    expect(frameworkHitAt(php, on("'fallback'"), 'app/Models/Post.php', laravel)).toBeNull();
    expect(frameworkHitAt(php, on("Config::get('app"), 'app/Models/Post.php', laravel)).toEqual({
      kind: 'laravel-config',
      key: 'app.name',
    });
    expect(frameworkHitAt(php, on("Config::string('mail"), 'app/Models/Post.php', laravel)).toEqual({
      kind: 'laravel-config',
      key: 'mail.from.address',
    });
    expect(frameworkHitAt(php, on("config()->integer('app"), 'app/Models/Post.php', laravel)).toEqual({
      kind: 'laravel-config',
      key: 'app.limit',
    });
    expect(frameworkHitAt(php, on("route('users"), 'app/Models/Post.php', laravel)).toBeNull();
    const blade = `{{ config('app.name') }}\n`;
    expect(frameworkHitAt(blade, at(blade, 'app.name'), 'resources/views/page.blade.php', laravel)).toEqual({
      kind: 'laravel-config',
      key: 'app.name',
    });
    expect(frameworkHitAt(php, on("config('database"), 'app/Models/Post.php', off)).toBeNull();
  });
});

describe('frameworkHoverRange', () => {
  it('covers a whole class name and a whole string', () => {
    const line = `    App\\Service\\Mailer:`;
    const classRange = frameworkHoverRange(line, 0, line.indexOf('Service'), 'config/services.yaml', symfony);
    expect(line.slice(classRange!.from, classRange!.to)).toBe('App\\Service\\Mailer');

    const quoted = `return $this->render('admin/dashboard');`;
    const stringRange = frameworkHoverRange(quoted, 0, quoted.indexOf('dashboard'), 'src/A.php', symfony);
    expect(quoted.slice(stringRange!.from, stringRange!.to)).toBe('admin/dashboard');
    expect(frameworkHoverRange(quoted, 0, quoted.indexOf('dashboard'), 'src/A.php', off)).toBeNull();
  });
});

describe('phpDeclarationAt', () => {
  it('points at the class name', () => {
    const content = '<?php\nnamespace App\\Service;\nclass Mailer\n{\n}\n';
    expect(phpDeclarationAt(content, 'App\\Service\\Mailer')).toEqual({ line: 3, column: 6 });
  });

  it('falls back to the first line when the declaration is missing', () => {
    expect(phpDeclarationAt('<?php\n', 'App\\Missing')).toEqual({ line: 1, column: 0 });
  });
});

const DATABASE_PHP = `<?php

return [
    'default' => env('DB_CONNECTION', 'pgsql'),

    'connections' => [
        'sqlite' => [
            'driver' => 'sqlite',
            // 'host' => 'hidden',
        ],
        'pgsql' => [
            /* 'driver' => 'hidden', */
            'driver' => 'pgsql',
            'host' => env('DB_HOST', '127.0.0.1'),
            'options' => [
                'sslmode' => 'prefer',
            ],
        ],
    ],

    'migrations' => array(
        'table' => 'migrations',
    ),
];
`;

function spot(content: string, needle: string, nth = 0): { line: number; column: number } {
  let from = 0;
  let hit = -1;
  for (let n = 0; n <= nth; n++) {
    hit = content.indexOf(needle, from);
    if (hit < 0) throw new Error(needle);
    from = hit + needle.length;
  }
  const line = content.slice(0, hit).split('\n').length;
  const lineStart = content.lastIndexOf('\n', hit - 1) + 1;
  return { line, column: hit - lineStart };
}

describe('laravel config dot notation', () => {
  it('lists file prefixes from the longest path', () => {
    expect(laravelConfigCandidates('database.connections.pgsql.driver')).toEqual([
      { path: 'config/database/connections/pgsql/driver.php', segments: [] },
      { path: 'config/database/connections/pgsql.php', segments: ['driver'] },
      { path: 'config/database/connections.php', segments: ['pgsql', 'driver'] },
      { path: 'config/database.php', segments: ['connections', 'pgsql', 'driver'] },
    ]);
    expect(laravelConfigCandidates('a..b')).toEqual([]);
    expect(laravelConfigCandidates('.env')).toEqual([]);
    expect(configKeyFromDiagnostic('Config [database.connections.pgsql.driver] not found.')).toBe(
      'database.connections.pgsql.driver',
    );
    expect(configKeyFromDiagnostic('Route [home] not found.')).toBeNull();
  });

  it('points at the nested key and skips a sibling with the same name', () => {
    expect(phpConfigKeyAt(DATABASE_PHP, ['connections', 'pgsql', 'driver'])).toEqual(
      spot(DATABASE_PHP, "driver' => 'pgsql'"),
    );
    expect(phpConfigKeyAt(DATABASE_PHP, ['connections', 'sqlite', 'driver'])).toEqual(
      spot(DATABASE_PHP, "driver' => 'sqlite'"),
    );
    expect(phpConfigKeyAt(DATABASE_PHP, ['connections', 'pgsql', 'options', 'sslmode'])).toEqual(
      spot(DATABASE_PHP, "sslmode'"),
    );
    expect(phpConfigKeyAt(DATABASE_PHP, ['default'])).toEqual(spot(DATABASE_PHP, "default'"));
    expect(phpConfigKeyAt(DATABASE_PHP, ['migrations', 'table'])).toEqual(spot(DATABASE_PHP, "table'"));
    expect(phpConfigKeyAt(DATABASE_PHP, [])).toEqual(spot(DATABASE_PHP, 'return'));
    expect(phpConfigKeyAt(DATABASE_PHP, ['connections', 'mysql', 'driver'])).toBeNull();
  });

  it('points at a list element and a double-quoted key', () => {
    const app = `<?php\nreturn [\n    "name" => "Laravel",\n    'providers' => [\n        App\\Providers\\AppServiceProvider::class,\n        App\\Providers\\RouteServiceProvider::class,\n    ],\n];\n`;
    expect(phpConfigKeyAt(app, ['name'])).toEqual(spot(app, 'name" =>'));
    expect(phpConfigKeyAt(app, ['providers', '0'])).toEqual(spot(app, 'App\\Providers\\AppServiceProvider'));
    expect(phpConfigKeyAt(app, ['providers', '1'])).toEqual(spot(app, 'App\\Providers\\RouteServiceProvider'));
  });

  it('uses a nested config file before the shorter prefix', async () => {
    const nested = `<?php\nreturn [\n    'pgsql' => [\n        'driver' => 'nested',\n    ],\n];\n`;
    const files = new Map<string, string>([
      ['config/database/connections.php', nested],
      ['config/database.php', DATABASE_PHP],
    ]);
    const read = async (path: string) => files.get(path) ?? null;
    expect(await resolveLaravelConfig('database.connections.pgsql.driver', read)).toEqual({
      path: 'config/database/connections.php',
      ...spot(nested, "driver'"),
    });
    expect(await resolveLaravelConfig('database.default', read)).toEqual({
      path: 'config/database.php',
      ...spot(DATABASE_PHP, "default'"),
    });
    expect(await resolveLaravelConfig('missing.key', read)).toBeNull();
  });
});
