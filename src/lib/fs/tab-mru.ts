import type { EditorPaneId } from '../types';

/** Порядок просмотра вкладок панели: голова — последняя активная. Только на время сессии. */
const stacks: Record<EditorPaneId, string[]> = { main: [], split: [] };

function bump(list: string[], tab: string): string[] {
  if (list[0] === tab) return list;
  return [tab, ...list.filter((id) => id !== tab)];
}

export function noteTabActivated(pane: EditorPaneId, tab: string | null) {
  if (!tab) return;
  stacks[pane] = bump(stacks[pane], tab);
}

export function forgetTab(pane: EditorPaneId, tab: string) {
  const cur = stacks[pane];
  if (!cur.includes(tab)) return;
  stacks[pane] = cur.filter((id) => id !== tab);
}

/** Первая ещё открытая вкладка в порядке просмотра, иначе хвост полоски. */
export function pickMruActive(pane: EditorPaneId, tabs: readonly string[]): string | null {
  if (!tabs.length) return null;
  const alive = new Set(tabs);
  for (const id of stacks[pane]) {
    if (alive.has(id)) return id;
  }
  return tabs[tabs.length - 1] ?? null;
}

export function clearPaneMru(pane: EditorPaneId) {
  stacks[pane] = [];
}

export function clearTabMru() {
  stacks.main = [];
  stacks.split = [];
}

/** Split влился в пустую основную панель — его порядок просмотра становится основным. */
export function adoptSplitMruIntoMain() {
  stacks.main = stacks.split.slice();
  stacks.split = [];
}

/** Вкладки split переехали в main, у main своя история остаётся новее. */
export function mergeSplitMruIntoMain() {
  const merged = stacks.main.slice();
  for (const id of stacks.split) {
    if (!merged.includes(id)) merged.push(id);
  }
  stacks.main = merged;
  stacks.split = [];
}

export function remapTabMru(mapId: (tab: string) => string) {
  const mapList = (list: string[]) => {
    const out: string[] = [];
    for (const id of list) {
      const next = mapId(id);
      if (next && !out.includes(next)) out.push(next);
    }
    return out;
  };
  stacks.main = mapList(stacks.main);
  stacks.split = mapList(stacks.split);
}
