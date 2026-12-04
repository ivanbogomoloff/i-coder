import { EditorView } from '@codemirror/view';

const editorFont = 'var(--editor-font, var(--font-mono))';
const editorFontSize = 'var(--editor-font-size, 13.5px)';

// `&dark` / `&light` exist only on baseTheme. Color rules use a longer
// selector than the autocomplete package so they still win at the same precedence.
export const autocompleteTheme = [
  EditorView.theme({
    '.cm-tooltip.cm-tooltip-autocomplete': {
      fontFamily: editorFont,
      fontSize: editorFontSize,
      borderRadius: '6px',
      overflow: 'hidden',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      fontFamily: editorFont,
      fontSize: editorFontSize,
      padding: '4px',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
      fontFamily: editorFont,
      fontSize: editorFontSize,
      display: 'flex',
      alignItems: 'center',
      padding: '2px 8px 2px 4px',
      borderRadius: '4px',
      lineHeight: '1.45',
    },
    '.cm-completionMatchedText': {
      textDecoration: 'none',
      fontWeight: '600',
    },
    '.cm-completionDetail': {
      marginLeft: '1em',
      fontStyle: 'normal',
      flexShrink: '0',
    },
    '.cm-completionIcon': {
      opacity: '1',
      fontWeight: '700',
      fontSize: '1em',
      width: '1.15em',
      paddingRight: '0.4em',
      flexShrink: '0',
      textAlign: 'center',
    },
    '.cm-completionIcon:after': {
      fontWeight: '700',
    },
    '.cm-completionIcon-function:after': { content: "'f'" },
    '.cm-completionIcon-method:after': { content: "'m'" },
    '.cm-completionIcon-class:after': { content: "'c'" },
    '.cm-completionIcon-interface:after': { content: "'i'" },
    '.cm-completionIcon-variable:after': { content: "'v'" },
    '.cm-completionIcon-property:after': { content: "'p'" },
    '.cm-completionIcon-constant:after': { content: "'C'" },
    '.cm-completionIcon-type:after': { content: "'t'" },
    '.cm-completionIcon-keyword:after': { content: "'k'" },
    '.cm-completionIcon-enum:after': { content: "'e'" },
    '.cm-completionIcon-namespace:after': { content: "'n'" },
    '.cm-completionIcon-text:after': {
      content: "'abc'",
      fontSize: '0.62em',
      verticalAlign: 'middle',
    },
    '.cm-completionIcon-ai-offer:after': { content: "'✦'" },
    '.cm-tooltip.cm-tooltip-autocomplete.cm-ai-completion': {
      fontFamily: editorFont,
      fontSize: editorFontSize,
      maxWidth: '36rem',
      overflow: 'auto',
    },
    '.cm-tooltip.cm-tooltip-autocomplete.cm-ai-completion > ul': {
      fontFamily: editorFont,
      fontSize: editorFontSize,
      maxHeight: '16rem',
      overflow: 'auto',
    },
    '.cm-tooltip.cm-tooltip-autocomplete.cm-ai-completion > ul > li': {
      display: 'block',
      whiteSpace: 'pre',
      height: 'auto',
      padding: '0.35rem 0.55rem',
    },
    '.cm-tooltip.cm-ai-completion .cm-completionLabel': {
      display: 'none',
    },
    '.cm-tooltip.cm-ai-completion .cm-completionDetail': {
      display: 'none',
    },
    '.cm-tooltip.cm-ai-completion .cm-ai-completion-code': {
      margin: '0',
      whiteSpace: 'pre',
      fontFamily: 'inherit',
      fontSize: 'inherit',
      lineHeight: '1.45',
      maxWidth: '34rem',
      maxHeight: '14rem',
      overflow: 'auto',
    },
  }),
  EditorView.baseTheme({
    '&dark .cm-tooltip.cm-tooltip-autocomplete': {
      background: '#2b2d30',
      color: '#dfe1e5',
      border: '1px solid rgba(255,255,255,0.14)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
    },
    '&light .cm-tooltip.cm-tooltip-autocomplete': {
      background: '#ffffff',
      color: '#1f2328',
      border: '1px solid #d0d7de',
      boxShadow: '0 8px 24px rgba(31,35,40,0.16)',
    },
    '&dark .cm-tooltip.cm-tooltip-autocomplete ul li[aria-selected]': {
      background: '#214283',
      color: '#ffffff',
    },
    '&light .cm-tooltip.cm-tooltip-autocomplete ul li[aria-selected]': {
      background: '#d4e4f7',
      color: '#1f2328',
    },
    '&dark .cm-tooltip-autocomplete .cm-completionDetail': {
      color: '#a8adb4',
    },
    '&light .cm-tooltip-autocomplete .cm-completionDetail': {
      color: '#656d76',
    },
    '&dark .cm-tooltip.cm-tooltip-autocomplete li[aria-selected] .cm-completionDetail': {
      color: 'rgba(255,255,255,0.75)',
    },
    '&light .cm-tooltip.cm-tooltip-autocomplete li[aria-selected] .cm-completionDetail': {
      color: '#57606a',
    },
    '&dark .cm-tooltip-autocomplete .cm-completionIcon': {
      color: '#f2f4f8',
      opacity: '1',
    },
    '&light .cm-tooltip-autocomplete .cm-completionIcon': {
      color: '#1f2328',
      opacity: '1',
    },
  }),
];
