import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';

type Mode = 'text' | 'twigComment' | 'twigOut' | 'twigTag' | 'htmlComment';

/**
 * Twig on top of a small HTML tokenizer: tags, comments, and {{ }}, {% %}, {# #}.
 */
const twigParser: StreamParser<{ mode: Mode }> = {
  startState: () => ({ mode: 'text' }),
  copyState: (state) => ({ mode: state.mode }),
  token(stream, state) {
    if (state.mode === 'twigComment') {
      if (stream.match('#}')) {
        state.mode = 'text';
        return 'comment';
      }
      stream.next();
      return 'comment';
    }
    if (state.mode === 'htmlComment') {
      if (stream.match('-->')) {
        state.mode = 'text';
        return 'comment';
      }
      stream.next();
      return 'comment';
    }
    if (state.mode === 'twigOut' || state.mode === 'twigTag') {
      const end = state.mode === 'twigOut' ? '}}' : '%}';
      if (stream.match(end)) {
        state.mode = 'text';
        return 'bracket';
      }
      if (stream.match(/^"([^"\\]|\\.)*"/) || stream.match(/^'([^'\\]|\\.)*'/)) return 'string';
      if (stream.match(/^[A-Za-z_][\w|]*/)) return state.mode === 'twigTag' ? 'keyword' : 'variable';
      if (stream.match(/^-?\d+(\.\d+)?/)) return 'number';
      stream.next();
      return 'operator';
    }

    if (stream.match('{#')) {
      state.mode = 'twigComment';
      return 'comment';
    }
    if (stream.match('{{')) {
      state.mode = 'twigOut';
      return 'bracket';
    }
    if (stream.match('{%')) {
      state.mode = 'twigTag';
      return 'bracket';
    }
    if (stream.match('<!--')) {
      state.mode = 'htmlComment';
      return 'comment';
    }
    if (stream.match(/^<\/?[A-Za-z!][\w:-]*/)) return 'tag';
    if (stream.match(/^\/?>/)) return 'tag';
    if (stream.match(/^[A-Za-z_:][\w:.-]*(?=\s*=)/)) return 'attribute';
    if (stream.match(/^"[^"]*"/) || stream.match(/^'[^']*'/)) return 'string';
    stream.next();
    return null;
  },
};

export function twig(): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(twigParser));
}
