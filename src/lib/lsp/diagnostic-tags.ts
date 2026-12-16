import { LSPPlugin, type LSPClient, type LSPClientExtension } from '@codemirror/lsp-client';
import { setDiagnostics, type Diagnostic } from '@codemirror/lint';

/** LSP DiagnosticTag.Unnecessary. */
const UNNECESSARY = 1;

/** Class for a diagnostic the server marked unused. Empty when the tag is absent. */
export function diagnosticMarkClass(tags: readonly number[] | undefined): string | undefined {
  if (!tags?.includes(UNNECESSARY)) return undefined;
  return 'cm-lint-unnecessary';
}

function toSeverity(severity: number): Diagnostic['severity'] {
  return severity === 1 ? 'error' : severity === 2 ? 'warning' : severity === 3 ? 'info' : 'hint';
}

function numericTags(tags: unknown): number[] | undefined {
  if (!Array.isArray(tags)) return undefined;
  const nums = tags.filter((tag): tag is number => typeof tag === 'number');
  return nums.length ? nums : undefined;
}

/**
 * Draws `textDocument/publishDiagnostics` and keeps DiagnosticTag.Unnecessary
 * on the mark. Returns true so the library handler does not paint the same
 * range again without the class. `serverDiagnostics()` stays for its sync timer.
 */
export function unnecessaryDiagnostics(): LSPClientExtension {
  return {
    notificationHandlers: {
      'textDocument/publishDiagnostics': (client: LSPClient, params: unknown) => {
        if (!params || typeof params !== 'object') return false;
        const rec = params as { uri?: unknown; version?: unknown; diagnostics?: unknown };
        if (typeof rec.uri !== 'string') return false;
        const file = client.workspace.getFile(rec.uri);
        if (!file || (rec.version != null && rec.version !== file.version)) return false;
        const view = file.getView();
        const plugin = view && LSPPlugin.get(view);
        if (!view || !plugin || !Array.isArray(rec.diagnostics)) return false;
        view.dispatch(
          setDiagnostics(
            view.state,
            rec.diagnostics.map((item) => {
              const diag = item as {
                range: { start: { line: number; character: number }; end: { line: number; character: number } };
                severity?: number;
                message?: string;
                tags?: unknown;
              };
              const markClass = diagnosticMarkClass(numericTags(diag.tags));
              return {
                from: plugin.unsyncedChanges.mapPos(plugin.fromPosition(diag.range.start, plugin.syncedDoc)),
                to: plugin.unsyncedChanges.mapPos(plugin.fromPosition(diag.range.end, plugin.syncedDoc)),
                severity: toSeverity(diag.severity ?? 1),
                message: diag.message ?? '',
                ...(markClass ? { markClass } : {}),
              };
            }),
          ),
        );
        return true;
      },
    },
  };
}
