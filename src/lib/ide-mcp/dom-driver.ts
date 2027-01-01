export type DomRef = {
  ref: string;
  tag: string;
  role: string;
  name: string;
  title: string;
  placeholder: string;
  value: string;
  disabled: boolean;
  checked: boolean;
  selected: boolean;
  expanded: boolean;
  rect: { x: number; y: number; width: number; height: number };
};

const INTERACTIVE =
  'button, a, input, textarea, select, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], [role="textbox"], [role="combobox"], [role="treeitem"], [role="dialog"], [contenteditable="true"], .cm-content';

let refs = new Map<string, Element>();

function visible(el: Element): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = el.getBoundingClientRect();
  // happy-dom reports empty boxes for laid-out nodes.
  if (rect.width === 0 && rect.height === 0) return true;
  return rect.width > 0 && rect.height > 0;
}

function accessibleName(el: Element): string {
  const labelled = el.getAttribute('aria-label') || el.getAttribute('title') || '';
  if (labelled.trim()) return labelled.trim();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return (el.placeholder || el.value || '').trim();
  }
  return (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function describe(el: Element, ref: string): DomRef {
  const rect = el.getBoundingClientRect();
  const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  return {
    ref,
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') || '',
    name: accessibleName(el),
    title: el.getAttribute('title') || '',
    placeholder: el.getAttribute('placeholder') || '',
    value: input ? String((el as HTMLInputElement).value ?? '') : '',
    disabled: el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
    checked:
      (el instanceof HTMLInputElement && el.checked) || el.getAttribute('aria-checked') === 'true',
    selected: el.getAttribute('aria-selected') === 'true' || (el instanceof HTMLOptionElement && el.selected),
    expanded: el.getAttribute('aria-expanded') === 'true',
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
}

function rootOf(selector?: string): ParentNode {
  if (!selector) return document;
  return document.querySelector(selector) ?? document;
}

export function snapshotDom(opts: { rootSelector?: string; limit?: number } = {}): DomRef[] {
  refs = new Map();
  const root = rootOf(opts.rootSelector);
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 400));
  const nodes = [...root.querySelectorAll(INTERACTIVE)].filter(visible).slice(0, limit);
  return nodes.map((el, index) => {
    const ref = `e${index + 1}`;
    refs.set(ref, el);
    return describe(el, ref);
  });
}

export function queryDom(opts: {
  selector?: string;
  text?: string;
  role?: string;
  label?: string;
  placeholder?: string;
}): DomRef[] {
  snapshotDom();
  const all = [...refs.entries()];
  return all
    .filter(([, el]) => {
      if (opts.selector && !el.matches(opts.selector)) return false;
      if (opts.role && (el.getAttribute('role') || '') !== opts.role) return false;
      if (opts.label && accessibleName(el) !== opts.label && el.getAttribute('aria-label') !== opts.label) return false;
      if (opts.placeholder && el.getAttribute('placeholder') !== opts.placeholder) return false;
      if (opts.text && !accessibleName(el).includes(opts.text) && !(el.textContent || '').includes(opts.text)) {
        return false;
      }
      return true;
    })
    .map(([ref, el]) => describe(el, ref));
}

function resolveElement(opts: { ref?: string; selector?: string; text?: string }): Element {
  if (opts.ref) {
    const found = refs.get(opts.ref) ?? snapshotAndFind(opts.ref);
    if (!found) throw new Error(`элемент ${opts.ref} не найден`);
    return found;
  }
  if (opts.selector) {
    const found = document.querySelector(opts.selector);
    if (!found) throw new Error(`селектор не найден: ${opts.selector}`);
    return found;
  }
  if (opts.text) {
    const match = queryDom({ text: opts.text })[0];
    if (!match) throw new Error(`текст не найден: ${opts.text}`);
    const found = refs.get(match.ref);
    if (!found) throw new Error(`текст не найден: ${opts.text}`);
    return found;
  }
  throw new Error('нужен ref, selector или text');
}

function snapshotAndFind(ref: string): Element | undefined {
  snapshotDom();
  return refs.get(ref);
}

function fire(el: Element, type: string, init: MouseEventInit = {}) {
  el.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, view: window, ...init }),
  );
}

export async function clickDom(opts: {
  ref?: string;
  selector?: string;
  text?: string;
  button?: string;
  double?: boolean;
}): Promise<DomRef> {
  const el = resolveElement(opts);
  if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const right = opts.button === 'right';
  const button = right ? 2 : 0;
  fire(el, 'pointerdown', { button });
  fire(el, 'mousedown', { button });
  if (el instanceof HTMLElement) el.focus();
  fire(el, 'pointerup', { button });
  fire(el, 'mouseup', { button });
  if (right) {
    fire(el, 'contextmenu', { button: 2 });
  } else {
    if (el.getAttribute('aria-haspopup') === 'menu') {
      const wrap = el.closest('.ctx-subwrap') ?? el;
      fire(wrap, 'pointerenter');
      fire(wrap, 'mouseenter');
      fire(wrap, 'mouseover');
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
    fire(el, 'click', { button: 0 });
    if (opts.double) fire(el, 'dblclick', { button: 0 });
  }
  snapshotDom();
  const ref = [...refs.entries()].find(([, node]) => node === el)?.[0] ?? 'e0';
  return describe(el, ref);
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export async function typeDom(opts: {
  ref?: string;
  selector?: string;
  text: string;
  clear?: boolean;
}): Promise<void> {
  const el = resolveElement(opts);
  if (el instanceof HTMLElement) el.focus();
  if (el instanceof HTMLSelectElement) {
    const option = [...el.options].find((item) => item.value === opts.text || item.text === opts.text);
    if (!option) throw new Error(`нет option ${opts.text}`);
    el.value = option.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    setNativeValue(el, opts.clear === false ? `${el.value}${opts.text}` : opts.text);
    return;
  }
  const editable =
    el instanceof HTMLElement && (el.isContentEditable || el.classList.contains('cm-content'))
      ? el
      : (el.closest('.cm-content') as HTMLElement | null);
  if (!editable) throw new Error('элемент нельзя заполнить');
  editable.focus();
  if (opts.clear !== false) {
    document.execCommand('selectAll');
  }
  document.execCommand('insertText', false, opts.text);
}

function parseKey(spec: string): { key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean } {
  const parts = spec.split('+').map((part) => part.trim()).filter(Boolean);
  const key = parts.pop() || spec;
  const lower = parts.map((part) => part.toLowerCase());
  return {
    key: key.length === 1 ? key : key,
    meta: lower.includes('cmd') || lower.includes('meta') || lower.includes('command'),
    ctrl: lower.includes('ctrl') || lower.includes('control'),
    shift: lower.includes('shift'),
    alt: lower.includes('alt') || lower.includes('option'),
  };
}

export function pressKey(spec: string): void {
  const parsed = parseKey(spec);
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const init: KeyboardEventInit = {
    key: parsed.key,
    bubbles: true,
    cancelable: true,
    metaKey: parsed.meta,
    ctrlKey: parsed.ctrl,
    shiftKey: parsed.shift,
    altKey: parsed.alt,
  };
  target.dispatchEvent(new KeyboardEvent('keydown', init));
  target.dispatchEvent(new KeyboardEvent('keyup', init));
}

export async function waitForDom(opts: {
  selector?: string;
  text?: string;
  state?: string;
  timeoutMs?: number;
}): Promise<boolean> {
  const timeout = opts.timeoutMs ?? 10_000;
  const start = Date.now();
  const hidden = opts.state === 'hidden';
  while (Date.now() - start < timeout) {
    let found = false;
    if (opts.selector) found = !!document.querySelector(opts.selector);
    else if (opts.text) found = (document.body?.innerText || '').includes(opts.text);
    if (hidden ? !found : found) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('условие UI не выполнилось');
}
