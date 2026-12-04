import { EditorView } from '@codemirror/view';

/** Space between the tooltip card and the code line it anchors to. */
const GAP = '10px';

/**
 * Hover is a `.cm-tooltip.cm-tooltip-hover` host around `.cm-lsp-hover-tooltip`.
 * Padding on the host is outside the scrolling card, so the measured box includes
 * the gap and a long doc still scrolls inside the card. Signature help is the
 * tooltip element itself (its padding would sit inside the card and inside the
 * scrollport), so that gap is a translate.
 */
export const lspTooltipTheme = [
  EditorView.theme({
    '.cm-tooltip.cm-tooltip-hover:has(.cm-lsp-hover-tooltip)': {
      display: 'flex',
      flexDirection: 'column',
      maxHeight: 'min(40vh, 28em)',
      overflow: 'hidden',
      backgroundColor: 'transparent',
      border: 'none',
      boxShadow: 'none',
    },
    '.cm-tooltip.cm-tooltip-above:has(.cm-lsp-hover-tooltip)': {
      paddingBottom: GAP,
    },
    '.cm-tooltip.cm-tooltip-below:has(.cm-lsp-hover-tooltip)': {
      paddingTop: GAP,
    },
    '.cm-tooltip.cm-tooltip-hover > .cm-lsp-hover-tooltip': {
      flex: '1 1 auto',
      minHeight: '0',
      overflowY: 'auto',
      overscrollBehavior: 'contain',
    },
    '.cm-tooltip.cm-lsp-signature-tooltip.cm-tooltip-above': {
      transform: 'translateY(-10px)',
    },
    '.cm-tooltip.cm-lsp-signature-tooltip.cm-tooltip-below': {
      transform: 'translateY(10px)',
    },
  }),
  EditorView.baseTheme({
    '&dark .cm-tooltip .cm-lsp-hover-tooltip': {
      backgroundColor: '#333338',
    },
    '&light .cm-tooltip .cm-lsp-hover-tooltip': {
      backgroundColor: '#f5f5f5',
      border: '1px solid #bbb',
    },
  }),
];
