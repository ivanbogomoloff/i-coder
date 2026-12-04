export type McpCatalogTool = {
  server: string;
  name: string;
  description: string;
  inputSchema: unknown;
};

const DESC_MAX = 500;
const SCHEMA_MAX = 1500;

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

/** English catalog appended after the immutable system prompt. Empty when there are no tools. */
export function mcpCatalogText(tools: McpCatalogTool[]): string {
  if (tools.length === 0) return '';
  const lines = [
    '## MCP tools',
    'Call only these tools, using <use_mcp_tool>. Do not invent servers or tool names.',
  ];
  let current = '';
  for (const tool of tools) {
    if (tool.server !== current) {
      current = tool.server;
      lines.push('', `Server: ${current}`);
    }
    lines.push(`- Tool: ${tool.name}`);
    const description = tool.description.trim();
    if (description) lines.push(`  Description: ${clip(description, DESC_MAX)}`);
    let schema = '{}';
    try {
      schema = JSON.stringify(tool.inputSchema ?? {});
    } catch {
      schema = '{}';
    }
    lines.push(`  Argument schema (JSON): ${clip(schema, SCHEMA_MAX)}`);
  }
  return lines.join('\n');
}
