import { LanguageSupport, StreamLanguage, StringStream, type StreamParser } from '@codemirror/language';

type Quote = '"' | "'" | '`';

type State = {
  inScript: boolean;
  inBody: boolean;
  sawRequest: boolean;
  scriptBlockComment: boolean;
  scriptString: Quote | null;
};

const JS_KEYWORD =
  /^(?:const|let|var|function|return|if|else|for|while|do|switch|case|default|break|continue|new|typeof|instanceof|void|await|async|try|catch|finally|throw|class|extends|import|export|from|of|in|delete|yield)\b/;
const JS_ATOM = /^(?:true|false|null|undefined)\b/;
const JS_NUMBER = /^(?:0x[0-9a-fA-F]+|\d+\.\d+|\d+)\b/;
const JS_BUILTIN = /^(?:client|response)\b/;
const JS_IDENT = /^[A-Za-z_$][\w$]*/;
const PLACEHOLDER = /\{\{[^}]+\}\}/;

function resetScript(state: State) {
  state.inScript = false;
  state.scriptBlockComment = false;
  state.scriptString = null;
}

/** String body. The opening quote is already consumed. Stops before `{{` so it can be its own token. */
function tokenScriptString(stream: StringStream, state: State): string {
  const quote = state.scriptString;
  if (!quote) return 'string';
  while (!stream.eol()) {
    if (stream.match(PLACEHOLDER, false)) break;
    const ch = stream.next();
    if (ch === '\\') {
      stream.next();
      continue;
    }
    if (ch === quote) {
      state.scriptString = null;
      break;
    }
  }
  return 'string';
}

function tokenScriptComment(stream: StringStream, state: State): string {
  while (!stream.eol()) {
    if (stream.match('*/')) {
      state.scriptBlockComment = false;
      break;
    }
    stream.next();
  }
  return 'comment';
}

function tokenScript(stream: StringStream, state: State): string | null {
  if (state.scriptBlockComment) return tokenScriptComment(stream, state);

  if (state.scriptString) {
    if (stream.match(PLACEHOLDER)) return 'variableName.special';
    return tokenScriptString(stream, state);
  }

  if (stream.match('%}')) {
    resetScript(state);
    return 'processingInstruction';
  }
  if (stream.eatSpace()) return null;
  if (stream.match('//')) {
    stream.skipToEnd();
    return 'comment';
  }
  if (stream.match('/*')) {
    state.scriptBlockComment = true;
    return tokenScriptComment(stream, state);
  }
  if (stream.match(PLACEHOLDER)) return 'variableName.special';

  const quote = stream.peek();
  if (quote === '"' || quote === "'" || quote === '`') {
    state.scriptString = quote;
    stream.next();
    return tokenScriptString(stream, state);
  }
  if (stream.match(JS_NUMBER)) return 'number';
  if (stream.match(JS_ATOM)) return 'atom';
  if (stream.match(JS_KEYWORD)) return 'keyword';
  if (stream.match(JS_BUILTIN)) return 'variableName.standard';
  if (stream.match(JS_IDENT)) return 'variableName';
  stream.next();
  return null;
}

const httpParser: StreamParser<State> = {
  startState(): State {
    return {
      inScript: false,
      inBody: false,
      sawRequest: false,
      scriptBlockComment: false,
      scriptString: null,
    };
  },
  token(stream, state) {
    if (stream.sol() && stream.match('###', false)) {
      stream.match('###');
      stream.skipToEnd();
      state.inBody = false;
      state.sawRequest = false;
      resetScript(state);
      return 'heading';
    }

    if (state.inScript) return tokenScript(stream, state);

    if (stream.sol()) {
      if (stream.match(/^\s*[<>]\s*\{%/)) {
        state.inScript = true;
        return 'processingInstruction';
      }
      if (stream.match(/^(@[A-Za-z_][\w.]*)(\s*=)/)) {
        return 'def';
      }
      if (stream.match(/^@name\s+\S+/)) return 'meta';
      if (stream.match(/^@[A-Za-z_][\w.-]*/)) return 'meta';
      if (stream.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE|CONNECT)\b/i)) {
        state.sawRequest = true;
        state.inBody = false;
        return 'keyword';
      }
      if (!state.inBody && state.sawRequest && stream.match(/^([A-Za-z0-9!#$%&'*+.^_`|~-]+)(?=\s*:)/)) {
        return 'attribute';
      }
      if (state.sawRequest && stream.match(/^<\s+/)) {
        state.inBody = true;
        return 'operator';
      }
      if (stream.match(/^\s*[#/]{1,2}/)) {
        stream.skipToEnd();
        return 'comment';
      }
      if (state.sawRequest && stream.eatSpace() && stream.eol()) {
        state.inBody = true;
        return null;
      }
    }

    if (stream.match(PLACEHOLDER)) return 'variableName.special';
    if (stream.match(/https?:\/\/\S+/)) return 'link';
    stream.next();
    return state.inBody ? 'string' : null;
  },
  blankLine(state) {
    if (state.sawRequest && !state.inScript) state.inBody = true;
  },
  languageData: {
    commentTokens: { line: '#' },
  },
};

export type HttpToken = { text: string; style: string | null };

/** Token styles for a whole document. Used by tests and independent of the editor. */
export function tokenizeHttp(doc: string): HttpToken[] {
  const state = httpParser.startState();
  const tokens: HttpToken[] = [];
  for (const line of doc.split('\n')) {
    if (!line) {
      httpParser.blankLine?.(state);
      continue;
    }
    const stream = new StringStream(line, 4, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      const style = httpParser.token(stream, state) ?? null;
      if (stream.pos <= stream.start) {
        throw new Error('HTTP highlighter did not advance');
      }
      tokens.push({ text: line.slice(stream.start, stream.pos), style });
    }
  }
  return tokens;
}

export function httpLanguage(): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(httpParser));
}
