export type FindTextSpan = { node: Text; start: number };
export type FindTextRange = { from: number; to: number };

/** Visible text of `root`, skipping nodes whose parent matches `skip`. */
export function collectFindText(
  root: HTMLElement,
  skip: (parent: Element) => boolean = () => false,
): { text: string; spans: FindTextSpan[] } {
  const spans: FindTextSpan[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const textNode = node as Text;
    const parent = textNode.parentElement;
    if (!parent || skip(parent)) {
      node = walker.nextNode();
      continue;
    }
    const value = textNode.nodeValue ?? '';
    if (value.length) {
      spans.push({ node: textNode, start: text.length });
      text += value;
    }
    node = walker.nextNode();
  }
  return { text, spans };
}

/** Case-insensitive non-overlapping matches. */
export function findTextRanges(text: string, needleRaw: string): FindTextRange[] {
  const needle = needleRaw.toLowerCase();
  if (!needle) return [];
  const hay = text.toLowerCase();
  const ranges: FindTextRange[] = [];
  let from = 0;
  while (from <= hay.length - needle.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    ranges.push({ from: at, to: at + needle.length });
    from = at + needle.length;
  }
  return ranges;
}

export function clearFindMarks(root: HTMLElement, markClass: string): void {
  const parents = new Set<Node>();
  for (const mark of root.querySelectorAll(`mark.${markClass}`)) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parents.add(parent);
  }
  for (const parent of parents) parent.normalize();
}

export function applyFindMarks(
  spans: FindTextSpan[],
  ranges: FindTextRange[],
  active: number,
  markClass: string,
  currentClass: string,
): void {
  const byNode = new Map<Text, Array<{ from: number; to: number; current: boolean }>>();
  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index];
    for (const span of spans) {
      const length = span.node.nodeValue?.length ?? 0;
      const spanEnd = span.start + length;
      const from = Math.max(range.from, span.start);
      const to = Math.min(range.to, spanEnd);
      if (from >= to) continue;
      const locals = byNode.get(span.node) ?? [];
      locals.push({
        from: from - span.start,
        to: to - span.start,
        current: index === active,
      });
      byNode.set(span.node, locals);
    }
  }
  for (const [node, locals] of byNode) {
    locals.sort((a, b) => b.from - a.from);
    for (const local of locals) {
      const range = document.createRange();
      range.setStart(node, local.from);
      range.setEnd(node, local.to);
      const mark = document.createElement('mark');
      mark.className = local.current ? `${markClass} ${currentClass}` : markClass;
      range.surroundContents(mark);
    }
  }
}

/** Opens closed details around the current mark and scrolls it into view when it is off-screen. */
export function revealFindMark(root: HTMLElement, currentClass: string): void {
  const mark = root.querySelector(`mark.${currentClass}`);
  if (!(mark instanceof HTMLElement)) return;
  let node: HTMLElement | null = mark.parentElement;
  while (node && node !== root) {
    if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
    node = node.parentElement;
  }
  const box = root.getBoundingClientRect();
  const rect = mark.getBoundingClientRect();
  const visible = rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom;
  if (!visible) mark.scrollIntoView({ block: 'center', inline: 'nearest' });
}
