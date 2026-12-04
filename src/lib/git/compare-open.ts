import { openFileTab } from '../fs/editor';
import { editorReveal, revealEditorLine } from '../editor/reveal';
import { firstChangedLine } from './line-diff';
import { blobText } from './repo';

/** Открыть файл сравнения на первой отличающейся строке правой стороны. */
export async function openCompareFileAtDiff(
  path: string,
  baseOid: string,
  headOid: string,
): Promise<void> {
  let line: number | null = null;
  try {
    const [before, after] = await Promise.all([
      baseOid ? blobText(baseOid, path) : Promise.resolve(''),
      headOid ? blobText(headOid, path) : Promise.resolve(''),
    ]);
    line = firstChangedLine(before, after);
  } catch {
    line = null;
  }
  if (line != null) revealEditorLine(path, line);
  try {
    await openFileTab(path);
  } catch (error) {
    if (line != null) editorReveal.set(null);
    throw error;
  }
}
