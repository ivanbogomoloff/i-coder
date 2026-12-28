import type { CfgBuild, CfgGraph, CfgNode } from './cfg';

export type CfgMermaid = {
  source: string;
  lines: Record<string, number>;
  truncated: boolean;
};

function escapeLabel(text: string): string {
  return text.replace(/"/g, '#quot;').replace(/[[\]{}()]/g, ' ').replace(/\n/g, ' ').trim() || ' ';
}

function nodeLine(node: CfgNode): string {
  const label = escapeLabel(node.label);
  if (node.kind === 'if' || node.kind === 'loop') return `  ${node.id}{"${label}"}`;
  if (node.kind === 'start' || node.kind === 'end' || node.kind === 'return') return `  ${node.id}(["${label}"])`;
  return `  ${node.id}["${label}"]`;
}

function edgeLine(from: string, to: string, label?: string): string {
  if (label) return `  ${from} -->|"${escapeLabel(label)}"| ${to}`;
  return `  ${from} --> ${to}`;
}

function graphSource(graph: CfgGraph, prefix: string): string[] {
  const lines = [`subgraph ${prefix}["${escapeLabel(graph.title)}"]`];
  for (const node of graph.nodes) {
    lines.push(nodeLine({ ...node, id: `${prefix}_${node.id}` }));
  }
  for (const edge of graph.edges) {
    lines.push(edgeLine(`${prefix}_${edge.from}`, `${prefix}_${edge.to}`, edge.label));
  }
  lines.push('end');
  return lines;
}

/** Mermaid flowchart with ELK layout. Node ids map to 1-based start lines. */
export function cfgToMermaid(build: CfgBuild): CfgMermaid {
  const lines: Record<string, number> = {};
  const out = ['---', 'config:', '  layout: elk', '---', 'flowchart TD'];
  build.graphs.forEach((graph, index) => {
    const prefix = `g${index}`;
    for (const node of graph.nodes) lines[`${prefix}_${node.id}`] = node.startLine;
    out.push(...graphSource(graph, prefix));
  });
  if (!build.graphs.length) out.push('  empty[" "]');
  return { source: out.join('\n'), lines, truncated: build.truncated };
}
