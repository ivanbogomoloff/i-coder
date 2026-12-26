import { describe, expect, it } from 'vitest';
import { registerProduct, resetDefaultLocale } from '../product/features';
import {
  ASK_SYSTEM_PROMPT_EN,
  PHASE1_PLAN_SYSTEM_NOTE,
  PHASE2_EXECUTION_SYSTEM_NOTE,
  PLAN_CONTINUE_LINE_EN,
  USER_LANGUAGE_DIRECTIVE,
  USER_LANGUAGE_DIRECTIVE_EN,
  XML_AGENT_SYSTEM_PROMPT_EN,
  XML_PLAN_SYSTEM_PROMPT_EN,
  XML_TERMINAL_SYSTEM_PROMPT_EN,
  buildContextSnapshotText,
  buildImmutableSystemPrompt,
  buildModeProtocolBlock,
  buildPlanModeMessage,
  planExecutionOverlay,
  CONFLICT_RESOLVE_SYSTEM_PROMPT,
  type BuildSystemPromptOpts,
} from './system-prompt';

const REFUSAL = 'Я не выполняю поиск. У меня не подключена такая функция.';

describe('web search tools', () => {
  it('does not refuse search when web tools are off, and omits the tags', () => {
    const prompts = [
      XML_AGENT_SYSTEM_PROMPT_EN,
      XML_PLAN_SYSTEM_PROMPT_EN,
      ASK_SYSTEM_PROMPT_EN,
    ];
    for (const prompt of prompts) {
      expect(prompt).not.toContain(REFUSAL);
      expect(prompt).not.toContain('<web_search');
      expect(prompt).not.toContain('<fetch_page_text');
    }
    const vagueAt = XML_PLAN_SYSTEM_PROMPT_EN.indexOf('CLARIFYING QUESTIONS');
    expect(vagueAt).toBeGreaterThan(0);
    const vague = XML_PLAN_SYSTEM_PROMPT_EN.slice(vagueAt);
    expect(vague).toContain('<plan_questions>');
    expect(vague).toContain('Do not ask in free markdown');
    expect(vague).not.toContain('questions in markdown');
    expect(vague).not.toContain(REFUSAL);
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('search_code, read_file, or list_directory');
  });

  it('describes web tags only when web tools are enabled', () => {
    for (const mode of ['agent', 'plan', 'ask', 'terminal', 'browser'] as const) {
      const off = buildImmutableSystemPrompt({ provider: 'openai', mode, ru: true, webTools: false });
      const on = buildImmutableSystemPrompt({ provider: 'openai', mode, ru: true, webTools: true });
      expect(off).not.toContain('<web_search');
      expect(off).not.toContain(REFUSAL);
      expect(on).toContain('<web_search query="search terms"/>');
      expect(on).toContain('<fetch_page_text url="https://example.com/page"/>');
      expect(on).toContain('check that the URL or host is reachable');
      expect(on).not.toContain('No shell/network access');
      expect(on).toMatch(/emit exactly one <web_search>/i);
      expect(on).not.toContain(REFUSAL);
    }
    const http = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      webTools: true,
      httpClient: { path: 'docs/api.http', line: 4 },
    });
    expect(http).not.toContain('<web_search');
  });

  it('uses the explain-diff prompt and the reply-language directive', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'ask',
      ru: true,
      explainDiff: true,
      webTools: true,
      mcpTools: true,
    });
    expect(prompt).toContain('Software Architect');
    expect(prompt).toContain('150–250 words');
    expect(prompt).toContain('<answer>');
    expect(prompt).toContain('strictly in Russian');
    expect(prompt).not.toContain('<web_search');
    expect(prompt).not.toContain('<use_mcp_tool>');
  });

  it('describes use_mcp_tool only when MCP tools are connected', () => {
    for (const mode of ['agent', 'plan', 'ask', 'terminal', 'browser'] as const) {
      const off = buildImmutableSystemPrompt({ provider: 'openai', mode, ru: true, mcpTools: false });
      const on = buildImmutableSystemPrompt({ provider: 'openai', mode, ru: true, mcpTools: true });
      expect(off).not.toContain('<use_mcp_tool>');
      expect(on).toContain('<server_name>server</server_name>');
      expect(on).toContain('<tool_name>tool</tool_name>');
    }
    const http = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      mcpTools: true,
      httpClient: { path: 'docs/api.http', line: 4 },
    });
    expect(http).not.toContain('<use_mcp_tool>');
    const db = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      mcpTools: true,
      dbClient: { name: 'local', engine: 'postgres', database: 'app' },
    });
    expect(db).not.toContain('<use_mcp_tool>');
  });
});

describe('english system prompts', () => {
  it('keeps every live protocol in English and answers in English by default', () => {
    for (const mode of ['agent', 'plan', 'ask', 'terminal', 'browser', 'general'] as const) {
      for (const provider of ['openai', 'icoder_lite'] as const) {
        const prompt = buildImmutableSystemPrompt({ provider, mode });
        expect(prompt).toContain(USER_LANGUAGE_DIRECTIVE_EN);
        expect(prompt).not.toContain('Ты — автономный');
        expect(prompt).not.toContain('ФАЗА 1: ПЛАНИРОВАНИЕ');
      }
    }
    expect(buildImmutableSystemPrompt({ provider: 'icoder_lite', mode: 'agent' })).toContain(
      'Keep protocol tags in English.',
    );
    expect(buildPlanModeMessage('icoder_lite')).toContain('PHASE 1: PLANNING');
    expect(buildPlanModeMessage('icoder_lite')).toContain('Keep protocol tags in English.');
    expect(XML_AGENT_SYSTEM_PROMPT_EN.startsWith(USER_LANGUAGE_DIRECTIVE_EN)).toBe(true);
    expect(XML_PLAN_SYSTEM_PROMPT_EN.startsWith(USER_LANGUAGE_DIRECTIVE_EN)).toBe(true);
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('Keep protocol tags in English.');
    expect(ASK_SYSTEM_PROMPT_EN.startsWith(USER_LANGUAGE_DIRECTIVE_EN)).toBe(true);

    // Strict Russian language directive requirements:
    expect(USER_LANGUAGE_DIRECTIVE).toContain('CRITICAL LANGUAGE DIRECTIVE');
    expect(USER_LANGUAGE_DIRECTIVE).toContain('### Stage 1: ...');
    expect(USER_LANGUAGE_DIRECTIVE).toMatch(/NOT a reason to switch to English/i);

    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('PHASE 1: PLANNING');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('NO FILE MUTATIONS');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('CODE SNIPPETS ARE ALLOWED');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('`- [ ]`');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('FULL updated plan');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).not.toContain('ACTION (Файл:');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).not.toContain('start_stage');
    expect(PLAN_CONTINUE_LINE_EN).toContain('search_code, read_file, or list_directory');
    expect(PLAN_CONTINUE_LINE_EN).toContain('<plan_questions>');
    expect(PLAN_CONTINUE_LINE_EN).toContain('rewrite the whole plan');
    expect(PLAN_CONTINUE_LINE_EN).not.toContain('25 checklist');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('OUTSIDE tags');
    expect(ASK_SYSTEM_PROMPT_EN).not.toContain('```mermaid');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).not.toContain('```mermaid');

    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain('>300 lines');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain('create a skeleton first');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).not.toContain('>300 lines');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain(
      '1–3 sentence user report OUTSIDE tags, in the past tense',
    );
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain(
      'do NOT call <read_file> again for a path you already read in this turn',
    );
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain('<search_code path_filter="src/">query</search_code>');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).not.toContain('<search_code query=');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('<search_code path_filter="src/">query</search_code>');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).not.toContain('<search_code query=');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain('[PLAN MODE]');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain('do NOT change files');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).toContain('// ... existing code ...');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).not.toContain('MASS FILE WORK');
    expect(XML_AGENT_SYSTEM_PROMPT_EN).not.toContain('python3 -c');
    expect(PHASE1_PLAN_SYSTEM_NOTE).toContain('PHASE 1 — PLANNING & ARCHITECTURE');
    expect(PHASE1_PLAN_SYSTEM_NOTE).toContain('rewrite it in full');
    expect(PHASE1_PLAN_SYSTEM_NOTE).toContain('.gitkeep');
    expect(PLAN_CONTINUE_LINE_EN).toContain('.gitkeep');
    expect(XML_PLAN_SYSTEM_PROMPT_EN).toContain('.gitkeep');
    expect(PHASE2_EXECUTION_SYSTEM_NOTE).toContain('PHASE 2: EXECUTION');
  });

  it('uses the English directive when the build has no locale', () => {
    resetDefaultLocale();
    try {
      const prompt = buildImmutableSystemPrompt({ provider: 'openai', mode: 'agent' });
      expect(prompt).toContain(USER_LANGUAGE_DIRECTIVE_EN);
      expect(prompt).not.toContain('strictly in Russian');
    } finally {
      registerProduct({ features: [], defaultLocale: 'ru' });
    }
  });

  it('follows an English reply setting and drops the Russian directive', () => {
    const prompt = buildImmutableSystemPrompt({ provider: 'openai', mode: 'agent', ru: false });
    expect(prompt).toContain(USER_LANGUAGE_DIRECTIVE_EN);
    expect(prompt).not.toContain('strictly in Russian');
    expect(prompt).toContain('Keep protocol tags in English.');
  });

  it('uses a standalone conflict-resolve prompt instead of the agent protocol', () => {
    const base = buildImmutableSystemPrompt({ provider: 'openai', mode: 'agent', ru: true });
    expect(base).not.toContain('You resolve Git merge conflicts');
    expect(base).toContain('You are an autonomous coding agent');

    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      conflictResolve: true,
    });
    expect(prompt).toContain(USER_LANGUAGE_DIRECTIVE);
    expect(prompt).toContain(CONFLICT_RESOLVE_SYSTEM_PROMPT);
    expect(prompt).not.toContain('You are an autonomous coding agent');
    expect(prompt).toContain('exactly four <answer> tags');
    expect(prompt).toContain('Never omit start_line or end_line');
    expect(prompt).toContain('Discuss in chat');
    expect(prompt).toContain('>>>>>>> REPLACE');
    expect(prompt).toContain('do not send the same hunk again');
  });

  it('uses the http-client prompt for a tab bound to one .http file', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      httpClient: { path: 'docs/api.http', line: 4 },
    });
    expect(prompt).toContain(USER_LANGUAGE_DIRECTIVE);
    expect(prompt).toContain('docs/api.http');
    expect(prompt).toContain('Forbidden tags: create_file, search_code, list_directory, delete_file, delete_directory, rename_file, run_command.');
    expect(prompt).toContain('One step, one reply.');
    expect(prompt).toContain('<http_request path="docs/api.http" line="4" need_body/>');
    expect(prompt).toContain('response.time');
    expect(prompt).toContain('client.test(name, fn)');
    expect(prompt).toContain('### Example');
    expect(prompt).toContain('The user opened this tab from the request whose METHOD line is 4.');
    expect(prompt).not.toContain('You are an autonomous coding agent');

    const noLine = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      httpClient: { path: 'docs/api.http', line: null },
    });
    expect(noLine).not.toContain('The user opened this tab');
  });

  it('uses a standalone database prompt for a tab bound to one connection', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      dbClient: { name: 'local', engine: 'postgresql', database: 'app', table: 'app.public.users' },
    });
    expect(prompt).toContain(USER_LANGUAGE_DIRECTIVE);
    expect(prompt).toContain('Bound connection: local');
    expect(prompt).toContain('Engine: postgresql');
    expect(prompt).toContain('Database: app');
    expect(prompt).toContain('<db conn="local" query="SELECT 1" />');
    expect(prompt).toContain('The user opened this tab from the table app.public.users.');
    expect(prompt).not.toContain('You are an autonomous coding agent');
    expect(prompt).not.toContain('CONN');
  });
});

describe('terminal mode prompt and snapshot', () => {
  const terminalBase: BuildSystemPromptOpts = {
    provider: 'icoder_lite',
    mode: 'terminal',
    workspaceName: 'demo',
    rootPath: '/Users/me/demo',
    projectStructure: '<project_structure>\n  - src/\n</project_structure>',
    activeFile: null,
    ru: false,
  };

  it('passes the absolute project root into ide_context', () => {
    const snap = buildContextSnapshotText(terminalBase);
    expect(snap).toContain('<ide_context>');
    expect(snap).toContain('Project root (absolute path, terminal cwd at start): /Users/me/demo');
  });

  it('omits the project tree when a later step only needs the editor context', () => {
    const snap = buildContextSnapshotText({ ...terminalBase, includeProjectStructure: false });
    expect(snap).not.toContain('project_structure');
    expect(snap).toContain('Workspace root name: demo');
    expect(snap).toContain('You are in TERMINAL mode');
  });

  it('describes terminal mode instead of the default AGENT text', () => {
    const snap = buildContextSnapshotText(terminalBase);
    expect(snap).toContain('You are in TERMINAL mode');
    expect(snap).not.toContain('AGENT mode');
  });

  it('keeps English context labels when the reply language is Russian', () => {
    const snap = buildContextSnapshotText({ ...terminalBase, ru: true });
    expect(snap).toContain('Project root (absolute path, terminal cwd at start): /Users/me/demo');
    expect(snap).toContain('You are in TERMINAL mode');
    expect(snap).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('does not forbid leaving the project when confineToProject is off', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'terminal',
      ru: false,
    });
    expect(prompt).not.toContain('outside the project root is refused');
    expect(prompt).not.toContain('Leaving the project root is forbidden');
    const snap = buildContextSnapshotText(terminalBase);
    expect(snap).not.toContain('Leaving the project root is forbidden');
  });

  it('lists enabled path, program and URL restrictions', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'terminal',
      ru: false,
      terminalSecurity: {
        confineToProject: true,
        denyPaths: true,
        denyPathGlobs: '/etc',
        denyPrograms: true,
        denyProgramsList: 'ssh',
        denyUrls: true,
        denyUrlGlobs: 'https://evil.example',
      },
    });
    expect(prompt).toContain('outside the project root is refused');
    expect(prompt).toContain('# MODEL SECURITY');
    expect(prompt).toContain('/etc');
    expect(prompt).toContain('ssh');
    expect(prompt).toContain('https://evil.example');
  });

  it('does not add a root line outside terminal mode', () => {
    const snap = buildContextSnapshotText({ ...terminalBase, mode: 'agent' });
    expect(snap).not.toContain('/Users/me/demo');
    expect(snap).toContain('You are in AGENT mode');
  });

  it('omits the root line when rootPath is missing (cloud projects)', () => {
    const snap = buildContextSnapshotText({ ...terminalBase, rootPath: undefined });
    expect(snap).toContain('You are in TERMINAL mode');
    expect(snap).not.toContain('Project root (absolute');
  });

  it('documents the tool_response format and the refusal rule', () => {
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('# TOOL RESPONSE');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('<tool_response>');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('<poll_command/>');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('<status>running</status>');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).not.toContain('exit_code 124');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('exit_code 130');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('exit_code 2');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('bash -n');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('Syntax check failed (bash -n)');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('Do not emit DSML');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('# PROJECT ROOT AND PATHS');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('(cd subdir && ...)');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('same path in one reply');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('du -sh');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('ready to run');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('# COMMAND SHAPE');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('<run_command>ls -la</run_command>');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).not.toContain('<run_command command=');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).not.toContain('&quot;');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain("python3 - << 'EOF'");
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('[no output]');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('After a heredoc terminator');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('MASS FILE WORK');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('python3 -c');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('temporary file deleted afterwards');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('The script may rewrite project files');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('// ... existing code ...');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain(
      '<thought>1–3 sentences in the reply language from the language directive</thought>',
    );
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).not.toContain(
      'Delete, rename and move are not available in this mode',
    );
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain(
      'delete_file, rename_file, and delete_directory tags are not available',
    );
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain(
      "rm is allowed only for the agent's temporary script",
    );
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('do not retry the same text with more escaping');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('Never ignore a non-zero exit_code');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('stdout and stderr merged');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('do not run sudo');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('curl -I --max-time 5');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('do not repeat the same URL with the same command');
    expect(
      buildImmutableSystemPrompt({ provider: 'openai', mode: 'terminal', ru: true, webTools: true }),
    ).toContain('check that the URL or host is reachable');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).not.toContain('apt-get install -y');
    expect(XML_TERMINAL_SYSTEM_PROMPT_EN).toContain('Do not write a plain-text status');
    expect(buildImmutableSystemPrompt(terminalBase)).toContain('# TOOL RESPONSE');
    const agent = buildImmutableSystemPrompt({ provider: 'openai', mode: 'agent', ru: true });
    expect(agent).not.toContain('Syntax check failed (bash -n)');
    expect(agent).toContain('4–6 create_file');
    expect(agent).toContain('same path in one reply');
    expect(agent).toContain('ready to run');
    expect(agent).not.toContain('<stack_hints>');
    expect(agent).not.toContain('go mod tidy');
    expect(agent).not.toContain('# COMMAND SHAPE');
  });

  it('uses line-range file instructions when the session protocol is line-patches', () => {
    const agent = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      fileProtocol: 'line-patches',
    });
    expect(agent).toContain('start_line="14"');
    expect(agent).toContain('Several <edit_file> tags in one reply are applied in order');
    expect(agent).not.toContain('<<<<<<< SEARCH');

    const terminal = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'terminal',
      ru: false,
      fileProtocol: 'line-patches',
    });
    expect(terminal).toContain('start_line="14"');
    expect(terminal).toContain('Several edit_file tags in one reply are applied in order');
    expect(terminal).not.toContain('<<<<<<< SEARCH');

    const ask = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'ask',
      fileProtocol: 'line-patches',
    });
    expect(ask).toContain('prefixes each line with N|');
    expect(ask).not.toContain('edit_file');

    const plan = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'plan',
      fileProtocol: 'line-patches',
    });
    expect(plan).toContain('Later edits copy them into start_line');
    expect(planExecutionOverlay(false, 'line-patches')).toContain(
      'Several edit_file tags in one reply are applied in order',
    );
    expect(planExecutionOverlay()).toContain('SEARCH/REPLACE hunks');
    expect(planExecutionOverlay()).toContain('up to 4 independent create_file tags');
    expect(planExecutionOverlay()).toContain('under 150 lines');
    expect(planExecutionOverlay()).toContain('Begin immediately with stage 1 and the first file change.');
    expect(planExecutionOverlay()).toContain('.gitkeep');
    expect(planExecutionOverlay()).not.toContain('GENERAL AGENT');
    const generalOverlay = planExecutionOverlay(false, undefined, true);
    expect(generalOverlay).toContain('GENERAL AGENT');
    expect(generalOverlay).toContain('<switch_mode>');
    expect(generalOverlay).toContain('start_stage');
    expect(generalOverlay).not.toContain('Begin immediately with stage 1');

    const conflict = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      conflictResolve: true,
      fileProtocol: 'line-patches',
    });
    expect(conflict).toContain('>>>>>>> REPLACE');
    expect(conflict).not.toContain('Only ONE <edit_file> per reply');
  });

  it('documents file edit tags with SEARCH/REPLACE and drops the no-edit rule', () => {
    const prompt = XML_TERMINAL_SYSTEM_PROMPT_EN;
    expect(prompt).toContain('# FILE EDITS');
    expect(prompt).toContain('<<<<<<< SEARCH');
    expect(prompt).toContain('<read_file');
    expect(prompt).toContain('<create_file');
    expect(prompt).toContain('PROJECT ROOT, not');
    expect(prompt).toContain('<tool_output>');
    expect(prompt).toContain('do not call <read_file> again');
    expect(prompt).not.toContain('NO SOURCE EDITS');
  });

  it('names the file tools in the terminal mode line', () => {
    const snap = buildContextSnapshotText(terminalBase);
    expect(snap).toContain('read_file, create_file and edit_file');
  });
});

describe('browser mode prompt and snapshot', () => {
  const browserBase: BuildSystemPromptOpts = {
    provider: 'openai',
    mode: 'browser',
    ru: true,
    workspaceName: 'demo',
    rootPath: '/Users/me/demo',
    projectStructure: '<project_structure>\n  - src/\n</project_structure>',
    activeFile: null,
  };

  it('uses a standalone browser protocol and keeps it out of the other modes', () => {
    const browser = buildImmutableSystemPrompt(browserBase);
    expect(browser).toContain('BROWSER MODE');
    expect(browser).toContain('<browser_navigate url="http://127.0.0.1:5173/"/>');
    expect(browser).toContain('<browser_snapshot/>');
    expect(browser).toContain('Do not emit another browser_snapshot');
    expect(browser).toContain('logs: no new entries');
    expect(browser).toContain('<browser_click id="2"/>');
    expect(browser).toContain('Do not emit DSML');
    expect(browser).not.toContain('<run_command');
    for (const mode of ['agent', 'plan', 'ask', 'terminal'] as const) {
      const prompt = buildImmutableSystemPrompt({ provider: 'openai', mode, ru: true });
      expect(prompt).not.toContain('<browser_navigate');
      expect(prompt).not.toContain('BROWSER MODE');
    }
  });

  it('describes browser mode in the snapshot and does not reuse the agent or terminal line', () => {
    const snap = buildContextSnapshotText(browserBase);
    expect(snap).toContain('You are in BROWSER mode');
    expect(snap).not.toContain('You are in AGENT mode');
    expect(snap).not.toContain('You are in TERMINAL mode');
    expect(snap).not.toMatch(/[А-Яа-яЁё]/);
    expect(snap).not.toContain('Project root (absolute path, terminal cwd at start)');
  });
});

describe('general agent prompt', () => {
  const base = {
    provider: 'openai' as const,
    mode: 'general' as const,
    workspaceName: 'demo',
    projectStructure: '<project_structure>\n</project_structure>',
    activeFile: null,
    ru: true,
  };

  it('lists three turn kinds and the modes, and stays a short router', () => {
    const prompt = buildImmutableSystemPrompt({ ...base, terminalAvailable: true, webTools: true, mcpTools: true });
    expect(prompt).toContain('Every reply is one of three kinds');
    expect(prompt).toContain('<switch_mode mode="code"/>');
    expect(prompt).toContain('<switch_mode mode="terminal"/>');
    expect(prompt).toContain('<switch_mode mode="browser"/>');
    expect(prompt).toContain('Name the files changed, if any');
    expect(prompt).toContain('web_search and fetch_page_text');
    expect(prompt).toContain('active <mode_protocol>');
    expect(prompt).toContain('MASS FILE WORK');
    expect(prompt).toContain('switch to terminal and run a one-off Python script');
    expect(prompt).toContain(
      '<thought>1–3 sentences in the reply language from the language directive</thought>',
    );
    expect(prompt).not.toContain('<run_command command=');
    expect(prompt).not.toContain('You are an autonomous coding agent');
  });

  it('hides terminal when the project has no local folder and hides web when search is off', () => {
    const prompt = buildImmutableSystemPrompt({ ...base, terminalAvailable: false, webTools: false, mcpTools: false });
    expect(prompt).not.toContain('<switch_mode mode="terminal"/>');
    expect(prompt).not.toContain('- terminal —');
    expect(prompt).not.toContain('MASS FILE WORK');
    expect(prompt).not.toContain('web_search and fetch_page_text');
    expect(prompt).toContain('<switch_mode mode="code"/>');
    expect(prompt).toContain('<switch_mode mode="browser"/>');
  });

  it('keeps the direct code prompt on no-shell and puts the switch hint only in the injection', () => {
    const direct = buildImmutableSystemPrompt({ ...base, mode: 'agent' });
    expect(direct).toContain('No shell access');
    expect(direct).toContain('Web IDE');
    expect(direct).not.toContain('MASS FILE WORK');
    expect(direct).not.toContain('python3 -c');
    const injected = buildModeProtocolBlock({
      mode: 'agent',
      webTools: false,
      mcpTools: false,
      terminalAvailable: true,
    });
    expect(injected).toContain('<mode_protocol mode="code">');
    expect(injected).toContain('switch turn to terminal');
    expect(injected).toContain('mass analysis, parsing, or refactoring go to terminal');
    expect(injected).toContain('New modules and targeted refactors stay in code');
    expect(injected).not.toContain('Web IDE');
    expect(injected).not.toContain('No shell access');
    expect(injected).toContain('SWITCH TURN EXCEPTION');
    const browser = buildModeProtocolBlock({
      mode: 'browser',
      webTools: false,
      mcpTools: false,
      terminalAvailable: true,
    });
    expect(browser).toContain('user@example.com');
    expect(browser).toContain('<mode_protocol mode="browser">');
  });

  it('puts the model reply language inside terminal, browser, and code protocols', () => {
    for (const mode of ['terminal', 'browser', 'agent'] as const) {
      const block = buildModeProtocolBlock({
        mode,
        webTools: false,
        mcpTools: false,
        terminalAvailable: true,
        ru: false,
      });
      expect(block).toContain(USER_LANGUAGE_DIRECTIVE_EN);
      expect(block).not.toContain('strictly in Russian');
    }
  });

  it('keeps the general snapshot intro and the project root from the first step', () => {
    const snap = buildContextSnapshotText({ ...base, rootPath: '/work/demo' });
    expect(snap).toContain('General agent');
    expect(snap).toContain('Project root (absolute path, terminal cwd at start): /work/demo');
    expect(snap).not.toContain('You are in AGENT mode');
    expect(snap).not.toContain('You are in TERMINAL mode');
  });
});

describe('automation script chat prompt', () => {
  it('keeps the agent protocol and adds edit_script rules', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      ru: true,
      automationScript: { formKey: 'script-1' },
    });
    expect(prompt).toContain('<thought>');
    expect(prompt).toContain('read_file');
    expect(prompt).toContain('<edit_script>');
    expect(prompt).toContain('FORBIDDEN: <create_file>');
    expect(prompt).toContain('$CURRENT_DIR');
    expect(prompt).toContain('currentDir');
    expect(prompt).toContain('Return 1 to open the console');
  });

  it('gives Ask the same script reference without a write tag', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'ask',
      ru: true,
      automationScript: { formKey: 'script-1' },
    });
    expect(prompt).toContain('Ask mode');
    expect(prompt).toContain('$CURRENT_DIR');
    expect(prompt).toContain('Do not edit the script');
    expect(prompt).not.toContain('The only write tag is <edit_script>');
  });

  it('puts the live script into the IDE snapshot', async () => {
    const { publishAutomationScriptBuffer, clearAutomationScriptBuffer } = await import(
      '../automation/script-chat'
    );
    publishAutomationScriptBuffer({
      formKey: 'script-1',
      script: 'return currentDir;',
      lang: 'js',
      name: 'Where am I',
      target: 'src',
      scope: 'files',
      params: [{ key: 'OUT', value: 'dist' }],
      extensions: '',
      showInEditor: true,
      button: false,
    });
    const snap = buildContextSnapshotText({
      provider: 'openai',
      mode: 'agent',
      workspaceName: 'demo',
      projectStructure: '',
      activeFile: null,
      automationScript: { formKey: 'script-1' },
    });
    expect(snap).toContain('Where am I');
    expect(snap).toContain('return currentDir;');
    expect(snap).toContain('OUT=dist');
    clearAutomationScriptBuffer();
  });
});

describe('host environment block', () => {
  const host = {
    os: 'linux',
    arch: 'x86_64',
    shell: '/bin/bash',
    date: '2026-12-20',
    installedCli: ['rg', 'grep', 'curl', 'git', 'docker'],
    uid: 1000,
    gid: 1000,
  };

  it('appends the block for plan, agent, terminal and general', () => {
    for (const mode of ['plan', 'agent', 'terminal', 'general'] as const) {
      const prompt = buildImmutableSystemPrompt({
        provider: 'openai',
        mode,
        ru: true,
        hostEnvironment: host,
      });
      expect(prompt).toContain('### HOST ENVIRONMENT');
      expect(prompt).toContain('- OS: linux');
      expect(prompt).toContain('- Date: 2026-12-20');
      expect(prompt).toContain('- Installed CLI: rg, grep, curl, git, docker');
      expect(prompt).toContain('Host UID=1000, GID=1000');
      expect(prompt).not.toContain('- User:');
      expect(prompt).not.toContain('- Groups:');
    }
  });

  it('omits the block for ask, browser, missing snapshot and special chats', () => {
    expect(
      buildImmutableSystemPrompt({ provider: 'openai', mode: 'ask', ru: true, hostEnvironment: host }),
    ).not.toContain('HOST ENVIRONMENT');
    expect(
      buildImmutableSystemPrompt({
        provider: 'openai',
        mode: 'browser',
        ru: true,
        hostEnvironment: host,
      }),
    ).not.toContain('HOST ENVIRONMENT');
    expect(buildImmutableSystemPrompt({ provider: 'openai', mode: 'agent', ru: true })).not.toContain(
      'HOST ENVIRONMENT',
    );
    expect(
      buildImmutableSystemPrompt({
        provider: 'openai',
        mode: 'agent',
        ru: true,
        conflictResolve: true,
        hostEnvironment: host,
      }),
    ).not.toContain('HOST ENVIRONMENT');
  });

  it('lists only installed tools and adds docker permissions only on linux with docker', () => {
    const mac = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      hostEnvironment: { ...host, os: 'macos', uid: undefined, gid: undefined },
    });
    expect(mac).toContain('- Installed CLI: rg, grep, curl, git, docker');
    expect(mac).not.toContain('Docker / Permissions');
    const noDocker = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'agent',
      hostEnvironment: { ...host, installedCli: ['rg', 'git'] },
    });
    expect(noDocker).toContain('- Installed CLI: rg, git');
    expect(noDocker).not.toContain('- Installed CLI: rg, git, curl');
    expect(noDocker).not.toContain('Docker / Permissions');
  });

  it('uses PowerShell terminal rules when the host OS is windows', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'terminal',
      hostEnvironment: {
        ...host,
        os: 'windows',
        shell: 'C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe',
        uid: undefined,
        gid: undefined,
      },
    });
    expect(prompt).toContain('PowerShell parser');
    expect(prompt).toContain('Get-ChildItem');
    expect(prompt).toContain('Push-Location');
    expect(prompt).toContain('Start-Process');
    expect(prompt).not.toContain('bash -n');
    expect(prompt).not.toContain("python3 - << 'EOF'");
    expect(prompt).not.toContain('(cd subdir && ...)');
    expect(prompt).not.toContain('nohup npm run dev');
  });

  it('puts PowerShell terminal rules into the general mode protocol on windows', () => {
    const prompt = buildImmutableSystemPrompt({
      provider: 'openai',
      mode: 'general',
      hostEnvironment: {
        ...host,
        os: 'windows',
        shell: 'C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe',
        uid: undefined,
        gid: undefined,
      },
    });
    expect(prompt).toContain('python -c');
    expect(prompt).not.toContain('python3 -c');
    const block = buildModeProtocolBlock({
      mode: 'terminal',
      webTools: false,
      mcpTools: false,
      terminalAvailable: true,
      windowsShell: true,
    });
    expect(block).toContain('PowerShell parser');
    expect(block).toContain('Push-Location');
    expect(block).not.toContain('bash -n');
    expect(block).not.toContain('(cd subdir && ...)');
  });
});
