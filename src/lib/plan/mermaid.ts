import { Marked, type Tokens } from 'marked';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isMermaidLang(lang: string | undefined): boolean {
  const raw = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return raw === 'mermaid';
}

/** Escaped container. Mermaid reads textContent, so the diagram source is not raw HTML. */
export function mermaidBlockHtml(source: string, escaped = false): string {
  const body = source.replace(/\n$/, '');
  const codeHtml = escaped ? body : escapeHtml(body);
  return (
    `<div class="md-mermaid">` +
    `<button type="button" class="md-mermaid-zoom" data-md-mermaid-zoom aria-label="Увеличить" title="Увеличить">` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>` +
    `</button>` +
    `<pre class="mermaid">${codeHtml}</pre>` +
    `</div>\n`
  );
}

const planMarked = new Marked();
planMarked.use({
  renderer: {
    code(token: Tokens.Code): string | false {
      if (!isMermaidLang(token.lang)) return false;
      return mermaidBlockHtml(token.text, token.escaped);
    },
  },
});

/** Plan-panel markdown. Mermaid fences become `<pre class="mermaid">`; other markdown stays default. */
export function renderPlanMarkdown(text: string): string {
  return String(planMarked.parse(text, { async: false, gfm: true }));
}

type MermaidApi = {
  initialize: (config: {
    startOnLoad: boolean;
    securityLevel: 'strict';
    theme: 'default' | 'dark';
    layout?: string;
  }) => void;
  run: (options: { nodes: HTMLElement[]; suppressErrors: boolean }) => Promise<void>;
};

let mermaidApi: MermaidApi | null = null;
let chain: Promise<void> = Promise.resolve();

/**
 * Render `.mermaid` nodes inside `root`. `cancel` drops a stale call after `{@html}`
 * replacement. `done` resolves when this call finishes, including when it was skipped.
 */
export function renderMermaidIn(
  root: HTMLElement,
  dark: boolean,
  layout?: string,
): { cancel: () => void; done: Promise<void> } {
  let cancelled = false;
  const theme = dark ? 'dark' : 'default';

  const job = async () => {
    if (cancelled || !root.isConnected) return;
    const nodes = [...root.querySelectorAll<HTMLElement>('pre.mermaid')];
    const pending: HTMLElement[] = [];
    for (const node of nodes) {
      const source = node.dataset.mermaidSource ?? node.textContent ?? '';
      node.dataset.mermaidSource = source;
      if (node.dataset.mermaidTheme === theme && node.querySelector('svg')) continue;
      node.textContent = source;
      node.removeAttribute('data-processed');
      pending.push(node);
    }
    if (!pending.length || cancelled || !root.isConnected) return;
    if (!mermaidApi) {
      const mod = await import('mermaid');
      mermaidApi = mod.default;
    }
    if (cancelled || !root.isConnected) return;
    const live = pending.filter((node) => node.isConnected);
    if (!live.length) return;
    mermaidApi.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme,
      ...(layout ? { layout } : {}),
    });
    try {
      await mermaidApi.run({ nodes: live, suppressErrors: true });
    } catch {
      /* A syntax error stays inside the block. */
    }
    if (cancelled) return;
    for (const node of live) {
      if (node.isConnected) node.dataset.mermaidTheme = theme;
    }
  };

  const done = chain.then(job, job);
  chain = done;
  return {
    cancel() {
      cancelled = true;
    },
    done,
  };
}
