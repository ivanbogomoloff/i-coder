/** Decodes the five XML entities used in a command body or in a legacy `command="..."` value. `&amp;` is decoded last. */
export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Canonical form: `<run_command>command</run_command>`, including a one-line body.
 * The old attribute form `<run_command command="..."/>` is still accepted.
 * Parsed separately from the main tag regex because shell commands contain `>` (redirects),
 * which would end a normal tag early.
 */
export type RunCommandScan =
  | { ok: true; command: string; end: number }
  | { ok: false; reason: 'no_command' | 'malformed' | 'both_forms' };

export const RUN_COMMAND_NAME = '<run_command';
/** What may follow the closing quote: `/>`, `>`, `></run_command>`, or end of line (unclosed tag). */
const RUN_COMMAND_TAIL_RE = /^[ \t]*(?:\/?>(?:<\/run_command>)?|$)/i;
const RUN_COMMAND_ATTR_RE = /(?:^|\s)command\s*=\s*(["'])/i;
const RUN_COMMAND_CLOSE_RE = /<\/run_command\s*>/i;

/**
 * Reads one `<run_command>` starting at `start`.
 * - Body form is the protocol: command text until `</run_command>`, one line or many.
 * - Attribute form is compatibility: `command="..."` stays on one line.
 * - Attribute and non-empty body together are rejected.
 */
export function scanRunCommand(text: string, start: number): RunCommandScan {
  if (!text.slice(start, start + RUN_COMMAND_NAME.length).toLowerCase().startsWith(RUN_COMMAND_NAME)) {
    return { ok: false, reason: 'malformed' };
  }

  const lineEnd = text.indexOf('\n', start);
  const firstLine = text.slice(start, lineEnd < 0 ? text.length : lineEnd);
  const rest = firstLine.slice(RUN_COMMAND_NAME.length);
  const attr = RUN_COMMAND_ATTR_RE.exec(rest);

  if (attr) {
    return scanAttributeForm(text, start, rest, attr, lineEnd);
  }

  return scanBodyForm(text, start);
}

function scanAttributeForm(
  text: string,
  start: number,
  rest: string,
  attr: RegExpExecArray,
  lineEnd: number,
): RunCommandScan {
  const quote = attr[1];
  const valueStart = attr.index + attr[0].length;
  let idx = rest.indexOf(quote, valueStart);
  while (idx >= 0) {
    const tail = RUN_COMMAND_TAIL_RE.exec(rest.slice(idx + 1));
    if (tail) {
      const raw = rest.slice(valueStart, idx);
      if (raw.includes('<done')) return { ok: false, reason: 'malformed' };
      const command = decodeXmlEntities(raw).trim();
      if (!command) return { ok: false, reason: 'no_command' };
      if (command.includes('\0')) return { ok: false, reason: 'malformed' };

      const consumed = idx + 1 + tail[0].length;
      const endOnLine = start + RUN_COMMAND_NAME.length + consumed;
      const openedWithGt = /\/?>/.test(tail[0]);
      const selfClosing = /\/\s*>/.test(tail[0]) || /><\/run_command>/i.test(tail[0]);

      if (openedWithGt && !selfClosing) {
        const close = RUN_COMMAND_CLOSE_RE.exec(text.slice(endOnLine));
        if (close) {
          const body = text
            .slice(endOnLine, endOnLine + close.index)
            .replace(/^\r?\n/, '')
            .replace(/\r?\n$/, '')
            .trim();
          // `<done />` left inside the tag is protocol noise, not a second command form.
          if (body && !body.includes('<done')) return { ok: false, reason: 'both_forms' };
          return { ok: true, command, end: endOnLine + close.index + close[0].length };
        }
      }

      // Unclosed attribute tag: keep prior behaviour (command ends on this line).
      return { ok: true, command, end: endOnLine };
    }
    idx = rest.indexOf(quote, idx + 1);
  }

  // No closing quote on the first line.
  void lineEnd;
  return { ok: false, reason: 'malformed' };
}

function scanBodyForm(text: string, start: number): RunCommandScan {
  const afterName = start + RUN_COMMAND_NAME.length;
  let i = afterName;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;

  if (i < text.length && text[i] === '/') {
    // `<run_command/>` or `<run_command />`
    i++;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
    if (text[i] === '>') return { ok: false, reason: 'no_command' };
    return { ok: false, reason: 'malformed' };
  }

  if (text[i] !== '>') return { ok: false, reason: 'malformed' };
  const bodyStart = i + 1;

  const close = RUN_COMMAND_CLOSE_RE.exec(text.slice(bodyStart));
  if (!close) return { ok: false, reason: 'malformed' };

  const rawBody = text.slice(bodyStart, bodyStart + close.index);
  if (rawBody.includes('<done')) return { ok: false, reason: 'malformed' };
  const command = decodeXmlEntities(rawBody.replace(/^\r?\n/, '').replace(/\r?\n$/, '')).trim();
  if (!command) return { ok: false, reason: 'no_command' };
  if (command.includes('\0')) return { ok: false, reason: 'malformed' };

  return { ok: true, command, end: bodyStart + close.index + close[0].length };
}
