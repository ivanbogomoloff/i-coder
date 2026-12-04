export type IdeThemeId =
  | 'purple-icoder'
  | 'github-light'
  | 'github-dark'
  | 'github-dimmed'
  | 'vscode-light'
  | 'vscode-dark'
  | 'one-dark'
  | 'dracula'
  | 'nord'
  | 'monokai'
  | 'solarized-light'
  | 'solarized-dark';

export type UiFontId =
  | 'default'
  | 'system'
  | 'inter'
  | 'ibm-plex-sans'
  | 'source-sans-3'
  | 'atkinson-hyperlegible'
  | 'jetbrains-mono'
  | 'droid-sans-mono';

export type EditorFontId =
  | 'jetbrains-mono'
  | 'system'
  | 'droid-sans-mono'
  | 'fira-code'
  | 'cascadia-code'
  | 'source-code-pro'
  | 'ibm-plex-mono'
  | 'hack'
  | 'roboto-mono'
  | 'intel-one-mono'
  | 'inconsolata';

export type FontSizeId = 'default' | '12' | '13' | '14' | '15' | '16' | '18';

export type AppearanceOption<T extends string> = {
  id: T;
  label: string;
};

export const IDE_THEME_OPTIONS: (AppearanceOption<IdeThemeId> & { light?: boolean })[] = [
  { id: 'github-light', label: 'GitHub Light', light: true },
  { id: 'github-dark', label: 'GitHub Dark' },
  { id: 'github-dimmed', label: 'GitHub Dark Dimmed' },
  { id: 'purple-icoder', label: 'Purple i-coder' },
  { id: 'vscode-light', label: 'VS Code Light+', light: true },
  { id: 'vscode-dark', label: 'VS Code Dark+' },
  { id: 'one-dark', label: 'Atom One Dark' },
  { id: 'dracula', label: 'Dracula' },
  { id: 'nord', label: 'Nord' },
  { id: 'monokai', label: 'Monokai' },
  { id: 'solarized-light', label: 'Solarized Light', light: true },
  { id: 'solarized-dark', label: 'Solarized Dark' },
];

export const UI_FONT_OPTIONS: AppearanceOption<UiFontId>[] = [
  { id: 'default', label: 'По умолчанию' },
  { id: 'system', label: 'Системный' },
  { id: 'inter', label: 'Inter' },
  { id: 'ibm-plex-sans', label: 'IBM Plex Sans' },
  { id: 'source-sans-3', label: 'Source Sans 3' },
  { id: 'atkinson-hyperlegible', label: 'Atkinson Hyperlegible' },
  { id: 'jetbrains-mono', label: 'JetBrains Mono' },
  { id: 'droid-sans-mono', label: 'Droid Sans Mono' },
];

export type IdeFontId = Exclude<UiFontId, 'default'>;

/** Шрифт оболочки. «По умолчанию» у чата и дерева — это их собственные списки. */
export const IDE_FONT_OPTIONS: AppearanceOption<IdeFontId>[] = [
  { id: 'jetbrains-mono', label: 'JetBrains Mono' },
  ...UI_FONT_OPTIONS.filter((option): option is AppearanceOption<IdeFontId> => option.id !== 'default' && option.id !== 'jetbrains-mono'),
];

export const EDITOR_FONT_OPTIONS: AppearanceOption<EditorFontId>[] = [
  { id: 'jetbrains-mono', label: 'JetBrains Mono' },
  { id: 'system', label: 'Системный' },
  { id: 'droid-sans-mono', label: 'Droid Sans Mono' },
  { id: 'fira-code', label: 'Fira Code' },
  { id: 'cascadia-code', label: 'Cascadia Code' },
  { id: 'source-code-pro', label: 'Source Code Pro' },
  { id: 'ibm-plex-mono', label: 'IBM Plex Mono' },
  { id: 'hack', label: 'Hack' },
  { id: 'roboto-mono', label: 'Roboto Mono' },
  { id: 'intel-one-mono', label: 'Intel One Mono' },
  { id: 'inconsolata', label: 'Inconsolata' },
];

export const FONT_SIZE_OPTIONS: AppearanceOption<FontSizeId>[] = [
  { id: 'default', label: 'По умолчанию' },
  { id: '12', label: '12' },
  { id: '13', label: '13' },
  { id: '14', label: '14' },
  { id: '15', label: '15' },
  { id: '16', label: '16' },
  { id: '18', label: '18' },
];

const IDE_THEME_IDS = new Set<string>(IDE_THEME_OPTIONS.map((o) => o.id));
const UI_FONT_IDS = new Set<string>(UI_FONT_OPTIONS.map((o) => o.id));
const EDITOR_FONT_IDS = new Set<string>(EDITOR_FONT_OPTIONS.map((o) => o.id));
const FONT_SIZE_IDS = new Set<string>(FONT_SIZE_OPTIONS.map((o) => o.id));

export function normalizeIdeTheme(v: unknown): IdeThemeId {
  return typeof v === 'string' && IDE_THEME_IDS.has(v) ? (v as IdeThemeId) : 'github-light';
}

export function normalizeUiFont(v: unknown): UiFontId {
  return typeof v === 'string' && UI_FONT_IDS.has(v) ? (v as UiFontId) : 'default';
}

export function normalizeIdeFont(v: unknown): IdeFontId {
  if (typeof v === 'string' && v !== 'default' && UI_FONT_IDS.has(v)) return v as IdeFontId;
  return 'jetbrains-mono';
}

export function normalizeEditorFont(v: unknown): EditorFontId {
  if (typeof v === 'string' && v !== 'default' && EDITOR_FONT_IDS.has(v)) return v as EditorFontId;
  return 'jetbrains-mono';
}

/** Целая высота строки редактора, около 1.5 от кегля. Дробный line-height даёт субпиксельный дрифт в WebView. */
const EDITOR_LINE_HEIGHT_PX: Record<FontSizeId, number> = {
  default: 21,
  '12': 18,
  '13': 20,
  '14': 21,
  '15': 23,
  '16': 24,
  '18': 27,
};

export function editorLineHeightPx(size: FontSizeId): number {
  return EDITOR_LINE_HEIGHT_PX[size];
}

/** Открытые CodeMirror пересчитывают метрики строк, когда меняется шрифт или высота строки. */
export const EDITOR_TYPOGRAPHY_EVENT = 'ai-coder:editor-typography';

export function normalizeFontSize(v: unknown): FontSizeId {
  return typeof v === 'string' && FONT_SIZE_IDS.has(v) ? (v as FontSizeId) : 'default';
}

export function isLightIdeTheme(id: IdeThemeId): boolean {
  return IDE_THEME_OPTIONS.find((o) => o.id === id)?.light === true;
}

const UI_FONT_CSS: Record<Exclude<UiFontId, 'default'>, string> = {
  system: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  inter: '"Inter", system-ui, sans-serif',
  'ibm-plex-sans': '"IBM Plex Sans", system-ui, sans-serif',
  'source-sans-3': '"Source Sans 3", system-ui, sans-serif',
  'atkinson-hyperlegible': '"Atkinson Hyperlegible", system-ui, sans-serif',
  'jetbrains-mono': '"JetBrains Mono", ui-monospace, monospace',
  'droid-sans-mono': '"Droid Sans Mono", ui-monospace, monospace',
};

const EDITOR_FONT_CSS: Record<EditorFontId, string> = {
  system: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  'jetbrains-mono': '"JetBrains Mono", ui-monospace, monospace',
  'droid-sans-mono': '"Droid Sans Mono", ui-monospace, monospace',
  'fira-code': '"Fira Code", ui-monospace, monospace',
  'cascadia-code': '"Cascadia Code", ui-monospace, monospace',
  'source-code-pro': '"Source Code Pro", ui-monospace, monospace',
  'ibm-plex-mono': '"IBM Plex Mono", ui-monospace, monospace',
  hack: '"Hack", ui-monospace, monospace',
  'roboto-mono': '"Roboto Mono", ui-monospace, monospace',
  'intel-one-mono': '"Intel One Mono", ui-monospace, monospace',
  inconsolata: '"Inconsolata", ui-monospace, monospace',
};

const loadedFonts = new Set<string>();

let appliedEditorFont = '';
let appliedEditorSize = '';
let appliedEditorLine = '';

async function ensureFontLoaded(id: string): Promise<void> {
  // Inter и JetBrains Mono уже в /fonts/fonts.css (latin + cyrillic).
  if (id === 'default' || id === 'system' || id === 'inter' || id === 'jetbrains-mono') return;
  if (loadedFonts.has(id)) return;
  loadedFonts.add(id);

  switch (id) {
    case 'ibm-plex-sans':
      await Promise.all([
        import('@fontsource/ibm-plex-sans/400.css'),
        import('@fontsource/ibm-plex-sans/500.css'),
        import('@fontsource/ibm-plex-sans/600.css'),
      ]);
      break;
    case 'source-sans-3':
      await Promise.all([
        import('@fontsource/source-sans-3/400.css'),
        import('@fontsource/source-sans-3/500.css'),
        import('@fontsource/source-sans-3/600.css'),
      ]);
      break;
    case 'atkinson-hyperlegible':
      await Promise.all([
        import('@fontsource/atkinson-hyperlegible/400.css'),
        import('@fontsource/atkinson-hyperlegible/700.css'),
      ]);
      break;
    case 'droid-sans-mono':
      await import('../assets/fonts/droid-sans-mono.css');
      break;
    case 'fira-code':
      await Promise.all([
        import('@fontsource/fira-code/400.css'),
        import('@fontsource/fira-code/500.css'),
      ]);
      break;
    case 'cascadia-code':
      await Promise.all([
        import('@fontsource/cascadia-code/400.css'),
        import('@fontsource/cascadia-code/500.css'),
      ]);
      break;
    case 'source-code-pro':
      await Promise.all([
        import('@fontsource/source-code-pro/400.css'),
        import('@fontsource/source-code-pro/500.css'),
      ]);
      break;
    case 'ibm-plex-mono':
      await Promise.all([
        import('@fontsource/ibm-plex-mono/400.css'),
        import('@fontsource/ibm-plex-mono/500.css'),
      ]);
      break;
    case 'hack':
      await import('../assets/fonts/hack.css');
      break;
    case 'roboto-mono':
      await Promise.all([
        import('@fontsource/roboto-mono/400.css'),
        import('@fontsource/roboto-mono/500.css'),
      ]);
      break;
    case 'intel-one-mono':
      await Promise.all([
        import('@fontsource/intel-one-mono/latin-400.css'),
        import('@fontsource/intel-one-mono/latin-500.css'),
      ]);
      break;
    case 'inconsolata':
      await Promise.all([
        import('@fontsource/inconsolata/latin-400.css'),
        import('@fontsource/inconsolata/latin-500.css'),
      ]);
      break;
    default:
      break;
  }
}

export type AppearanceUiSlice = {
  ideTheme: IdeThemeId;
  ideFont: IdeFontId;
  ideFontSize: FontSizeId;
  editorFont: EditorFontId;
  editorFontSize: FontSizeId;
  chatFont: UiFontId;
  chatFontSize: FontSizeId;
  treeFont: UiFontId;
  treeFontSize: FontSizeId;
};

export function applyAppearance(ui: AppearanceUiSlice): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const theme = normalizeIdeTheme(ui.ideTheme);
  const ideFont = normalizeIdeFont(ui.ideFont);
  const editorFont = normalizeEditorFont(ui.editorFont);
  const chatFont = normalizeUiFont(ui.chatFont);
  const treeFont = normalizeUiFont(ui.treeFont);
  const ideFontSize = normalizeFontSize(ui.ideFontSize);
  const editorFontSize = normalizeFontSize(ui.editorFontSize);
  const chatFontSize = normalizeFontSize(ui.chatFontSize);
  const treeFontSize = normalizeFontSize(ui.treeFontSize);

  if (theme === 'github-light') {
    root.removeAttribute('data-ide-theme');
  } else {
    root.setAttribute('data-ide-theme', theme);
  }

  root.style.setProperty('--font-sans', UI_FONT_CSS[ideFont]);

  if (ideFontSize === 'default') {
    root.style.removeProperty('font-size');
  } else {
    root.style.setProperty('font-size', `${ideFontSize}px`);
  }

  const editorFontCss = EDITOR_FONT_CSS[editorFont];
  const editorSizeCss = editorFontSize === 'default' ? '' : `${editorFontSize}px`;
  const editorLineCss = `${editorLineHeightPx(editorFontSize)}px`;
  const editorTypographyChanged =
    appliedEditorFont !== editorFontCss ||
    appliedEditorSize !== editorSizeCss ||
    appliedEditorLine !== editorLineCss;
  appliedEditorFont = editorFontCss;
  appliedEditorSize = editorSizeCss;
  appliedEditorLine = editorLineCss;
  root.style.setProperty('--editor-font', editorFontCss);
  if (editorSizeCss) root.style.setProperty('--editor-font-size', editorSizeCss);
  else root.style.removeProperty('--editor-font-size');
  root.style.setProperty('--editor-line-height', editorLineCss);

  if (chatFont === 'default') {
    root.style.removeProperty('--chat-font');
  } else {
    root.style.setProperty('--chat-font', UI_FONT_CSS[chatFont]);
  }

  if (chatFontSize === 'default') {
    root.style.removeProperty('--chat-font-size');
  } else {
    root.style.setProperty('--chat-font-size', `${chatFontSize}px`);
  }

  if (treeFont === 'default') {
    root.style.removeProperty('--tree-font');
  } else {
    root.style.setProperty('--tree-font', UI_FONT_CSS[treeFont]);
  }

  if (treeFontSize === 'default') {
    root.style.removeProperty('--tree-font-size');
  } else {
    root.style.setProperty('--tree-font-size', `${treeFontSize}px`);
  }

  void ensureFontLoaded(ideFont);
  void ensureFontLoaded(editorFont);
  void ensureFontLoaded(chatFont);
  void ensureFontLoaded(treeFont);

  if (editorTypographyChanged) {
    window.dispatchEvent(new CustomEvent(EDITOR_TYPOGRAPHY_EVENT));
  }
}
