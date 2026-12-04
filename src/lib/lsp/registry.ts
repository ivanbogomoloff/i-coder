/**
 * Languages the LSP settings list. Each entry names the official upstream server.
 * Binaries are never shipped in the installer: desktop downloads them from the
 * backend manifest (see `backend/internal/lsp`) or uses a copy found in PATH.
 *
 * `id` is also the registry key on the Rust side for the server itself.
 * Runtimes (`runtime:node`, `runtime:java`) are separate keys with the same flow.
 */

export type LspRuntimeKey = 'runtime:node' | 'runtime:java';

export type LspRuntime = 'none' | 'node' | 'java';

export type LspLanguage = {
  id: string;
  label: string;
  /** Upstream project; shown as a link in the settings dialog. */
  server: string;
  sourceUrl: string;
  runtime: LspRuntime;
  /** Lowercase file extension (no dot) → LSP `languageId`. */
  extensions: Record<string, string>;
};

export const LSP_LANGUAGES: readonly LspLanguage[] = [
  {
    id: 'go',
    label: 'Go',
    server: 'gopls',
    sourceUrl: 'https://pkg.go.dev/golang.org/x/tools/gopls',
    runtime: 'none',
    extensions: { go: 'go' },
  },
  {
    id: 'typescript',
    label: 'TypeScript / JavaScript',
    server: 'typescript-language-server',
    sourceUrl: 'https://github.com/typescript-language-server/typescript-language-server',
    runtime: 'node',
    extensions: {
      ts: 'typescript',
      mts: 'typescript',
      cts: 'typescript',
      tsx: 'typescriptreact',
      js: 'javascript',
      mjs: 'javascript',
      cjs: 'javascript',
      jsx: 'javascriptreact',
    },
  },
  {
    id: 'python',
    label: 'Python',
    server: 'pyright',
    sourceUrl: 'https://github.com/microsoft/pyright',
    runtime: 'node',
    extensions: { py: 'python', pyi: 'python' },
  },
  {
    id: 'rust',
    label: 'Rust',
    server: 'rust-analyzer',
    sourceUrl: 'https://rust-analyzer.github.io/',
    runtime: 'none',
    extensions: { rs: 'rust' },
  },
  {
    id: 'php',
    label: 'PHP',
    server: 'intelephense',
    sourceUrl: 'https://github.com/bmewburn/intelephense',
    runtime: 'node',
    extensions: { php: 'php', phtml: 'php' },
  },
  {
    id: 'java',
    label: 'Java',
    server: 'Eclipse JDT LS',
    sourceUrl: 'https://github.com/eclipse-jdtls/eclipse.jdt.ls',
    runtime: 'java',
    extensions: { java: 'java' },
  },
  {
    id: 'cpp',
    label: 'C / C++',
    server: 'clangd',
    sourceUrl: 'https://clangd.llvm.org/',
    runtime: 'none',
    extensions: {
      c: 'c',
      h: 'cpp',
      cpp: 'cpp',
      cc: 'cpp',
      cxx: 'cpp',
      hpp: 'cpp',
      hh: 'cpp',
      hxx: 'cpp',
    },
  },
  {
    id: 'csharp',
    label: 'C#',
    server: 'OmniSharp',
    sourceUrl: 'https://github.com/OmniSharp/omnisharp-roslyn',
    runtime: 'none',
    extensions: { cs: 'csharp' },
  },
  {
    id: 'kotlin',
    label: 'Kotlin',
    server: 'kotlin-language-server',
    sourceUrl: 'https://github.com/fwcd/kotlin-language-server',
    runtime: 'java',
    extensions: { kt: 'kotlin', kts: 'kotlin' },
  },
  {
    id: 'dart',
    label: 'Dart',
    server: 'dart language-server',
    sourceUrl: 'https://dart.dev/tools/dart-tool',
    runtime: 'none',
    extensions: { dart: 'dart' },
  },
  {
    id: 'bsl',
    label: '1С (BSL)',
    server: 'BSL Language Server',
    sourceUrl: 'https://github.com/1c-syntax/bsl-language-server',
    runtime: 'none',
    extensions: { bsl: 'bsl', os: 'bsl' },
  },
  {
    id: 'ruby',
    label: 'Ruby',
    server: 'ruby-lsp',
    sourceUrl: 'https://github.com/Shopify/ruby-lsp',
    runtime: 'none',
    extensions: { rb: 'ruby', rake: 'ruby', gemspec: 'ruby' },
  },
  {
    id: 'lua',
    label: 'Lua',
    server: 'lua-language-server',
    sourceUrl: 'https://github.com/LuaLS/lua-language-server',
    runtime: 'none',
    extensions: { lua: 'lua' },
  },
  {
    id: 'scala',
    label: 'Scala',
    server: 'Metals',
    sourceUrl: 'https://scalameta.org/metals/',
    runtime: 'java',
    extensions: { scala: 'scala', sc: 'scala', sbt: 'scala' },
  },
  {
    id: 'zig',
    label: 'Zig',
    server: 'zls',
    sourceUrl: 'https://github.com/zigtools/zls',
    runtime: 'none',
    extensions: { zig: 'zig' },
  },
  {
    id: 'shell',
    label: 'Shell',
    server: 'bash-language-server',
    sourceUrl: 'https://github.com/bash-lsp/bash-language-server',
    runtime: 'node',
    extensions: { sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript' },
  },
  {
    id: 'html',
    label: 'HTML',
    server: 'vscode-html-language-server',
    sourceUrl: 'https://github.com/microsoft/vscode-html-languageservice',
    runtime: 'node',
    extensions: { html: 'html', htm: 'html' },
  },
  {
    id: 'css',
    label: 'CSS',
    server: 'vscode-css-language-server',
    sourceUrl: 'https://github.com/microsoft/vscode-css-languageservice',
    runtime: 'node',
    extensions: { css: 'css', scss: 'scss', less: 'less' },
  },
  {
    id: 'json',
    label: 'JSON',
    server: 'vscode-json-language-server',
    sourceUrl: 'https://github.com/microsoft/vscode-languageserver-node',
    runtime: 'node',
    extensions: { json: 'json', jsonc: 'jsonc' },
  },
  {
    id: 'markdown',
    label: 'Markdown',
    server: 'marksman',
    sourceUrl: 'https://github.com/artempyanykh/marksman',
    runtime: 'none',
    extensions: { md: 'markdown', markdown: 'markdown' },
  },
  {
    id: 'vue',
    label: 'Vue',
    server: 'vue-language-server (Volar)',
    sourceUrl: 'https://github.com/vuejs/language-tools',
    runtime: 'node',
    extensions: { vue: 'vue' },
  },
  {
    id: 'svelte',
    label: 'Svelte',
    server: 'svelte-language-server',
    sourceUrl: 'https://github.com/sveltejs/language-tools',
    runtime: 'node',
    extensions: { svelte: 'svelte' },
  },
  {
    id: 'sql',
    label: 'SQL',
    server: 'sqls',
    sourceUrl: 'https://github.com/sqls-server/sqls',
    runtime: 'none',
    extensions: { sql: 'sql' },
  },
  {
    id: 'xml',
    label: 'XML',
    server: 'LemMinX',
    sourceUrl: 'https://github.com/eclipse/lemminx',
    runtime: 'java',
    extensions: { xml: 'xml', xsd: 'xml', xsl: 'xml', svg: 'xml' },
  },
  {
    id: 'yaml',
    label: 'YAML',
    server: 'yaml-language-server',
    sourceUrl: 'https://github.com/redhat-developer/yaml-language-server',
    runtime: 'node',
    extensions: { yaml: 'yaml', yml: 'yaml' },
  },
  {
    id: 'dockerfile',
    label: 'Dockerfile',
    server: 'dockerfile-language-server',
    sourceUrl: 'https://github.com/rcjsuen/dockerfile-language-server',
    runtime: 'node',
    extensions: { dockerfile: 'dockerfile' },
  },
];

const BY_ID = new Map(LSP_LANGUAGES.map((lang) => [lang.id, lang]));

export function lspLanguageById(id: string): LspLanguage | null {
  return BY_ID.get(id) ?? null;
}

/** The language whose server should handle this file, or null when no server is registered for it. */
export function lspLanguageForPath(path: string | null | undefined): LspLanguage | null {
  const lspId = lspLanguageIdForPath(path);
  return lspId ? BY_ID.get(lspId.lang) ?? null : null;
}

/** LSP `languageId` and registry id for a file path; null when no server is registered. */
export function lspLanguageIdForPath(
  path: string | null | undefined,
): { lang: string; languageId: string } | null {
  if (!path) return null;
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 && name.toLowerCase() !== 'dockerfile') return null;
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : 'dockerfile';
  for (const lang of LSP_LANGUAGES) {
    const languageId = lang.extensions[ext];
    if (languageId) return { lang: lang.id, languageId };
  }
  return null;
}

export const RUNTIME_KEYS: Record<LspRuntime, LspRuntimeKey | null> = {
  none: null,
  node: 'runtime:node',
  java: 'runtime:java',
};
