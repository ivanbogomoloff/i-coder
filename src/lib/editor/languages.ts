import type { Extension } from '@codemirror/state';
import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { php } from '@codemirror/lang-php';
import { sql } from '@codemirror/lang-sql';
import { java } from '@codemirror/lang-java';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { cpp } from '@codemirror/lang-cpp';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { vue } from '@codemirror/lang-vue';
import { dart, kotlin, csharp } from '@codemirror/legacy-modes/mode/clike';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { svelte } from '@replit/codemirror-lang-svelte';
import { gdscript } from '@gdquest/codemirror-gdscript';
import { bsl } from '@1c-syntax/codemirror-lang-bsl';
import { httpLanguage } from '../http-client/language';
import { get } from 'svelte/store';
import { blade } from './blade';
import { dotenv } from './dotenv';
import { twig } from './twig';
import type { FrameworkFlags } from '../php/detect';
import { frameworkPrefs } from '../php/prefs';

function legacy(parser: StreamParser<unknown>): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(parser));
}

function basename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] ?? path;
}

/** `.env`, `.env.*` и `*.env`. `.envrc` сюда не входит. */
function isDotenvFile(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (name === '.env' || name.startsWith('.env.')) return true;
  return fileExt(path) === 'env';
}

function fileExt(path: string): string {
  const name = basename(path);
  return name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
}

export type PreviewKind = 'markdown';

/** Returns preview mode for markdown files, or null if not previewable. */
export function previewKind(path: string | null | undefined): PreviewKind | null {
  if (!path) return null;
  switch (fileExt(path)) {
    case 'md':
    case 'markdown':
    case 'mkd':
      return 'markdown';
    default:
      return null;
  }
}

/** Twig when Symfony is on, Blade when Laravel is on. Otherwise the file keeps its ordinary language. */
export function templateHighlight(path: string, prefs: FrameworkFlags): 'twig' | 'blade' | null {
  const lower = path.toLowerCase();
  if (prefs.laravel && lower.endsWith('.blade.php')) return 'blade';
  if (prefs.symfony && lower.endsWith('.twig')) return 'twig';
  return null;
}

export function langFor(path: string, prefs: FrameworkFlags = get(frameworkPrefs)): Extension {
  const highlight = templateHighlight(path, prefs);
  if (highlight === 'blade') return blade();
  if (highlight === 'twig') return twig();

  const name = basename(path);
  if (/^Dockerfile$/i.test(name) || /\.dockerfile$/i.test(name)) {
    return legacy(dockerFile);
  }
  if (isDotenvFile(path)) return dotenv();

  const ext = fileExt(path);

  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
      return javascript();
    case 'jsx':
      return javascript({ jsx: true });
    case 'ts':
    case 'mts':
    case 'cts':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'json':
      return json();
    case 'md':
    case 'markdown':
    case 'mkd':
      return markdown();
    case 'html':
    case 'htm':
      return html();
    case 'css':
      return css();
    case 'go':
      return go();
    case 'py':
      return python();
    case 'rs':
      return rust();
    case 'php':
    case 'phtml':
      return php();
    case 'sql':
      return sql();
    case 'java':
      return java();
    case 'c':
    case 'h':
    case 'cpp':
    case 'hpp':
    case 'cc':
    case 'cxx':
    case 'hxx':
    case 'hh':
      return cpp();
    case 'xml':
    case 'svg':
    case 'xsl':
    case 'xsd':
      return xml();
    case 'yaml':
    case 'yml':
      return yaml();
    case 'vue':
      return vue();
    case 'svelte':
      return svelte();
    case 'dart':
      return legacy(dart);
    case 'kt':
    case 'kts':
      return legacy(kotlin);
    case 'cs':
      return legacy(csharp);
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ksh':
      return legacy(shell);
    case 'gd':
      return gdscript();
    case 'bsl':
    case 'os':
      return bsl();
    case 'http':
    case 'rest':
      return httpLanguage();
    default:
      return [];
  }
}

/** Map a markdown fence language tag to a synthetic filename for `langFor`. */
function fenceToPath(lang: string | undefined): string {
  const raw = (lang ?? '').trim().toLowerCase();
  if (!raw) return 'file.txt';

  switch (raw) {
    case 'javascript':
    case 'js':
    case 'node':
      return 'file.js';
    case 'jsx':
      return 'file.jsx';
    case 'typescript':
    case 'ts':
      return 'file.ts';
    case 'tsx':
      return 'file.tsx';
    case 'json':
      return 'file.json';
    case 'markdown':
    case 'md':
      return 'file.md';
    case 'html':
    case 'htm':
      return 'file.html';
    case 'css':
      return 'file.css';
    case 'go':
    case 'golang':
      return 'file.go';
    case 'php':
      return 'file.php';
    case 'sql':
      return 'file.sql';
    case 'java':
      return 'file.java';
    case 'c':
      return 'file.c';
    case 'cpp':
    case 'c++':
    case 'cxx':
      return 'file.cpp';
    case 'xml':
    case 'svg':
      return 'file.xml';
    case 'yaml':
    case 'yml':
      return 'file.yaml';
    case 'vue':
      return 'file.vue';
    case 'svelte':
      return 'file.svelte';
    case 'dart':
      return 'file.dart';
    case 'kotlin':
    case 'kt':
      return 'file.kt';
    case 'csharp':
    case 'cs':
    case 'c#':
      return 'file.cs';
    case 'shell':
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'console':
      return 'file.sh';
    case 'dockerfile':
    case 'docker':
      return 'Dockerfile';
    case 'dotenv':
    case 'env':
      return '.env';
    case 'gdscript':
    case 'gd':
      return 'file.gd';
    case 'bsl':
    case '1c':
      return 'file.bsl';
    case 'os':
      return 'file.os';
    case 'python':
    case 'py':
      return 'file.py';
    case 'ruby':
    case 'rb':
      return 'file.rb';
    case 'rust':
    case 'rs':
      return 'file.rs';
    default:
      // Treat bare extensions (e.g. `ts`, `yml`) as file extensions.
      if (/^[a-z0-9]+$/i.test(raw)) return `file.${raw}`;
      return 'file.txt';
  }
}

/** CodeMirror language extension for a markdown fence language tag. */
export function langForFence(lang: string | undefined): Extension {
  return langFor(fenceToPath(lang));
}

/** File extension (with leading dot) for creating a snippet from a fence language. */
export function extForFence(lang: string | undefined): string {
  const path = fenceToPath(lang);
  if (/^Dockerfile$/i.test(basename(path))) return '';
  const ext = fileExt(path);
  return ext ? `.${ext}` : '.txt';
}
