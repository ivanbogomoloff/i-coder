import { Chunk } from '@codemirror/merge';
import { Prec, RangeSetBuilder, StateEffect, Text, type ChangeSet, type Extension } from '@codemirror/state';
import { EditorView, GutterMarker, ViewPlugin, gutter, type ViewUpdate } from '@codemirror/view';
import { blobText, gitBaselineRevision, headOid } from '../git/repo';

/** Same diff budget the merge viewer uses. */
export const GIT_DIFF_CONFIG = { scanLimit: 500 };

export type GitChangeSpan = {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
};

export type GitChunkSpan = {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
  /** Offsets relative to the chunk start. Absent spans fall back to the chunk bounds. */
  changes?: readonly GitChangeSpan[];
};

export type GitGutterMark = {
  from: number;
  kind: 'added' | 'deleted';
};

const addedMark = new (class extends GutterMarker {
  elementClass = 'cm-git-added';
})();

const deletedMark = new (class extends GutterMarker {
  elementClass = 'cm-git-deleted';
})();

const refreshGitGutter = StateEffect.define<null>();

function lineOverlaps(line: { from: number; to: number }, viewFrom: number, viewTo: number): boolean {
  return line.from < viewTo && line.to >= viewFrom;
}

function deletionLine(doc: Text, pos: number) {
  if (pos >= doc.length) return doc.line(doc.lines);
  return doc.lineAt(pos);
}

/**
 * Gutter marks for changes that intersect `[viewFrom, viewTo)`.
 * Inserted and replaced lines in the buffer are green. A pure deletion is a red
 * mark on the following line, or on the last line when the deletion is at the end.
 * A replacement does not also get a red mark.
 */
export function gitGutterMarks(
  doc: Text,
  chunks: readonly GitChunkSpan[],
  viewFrom: number,
  viewTo: number,
): GitGutterMark[] {
  if (viewFrom >= viewTo || doc.lines < 1) return [];
  const byLine = new Map<number, GitGutterMark['kind']>();
  const put = (from: number, kind: GitGutterMark['kind']) => {
    if (byLine.get(from) === 'added') return;
    byLine.set(from, kind);
  };
  const markDeleted = (pos: number) => {
    const line = deletionLine(doc, pos);
    if (!lineOverlaps(line, viewFrom, viewTo)) return;
    put(line.from, 'deleted');
  };
  const markAdded = (from: number, to: number) => {
    if (to <= viewFrom || from >= viewTo || from >= doc.length) return;
    let line = doc.lineAt(from);
    while (line.to < viewFrom && line.number < doc.lines) line = doc.line(line.number + 1);
    while (line.from < to && line.from < viewTo) {
      if (line.to > from && lineOverlaps(line, viewFrom, viewTo)) put(line.from, 'added');
      if (line.number >= doc.lines) break;
      line = doc.line(line.number + 1);
    }
  };

  for (const chunk of chunks) {
    // Later chunks start further down. A deletion parked on the last line can
    // still be visible when its position is the document length.
    if (chunk.fromB >= viewTo && chunk.fromB < doc.length) break;
    const changes = chunk.changes?.length
      ? chunk.changes
      : [{ fromA: 0, toA: chunk.toA - chunk.fromA, fromB: 0, toB: chunk.toB - chunk.fromB }];
    for (const change of changes) {
      const fromB = chunk.fromB + change.fromB;
      const toB = chunk.fromB + change.toB;
      const inserts = change.fromB < change.toB;
      const deletes = change.fromA < change.toA;
      if (inserts) markAdded(fromB, toB);
      else if (deletes) markDeleted(fromB);
    }
  }

  return [...byLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([from, kind]) => ({ from, kind }));
}

function markerSet(doc: Text, chunks: readonly GitChunkSpan[], viewFrom: number, viewTo: number) {
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const mark of gitGutterMarks(doc, chunks, viewFrom, viewTo)) {
    builder.add(mark.from, mark.from, mark.kind === 'added' ? addedMark : deletedMark);
  }
  return builder.finish();
}

function textToDoc(text: string): Text {
  return Text.of(text.split('\n'));
}

function docHasNul(doc: Text): boolean {
  for (const line of doc.iterLines()) {
    if (line.includes('\0')) return true;
  }
  return false;
}

function insertsNul(changes: ChangeSet): boolean {
  let found = false;
  changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    if (!found && inserted.toString().includes('\0')) found = true;
  });
  return found;
}

const gitGutterTheme = EditorView.baseTheme({
  '.cm-gitGutter': { width: '3px', paddingLeft: '1px' },
  '&light .cm-git-added': { background: '#2b2' },
  '&dark .cm-git-added': { background: '#8f8' },
  '&light .cm-git-deleted': { background: '#e43' },
  '&dark .cm-git-deleted': { background: '#fa9' },
});

class GitGutterPlugin {
  marks = markerSet(Text.empty, [], 0, 0);
  chunks: readonly Chunk[] = [];
  original = Text.of(['']);
  /** HEAD oid of the loaded baseline. Null until a read succeeds. */
  private baselineOid: string | null = null;
  private baselineBinary = false;
  private docBinary = false;
  private ready = false;
  private dead = false;
  private generation = 0;
  private readonly unsub: () => void;

  constructor(
    private readonly view: EditorView,
    private readonly path: string,
  ) {
    this.docBinary = docHasNul(view.state.doc);
    this.unsub = gitBaselineRevision.subscribe(() => {
      void this.load();
    });
  }

  destroy() {
    this.dead = true;
    this.generation += 1;
    this.unsub();
  }

  update(update: ViewUpdate) {
    if (!this.ready) return;
    const refresh = update.transactions.some((tr) => tr.effects.some((effect) => effect.is(refreshGitGutter)));
    if (update.docChanged) {
      const wasDocBinary = this.docBinary;
      if (wasDocBinary) this.docBinary = docHasNul(update.state.doc);
      else if (insertsNul(update.changes)) this.docBinary = true;
      if (this.baselineBinary || this.docBinary) this.chunks = [];
      else if (wasDocBinary) this.chunks = Chunk.build(this.original, update.state.doc, GIT_DIFF_CONFIG);
      else this.chunks = Chunk.updateB(this.chunks, this.original, update.state.doc, update.changes, GIT_DIFF_CONFIG);
    }
    if (update.docChanged || update.viewportChanged || refresh) this.paint(update.view);
  }

  private paint(view: EditorView) {
    const { from, to } = view.viewport;
    this.marks = markerSet(view.state.doc, this.chunks, from, to);
  }

  private async load() {
    const gen = ++this.generation;
    let oid = '';
    let text = '';
    try {
      oid = await headOid();
      text = oid ? await blobText(oid, this.path) : '';
    } catch {
      if (gen !== this.generation || this.dead) return;
      this.ready = true;
      this.baselineOid = null;
      this.chunks = [];
      this.dispatch();
      return;
    }
    if (gen !== this.generation || this.dead) return;
    if (this.ready && this.baselineOid === oid) return;
    this.baselineOid = oid;
    this.baselineBinary = text.includes('\0');
    this.docBinary = docHasNul(this.view.state.doc);
    this.original = this.baselineBinary ? Text.of(['']) : textToDoc(text);
    this.chunks =
      this.baselineBinary || this.docBinary
        ? []
        : Chunk.build(this.original, this.view.state.doc, GIT_DIFF_CONFIG);
    this.ready = true;
    this.dispatch();
  }

  private dispatch() {
    if (this.dead) return;
    this.view.dispatch({ effects: refreshGitGutter.of(null) });
  }
}

/** Change gutter for one file. Markers exist only inside the current viewport. */
export function gitGutterExtension(path: string): Extension {
  const plugin = ViewPlugin.define((view) => new GitGutterPlugin(view, path));
  return [
    plugin,
    Prec.low(
      gutter({
        class: 'cm-gitGutter',
        markers: (view) => view.plugin(plugin)?.marks ?? markerSet(Text.empty, [], 0, 0),
      }),
    ),
    gitGutterTheme,
  ];
}
