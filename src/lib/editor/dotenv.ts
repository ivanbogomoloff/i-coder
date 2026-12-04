import { LanguageSupport, StreamLanguage, StringStream, type StreamParser } from '@codemirror/language';

/** `key` — имя переменной, `afterEq` — сразу после `=`, `unquoted` — значение без кавычек. */
type Mode = 'key' | 'afterEq' | 'unquoted' | 'double' | 'single';

type State = {
  mode: Mode;
  /** Первый непробельный токен строки ещё впереди: там могут быть `#` и `export`. */
  lineStart: boolean;
};

const KEY = /^[A-Za-z_][\w.-]*/;
const INTERP_BRACE = /^\$\{[^}\n]*\}/;
const INTERP_NAME = /^\$[A-Za-z_][\w]*/;

function endLine(state: State) {
  state.mode = 'key';
  state.lineStart = true;
}

function tokenKey(stream: StringStream, state: State): string | null {
  if (stream.eatSpace()) return null;
  if (state.lineStart) {
    state.lineStart = false;
    if (stream.peek() === '#') {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/^export(?=\s)/)) return 'keyword';
  }
  if (stream.match(KEY)) return 'propertyName';
  if (stream.eat('=')) {
    if (stream.eol()) endLine(state);
    else state.mode = 'afterEq';
    return null;
  }
  stream.next();
  return null;
}

function tokenAfterEq(stream: StringStream, state: State): string | null {
  if (stream.eatSpace()) {
    if (stream.eol()) endLine(state);
    return null;
  }
  if (stream.peek() === '#') {
    stream.skipToEnd();
    endLine(state);
    return 'comment';
  }
  const quote = stream.peek();
  if (quote === '"' || quote === "'") {
    stream.next();
    state.mode = quote === '"' ? 'double' : 'single';
    return 'string';
  }
  state.mode = 'unquoted';
  return tokenUnquoted(stream, state);
}

function tokenUnquoted(stream: StringStream, state: State): string | null {
  if (stream.match(/^\s+#/, false)) {
    stream.eatSpace();
    return null;
  }
  if (stream.peek() === '#') {
    stream.skipToEnd();
    endLine(state);
    return 'comment';
  }
  while (!stream.eol()) {
    if (stream.peek() === '#') break;
    if (stream.match(/^\s+#/, false)) break;
    stream.next();
  }
  if (stream.eol()) endLine(state);
  return 'string';
}

/** Тело двойных кавычек. Открывающая кавычка уже съедена. `\$` остаётся строкой. */
function tokenDouble(stream: StringStream, state: State): string | null {
  if (stream.match(INTERP_BRACE) || stream.match(INTERP_NAME)) return 'variableName.special';
  let closed = false;
  while (!stream.eol()) {
    const ch = stream.peek();
    if (ch === '\\') {
      stream.next();
      stream.next();
      continue;
    }
    if (ch === '"') {
      stream.next();
      closed = true;
      break;
    }
    if (ch === '$' && (stream.match(INTERP_BRACE, false) || stream.match(INTERP_NAME, false))) break;
    stream.next();
  }
  if (closed) {
    if (stream.eol()) endLine(state);
    else state.mode = 'afterEq';
  }
  if (stream.pos === stream.start) stream.next();
  return 'string';
}

/** Тело одинарных кавычек. Подстановок нет, `\'` не закрывает строку. */
function tokenSingle(stream: StringStream, state: State): string | null {
  let closed = false;
  while (!stream.eol()) {
    const ch = stream.next();
    if (ch === '\\') {
      stream.next();
      continue;
    }
    if (ch === "'") {
      closed = true;
      break;
    }
  }
  if (closed) {
    if (stream.eol()) endLine(state);
    else state.mode = 'afterEq';
  }
  if (stream.pos === stream.start) stream.next();
  return 'string';
}

const dotenvParser: StreamParser<State> = {
  name: 'dotenv',
  startState: () => ({ mode: 'key', lineStart: true }),
  copyState: (state) => ({ mode: state.mode, lineStart: state.lineStart }),
  token(stream, state) {
    if (stream.sol()) {
      if (state.mode === 'key') state.lineStart = true;
      else if (state.mode === 'afterEq' || state.mode === 'unquoted') endLine(state);
    }
    if (state.mode === 'double') return tokenDouble(stream, state);
    if (state.mode === 'single') return tokenSingle(stream, state);
    if (state.mode === 'afterEq') return tokenAfterEq(stream, state);
    if (state.mode === 'unquoted') return tokenUnquoted(stream, state);
    return tokenKey(stream, state);
  },
  blankLine(state) {
    if (state.mode === 'double' || state.mode === 'single') return;
    endLine(state);
  },
  languageData: {
    commentTokens: { line: '#' },
  },
};

export type DotenvToken = { text: string; style: string | null };

/** Стили токенов всего документа. Для тестов, без редактора. */
export function tokenizeDotenv(doc: string): DotenvToken[] {
  const state = dotenvParser.startState();
  const tokens: DotenvToken[] = [];
  for (const line of doc.split('\n')) {
    if (!line) {
      dotenvParser.blankLine?.(state);
      continue;
    }
    const stream = new StringStream(line, 4, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      const style = dotenvParser.token(stream, state) ?? null;
      if (stream.pos <= stream.start) {
        throw new Error('dotenv highlighter did not advance');
      }
      tokens.push({ text: line.slice(stream.start, stream.pos), style });
    }
  }
  return tokens;
}

export function dotenv(): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(dotenvParser));
}
