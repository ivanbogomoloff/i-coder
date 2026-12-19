import type { FileEditMode } from '../../types';
import { linePatchesProtocol } from './line-patches';
import { searchReplaceProtocol } from './search-replace';
import type { FileProtocol } from './types';

export type { ApplyEditResult, FileOperation, FileProtocol, FileTagOutcome, ParsedEditFile, ParsedFileAction, PromptScope } from './types';
export { searchReplaceProtocol } from './search-replace';
export { linePatchesProtocol, linePatchExtraEditMessage, replaceFileLineRange } from './line-patches';
export { applySearchReplace, editFileEmptyHunksMessage, parseSearchReplaceHunks } from './search-replace';

export function fileProtocolByMode(mode: FileEditMode | null | undefined): FileProtocol {
  return mode === 'line-patches' ? linePatchesProtocol : searchReplaceProtocol;
}

/** HTTP chats always edit by line numbers. Conflict chats always use SEARCH/REPLACE. */
export function resolveFileProtocol(opts: {
  fileProtocol?: FileEditMode | null;
  httpClient?: boolean | { path?: string } | null;
  conflictResolve?: boolean;
}): FileProtocol {
  if (opts.httpClient) return linePatchesProtocol;
  if (opts.conflictResolve) return searchReplaceProtocol;
  return fileProtocolByMode(opts.fileProtocol);
}
