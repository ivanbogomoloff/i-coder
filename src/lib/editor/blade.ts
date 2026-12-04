import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';

type Mode = 'text' | 'bladeComment' | 'bladeEcho' | 'bladeRaw' | 'htmlComment';

/**
 * Blade on top of a small HTML tokenizer: tags, {{ }}, {!! !!}, {{-- --}} and @directives.
 */
const bladeParser: StreamParser<{ mode: Mode }> = {
  startState: () => ({ mode: 'text' }),
  copyState: (state) => ({ mode: state.mode }),
  token(stream, state) {
    if (state.mode === 'bladeComment') {
      if (stream.match('--}}')) {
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
    if (state.mode === 'bladeEcho' || state.mode === 'bladeRaw') {
      const end = state.mode === 'bladeEcho' ? '}}' : '!!}';
      if (stream.match(end)) {
        state.mode = 'text';
        return 'bracket';
      }
      if (stream.match(/^"([^"\\]|\\.)*"/) || stream.match(/^'([^'\\]|\\.)*'/)) return 'string';
      if (stream.match(/^\$?[A-Za-z_][\w]*/)) return 'variable';
      if (stream.match(/^-?\d+(\.\d+)?/)) return 'number';
      stream.next();
      return 'operator';
    }

    if (stream.match('{{--')) {
      state.mode = 'bladeComment';
      return 'comment';
    }
    if (stream.match('{!!')) {
      state.mode = 'bladeRaw';
      return 'bracket';
    }
    if (stream.match('{{')) {
      state.mode = 'bladeEcho';
      return 'bracket';
    }
    if (stream.match('@@')) return null;
    if (stream.match(/^@[A-Za-z_]\w*/)) return 'keyword';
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

export function blade(): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(bladeParser));
}
