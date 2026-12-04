import type { ProjectFs } from '../fs/workspace';
import type { ChatMode } from '../types';
import { setOpenFileContent, syncOpenFileFromDisk } from '../fs/editor';
import {
  captureTreeNode,
  markChanged,
  refreshAfterPersistedFile,
  refreshCloudDirtyFlag,
  refreshTreeAfterMove,
  refreshTreeDir,
  unmarkChanged,
  withFileBusy,
} from '../fs/store';
import { parentDirOf } from '../fs/tree-patch';
// Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
// import { isEnvFilePath, maskEnvFileContent } from '../llm/context-filter';

export type { ProjectFs };

export const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and directories at a relative path (empty for root).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read a text file. Optional 1-based line range (start_line, end_line). For files longer than about 200 lines, pass a range; read the whole file only when it is short. Take line numbers from search results or <code_index> outlines, do not guess them.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          start_line: { type: 'number' },
          end_line: { type: 'number' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Search project text files for a string or regex.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          is_regex: { type: 'boolean' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write full file contents (creates if missing).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_file',
      description: 'Create a new file with optional content.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_patch',
      description: 'Replace exact old_text with new_text in a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_text: { type: 'string' },
          new_text: { type: 'string' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a file. No user confirmation.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_file',
      description: 'Rename/move a file.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string' },
          to: { type: 'string' },
        },
        required: ['from', 'to'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_file',
      description: 'Ask the IDE to open a file tab for the user.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
] as const;

const WRITE_TOOLS = new Set(['write_file', 'create_file', 'apply_patch', 'delete_file', 'rename_file']);

export function isWriteTool(name: string): boolean {
  return WRITE_TOOLS.has(name);
}

export function toolsForMode(mode: ChatMode) {
  if (mode === 'plan' || mode === 'ask') {
    return TOOL_DEFS.filter((t) => !isWriteTool(t.function.name));
  }
  return [...TOOL_DEFS];
}

export interface ToolContext {
  fs: ProjectFs;
  mode: ChatMode;
  confirmDangerous: (message: string) => Promise<boolean>;
  openFile: (path: string) => void;
  onFsChanged: () => Promise<void>;
}

export async function executeTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
): Promise<string> {
  let args: Record<string, unknown> = {};
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return JSON.stringify({ error: 'Invalid JSON arguments' });
  }

  if (ctx.mode === 'plan' && isWriteTool(name)) {
    return JSON.stringify({ error: 'Write tools are disabled in Plan mode. Produce a plan only.' });
  }
  if (ctx.mode === 'ask') {
    return JSON.stringify({ error: 'Tools are disabled in Ask mode. Reply in plain text only.' });
  }

  try {
    switch (name) {
      case 'list_dir': {
        const path = String(args.path ?? '');
        const items = await ctx.fs.listDir(path);
        return JSON.stringify(items);
      }
      case 'read_file': {
        const path = String(args.path);
        let content = await ctx.fs.readFile(
          path,
          args.start_line as number | undefined,
          args.end_line as number | undefined,
        );
        // Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
        // if (isEnvFilePath(path)) content = maskEnvFileContent(content).text;
        return content.length > 80_000 ? content.slice(0, 80_000) + '\n…[truncated]' : content;
      }
      case 'search': {
        const hits = await ctx.fs.search(String(args.query), Boolean(args.is_regex));
        return JSON.stringify(hits);
      }
      case 'write_file': {
        const path = String(args.path);
        const content = String(args.content ?? '');
        await withFileBusy(async () => {
          await ctx.fs.writeFile(path, content, true);
          await refreshAfterPersistedFile(path);
          await refreshTreeDir(parentDirOf(path));
        });
        setOpenFileContent(path, content);
        markChanged(path);
        refreshCloudDirtyFlag();
        return JSON.stringify({ ok: true, path });
      }
      case 'create_file': {
        const path = String(args.path);
        const content = String(args.content ?? '');
        await withFileBusy(async () => {
          await ctx.fs.createFile(path, content);
          await refreshAfterPersistedFile(path);
          await refreshTreeDir(parentDirOf(path));
        });
        setOpenFileContent(path, content);
        markChanged(path);
        refreshCloudDirtyFlag();
        return JSON.stringify({ ok: true, path });
      }
      case 'apply_patch': {
        const path = String(args.path);
        await ctx.fs.applyPatch(path, String(args.old_text), String(args.new_text));
        await refreshAfterPersistedFile(path);
        await syncOpenFileFromDisk(path);
        markChanged(path);
        refreshCloudDirtyFlag();
        return JSON.stringify({ ok: true, path });
      }
      case 'delete_file': {
        const path = String(args.path);
        await withFileBusy(async () => {
          await ctx.fs.deleteFile(path);
          unmarkChanged(path);
          await refreshAfterPersistedFile(path);
          await refreshTreeDir(parentDirOf(path));
        });
        refreshCloudDirtyFlag();
        void import('../search/project-search').then((m) => m.removeProjectSearchPath(path));
        return JSON.stringify({ ok: true, deleted: args.path });
      }
      case 'rename_file': {
        const from = String(args.from);
        const to = String(args.to);
        await withFileBusy(async () => {
          const captured = captureTreeNode(from);
          await ctx.fs.renameFile(from, to);
          unmarkChanged(from);
          markChanged(to);
          await refreshAfterPersistedFile(from);
          await refreshAfterPersistedFile(to);
          await refreshTreeAfterMove(from, to, captured);
        });
        refreshCloudDirtyFlag();
        void import('../search/project-search').then((m) => m.remapProjectSearchPath(from, to));
        return JSON.stringify({ ok: true, from: args.from, to: args.to });
      }
      case 'open_file': {
        ctx.openFile(String(args.path));
        return JSON.stringify({ ok: true, opened: args.path });
      }
      default:
        return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
  } catch (e) {
    return JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
  }
}


