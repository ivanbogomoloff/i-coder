import { Prec, RangeSetBuilder, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting, syntaxTree, type TagStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { createTheme } from '@uiw/codemirror-themes';
import { vscodeDarkInit, vscodeLightInit } from '@uiw/codemirror-theme-vscode';
import { atomoneInit } from '@uiw/codemirror-theme-atomone';
import { draculaInit } from '@uiw/codemirror-theme-dracula';
import { nordInit } from '@uiw/codemirror-theme-nord';
import { monokaiInit } from '@uiw/codemirror-theme-monokai';
import { solarizedDarkInit, solarizedLightInit } from '@uiw/codemirror-theme-solarized';
import { materialDarkInit } from '@uiw/codemirror-theme-material';
import { tokyoNightInit } from '@uiw/codemirror-theme-tokyo-night';
import { tokyoNightStormInit } from '@uiw/codemirror-theme-tokyo-night-storm';
import { darculaInit } from '@uiw/codemirror-theme-darcula';
import { sublimeInit } from '@uiw/codemirror-theme-sublime';
import { gruvboxDarkInit } from '@uiw/codemirror-theme-gruvbox-dark';
import { xcodeDarkInit, xcodeLightInit } from '@uiw/codemirror-theme-xcode';
import { EDITOR_TYPOGRAPHY_EVENT } from '../appearance';

export type EditorThemeId =
  | 'purple-icoder'
  | 'github-light'
  | 'github-dark'
  | 'github-dark-dimmed'
  | 'vscode-light'
  | 'vscode-dark'
  | 'atom-one-dark'
  | 'dracula'
  | 'nord'
  | 'monokai'
  | 'solarized-light'
  | 'solarized-dark'
  | 'material-dark'
  | 'tokyo-night'
  | 'tokyo-night-storm'
  | 'darcula'
  | 'sublime'
  | 'gruvbox-dark'
  | 'xcode-light'
  | 'xcode-dark';

export const EDITOR_THEME_OPTIONS: { id: EditorThemeId; label: string; light?: boolean }[] = [
  { id: 'github-light', label: 'GitHub Light', light: true },
  { id: 'github-dark', label: 'GitHub Dark' },
  { id: 'github-dark-dimmed', label: 'GitHub Dark Dimmed' },
  { id: 'purple-icoder', label: 'Purple i-coder' },
  { id: 'vscode-light', label: 'VS Code Light', light: true },
  { id: 'vscode-dark', label: 'VS Code Dark' },
  { id: 'atom-one-dark', label: 'Atom One Dark' },
  { id: 'dracula', label: 'Dracula' },
  { id: 'nord', label: 'Nord' },
  { id: 'monokai', label: 'Monokai' },
  { id: 'solarized-light', label: 'Solarized Light', light: true },
  { id: 'solarized-dark', label: 'Solarized Dark' },
  { id: 'material-dark', label: 'Material Dark' },
  { id: 'tokyo-night', label: 'Tokyo Night' },
  { id: 'tokyo-night-storm', label: 'Tokyo Night Storm' },
  { id: 'darcula', label: 'Darcula' },
  { id: 'sublime', label: 'Sublime' },
  { id: 'gruvbox-dark', label: 'Gruvbox Dark' },
  { id: 'xcode-light', label: 'Xcode Light', light: true },
  { id: 'xcode-dark', label: 'Xcode Dark' },
];

const THEME_IDS = new Set<string>(EDITOR_THEME_OPTIONS.map((o) => o.id));

export function normalizeEditorTheme(v: unknown): EditorThemeId {
  return typeof v === 'string' && THEME_IDS.has(v) ? (v as EditorThemeId) : 'github-light';
}

export function isLightEditorTheme(id: EditorThemeId): boolean {
  return EDITOR_THEME_OPTIONS.find((o) => o.id === id)?.light === true;
}

/** Background and text of the selected editor theme, for chat surfaces that sit on that theme. */
export type EditorThemeChrome = {
  background: string;
  foreground: string;
  muted: string;
};

const CUSTOM_EDITOR_THEME_CHROME: Partial<Record<EditorThemeId, EditorThemeChrome>> = {
  'github-light': { background: '#ffffff', foreground: '#24292e', muted: '#6e7781' },
  'github-dark': { background: '#0d1117', foreground: '#c9d1d9', muted: '#8b949e' },
  'github-dark-dimmed': { background: '#22272e', foreground: '#adbac7', muted: '#768390' },
  'purple-icoder': { background: '#0f0820', foreground: '#f3e8ff', muted: '#7c6a93' },
};

const LIGHT_EDITOR_THEME_CHROME: EditorThemeChrome = {
  background: '#ffffff',
  foreground: '#24292e',
  muted: '#656d76',
};

const DARK_EDITOR_THEME_CHROME: EditorThemeChrome = {
  background: '#0d1117',
  foreground: '#c9d1d9',
  muted: '#8b949e',
};

export function editorThemeChrome(id: EditorThemeId): EditorThemeChrome {
  return CUSTOM_EDITOR_THEME_CHROME[id] ?? (isLightEditorTheme(id) ? LIGHT_EDITOR_THEME_CHROME : DARK_EDITOR_THEME_CHROME);
}

const FONT = 'var(--editor-font, var(--font-mono))';
const FONT_SIZE = 'var(--editor-font-size, 13.5px)';
const LINE_HEIGHT = 'var(--editor-line-height, 21px)';
const fontSettings = { fontFamily: FONT };
const typeMetrics = {
  fontFamily: FONT,
  fontSize: FONT_SIZE,
  lineHeight: LINE_HEIGHT,
};

const purpleIcoderChrome = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#0f0820',
      color: '#f3e8ff',
    },
    '.cm-gutters': {
      backgroundColor: '#12091f',
      color: '#7c6a93',
      border: 'none',
    },
    '.cm-activeLine': { backgroundColor: 'rgba(168,85,247,0.08)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(168,85,247,0.08)' },
    '&.cm-focused .cm-cursor': { borderLeftColor: '#c084fc' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'rgba(168,85,247,0.28)',
    },
  },
  { dark: true },
);

const purpleIcoderHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#c084fc' },
  { tag: t.string, color: '#f0abfc' },
  { tag: t.comment, color: '#7c6a93', fontStyle: 'italic' },
  { tag: t.function(t.variableName), color: '#a5b4fc' },
  { tag: t.special(t.variableName), color: '#7dd3fc' },
  { tag: t.number, color: '#f9a8d4' },
  { tag: t.typeName, color: '#ddd6fe' },
  { tag: t.propertyName, color: '#e9d5ff' },
  { tag: t.special(t.propertyName), color: '#f3e8ff' },
  { tag: t.function(t.propertyName), color: '#a5b4fc' },
]);

/**

 * VS Code GitHub token roles (primer/github-vscode-theme).
 * Later rules win when a token carries two classes (PHP `string` is both `typeName` and `name`).
 * `typeName` shares the entity color with class names so property/return types stay distinct
 * from modifiers and keywords (`protected Foo` — Foo orange, protected red).
 * `variableName` is a `name`, so it needs its own later rule in the foreground (`variable.other`).
 * Calls and definitions are narrower and come after that, so they keep support / function colors.
 */
function githubSyntaxStyles(c: {
  comment: string;
  string: string;
  tag: string;
  entity: string;
  support: string;
  keyword: string;
  function: string;
  heading: string;
  fg: string;
  deleted: string;
  deletedBg: string;
  inserted: string;
  insertedBg: string;
  invalid: string;
}): TagStyle[] {
  return [
    { tag: [t.comment, t.lineComment, t.blockComment, t.bracket], color: c.comment },
    { tag: [t.string, t.regexp, t.special(t.string)], color: c.string },
    { tag: [t.standard(t.tagName), t.tagName, t.quote], color: c.tag },
    { tag: [t.name, t.className, t.definition(t.className), t.namespace, t.typeName], color: c.entity },
    { tag: t.variableName, color: c.fg },
    {
      tag: [
        t.propertyName,
        t.function(t.variableName),
        t.special(t.variableName),
        t.number,
        t.integer,
        t.float,
        t.bool,
        t.atom,
        t.null,
        t.attributeName,
      ],
      color: c.support,
    },
    {
      tag: [
        t.keyword,
        t.moduleKeyword,
        t.definitionKeyword,
        t.controlKeyword,
        t.operatorKeyword,
        t.modifier,
        t.typeOperator,
        t.processingInstruction,
      ],
      color: c.keyword,
    },
    {
      tag: [
        t.function(t.definition(t.variableName)),
        t.definition(t.function(t.variableName)),
        t.function(t.propertyName),
      ],
      color: c.function,
    },
    // PHP `$obj->` is special(propertyName) for every variable, including `$test`.
    // VS Code paints only `$this` blue; other receivers stay foreground.
    { tag: t.special(t.propertyName), color: c.fg },
    { tag: t.heading, color: c.heading, fontWeight: 'bold' },
    { tag: t.strong, color: c.fg, fontWeight: 'bold' },
    { tag: t.emphasis, color: c.fg, fontStyle: 'italic' },
    { tag: t.deleted, color: c.deleted, backgroundColor: c.deletedBg },
    { tag: t.inserted, color: c.inserted, backgroundColor: c.insertedBg },
    { tag: t.link, textDecoration: 'underline' },
    { tag: t.strikethrough, textDecoration: 'line-through' },
    { tag: t.invalid, color: c.invalid },
  ];
}

const phpThisMark = Decoration.mark({ class: 'cm-php-this' });
const phpPropMark = Decoration.mark({ class: 'cm-php-prop' });

/** `$this` keeps the theme accent. Other PHP `->` properties use the plain text color. */
function phpMemberDeco(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (node.name === 'VariableName') {
          if (view.state.doc.sliceString(node.from, node.to) === '$this') {
            builder.add(node.from, node.to, phpThisMark);
          }
          return;
        }
        if (node.name !== 'Name') return;
        const parent = node.node.parent;
        if (!parent || parent.name !== 'MemberExpression') return;
        if (!view.state.doc.sliceString(parent.from, parent.to).includes('->')) return;
        const grand = parent.parent;
        if (grand?.name === 'CallExpression' && grand.from === parent.from) return;
        builder.add(node.from, node.to, phpPropMark);
      },
    });
  }
  return builder.finish();
}

const phpMemberPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = phpMemberDeco(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = phpMemberDeco(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function phpMemberFix(thisColor: string, propColor: string): Extension {
  return [
    EditorView.theme({
      '&': { '--cm-php-this': thisColor, '--cm-php-prop': propColor },
      '.cm-php-this, .cm-php-this span': { color: 'var(--cm-php-this) !important' },
      '.cm-php-prop, .cm-php-prop span': { color: 'var(--cm-php-prop) !important' },
    }),
    phpMemberPlugin,
  ];
}

const purpleIcoderTheme: Extension = [
  purpleIcoderChrome,
  syntaxHighlighting(purpleIcoderHighlight),
  phpMemberFix('#e9d5ff', '#f3e8ff'),
];

/** Receivers use the variable color; method calls use the function color. Later rules win. */
function phpMemberTags(receiver: string, call: string): TagStyle[] {
  return [
    { tag: t.special(t.propertyName), color: receiver },
    { tag: t.function(t.propertyName), color: call },
  ];
}

/** Primer GitHub Light — chrome from @uiw, token roles from github-vscode-theme light-default. */
const githubLight: Extension = [
  createTheme({
  theme: 'light',
  settings: {
    background: '#fff',
    foreground: '#24292e',
    selection: '#BBDFFF',
    selectionMatch: '#BBDFFF',
    gutterBackground: '#fff',
    gutterForeground: '#6e7781',
    fontFamily: FONT,
  },
  styles: githubSyntaxStyles({
    comment: '#6a737d',
    string: '#032f62',
    tag: '#116329',
    entity: '#953800',
    support: '#005cc5',
    keyword: '#d73a49',
    function: '#6f42c1',
    heading: '#005cc5',
    fg: '#24292e',
    deleted: '#b31d28',
    deletedBg: '#ffeef0',
    inserted: '#116329',
    insertedBg: '#e6ffec',
    invalid: '#cb2431',
  }),
}),
  phpMemberFix('#005cc5', '#24292e'),
];

/** Primer GitHub Dark — chrome from @uiw, token roles from github-vscode-theme dark-default. */
const githubDark: Extension = [
  createTheme({
  theme: 'dark',
  settings: {
    background: '#0d1117',
    foreground: '#c9d1d9',
    caret: '#c9d1d9',
    selection: '#003d73',
    selectionMatch: '#003d73',
    lineHighlight: '#36334280',
    fontFamily: FONT,
  },
  styles: githubSyntaxStyles({
    comment: '#8b949e',
    string: '#a5d6ff',
    tag: '#7ee787',
    entity: '#ffa657',
    support: '#79c0ff',
    keyword: '#ff7b72',
    function: '#d2a8ff',
    heading: '#79c0ff',
    fg: '#c9d1d9',
    deleted: '#ffdcd7',
    deletedBg: '#ffeef0',
    inserted: '#7ee787',
    insertedBg: '#033a16',
    invalid: '#f97583',
  }),
}),
  phpMemberFix('#79c0ff', '#c9d1d9'),
];

/** Primer GitHub Dark Dimmed — chrome and token roles from github-vscode-theme dark-dimmed. */
const githubDarkDimmed: Extension = [
  createTheme({
  theme: 'dark',
  settings: {
    background: '#22272e',
    foreground: '#adbac7',
    caret: '#adbac7',
    selection: 'rgba(65,132,228,0.4)',
    selectionMatch: 'rgba(65,132,228,0.4)',
    lineHighlight: 'rgba(99,110,123,0.1)',
    gutterBackground: '#22272e',
    gutterForeground: '#768390',
    gutterActiveForeground: '#adbac7',
    gutterBorder: 'transparent',
    fontFamily: FONT,
  },
  styles: githubSyntaxStyles({
    comment: '#768390',
    string: '#96d0ff',
    tag: '#8ddb8c',
    entity: '#f69d50',
    support: '#6cb6ff',
    keyword: '#f47067',
    function: '#dcbdfb',
    heading: '#6cb6ff',
    fg: '#adbac7',
    deleted: '#ffd8d3',
    deletedBg: '#78191b',
    inserted: '#b4f1b4',
    insertedBg: '#1b4721',
    invalid: '#e5534b',
  }),
}),
  phpMemberFix('#6cb6ff', '#adbac7'),
];

const vscodeLight = [
  vscodeLightInit({ settings: fontSettings, styles: phpMemberTags('#0070c1', '#795e26') }),
  phpMemberFix('#0070c1', '#383a42'),
];
const vscodeDark = [
  vscodeDarkInit({ settings: fontSettings, styles: phpMemberTags('#d4d4d4', '#dcdcaa') }),
  phpMemberFix('#9cdcfe', '#d4d4d4'),
];
const atomOneDark = [
  atomoneInit({ settings: fontSettings, styles: phpMemberTags('#9d9b97', 'hsl(207, 82%, 66%)') }),
  phpMemberFix('#98c379', '#9d9b97'),
];
const dracula = [
  draculaInit({ settings: fontSettings, styles: phpMemberTags('#f8f8f2', '#50fa7b') }),
  phpMemberFix('#66d9ef', '#f8f8f2'),
];
const nord = [
  nordInit({ settings: fontSettings, styles: phpMemberTags('#8fbcbb', '#8fbcbb') }),
  phpMemberFix('#88c0d0', '#ffffff'),
];
const monokai = [
  monokaiInit({ settings: fontSettings, styles: phpMemberTags('#FD971F', '#66D9EF') }),
  phpMemberFix('#66D9EF', '#f8f8f2'),
];
const solarizedLight = [
  solarizedLightInit({ settings: fontSettings, styles: phpMemberTags('#268BD2', '#268BD2') }),
  phpMemberFix('#268BD2', '#657B83'),
];
const solarizedDark = [
  solarizedDarkInit({ settings: fontSettings, styles: phpMemberTags('#268BD2', '#268BD2') }),
  phpMemberFix('#268BD2', '#839496'),
];
const materialDark = [
  materialDarkInit({ settings: fontSettings, styles: phpMemberTags('#bdbdbd', '#56c8d8') }),
  phpMemberFix('#facf4e', '#bdbdbd'),
];
const tokyoNight = [
  tokyoNightInit({ settings: fontSettings, styles: phpMemberTags('#c0caf5', '#7aa2f7') }),
  phpMemberFix('#7aa2f7', '#787c99'),
];
const tokyoNightStorm = [
  tokyoNightStormInit({ settings: fontSettings, styles: phpMemberTags('#c0caf5', '#7aa2f7') }),
  phpMemberFix('#7aa2f7', '#7982a9'),
];
const darcula = [
  darculaInit({ settings: fontSettings, styles: phpMemberTags('#A9B7C6', '#A9B7C6') }),
  phpMemberFix('#FFC66D', '#A9B7C6'),
];
const sublime = [
  sublimeInit({ settings: fontSettings, styles: phpMemberTags('#539ac4', '#fbac52') }),
  phpMemberFix('#36b7b5', '#ffffff'),
];
const gruvboxDark = [
  gruvboxDarkInit({ settings: fontSettings, styles: phpMemberTags('#83a598', '#b8bb26') }),
  phpMemberFix('#8ec07c', '#ebdbb2'),
];
const xcodeLight = [
  xcodeLightInit({ settings: fontSettings, styles: phpMemberTags('#23575C', '#327A9E') }),
  phpMemberFix('#032f62', '#3D3D3D'),
];
const xcodeDark = [
  xcodeDarkInit({ settings: fontSettings, styles: phpMemberTags('#ACF2E4', '#6BDFFF') }),
  phpMemberFix('#6BAA9F', '#CECFD0'),
];

const editorTypography = EditorView.theme({
  '&': { height: '100%' },
  '&.cm-editor .cm-scroller': typeMetrics,
  '&.cm-editor .cm-content': typeMetrics,
  '&.cm-editor .cm-line': typeMetrics,
  '&.cm-editor .cm-gutters': typeMetrics,
});

/** Пересчёт строк после загрузки шрифта и после смены шрифта или высоты строки в настройках. */
const remeasureTypography = ViewPlugin.fromClass(
  class {
    private readonly onChange: () => void;

    constructor(private readonly view: EditorView) {
      this.onChange = () => {
        if (this.view.dom.isConnected) this.view.requestMeasure();
      };
      const fonts = document.fonts;
      if (fonts?.ready) void fonts.ready.then(this.onChange, () => undefined);
      fonts?.addEventListener('loadingdone', this.onChange);
      window.addEventListener(EDITOR_TYPOGRAPHY_EVENT, this.onChange);
    }

    destroy() {
      document.fonts?.removeEventListener('loadingdone', this.onChange);
      window.removeEventListener(EDITOR_TYPOGRAPHY_EVENT, this.onChange);
    }
  },
);

// drawSelection hides the native caret with caret-color: transparent. Chrome
// then paints a glyph under that caret in the caret color, so characters typed
// with Shift or Alt stay in the document but lose their ink. A bar caret does
// not cover the next glyph. The two-value caret-color is a separate rule: browsers
// that do not understand it drop only that declaration and keep the bar caret.
const visibleShiftedGlyphs = [
  Prec.highest(
    EditorView.theme({
      '&.cm-editor .cm-content, &.cm-editor .cm-line': {
        caretShape: 'bar',
      },
      '&.cm-editor .cm-line::selection, &.cm-editor .cm-line ::selection': {
        backgroundColor: 'transparent !important',
        color: 'currentColor !important',
      },
    }),
  ),
  Prec.highest(
    EditorView.theme({
      '&.cm-editor .cm-content, &.cm-editor .cm-line': {
        caretColor: 'transparent currentColor !important',
      },
    }),
  ),
];

/** Thin square around the caret's bracket pair, like JetBrains. */
const MATCH_LIGHT = 'rgba(31, 35, 40, 0.55)';
const MATCH_DARK = 'rgba(180, 188, 198, 0.8)';
const UNMATCH_LIGHT = '#cf222e';
const UNMATCH_DARK = '#ff7b72';

const bracketBox = {
  backgroundColor: 'transparent',
  borderRadius: '0',
  outlineOffset: '-1px',
};

// `.cm-line` beats the default bracket base theme (same precedence, teal fill)
// no matter which extension is registered first.
const bracketMatchChrome = EditorView.baseTheme({
  '&.cm-focused .cm-line .cm-matchingBracket': {
    ...bracketBox,
    outline: `1px solid ${MATCH_LIGHT}`,
  },
  '&dark.cm-focused .cm-line .cm-matchingBracket': {
    outline: `1px solid ${MATCH_DARK}`,
  },
  '&.cm-focused .cm-line .cm-nonmatchingBracket': {
    ...bracketBox,
    outline: `1px solid ${UNMATCH_LIGHT}`,
  },
  '&dark.cm-focused .cm-line .cm-nonmatchingBracket': {
    outline: `1px solid ${UNMATCH_DARK}`,
  },
});

/** Unused code keeps the hint underline. The tag only fades the span. */
const unnecessaryCodeChrome = EditorView.baseTheme({
  '.cm-lintRange.cm-lint-unnecessary': {
    opacity: '0.45',
  },
});

/** Thumb follows the editor theme. The global scrollbar color tracks the IDE chrome. */
const SCROLLBAR_DARK = 'rgba(180, 188, 198, 0.6)';
const SCROLLBAR_LIGHT = 'rgba(31, 35, 40, 0.4)';

const editorScrollbar = EditorView.baseTheme({
  '&dark .cm-scroller::-webkit-scrollbar-thumb': {
    backgroundColor: SCROLLBAR_DARK,
  },
  '&light .cm-scroller::-webkit-scrollbar-thumb': {
    backgroundColor: SCROLLBAR_LIGHT,
  },
  '&dark .cm-scroller': {
    scrollbarColor: `${SCROLLBAR_DARK} transparent`,
  },
  '&light .cm-scroller': {
    scrollbarColor: `${SCROLLBAR_LIGHT} transparent`,
  },
});

const THEMES: Record<Exclude<EditorThemeId, 'github-light'>, Extension> = {
  'purple-icoder': purpleIcoderTheme,
  'github-dark': githubDark,
  'github-dark-dimmed': githubDarkDimmed,
  'vscode-light': vscodeLight,
  'vscode-dark': vscodeDark,
  'atom-one-dark': atomOneDark,
  dracula,
  nord,
  monokai,
  'solarized-light': solarizedLight,
  'solarized-dark': solarizedDark,
  'material-dark': materialDark,
  'tokyo-night': tokyoNight,
  'tokyo-night-storm': tokyoNightStorm,
  darcula,
  sublime,
  'gruvbox-dark': gruvboxDark,
  'xcode-light': xcodeLight,
  'xcode-dark': xcodeDark,
};

export function themeExtension(id: EditorThemeId): Extension {
  const chrome = [editorScrollbar, bracketMatchChrome, unnecessaryCodeChrome, ...visibleShiftedGlyphs];
  const theme = id === 'github-light' ? githubLight : (THEMES[id] ?? githubLight);
  return [...chrome, theme, editorTypography, remeasureTypography];
}
