import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../terminal/agent-run', () => ({
  agentTerminalCwd: vi.fn(async () => '/tmp/proj'),
  pendingAgentCommand: vi.fn(async () => 'sleep 30'),
  pollAgentCommand: vi.fn(async () => ({
    output: 'done',
    stderr: '',
    cwd: '/tmp/proj',
    exitCode: 0,
    timedOut: false,
    truncated: false,
    stillRunning: false,
  })),
  runAgentCommand: vi.fn(async () => ({
    output: 'hello',
    stderr: '',
    cwd: '/tmp/proj',
    exitCode: 0,
    timedOut: false,
    truncated: false,
    stillRunning: false,
  })),
}));

import { agentTerminalCwd, pollAgentCommand, runAgentCommand } from '../terminal/agent-run';
import {
  executeXmlActions,
  formatRunCommandResult,
  formatToolResponse,
  parseXmlActions,
  truncateAfterRunCommand,
  type XmlExecContext,
} from './xml-protocol';

const runMock = vi.mocked(runAgentCommand);
const pollMock = vi.mocked(pollAgentCommand);
const cwdMock = vi.mocked(agentTerminalCwd);

function ctxFor(
  mode: XmlExecContext['mode'],
  fs: object = { rootPath: '/tmp/proj' },
  security?: XmlExecContext['security'],
): XmlExecContext {
  return {
    fs: fs as XmlExecContext['fs'],
    mode,
    onFsChanged: async () => {},
    confirmDangerous: async () => true,
    sessionId: 'chat-1',
    security,
  };
}

const confine = { confineToProject: true };

describe('<run_command> parsing', () => {
  it('parses a one-line body after the thought tag', () => {
    const parsed = parseXmlActions('<thought>list</thought>\n<run_command>ls -la</run_command>');
    expect(parsed.thought).toBe('list');
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls -la' }]);
    expect(parsed.parseErrors).toEqual([]);
  });

  it('keeps quotes, pipes, and a regex inside the tag body', () => {
    const command = "grep -o '^[A-Za-z_][A-Za-z0-9_]*' .env | grep -i 'JWT' || true";
    const parsed = parseXmlActions(`<run_command>${command}</run_command>`);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([{ type: 'run_command', command }]);
  });

  it('keeps a raw redirect inside the tag body', () => {
    const parsed = parseXmlActions('<run_command>npm test > out.txt 2>&1 "a"</run_command>');
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'npm test > out.txt 2>&1 "a"' }]);
  });

  it('still parses the legacy command attribute', () => {
    const parsed = parseXmlActions('<thought>list</thought>\n<run_command command="ls -la"/>');
    expect(parsed.thought).toBe('list');
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls -la' }]);
  });

  it('keeps shell redirects and decodes XML entities in the legacy attribute', () => {
    const parsed = parseXmlActions(
      '<run_command command="npm test &gt; out.txt 2&gt;&amp;1 &quot;a&quot;"/>',
    );
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'npm test > out.txt 2>&1 "a"' }]);
  });

  it('parses a legacy tag closed with > and no self-closing slash', () => {
    const parsed = parseXmlActions('<run_command command="ls -la"></run_command>');
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls -la' }]);
    expect(parsed.parseErrors).toEqual([]);
  });

  it('parses an unclosed legacy tag with the quoted command only', () => {
    const parsed = parseXmlActions('<run_command command="ls -la">');
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls -la' }]);
    expect(parsed.parseErrors).toEqual([]);
  });

  it('parses single quotes and a legacy tag split over lines', () => {
    const parsed = parseXmlActions("<run_command command='ls src'\n/>");
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls src' }]);
  });

  it('does not swallow <done /> into a legacy command', () => {
    const parsed = parseXmlActions('<run_command command="ls -la"> <done /></run_command>');
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls -la' }]);
  });

  it('ignores done in a command turn so the command runs first', () => {
    const parsed = parseXmlActions('<run_command>ls</run_command>\n<done />');
    expect(parsed.actions).toEqual([{ type: 'run_command', command: 'ls' }]);
    expect(parsed.done).toBe(false);
  });

  it('reports a missing command as a parse error', () => {
    const parsed = parseXmlActions('<run_command/>');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0].toolName).toBe('run_command');
    expect(parsed.parseErrors[0].content).toContain('<run_command>command</run_command>');
  });

  it('reports an unclosed body as a parse error', () => {
    const parsed = parseXmlActions('<thought>x</thought>\n<run_command>ls -la');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0].content).toContain('could not be parsed');
    expect(parsed.parseErrors[0].content).toContain('<run_command>command</run_command>');
  });

  it('reports a broken legacy tag (no closing quote) as a parse error instead of silently dropping it', () => {
    const parsed = parseXmlActions('<thought>x</thought>\n<run_command command="ls -la');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0].content).toContain('could not be parsed');
  });

  it('parses a multi-line body form for heredocs', () => {
    const parsed = parseXmlActions(
      "<thought>run</thought>\n<run_command>\npython3 - << 'EOF'\nprint('hi')\nEOF\n</run_command>",
    );
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.actions).toEqual([
      { type: 'run_command', command: "python3 - << 'EOF'\nprint('hi')\nEOF" },
    ]);
  });

  it('rejects attribute and body used together', () => {
    const parsed = parseXmlActions('<run_command command="ls">\necho hi\n</run_command>');
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0].content).toContain('either the command attribute or the tag body');
  });
});

describe('truncateAfterRunCommand', () => {
  it('drops invented output and tool_response after the command tag', () => {
    const text =
      '<thought>list</thought>\n<run_command>ls</run_command>\n<tool_response><stdout>fake</stdout></tool_response>\n<done />';
    expect(truncateAfterRunCommand(text)).toBe('<thought>list</thought>\n<run_command>ls</run_command>');
  });

  it('drops every tag that follows an invented tool_response', () => {
    const text =
      '<thought>list</thought>\n<run_command>ls</run_command>\n<tool_response><exit_code>0</exit_code></tool_response>\n<run_command>pwd</run_command>\n<done />';
    expect(truncateAfterRunCommand(text)).toBe('<thought>list</thought>\n<run_command>ls</run_command>');
    const parsed = parseXmlActions(truncateAfterRunCommand(text));
    expect(parsed.actions.map((action) => action.type)).toEqual(['run_command']);
  });

  it('keeps tool_response text that is the body of a file being written', () => {
    const text =
      '<create_file path="docs.md">\nsee <tool_response>example</tool_response>\n</create_file>\n<run_command>ls</run_command>';
    expect(truncateAfterRunCommand(text)).toBe(text);
  });

  it('keeps the closing tag of an unclosed command tag', () => {
    expect(truncateAfterRunCommand('<run_command command="pwd">\nfake output')).toBe(
      '<run_command command="pwd">',
    );
    expect(truncateAfterRunCommand('<run_command>pwd</run_command>\nfake output')).toBe(
      '<run_command>pwd</run_command>',
    );
  });

  it('keeps file edits before the run_command and drops what follows it', () => {
    const edit = '<edit_file path="a.ts">\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\n</edit_file>';
    const cmd = '<run_command>npm test</run_command>';
    expect(truncateAfterRunCommand(`<thought>fix</thought>\n${edit}\n${cmd}\n<done />`)).toBe(
      `<thought>fix</thought>\n${edit}\n${cmd}`,
    );
  });

  it('leaves text without run_command unchanged', () => {
    expect(truncateAfterRunCommand('<done />')).toBe('<done />');
  });

  it('parses run_command in document order with the surrounding tags', () => {
    const parsed = parseXmlActions(
      '<run_command>ls</run_command>\n<create_file path="a.ts">x</create_file>',
    );
    expect(parsed.actions.map((action) => action.type)).toEqual(['run_command', 'create_file']);
  });

  it('keeps a later file tag after run_command and drops invented output after the last tag', () => {
    const cmd = '<run_command>ls</run_command>';
    const created = '<create_file path="a.ts">x</create_file>';
    expect(truncateAfterRunCommand(`${cmd}\n${created}\nfake\n<done />`)).toBe(`${cmd}\n${created}`);
  });

  it('keeps a multi-line body tag and drops what follows it', () => {
    const cmd = "<run_command>\npython3 - << 'EOF'\nprint(1)\nEOF\n</run_command>";
    expect(truncateAfterRunCommand(`<thought>x</thought>\n${cmd}\nfake\n<done />`)).toBe(
      `<thought>x</thought>\n${cmd}`,
    );
  });

  it('keeps an unparsed run_command so the parser can report the error', () => {
    const broken = '<thought>clean env</thought>\n<run_command>ls -la';
    expect(truncateAfterRunCommand(broken)).toBe(broken);
    const parsed = parseXmlActions(truncateAfterRunCommand(broken));
    expect(parsed.actions).toEqual([]);
    expect(parsed.parseErrors[0]?.content).toContain('could not be parsed');
  });

  it('keeps an unclosed heredoc body instead of dropping it to thought-only', () => {
    const broken =
      "<thought>run script</thought>\n<run_command>\npython3 - << 'EOF'\nprint(1)\nEOF";
    expect(truncateAfterRunCommand(broken)).toBe(broken);
    const parsed = parseXmlActions(truncateAfterRunCommand(broken));
    expect(parsed.parseErrors[0]?.content).toContain('could not be parsed');
  });
});

describe('<tool_response> format', () => {
  it('wraps stdout and stderr in CDATA and splits a literal ]]>', () => {
    const xml = formatToolResponse({
      command: 'echo x',
      cwd: '/tmp/proj',
      exitCode: 0,
      stdout: 'a ]]> b <c>',
      stderr: '',
    });
    expect(xml).toContain('<command>echo x</command>');
    expect(xml).toContain('<cwd>/tmp/proj</cwd>');
    expect(xml).toContain('<exit_code>0</exit_code>');
    expect(xml).toContain('<stdout><![CDATA[a ]]]]><![CDATA[> b <c>]]></stdout>');
    expect(xml).not.toContain('<stderr>');
  });

  it('marks a failed command that produced no output', () => {
    const xml = formatToolResponse({
      command: 'false',
      cwd: '/tmp/proj',
      exitCode: 1,
      stdout: '',
      stderr: '',
    });
    expect(xml).toContain('<exit_code>1</exit_code>');
    expect(xml).toContain('<stdout><![CDATA[[no output]]]></stdout>');
    expect(xml).not.toContain('<stderr>');
  });

  it('marks a successful command that produced no output', () => {
    const xml = formatToolResponse({
      command: 'python3 - << \'EOF\'\npass\nEOF',
      cwd: '/tmp/proj',
      exitCode: 0,
      stdout: '',
      stderr: '',
    });
    expect(xml).toContain('<exit_code>0</exit_code>');
    expect(xml).toContain('<stdout><![CDATA[[no output]]]></stdout>');
    expect(xml).not.toContain('<stderr>');
  });

  it('formats a still-running command with status and elapsed seconds', () => {
    const xml = formatRunCommandResult('sleep 999', {
      output: 'tail',
      stderr: 'Command is still running after 60 seconds.',
      cwd: '/tmp/proj/src',
      exitCode: 0,
      timedOut: false,
      truncated: false,
      stillRunning: true,
      elapsedSec: 60,
    });
    expect(xml).toContain('<status>running</status>');
    expect(xml).toContain('<elapsed_sec>60</elapsed_sec>');
    expect(xml).toContain('<exit_code>0</exit_code>');
    expect(xml).toContain('<stdout><![CDATA[tail]]></stdout>');
    expect(xml).toContain('still running after 60 seconds');
  });
});

describe('<poll_command> parsing', () => {
  it('parses a self-closing poll tag', () => {
    const parsed = parseXmlActions(
      '<thought>wait</thought>\nThe script is still running, 60 seconds so far.\n<poll_command/>',
    );
    expect(parsed.actions).toEqual([{ type: 'poll_command' }]);
    expect(parsed.done).toBe(false);
  });
});

describe('<run_command> execution gating', () => {
  beforeEach(() => {
    runMock.mockClear();
    pollMock.mockClear();
    cwdMock.mockClear();
  });

  it('is rejected outside terminal mode and never reaches the gate', async () => {
    const [result] = await executeXmlActions([{ type: 'run_command', command: 'ls' }], ctxFor('agent'));
    expect(result.content).toContain('Error (run_command)');
    expect(runMock).not.toHaveBeenCalled();
  });

  it('does not start a command when the run is already stopped', async () => {
    const signal = AbortSignal.abort();
    const results = await executeXmlActions([{ type: 'run_command', command: 'sleep 30' }], {
      ...ctxFor('terminal'),
      signal,
    });
    expect(runMock).not.toHaveBeenCalled();
    expect(results).toHaveLength(1);
    expect(results[0]?.toolName).toBe('run_command');
    expect(results[0]?.content).toContain('<exit_code>130</exit_code>');
    expect(results[0]?.content).toContain('Command cancelled by the user.');
  });

  it('keeps a cancelled command result when stop interrupts the run', async () => {
    const controller = new AbortController();
    runMock.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    const results = await executeXmlActions([{ type: 'run_command', command: 'sleep 30' }], {
      ...ctxFor('terminal'),
      signal: controller.signal,
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.content).toContain('<exit_code>130</exit_code>');
    expect(results[0]?.content).toContain('sleep 30');
  });

  it('passes the stop signal through to the terminal command', async () => {
    const controller = new AbortController();
    await executeXmlActions([{ type: 'run_command', command: 'ls' }], {
      ...ctxFor('terminal'),
      signal: controller.signal,
    });
    expect(runMock).toHaveBeenCalledWith('/tmp/proj', 'ls', 'chat-1', controller.signal);
  });

  it('runs through the gate in terminal mode and returns a tool_response', async () => {
    const [result] = await executeXmlActions([{ type: 'run_command', command: 'ls' }], ctxFor('terminal'));
    expect(runMock).toHaveBeenCalledWith('/tmp/proj', 'ls', 'chat-1', undefined);
    expect(result.toolName).toBe('run_command');
    expect(result.content).toContain('<tool_response>');
    expect(result.content).toContain('<exit_code>0</exit_code>');
    expect(result.content).toContain('<cwd>/tmp/proj</cwd>');
    expect(result.content).toContain('<stdout><![CDATA[hello]]></stdout>');
  });

  it('skips later commands after a failed run_command', async () => {
    runMock.mockResolvedValueOnce({
      output: 'fail',
      stderr: 'boom',
      cwd: '/tmp/proj',
      exitCode: 1,
      timedOut: false,
      truncated: false,
    });
    const results = await executeXmlActions(
      [
        { type: 'run_command', command: 'go build' },
        { type: 'run_command', command: 'ls -lh blog' },
      ],
      ctxFor('terminal'),
    );
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(results[0].content).toContain('<exit_code>1</exit_code>');
    expect(results[1].content).toBe('Skipped: previous run_command failed.');
  });

  it('does not run a later command after a path refusal', async () => {
    const results = await executeXmlActions(
      [
        { type: 'run_command', command: 'ls /root/x' },
        { type: 'run_command', command: 'pwd' },
      ],
      ctxFor('terminal', { rootPath: '/tmp/proj' }, confine),
    );
    expect(runMock).not.toHaveBeenCalled();
    expect(results[0].content).toContain('<exit_code>1</exit_code>');
    expect(results[1].content).toBe('Skipped: previous run_command failed.');
  });

  it('runs every run_command in one reply', async () => {
    const results = await executeXmlActions(
      [
        { type: 'run_command', command: 'ls' },
        { type: 'run_command', command: 'pwd' },
      ],
      ctxFor('terminal'),
    );
    expect(runMock).toHaveBeenCalledTimes(2);
    expect(results[0].content).toContain('<exit_code>0</exit_code>');
    expect(results[1].content).toContain('<exit_code>0</exit_code>');
    expect(results[1].content).not.toContain('only one run_command');
  });

  it('refuses delete and rename in terminal mode without touching the filesystem', async () => {
    const fs = {
      rootPath: '/tmp/proj',
      createFile: vi.fn(),
      writeFile: vi.fn(),
      deleteFile: vi.fn(),
      renameFile: vi.fn(),
    };
    const results = await executeXmlActions(
      [
        { type: 'delete_file', path: 'a.ts' },
        { type: 'rename_file', from: 'a.ts', to: 'b.ts' },
      ],
      ctxFor('terminal', fs),
    );
    expect(results[0].content).toContain('Удаление и переименование недоступны');
    expect(results[1].content).toContain('Удаление и переименование недоступны');
    expect(fs.deleteFile).not.toHaveBeenCalled();
    expect(fs.renameFile).not.toHaveBeenCalled();
    expect(runMock).not.toHaveBeenCalled();
  });

  it('runs create_file in terminal mode', async () => {
    const fs = { rootPath: '/tmp/proj', createFile: vi.fn(async () => {}), readFile: vi.fn(async () => 'x') };
    const [result] = await executeXmlActions(
      [{ type: 'create_file', path: 'a.ts', content: 'x' }],
      ctxFor('terminal', fs),
    );
    expect(fs.createFile).toHaveBeenCalledWith('a.ts', 'x');
    expect(result.content).not.toContain('Удаление и переименование недоступны');
  });

  it('edit_file with a SEARCH block missing from the file asks for read_file and writes nothing', async () => {
    const fs = {
      rootPath: '/tmp/proj',
      exists: vi.fn(async () => true),
      readFile: vi.fn(async () => 'const a = 1;\n'),
      writeFile: vi.fn(),
    };
    const [result] = await executeXmlActions(
      [{ type: 'edit_file', path: 'a.ts', hunks: [{ search: 'const z = 9;', replace: 'x' }], body: '' }],
      ctxFor('terminal', fs),
    );
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(result.content).toContain('read_file');
  });

  it('passes a relative listing inside the root', async () => {
    await executeXmlActions([{ type: 'run_command', command: 'ls src' }], ctxFor('terminal'));
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ls /root/x'],
    ['cat ~/.ssh/config'],
    ['cd ../other && ls'],
    ['cat "/etc/hosts"'],
    ['cd'],
  ])('refuses %s before the PTY and answers with exit code 1', async (command) => {
    const [result] = await executeXmlActions(
      [{ type: 'run_command', command }],
      ctxFor('terminal', { rootPath: '/tmp/proj' }, confine),
    );
    expect(runMock).not.toHaveBeenCalled();
    expect(result.content).toContain('<tool_response>');
    expect(result.content).toContain('<exit_code>1</exit_code>');
    expect(result.content).toContain('<stdout><![CDATA[]]></stdout>');
    expect(result.content).toMatch(/<stderr><!\[CDATA\[.+\]\]><\/stderr>/);
  });

  it('allows device redirects and absolute command names', async () => {
    await executeXmlActions([{ type: 'run_command', command: '/usr/bin/env ls 2>/dev/null' }], ctxFor('terminal'));
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it('notifies the fs listener after a command ran, so files it removed leave the tree', async () => {
    const onFsChanged = vi.fn(async () => {});
    await executeXmlActions([{ type: 'run_command', command: 'ls src' }], {
      ...ctxFor('terminal'),
      onFsChanged,
    });
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(onFsChanged).toHaveBeenCalledTimes(1);
  });

  it('does not treat a still-running command as a failure', async () => {
    runMock.mockResolvedValueOnce({
      output: 'partial',
      stderr: 'Command is still running after 60 seconds.',
      cwd: '/tmp/proj',
      exitCode: 0,
      timedOut: false,
      truncated: false,
      stillRunning: true,
      elapsedSec: 60,
    });
    const [result] = await executeXmlActions([{ type: 'run_command', command: 'npm install' }], ctxFor('terminal'));
    expect(result.content).toContain('<status>running</status>');
    expect(result.content).toContain('<elapsed_sec>60</elapsed_sec>');
  });

  it('does not refresh the tree while a command is still running', async () => {
    runMock.mockResolvedValueOnce({
      output: 'partial',
      stderr: 'Command is still running after 60 seconds.',
      cwd: '/tmp/proj',
      exitCode: 0,
      timedOut: false,
      truncated: false,
      stillRunning: true,
      elapsedSec: 60,
    });
    const onFsChanged = vi.fn(async () => {});
    await executeXmlActions([{ type: 'run_command', command: 'npm install' }], {
      ...ctxFor('terminal'),
      onFsChanged,
    });
    expect(onFsChanged).not.toHaveBeenCalled();
  });

  it('does not refresh the tree while a poll is still running', async () => {
    pollMock.mockResolvedValueOnce({
      output: 'partial',
      stderr: 'Command is still running after 90 seconds.',
      cwd: '/tmp/proj',
      exitCode: 0,
      timedOut: false,
      truncated: false,
      stillRunning: true,
      elapsedSec: 90,
    });
    const onFsChanged = vi.fn(async () => {});
    await executeXmlActions([{ type: 'poll_command' }], {
      ...ctxFor('terminal'),
      onFsChanged,
    });
    expect(onFsChanged).not.toHaveBeenCalled();
  });

  it('polls the running command in terminal mode', async () => {
    const [result] = await executeXmlActions([{ type: 'poll_command' }], ctxFor('terminal'));
    expect(pollMock).toHaveBeenCalledWith('/tmp/proj', 'chat-1', undefined);
    expect(result.toolName).toBe('poll_command');
    expect(result.content).toContain('<stdout><![CDATA[done]]></stdout>');
  });

  it('rejects poll_command outside terminal mode', async () => {
    const [result] = await executeXmlActions([{ type: 'poll_command' }], ctxFor('agent'));
    expect(pollMock).not.toHaveBeenCalled();
    expect(result.content).toContain('Error (poll_command)');
  });

  it('does not notify the fs listener when the command is refused before it runs', async () => {
    const onFsChanged = vi.fn(async () => {});
    await executeXmlActions([{ type: 'run_command', command: 'ls /root/x' }], {
      ...ctxFor('terminal', { rootPath: '/tmp/proj' }, confine),
      onFsChanged,
    });
    expect(runMock).not.toHaveBeenCalled();
    expect(onFsChanged).not.toHaveBeenCalled();
  });

  it('runs a path outside the project when confineToProject is off', async () => {
    await executeXmlActions([{ type: 'run_command', command: 'ls /tmp/app' }], ctxFor('terminal'));
    expect(runMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a denied program with exit code 1', async () => {
    const [result] = await executeXmlActions(
      [{ type: 'run_command', command: '/bin/ssh host' }],
      ctxFor('terminal', { rootPath: '/tmp/proj' }, { denyPrograms: true, denyProgramsList: 'ssh' }),
    );
    expect(runMock).not.toHaveBeenCalled();
    expect(result.content).toContain('<exit_code>1</exit_code>');
    expect(result.content).toContain('ssh');
  });
});
