export type AskAnswerSplit = {
  body: string;
  options: string[];
};

const CLOSED_ANSWER_RE = /<answer>([\s\S]*?)<\/answer>/gi;
const OPEN_ANSWER_RE = /<answer\b/i;

/**
 * Pull closed `<answer>` options out of an ask-mode reply.
 * An unfinished `<answer` tail (streaming) is removed from the body and is not a button yet.
 * Text without these tags is returned unchanged.
 */
export function splitAskAnswers(raw: string): AskAnswerSplit {
  if (!raw) return { body: '', options: [] };

  const options: string[] = [];
  CLOSED_ANSWER_RE.lastIndex = 0;
  let body = raw.replace(CLOSED_ANSWER_RE, (_full, inner: string) => {
    const text = String(inner).replace(/\s+/g, ' ').trim();
    if (text) options.push(text);
    return '';
  });

  const openAt = body.search(OPEN_ANSWER_RE);
  if (openAt !== -1) body = body.slice(0, openAt);

  if (!options.length && openAt === -1) return { body: raw, options: [] };

  body = body.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { body, options };
}

/** Clipboard text: prose plus option phrases, without the tags. */
export function formatAskAnswersForCopy(raw: string): string {
  const split = splitAskAnswers(raw);
  if (split.body === raw && split.options.length === 0) return raw;
  return [split.body, ...split.options].filter((part) => part.trim()).join('\n\n');
}
