<script lang="ts">
  import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
  import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
  import { MariaSQL, PostgreSQL, sql, type SQLNamespace } from '@codemirror/lang-sql';
  import { bracketMatching } from '@codemirror/language';
  import { Compartment, EditorState, Prec } from '@codemirror/state';
  import { EditorView, drawSelection, keymap, lineNumbers, placeholder } from '@codemirror/view';
  import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Database, Filter, Plus, RefreshCw, RotateCcw, Save, Table2, Trash2, X } from 'lucide-svelte';
  import { onDestroy, tick, untrack } from 'svelte';
  import { registerDbPresenter, registerDbRunner } from '../lib/db/agent-run';
  import { dbApplyChanges, dbConfigOf, dbExec, dbIntrospect, dbTablePage } from '../lib/db/api';
  import { buildApply, cellFromValue, cellsEqual, hasChanges, type DraftCell, type DraftRow } from '../lib/db/changes';
  import { columnToCsv, rowsToCsv } from '../lib/db/csv';
  import { dbConnections, setDbTabDirty } from '../lib/db/connections';
  import { openDdlTab } from '../lib/db/ddl-doc';
  import { filterSchemaDatabases } from '../lib/db/schema-filter';
  import { alterStub, completionSchema, createStatementFromShow, createTableSql, describeTableDdl, dropSql, renameSql, selectSql, showCreateTableSql } from '../lib/db/sql';
  import { requestOpenChat } from '../lib/stores/chat-sessions';
  import type { ColumnInfo, DatabaseNode, DbEngine, ExecResult, IntrospectResult } from '../lib/db/types';
  import { normalizeEditorTheme, themeExtension } from '../lib/editor/themes';
  import { ui } from '../lib/stores/app';
  import type { ToastHandler } from '../lib/toast';
  import ContextMenu, { type MenuItem } from './ContextMenu.svelte';
  import Dialog from './Dialog.svelte';
  import { t } from '../lib/i18n';

  type RelationKind = 'table' | 'view';
  type OpenTable = { database: string; schema: string; table: string; relation?: RelationKind };
  type CenterMode = 'table' | 'sql';
  type MenuTarget =
    | { kind: 'table'; target: OpenTable }
    | { kind: 'database'; name: string }
    | { kind: 'schema'; database: string; name: string }
    | { kind: 'schema-bg' }
    | { kind: 'open'; target: OpenTable }
    | { kind: 'rows' }
    | { kind: 'column'; name: string }
    | { kind: 'cell'; row: number; cell: number };

  let {
    connectionId,
    onConfirm,
    onToast,
  }: {
    connectionId: string;
    onConfirm: (msg: string) => Promise<boolean>;
    onToast: ToastHandler;
  } = $props();

  const conn = $derived($dbConnections.find((item) => item.id === connectionId) ?? null);

  let tree = $state<IntrospectResult | null>(null);
  let treeError = $state('');
  let treeBusy = $state(false);
  let schemaOpen = $state(false);
  let schemaFilterOpen = $state(false);
  let schemaFilter = $state('');
  let schemaFilterEl = $state<HTMLInputElement | null>(null);
  let expanded = $state<Record<string, boolean>>({});

  let openTables = $state<OpenTable[]>([]);
  let activeKey = $state<string | null>(null);
  let mode = $state<CenterMode>('table');

  let columns = $state<ColumnInfo[]>([]);
  let pk = $state<string[]>([]);
  let originals = $state<DraftCell[][]>([]);
  let drafts = $state<DraftRow[]>([]);
  let offset = $state(0);
  let hasNext = $state(false);
  let pageSize = $state(100);
  let tableBusy = $state(false);
  let saving = $state(false);
  let actionLog = $state('');
  let selectedRows = $state<number[]>([]);
  let anchorRow = $state<number | null>(null);
  let selectedColumn = $state<string | null>(null);
  let selectedCell = $state<{ row: number; cell: number } | null>(null);
  let sortColumn = $state<string | null>(null);
  let sortDir = $state<'asc' | 'desc'>('desc');
  let editing = $state<{ row: number; cell: number } | null>(null);
  let appliedFilter = '';

  let sqlDatabase = $state('');
  let sqlBusy = $state(false);
  let execResult = $state<ExecResult | null>(null);
  let execError = $state('');
  let sqlHost = $state<HTMLDivElement | null>(null);
  let pendingSql: string | null = null;
  let sqlDoc = '';
  let sqlView: EditorView | null = null;
  const sqlLangCompartment = new Compartment();
  const sqlThemeCompartment = new Compartment();
  let whereHost = $state<HTMLDivElement | null>(null);
  let whereDoc = '';
  let whereView: EditorView | null = null;
  let whereGen = 0;
  let suppressWhere = false;
  const whereLangCompartment = new Compartment();
  const whereThemeCompartment = new Compartment();

  let menuOpen = $state(false);
  let menuX = $state(0);
  let menuY = $state(0);
  let menuTarget = $state<MenuTarget | null>(null);

  let renameOpen = $state(false);
  let renameValue = $state('');
  let renameError = $state('');
  let renameTarget = $state<OpenTable | null>(null);

  function engineOf(value: DbEngine | undefined): DbEngine {
    return value === 'mariadb' ? 'mariadb' : 'postgresql';
  }

  const active = $derived(openTables.find((item) => tableKey(item) === activeKey) ?? null);
  const changes = $derived(buildApply(columns, pk, originals, drafts));
  const dirty = $derived(hasChanges(changes));
  const sqlChoices = $derived.by(() => {
    const names = (tree?.databases ?? []).map((db) => db.name);
    if (conn && !names.includes(conn.database)) names.unshift(conn.database);
    return names;
  });
  const sqlEngine = $derived(engineOf(conn?.engine));
  const schemaQuery = $derived(schemaFilter.trim());
  const visibleDatabases = $derived(filterSchemaDatabases(tree?.databases ?? [], schemaQuery));
  const sqlSchemaDatabase = $derived(sqlDatabase || conn?.database || '');

  function sqlSupport(engine: DbEngine, schema: SQLNamespace) {
    return sql({
      dialect: engine === 'mariadb' ? MariaSQL : PostgreSQL,
      schema,
      upperCaseKeywords: true,
      ...(engine === 'postgresql' ? { defaultSchema: 'public' } : {}),
    });
  }

  function currentSqlSchema(engine: DbEngine, database: string): SQLNamespace {
    return completionSchema(engine, tree, database);
  }

  function tableKey(item: OpenTable): string {
    return `${item.database}\0${item.schema}\0${item.table}`;
  }

  function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  type CellKind = 'text' | 'date' | 'datetime' | 'bool';

  function cellKind(engine: DbEngine, dataType: string): CellKind {
    const type = dataType.toLowerCase();
    if (engine === 'postgresql' && type.startsWith('boolean')) return 'bool';
    if (type === 'date' || type.startsWith('date ')) return 'date';
    if (type.includes('timestamp') || type.includes('datetime')) return 'datetime';
    return 'text';
  }

  function pad2(value: number): string {
    return String(value).padStart(2, '0');
  }

  function nowLocal(kind: 'date' | 'datetime'): string {
    const now = new Date();
    const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    if (kind === 'date') return date;
    return `${date} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
  }

  function toPicker(kind: 'date' | 'datetime', text: string): string {
    const match = text.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?/);
    if (!match) return '';
    if (kind === 'date') return match[1];
    return `${match[1]}T${match[2] ?? '00:00'}:${match[3] ?? '00'}`;
  }

  function fromPicker(kind: 'date' | 'datetime', value: string): string {
    if (kind === 'date') return value;
    const [date, time] = value.split('T');
    if (!date || !time) return value;
    const [hours = '00', minutes = '00', seconds = '00'] = time.split(':');
    return `${date} ${hours}:${minutes}:${seconds.slice(0, 2)}`;
  }

  function boolValue(text: string): string {
    const value = text.trim().toLowerCase();
    if (value === 'true' || value === 't' || value === '1') return 'true';
    if (value === 'false' || value === 'f' || value === '0') return 'false';
    return '';
  }

  function resetGrid() {
    columns = [];
    pk = [];
    originals = [];
    drafts = [];
    offset = 0;
    hasNext = false;
    appliedFilter = '';
    whereDoc = '';
    actionLog = '';
    sortColumn = null;
    sortDir = 'desc';
    clearSelection();
    editing = null;
  }

  function clearSelection() {
    selectedRows = [];
    anchorRow = null;
    selectedColumn = null;
    selectedCell = null;
  }

  function dbExpandedKey(name: string): string {
    return `db\0${name}`;
  }

  function schemaExpandedKey(database: string, schema: string): string {
    return `schema\0${database}\0${schema}`;
  }

  function groupExpandedKey(database: string, schema: string, group: 'tables' | 'views'): string {
    return `group\0${database}\0${schema}\0${group}`;
  }

  function toggleExpanded(key: string) {
    expanded[key] = !expanded[key];
  }

  function relationOf(target: OpenTable): RelationKind {
    return target.relation === 'view' ? 'view' : 'table';
  }

  function autofocus(node: HTMLElement) {
    node.focus();
  }

  function onRowClick(event: MouseEvent, rowIndex: number) {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-editing]')) return;
    if (event.shiftKey) event.preventDefault();
    selectedColumn = null;
    selectedCell = null;
    if (event.shiftKey && anchorRow != null) {
      const from = Math.min(anchorRow, rowIndex);
      const to = Math.max(anchorRow, rowIndex);
      selectedRows = Array.from({ length: to - from + 1 }, (_, index) => from + index);
    } else {
      anchorRow = rowIndex;
      selectedRows = [rowIndex];
    }
    editing = null;
  }

  function onCellDblClick(event: MouseEvent, rowIndex: number, cellIndex: number, locked: boolean) {
    event.preventDefault();
    anchorRow = rowIndex;
    selectedRows = [rowIndex];
    selectedColumn = null;
    selectedCell = null;
    const row = drafts[rowIndex];
    if (!row || locked || row.deleted || saving) {
      editing = null;
      return;
    }
    editing = { row: rowIndex, cell: cellIndex };
  }

  async function refreshTree() {
    const current = conn;
    if (!current) return;
    treeBusy = true;
    treeError = '';
    try {
      const result = await dbIntrospect(dbConfigOf(current));
      if (current.id !== connectionId) return;
      tree = result;
      if (!sqlDatabase) sqlDatabase = current.database;
    } catch (err) {
      treeError = message(err);
    } finally {
      treeBusy = false;
    }
  }

  let seenConnection = '';
  $effect(() => {
    const id = connectionId;
    const current = conn;
    if (!id || !current || seenConnection === id) return;
    seenConnection = id;
    tree = null;
    treeError = '';
    schemaOpen = false;
    expanded = {};
    openTables = [];
    activeKey = null;
    mode = 'table';
    sqlDatabase = '';
    execResult = null;
    execError = '';
    resetGrid();
    void refreshTree();
  });

  $effect(() => {
    setDbTabDirty(connectionId, dirty);
  });

  $effect(() => {
    const host = sqlHost;
    if (!host) return;
    const doc = pendingSql ?? sqlDoc;
    pendingSql = null;
    sqlDoc = doc;
    const engine = untrack(() => sqlEngine);
    const themeId = untrack(() => normalizeEditorTheme($ui.editorTheme));
    const schema = untrack(() => currentSqlSchema(engine, sqlSchemaDatabase));
    const next = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          lineNumbers(),
          drawSelection(),
          history(),
          bracketMatching(),
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                void runSql();
                return true;
              },
            },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          autocompletion(),
          closeBrackets(),
          sqlLangCompartment.of(sqlSupport(engine, schema)),
          sqlThemeCompartment.of(themeExtension(themeId)),
          EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': { overflow: 'auto' },
          }),
        ],
      }),
    });
    sqlView = next;
    focusSqlEditor();
    return () => {
      sqlDoc = next.state.doc.toString();
      next.destroy();
      if (sqlView === next) sqlView = null;
    };
  });

  $effect(() => {
    const engine = sqlEngine;
    const schema = currentSqlSchema(engine, sqlSchemaDatabase);
    const themeId = normalizeEditorTheme($ui.editorTheme);
    const view = sqlView;
    if (!view) return;
    view.dispatch({
      effects: [
        sqlLangCompartment.reconfigure(sqlSupport(engine, schema)),
        sqlThemeCompartment.reconfigure(themeExtension(themeId)),
      ],
    });
  });

  function whereSupport(engine: DbEngine, table: string, names: string[]) {
    const schema: SQLNamespace = table ? { [table]: names } : {};
    return sql({
      dialect: engine === 'mariadb' ? MariaSQL : PostgreSQL,
      schema,
      upperCaseKeywords: true,
      ...(table ? { defaultTable: table } : {}),
    });
  }

  function setWhereText(text: string) {
    whereDoc = text;
    const view = whereView;
    if (!view || view.state.doc.toString() === text) return;
    suppressWhere = true;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    suppressWhere = false;
  }

  async function applyWhereFilter() {
    const next = (whereView?.state.doc.toString() ?? whereDoc).trim();
    if (next === appliedFilter) return;
    const target = active;
    if (!target) return;
    const key = tableKey(target);
    const gen = ++whereGen;
    if (!(await confirmDirty($t('modules.db.dirtyFilter')))) {
      if (gen !== whereGen || activeKey !== key) return;
      setWhereText(appliedFilter);
      return;
    }
    if (gen !== whereGen || activeKey !== key) return;
    const previous = appliedFilter;
    appliedFilter = next;
    const loaded = await loadPage(target, 0);
    if (!loaded && gen === whereGen && activeKey === key) appliedFilter = previous;
  }

  $effect(() => {
    const host = whereHost;
    if (!host) return;
    const doc = whereDoc;
    const engine = untrack(() => sqlEngine);
    const themeId = untrack(() => normalizeEditorTheme($ui.editorTheme));
    const table = untrack(() => active?.table ?? '');
    const names = untrack(() => columns.map((col) => col.name));
    const next = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          drawSelection(),
          history(),
          Prec.high(
            keymap.of([
              {
                key: 'Enter',
                run: () => {
                  void applyWhereFilter();
                  return true;
                },
              },
            ]),
          ),
          keymap.of([...closeBracketsKeymap, ...historyKeymap]),
          autocompletion(),
          closeBrackets(),
          bracketMatching(),
          placeholder("username = 'ann'"),
          whereLangCompartment.of(whereSupport(engine, table, names)),
          whereThemeCompartment.of(themeExtension(themeId)),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || suppressWhere) return;
            whereDoc = update.state.doc.toString();
          }),
          EditorView.theme({
            '&': {
              height: '100%',
              '--editor-font-size': '13px',
              '--editor-line-height': '20px',
            },
            '.cm-scroller': { overflow: 'hidden' },
            '.cm-content': { padding: '2px 0' },
            '.cm-gutters': { display: 'none' },
          }),
        ],
      }),
    });
    whereView = next;
    return () => {
      whereDoc = next.state.doc.toString();
      next.destroy();
      if (whereView === next) whereView = null;
    };
  });

  $effect(() => {
    const engine = sqlEngine;
    const table = active?.table ?? '';
    const names = columns.map((col) => col.name);
    const themeId = normalizeEditorTheme($ui.editorTheme);
    const view = whereView;
    if (!view) return;
    view.dispatch({
      effects: [
        whereLangCompartment.reconfigure(whereSupport(engine, table, names)),
        whereThemeCompartment.reconfigure(themeExtension(themeId)),
      ],
    });
  });

  onDestroy(() => {
    setDbTabDirty(connectionId, false);
  });

  function focusSqlEditor() {
    const view = sqlView;
    if (!view) return;
    requestAnimationFrame(() => {
      if (sqlView !== view) return;
      view.requestMeasure();
      view.focus();
    });
  }

  function setSql(text: string) {
    pendingSql = text;
    const editor = sqlView;
    if (!editor) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
    pendingSql = null;
    focusSqlEditor();
  }

  async function loadPage(target: OpenTable, nextOffset: number): Promise<boolean> {
    const current = conn;
    if (!current) return false;
    tableBusy = true;
    try {
      const page = await dbTablePage(
        current.id,
        dbConfigOf(current),
        target.database,
        target.schema,
        target.table,
        nextOffset,
        appliedFilter,
        sortColumn ?? '',
        sortColumn ? sortDir : '',
      );
      if (tableKey(target) !== activeKey) return false;
      columns = page.columns;
      pk = page.pk;
      offset = nextOffset;
      hasNext = page.hasNext;
      pageSize = page.pageSize || 100;
      originals = page.rows.map((row) => row.map(cellFromValue));
      drafts = originals.map((cells) => ({
        cells: cells.map((cell) => ({ ...cell })),
        inserted: false,
        deleted: false,
      }));
      actionLog = '';
      clearSelection();
      editing = null;
      return true;
    } catch (err) {
      actionLog = message(err);
      return false;
    } finally {
      tableBusy = false;
    }
  }

  async function confirmDirty(messageText: string): Promise<boolean> {
    if (!dirty) return true;
    return onConfirm(messageText);
  }

  async function selectTable(target: OpenTable) {
    const key = tableKey(target);
    if (activeKey === key) {
      mode = 'table';
      return;
    }
    if (activeKey && !(await confirmDirty($t('modules.db.dirtySwitch')))) return;
    if (!openTables.some((item) => tableKey(item) === key)) openTables = [...openTables, target];
    activeKey = key;
    mode = 'table';
    whereGen += 1;
    appliedFilter = '';
    sortColumn = null;
    sortDir = 'desc';
    setWhereText('');
    await loadPage(target, 0);
  }

  async function closeOpen(target: OpenTable, force = false) {
    const key = tableKey(target);
    if (!force && activeKey === key && !(await confirmDirty($t('modules.db.dirtyClose')))) return;
    openTables = openTables.filter((item) => tableKey(item) !== key);
    if (activeKey !== key) return;
    const next = openTables.at(-1) ?? null;
    activeKey = next ? tableKey(next) : null;
    if (next) await loadPage(next, 0);
    else resetGrid();
  }

  async function changePage(nextOffset: number) {
    const target = active;
    if (!target || nextOffset < 0 || nextOffset === offset) return;
    if (!(await confirmDirty($t('modules.db.dirtyPage')))) return;
    await loadPage(target, nextOffset);
  }

  function readOnly(row: DraftRow, col: ColumnInfo): boolean {
    return col.generated || (!row.inserted && pk.length === 0);
  }

  function patchCell(rowIndex: number, cellIndex: number, patch: Partial<DraftCell>) {
    if (saving) return;
    drafts = drafts.map((row, index) => {
      if (index !== rowIndex) return row;
      const cells = row.cells.map((cell, idx) => (idx === cellIndex ? { ...cell, ...patch } : cell));
      return { ...row, cells };
    });
  }

  function addRow() {
    if (saving || !columns.length) return;
    const cells = columns.map((col) => ({ text: '', null: col.nullable || col.generated }));
    drafts = [...drafts, { cells, inserted: true, deleted: false }];
  }

  function shiftIndex(index: number, removed: number): number | null {
    if (index === removed) return null;
    return index > removed ? index - 1 : index;
  }

  function toggleDelete(rowIndex: number) {
    if (saving) return;
    const row = drafts[rowIndex];
    if (!row) return;
    if (row.inserted) {
      drafts = drafts.filter((_, index) => index !== rowIndex);
      selectedRows = selectedRows.flatMap((index) => {
        const next = shiftIndex(index, rowIndex);
        return next == null ? [] : [next];
      });
      anchorRow = anchorRow == null ? null : shiftIndex(anchorRow, rowIndex);
      if (anchorRow == null) anchorRow = selectedRows[0] ?? null;
      if (editing?.row === rowIndex) editing = null;
      else if (editing && editing.row > rowIndex) editing = { row: editing.row - 1, cell: editing.cell };
      if (selectedCell?.row === rowIndex) selectedCell = null;
      else if (selectedCell && selectedCell.row > rowIndex) selectedCell = { row: selectedCell.row - 1, cell: selectedCell.cell };
      return;
    }
    drafts = drafts.map((item, index) => (index === rowIndex ? { ...item, deleted: !item.deleted } : item));
  }

  function deleteRowIndexes(indexes: number[]) {
    if (saving) return;
    const unique = [...new Set(indexes)].filter((index) => index >= 0 && index < drafts.length).sort((a, b) => a - b);
    if (!unique.length) return;
    const drop = new Set<number>();
    const flag = new Set<number>();
    for (const index of unique) {
      const row = drafts[index];
      if (!row || row.deleted) continue;
      if (row.inserted) drop.add(index);
      else flag.add(index);
    }
    if (!drop.size && !flag.size) return;
    let shift = 0;
    const remap = new Map<number, number>();
    for (let index = 0; index < drafts.length; index += 1) {
      if (drop.has(index)) {
        shift += 1;
        continue;
      }
      remap.set(index, index - shift);
    }
    drafts = drafts.flatMap((row, index) => {
      if (drop.has(index)) return [];
      if (flag.has(index)) return [{ ...row, deleted: true }];
      return [row];
    });
    selectedRows = selectedRows.flatMap((index) => {
      const next = remap.get(index);
      return next == null ? [] : [next];
    });
    anchorRow = anchorRow == null ? null : (remap.get(anchorRow) ?? selectedRows[0] ?? null);
    if (editing) {
      const next = remap.get(editing.row);
      editing = next == null ? null : { row: next, cell: editing.cell };
    }
    if (selectedCell) {
      const next = remap.get(selectedCell.row);
      selectedCell = next == null ? null : { row: next, cell: selectedCell.cell };
    }
  }

  async function deleteSelected() {
    if (!selectedRows.length || saving || tableBusy) return;
    const ok = await onConfirm($t('modules.db.deleteRows', { count: selectedRows.length }));
    if (!ok) return;
    deleteRowIndexes(selectedRows);
  }

  async function toggleSort(name: string) {
    const target = active;
    if (!target || tableBusy || saving) return;
    const nextDir = sortColumn === name && sortDir === 'desc' ? 'asc' : 'desc';
    if (!(await confirmDirty($t('modules.db.dirtySort')))) return;
    sortColumn = name;
    sortDir = nextDir;
    await loadPage(target, 0);
  }

  async function refreshTable() {
    const target = active;
    if (!target || tableBusy || saving) return;
    if (!(await confirmDirty($t('modules.db.dirtyRefresh')))) return;
    await loadPage(target, offset);
    await refreshTree();
  }

  async function showDdl() {
    const current = conn;
    const target = active;
    if (!current || !target || tableBusy || saving) return;
    const engine = engineOf(current.engine);
    let sqlText = '';
    if (engine === 'mariadb') {
      try {
        const result = await dbExec(
          current.id,
          dbConfigOf(current),
          target.database,
          showCreateTableSql(current.engine, target.database, target.schema, target.table),
        );
        sqlText = createStatementFromShow(result.columns, result.rows[0]);
        if (!sqlText) throw new Error($t('modules.db.serverNoDdl'));
      } catch (err) {
        onToast(message(err), { variant: 'error' });
        return;
      }
    } else {
      sqlText = describeTableDdl(current.engine, target.database, target.schema, target.table, columns, pk);
    }
    openDdlTab(
      { connectionId: current.id, database: target.database, schema: target.schema, table: target.table },
      { table: target.table, sql: sqlText, engine },
    );
  }

  function onGridKeydown(event: KeyboardEvent) {
    if (mode !== 'table' || event.key !== 'Enter' || event.isComposing) return;
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    void saveRows();
  }

  function commitCell(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.currentTarget instanceof HTMLSelectElement) {
      queueMicrotask(() => {
        editing = null;
      });
      return;
    }
    event.preventDefault();
    editing = null;
  }

  async function toggleSchemaFilter() {
    if (schemaFilterOpen) {
      schemaFilter = '';
      schemaFilterOpen = false;
      return;
    }
    schemaFilterOpen = true;
    await tick();
    schemaFilterEl?.focus();
  }

  function cellText(cell: DraftCell | undefined): string {
    if (!cell || cell.null) return '';
    return cell.text;
  }

  async function copyText(text: string) {
    menuOpen = false;
    try {
      await navigator.clipboard.writeText(text);
      onToast($t('modules.common.copied'));
    } catch (err) {
      onToast(message(err), { variant: 'error' });
    }
  }

  function copySelection() {
    const current = menuTarget;
    if (!current) return;
    if (current.kind === 'column') {
      const index = columns.findIndex((col) => col.name === current.name);
      if (index < 0) return;
      void copyText(columnToCsv(drafts.map((row) => cellText(row.cells[index]))));
      return;
    }
    if (current.kind === 'cell') {
      void copyText(cellText(drafts[current.row]?.cells[current.cell]));
      return;
    }
    if (current.kind !== 'rows') return;
    const indexes = [...selectedRows].sort((a, b) => a - b);
    const body = indexes.map((index) => drafts[index]?.cells.map((cell) => cellText(cell)) ?? []);
    void copyText(rowsToCsv(columns.map((col) => col.name), body));
  }

  function revert() {
    drafts = originals.map((cells) => ({
      cells: cells.map((cell) => ({ ...cell })),
      inserted: false,
      deleted: false,
    }));
  }

  async function saveRows() {
    const current = conn;
    const target = active;
    if (!current || !target || !dirty) return;
    saving = true;
    try {
      await dbApplyChanges(current.id, dbConfigOf(current), target.database, target.schema, target.table, changes);
      onToast($t('modules.db.saved'));
      await loadPage(target, offset);
    } catch (err) {
      actionLog = message(err);
    } finally {
      saving = false;
    }
  }

  async function executeSql(database: string, text: string): Promise<ExecResult> {
    const current = conn;
    if (!current) throw new Error($t('modules.db.connectionMissing'));
    sqlBusy = true;
    actionLog = '';
    execError = '';
    try {
      const result = await dbExec(current.id, dbConfigOf(current), database, text);
      execResult = result;
      return result;
    } catch (err) {
      execResult = null;
      execError = message(err);
      throw err;
    } finally {
      sqlBusy = false;
    }
  }

  async function runSql() {
    const current = conn;
    const text = sqlView?.state.doc.toString() ?? pendingSql ?? '';
    if (!current || !text.trim()) return;
    try {
      await executeSql(sqlDatabase || current.database, text);
    } catch {
      // The message is already in execError.
    }
  }

  function runVisibleSql(database: string, text: string): Promise<ExecResult> {
    const current = conn;
    if (!current) return Promise.reject(new Error($t('modules.db.connectionMissing')));
    const nextDatabase = database || current.database;
    mode = 'sql';
    sqlDatabase = nextDatabase;
    setSql(text);
    return executeSql(nextDatabase, text);
  }

  $effect(() => {
    const id = connectionId;
    const unrun = registerDbRunner(id, (request) => runVisibleSql(request.database, request.sql));
    const unshow = registerDbPresenter(id, (request) => showSql(request.sql, request.database));
    return () => {
      unrun();
      unshow();
    };
  });

  function showSql(text: string, database: string) {
    mode = 'sql';
    sqlDatabase = database;
    execError = '';
    setSql(text);
  }

  async function columnsOf(target: OpenTable): Promise<ColumnInfo[]> {
    if (active && tableKey(active) === tableKey(target) && columns.length) return columns;
    const current = conn;
    if (!current) return [];
    const page = await dbTablePage(current.id, dbConfigOf(current), target.database, target.schema, target.table, 0, '');
    return page.columns;
  }

  function placeMenu(event: MouseEvent, target: MenuTarget) {
    event.preventDefault();
    event.stopPropagation();
    menuTarget = target;
    menuX = event.clientX;
    menuY = event.clientY;
    menuOpen = true;
  }

  function openMenu(event: MouseEvent, target: OpenTable) {
    placeMenu(event, { kind: 'table', target });
  }

  function openDatabaseMenu(event: MouseEvent, name: string) {
    placeMenu(event, { kind: 'database', name });
  }

  function onRowContext(event: MouseEvent, rowIndex: number) {
    selectedColumn = null;
    selectedCell = null;
    if (!selectedRows.includes(rowIndex)) {
      anchorRow = rowIndex;
      selectedRows = [rowIndex];
    }
    placeMenu(event, { kind: 'rows' });
  }

  function onCellContext(event: MouseEvent, rowIndex: number, cellIndex: number) {
    selectedColumn = null;
    if (selectedRows.includes(rowIndex) && selectedRows.length > 1) {
      selectedCell = null;
      placeMenu(event, { kind: 'rows' });
      return;
    }
    selectedCell = { row: rowIndex, cell: cellIndex };
    anchorRow = rowIndex;
    selectedRows = [rowIndex];
    placeMenu(event, { kind: 'cell', row: rowIndex, cell: cellIndex });
  }

  function onColumnContext(event: MouseEvent, name: string) {
    selectedColumn = name;
    selectedCell = null;
    placeMenu(event, { kind: 'column', name });
  }

  function tableLabel(target: OpenTable): string {
    return target.schema ? `${target.database}.${target.schema}.${target.table}` : `${target.database}.${target.table}`;
  }

  function openDbChat(table: OpenTable | null) {
    menuOpen = false;
    const current = conn;
    if (!current) return;
    requestOpenChat('', $t('modules.db.chatTitle', { name: current.name }), {
      dbClient: {
        connectionId: current.id,
        name: current.name,
        engine: current.engine,
        database: current.database,
        table: table ? tableLabel(table) : null,
      },
    });
  }

  function chatItem(table: OpenTable | null): MenuItem {
    return { id: 'open-chat', label: $t('modules.db.openChat'), onclick: () => openDbChat(table) };
  }

  function onCreateTable(database: string) {
    menuOpen = false;
    showSql(createTableSql(engineOf(conn?.engine)), database);
  }

  const menuItems = $derived.by((): MenuItem[] => {
    const current = menuTarget;
    if (!current) return [];
    if (current.kind === 'database') {
      return [
        { id: 'create-table', label: $t('modules.db.createTable'), onclick: () => onCreateTable(current.name) },
        chatItem(null),
      ];
    }
    if (current.kind === 'schema' || current.kind === 'schema-bg') return [chatItem(null)];
    if (current.kind === 'open') return [chatItem(current.target)];
    if (current.kind === 'column') {
      return [
        { id: 'copy', label: $t('modules.db.copy'), onclick: () => void copySelection() },
        chatItem(active),
      ];
    }
    if (current.kind === 'cell' || current.kind === 'rows') {
      return [
        { id: 'copy', label: $t('modules.db.copy'), onclick: () => void copySelection() },
        {
          id: 'delete',
          label: $t('modules.common.delete'),
          danger: true,
          onclick: () => {
            menuOpen = false;
            deleteRowIndexes(selectedRows);
          },
        },
        chatItem(active),
      ];
    }
    const target = current.target;
    if (relationOf(target) === 'view') {
      return [
        { id: 'sql', label: $t('modules.db.menuSql'), onclick: () => onSqlQuery(target) },
        chatItem(target),
      ];
    }
    return [
      { id: 'sql', label: $t('modules.db.menuSql'), onclick: () => onSqlQuery(target) },
      { id: 'rename', label: $t('modules.db.menuRename'), onclick: () => openRename(target) },
      { id: 'drop', label: $t('modules.db.menuDrop'), danger: true, onclick: () => void onDrop(target) },
      { id: 'modify', label: $t('modules.db.menuModify'), onclick: () => void onModify(target) },
      chatItem(target),
    ];
  });

  function onSqlQuery(target: OpenTable) {
    if (!conn) return;
    showSql(selectSql(conn.engine, target.database, target.schema, target.table), target.database);
  }

  function openRename(target: OpenTable) {
    renameTarget = target;
    renameValue = target.table;
    renameError = '';
    renameOpen = true;
  }

  async function submitRename() {
    const current = conn;
    const target = renameTarget;
    const next = renameValue.trim();
    if (!current || !target) return;
    if (!next) {
      renameError = $t('modules.db.enterName');
      return;
    }
    renameError = '';
    try {
      await dbExec(
        current.id,
        dbConfigOf(current),
        target.database,
        renameSql(current.engine, target.database, target.schema, target.table, next),
      );
      const renamed = { ...target, table: next };
      const from = tableKey(target);
      openTables = openTables.map((item) => (tableKey(item) === from ? renamed : item));
      if (activeKey === from) activeKey = tableKey(renamed);
      renameOpen = false;
      await refreshTree();
      if (activeKey === tableKey(renamed)) await loadPage(renamed, 0);
    } catch (err) {
      renameError = message(err);
    }
  }

  async function onDrop(target: OpenTable) {
    const current = conn;
    if (!current) return;
    const ok = await onConfirm($t('modules.db.dropTable', { name: target.table }));
    if (!ok) return;
    try {
      await dbExec(current.id, dbConfigOf(current), target.database, dropSql(current.engine, target.database, target.schema, target.table));
      await closeOpen(target, true);
      await refreshTree();
      onToast($t('modules.db.tableDeleted'));
    } catch (err) {
      onToast(message(err), { variant: 'error' });
    }
  }

  async function onModify(target: OpenTable) {
    const current = conn;
    if (!current) return;
    try {
      const cols = await columnsOf(target);
      showSql(alterStub(current.engine, target.database, target.schema, target.table, cols), target.database);
    } catch (err) {
      onToast(message(err), { variant: 'error' });
    }
  }

  function schemaLabel(db: DatabaseNode, schema: string): string {
    return schema || db.name;
  }
</script>

{#if !conn}
  <div class="missing">{$t('modules.db.connectionMissing')}</div>
{:else}
  <div class="db-app" class:schema-collapsed={!schemaOpen} onkeydown={onGridKeydown}>
    <aside class="side">
      <header>{$t('modules.db.open')}</header>
      <ul>
        {#each openTables as item (tableKey(item))}
          <li oncontextmenu={(e) => placeMenu(e, { kind: 'open', target: item })}>
            <button
              type="button"
              class:active={tableKey(item) === activeKey}
              onclick={() => void selectTable(item)}
            >
              <span>{item.table}</span>
              <span class="where">{item.schema ? `${item.database}.${item.schema}` : item.database}</span>
            </button>
            <button class="x" type="button" aria-label={$t('modules.db.closeTable')} onclick={() => void closeOpen(item)}>
              <X size={12} />
            </button>
          </li>
        {/each}
      </ul>
    </aside>

    <section class="center">
      <div class="toolbar">
        <div class="modes" role="group" aria-label={$t('modules.db.mode')}>
          <button type="button" class:on={mode === 'table'} onclick={() => (mode = 'table')}>{$t('modules.db.table')}</button>
          <button type="button" class:on={mode === 'sql'} onclick={() => (mode = 'sql')}>SQL</button>
        </div>
        {#if mode === 'table'}
          <button class="tool" type="button" title={$t('modules.db.addRow')} disabled={!active || tableBusy || saving} onclick={addRow}>
            <Plus size={14} />
          </button>
          <button class="tool" type="button" title={$t('modules.db.save')} disabled={!dirty || saving || tableBusy} onclick={() => void saveRows()}>
            <Save size={14} />
          </button>
          <button class="tool" type="button" title={$t('modules.db.deleteSelected')} aria-label={$t('modules.db.deleteSelected')} disabled={!selectedRows.length || saving || tableBusy} onclick={() => void deleteSelected()}>
            <Trash2 size={14} />
          </button>
          <button class="tool" type="button" title={$t('modules.db.revert')} disabled={!dirty || saving} onclick={revert}>
            <RotateCcw size={14} />
          </button>
          <button class="text-tool" type="button" disabled={!active || tableBusy || saving} onclick={() => void showDdl()}>DDL</button>
          <button class="tool" type="button" title={$t('modules.common.refresh')} aria-label={$t('modules.db.refreshTable')} disabled={!active || tableBusy || saving} onclick={() => void refreshTable()}>
            <RefreshCw size={14} />
          </button>
          <span class="spacer"></span>
          <button class="tool" type="button" title={$t('modules.db.prevPage')} aria-label={$t('modules.db.prevPage')} disabled={!active || offset === 0 || tableBusy || saving} onclick={() => void changePage(Math.max(0, offset - pageSize))}>
            <ChevronLeft size={16} />
          </button>
          <span class="page">{active ? $t('modules.db.page', { page: Math.floor(offset / pageSize) + 1 }) : ''}</span>
          <button class="tool" type="button" title={$t('modules.db.nextPage')} aria-label={$t('modules.db.nextPage')} disabled={!active || !hasNext || tableBusy || saving} onclick={() => void changePage(offset + pageSize)}>
            <ChevronRight size={16} />
          </button>
        {:else}
          <label class="sql-db">
            {$t('modules.db.database')}
            <select bind:value={sqlDatabase}>
              {#each sqlChoices as name (name)}
                <option value={name}>{name}</option>
              {/each}
            </select>
          </label>
          <button class="btn btn-sm" type="button" disabled={sqlBusy} onclick={() => void runSql()}>{$t('modules.db.execute')}</button>
        {/if}
      </div>
      <div class="stage">
        <div class="grid-wrap" class:off={mode !== 'table'}>
          {#if mode === 'table' && active}
            <div class="where-bar">
              <span class="where-label">WHERE</span>
              <div class="where-host" bind:this={whereHost}></div>
            </div>
          {/if}
          {#if !active}
            <p class="hint">{$t('modules.db.pickTable')}</p>
          {:else if tableBusy && !drafts.length}
            <p class="hint">{$t('modules.common.loading')}</p>
          {:else}
            {#if pk.length === 0}
              <p class="hint">{$t('modules.db.noPrimaryKey')}</p>
            {/if}
            <div class="grid-scroll">
              <table>
                <thead>
                  <tr>
                    <th class="row-actions"></th>
                    {#each columns as col (col.name)}
                      <th
                        class="sortable"
                        class:col-selected={selectedColumn === col.name}
                        aria-sort={sortColumn === col.name ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                        onclick={() => void toggleSort(col.name)}
                        oncontextmenu={(event) => onColumnContext(event, col.name)}
                      >
                        <span class="th-label">
                          {col.name}
                          {#if sortColumn === col.name}
                            {#if sortDir === 'desc'}
                              <ChevronDown size={12} />
                            {:else}
                              <ChevronUp size={12} />
                            {/if}
                          {/if}
                        </span>
                        <span class="type">{col.dataType}</span>
                      </th>
                    {/each}
                  </tr>
                </thead>
                <tbody>
                  {#each drafts as row, rowIndex (rowIndex)}
                    <tr
                      class:deleted={row.deleted}
                      class:inserted={row.inserted}
                      class:selected={selectedRows.includes(rowIndex)}
                      onclick={(event) => onRowClick(event, rowIndex)}
                      onmousedown={(event) => {
                        if (event.shiftKey) event.preventDefault();
                      }}
                      oncontextmenu={(event) => onRowContext(event, rowIndex)}
                    >
                      <td class="row-actions">
                        <button class="tool" type="button" title={row.deleted ? $t('modules.db.restoreRow') : $t('modules.db.deleteRow')} aria-label={$t('modules.db.deleteRow')} disabled={saving} onclick={() => toggleDelete(rowIndex)}>
                          <Trash2 size={13} />
                        </button>
                      </td>
                      {#each columns as col, cellIndex (col.name)}
                        {@const cell = row.cells[cellIndex]}
                        {@const locked = readOnly(row, col)}
                        {@const kind = cellKind(sqlEngine, col.dataType)}
                        {@const temporalKind = kind === 'date' || kind === 'datetime' ? kind : null}
                        {@const parsed = temporalKind ? toPicker(temporalKind, cell?.text ?? '') : ''}
                        {@const temporal = temporalKind != null && (!cell?.text || !!cell.null || !!parsed)}
                        <td
                          class:dirty={!locked && originals[rowIndex] && !cellsEqual(cell, originals[rowIndex][cellIndex])}
                          class:cell-selected={selectedCell?.row === rowIndex && selectedCell.cell === cellIndex}
                          ondblclick={(event) => onCellDblClick(event, rowIndex, cellIndex, locked)}
                          oncontextmenu={(event) => onCellContext(event, rowIndex, cellIndex)}
                        >
                          {#if !locked && editing?.row === rowIndex && editing.cell === cellIndex}
                            <div class="cell" data-editing>
                              {#if kind === 'bool'}
                                <select
                                  use:autofocus
                                  value={cell?.null ? '' : boolValue(cell?.text ?? '')}
                                  disabled={row.deleted || saving}
                                  onchange={(e) => {
                                    const value = (e.currentTarget as HTMLSelectElement).value;
                                    patchCell(rowIndex, cellIndex, value ? { text: value, null: false } : { text: '', null: true });
                                  }}
                                  onkeydown={commitCell}
                                >
                                  {#if cell?.null}<option value=""></option>{/if}
                                  <option value="true">true</option>
                                  <option value="false">false</option>
                                </select>
                              {:else if temporal}
                                <input
                                  use:autofocus
                                  type={temporalKind === 'date' ? 'date' : 'datetime-local'}
                                  step="1"
                                  value={cell?.null || !cell?.text ? '' : parsed}
                                  disabled={row.deleted || saving}
                                  onfocus={() => {
                                    if (!temporalKind) return;
                                    if (cell?.null || !cell?.text) patchCell(rowIndex, cellIndex, { text: nowLocal(temporalKind), null: false });
                                  }}
                                  oninput={(e) => {
                                    if (!temporalKind) return;
                                    const raw = (e.currentTarget as HTMLInputElement).value;
                                    patchCell(
                                      rowIndex,
                                      cellIndex,
                                      raw ? { text: fromPicker(temporalKind, raw), null: false } : { text: '', null: true },
                                    );
                                  }}
                                  onkeydown={commitCell}
                                />
                              {:else}
                                <input
                                  use:autofocus
                                  value={cell?.null ? '' : cell?.text ?? ''}
                                  placeholder={cell?.null ? 'NULL' : ''}
                                  disabled={cell?.null || row.deleted || saving}
                                  spellcheck="false"
                                  oninput={(e) => patchCell(rowIndex, cellIndex, { text: (e.currentTarget as HTMLInputElement).value, null: false })}
                                  onkeydown={commitCell}
                                />
                              {/if}
                              <button
                                class="null"
                                class:on={cell?.null}
                                type="button"
                                title="NULL"
                                disabled={row.deleted || saving}
                                onclick={() => patchCell(rowIndex, cellIndex, { null: !cell?.null })}
                              >NULL</button>
                            </div>
                          {:else}
                            <span class="value" class:nil={cell?.null}>{cell?.null ? 'NULL' : cell?.text}</span>
                          {/if}
                        </td>
                      {/each}
                    </tr>
                  {/each}
                </tbody>
              </table>
              {#if !drafts.length}<p class="hint">{$t('modules.db.emptyTable')}</p>{/if}
            </div>
          {/if}
        </div>
        {#if mode === 'sql'}
          <div class="sql-wrap" bind:this={sqlHost}></div>
        {/if}
      </div>
    </section>

    <section class="results">
      {#if actionLog}
        <pre class="log">{actionLog}</pre>
      {:else if execError}
        <p class="err">{execError}</p>
      {:else if execResult}
        {#if execResult.affected != null}
          <p class="hint">{$t('modules.db.rowsAffected', { count: execResult.affected })}</p>
        {/if}
        {#if execResult.truncated}
          <p class="hint">{$t('modules.db.first500')}</p>
        {/if}
        {#if execResult.columns.length}
          <div class="grid-scroll">
            <table>
              <thead>
                <tr>
                  {#each execResult.columns as col, index (index)}
                    <th>{col}</th>
                  {/each}
                </tr>
              </thead>
              <tbody>
                {#each execResult.rows as row, rowIndex (rowIndex)}
                  <tr>
                    {#each row as cell, cellIndex (cellIndex)}
                      <td>{cell == null ? 'NULL' : cell}</td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {:else}
        <p class="hint">{$t('modules.db.sqlResult')}</p>
      {/if}
    </section>

    <aside
      class="side schema"
      class:collapsed={!schemaOpen}
      oncontextmenu={(e) => {
        if (e.defaultPrevented) return;
        placeMenu(e, { kind: 'schema-bg' });
      }}
    >
      {#if schemaOpen}
        <header>
          <span class="schema-title">
            <span>{$t('modules.db.schema')}</span>
            <button
              class="tool"
              class:on={schemaFilterOpen}
              type="button"
              title={schemaFilterOpen ? $t('modules.db.hideFilter') : $t('modules.common.filter')}
              aria-label={schemaFilterOpen ? $t('modules.db.hideFilter') : $t('modules.common.filter')}
              aria-pressed={schemaFilterOpen}
              onclick={() => void toggleSchemaFilter()}
            >
              <Filter size={14} />
            </button>
          </span>
          <span class="head-tools">
            <button class="tool" type="button" title={$t('modules.db.collapseSchema')} aria-label={$t('modules.db.collapseSchema')} onclick={() => (schemaOpen = false)}>
              <ChevronLeft size={14} />
            </button>
            <button class="tool" type="button" title={$t('modules.db.refreshSchema')} aria-label={$t('modules.db.refreshSchema')} disabled={treeBusy} onclick={() => void refreshTree()}>
              <RefreshCw size={14} />
            </button>
          </span>
        </header>
        {#if schemaFilterOpen}
          <div class="schema-filter">
            <Filter size={14} aria-hidden="true" />
            <input
              bind:this={schemaFilterEl}
              type="search"
              placeholder={$t('modules.common.filter')}
              aria-label={$t('modules.db.schemaFilter')}
              autocomplete="off"
              spellcheck="false"
              bind:value={schemaFilter}
            />
            {#if schemaFilter}
              <button class="tool" type="button" title={$t('modules.common.clear')} aria-label={$t('modules.db.clearFilter')} onclick={() => (schemaFilter = '')}>
                <X size={14} />
              </button>
            {/if}
          </div>
        {/if}
        {#if treeError}<p class="err">{treeError}</p>{/if}
        {#if treeBusy && !tree}<p class="hint">{$t('modules.db.walkingSchema')}</p>{/if}
        {#if tree?.truncated}<p class="hint">{$t('modules.db.first50')}</p>{/if}
        <div class="tree">
          {#each visibleDatabases as db (db.name)}
            {@const dbKey = dbExpandedKey(db.name)}
            {@const dbOpen = !!schemaQuery || !!expanded[dbKey]}
            <button
              class="node db"
              type="button"
              aria-expanded={dbOpen}
              onclick={() => toggleExpanded(dbKey)}
              oncontextmenu={(e) => openDatabaseMenu(e, db.name)}
            >
              {#if dbOpen}
                <ChevronDown size={14} />
              {:else}
                <ChevronRight size={14} />
              {/if}
              <Database size={14} />
              <span>{db.name}</span>
            </button>
            {#if db.error}<p class="err nest">{db.error}</p>{/if}
            {#if dbOpen}
              {#each db.schemas as schema, schemaIndex (`${db.name}:${schema.name}:${schemaIndex}`)}
                {@const schemaKey = schemaExpandedKey(db.name, schema.name)}
                {@const schemaOpenNode = !!schemaQuery || !!expanded[schemaKey]}
                {#if schema.name}
                  <button
                    class="node schema-name"
                    type="button"
                    aria-expanded={schemaOpenNode}
                    onclick={() => toggleExpanded(schemaKey)}
                    oncontextmenu={(e) => placeMenu(e, { kind: 'schema', database: db.name, name: schema.name })}
                  >
                    {#if schemaOpenNode}
                      <ChevronDown size={14} />
                    {:else}
                      <ChevronRight size={14} />
                    {/if}
                    <span>{schemaLabel(db, schema.name)}</span>
                  </button>
                {/if}
                {#if !schema.name || schemaOpenNode}
                  {#if schema.name}
                    {#if schema.tables.length}
                      {@const tablesKey = groupExpandedKey(db.name, schema.name, 'tables')}
                      {@const tablesOpen = !!schemaQuery || !!expanded[tablesKey]}
                      <button
                        class="node group-name"
                        type="button"
                        aria-expanded={tablesOpen}
                        onclick={() => toggleExpanded(tablesKey)}
                      >
                        {#if tablesOpen}
                          <ChevronDown size={14} />
                        {:else}
                          <ChevronRight size={14} />
                        {/if}
                        <span>{$t('modules.db.tables')}</span>
                      </button>
                      {#if tablesOpen}
                        {#each schema.tables as table (table)}
                          {@const item = { database: db.name, schema: schema.name, table, relation: 'table' as const }}
                          <button
                            class="node table deeper"
                            class:active={activeKey === tableKey(item)}
                            type="button"
                            onclick={() => void selectTable(item)}
                            oncontextmenu={(e) => openMenu(e, item)}
                          >
                            <Table2 size={14} />
                            <span>{table}</span>
                          </button>
                        {/each}
                      {/if}
                    {/if}
                    {#if schema.views.length}
                      {@const viewsKey = groupExpandedKey(db.name, schema.name, 'views')}
                      {@const viewsOpen = !!schemaQuery || !!expanded[viewsKey]}
                      <button
                        class="node group-name"
                        type="button"
                        aria-expanded={viewsOpen}
                        onclick={() => toggleExpanded(viewsKey)}
                      >
                        {#if viewsOpen}
                          <ChevronDown size={14} />
                        {:else}
                          <ChevronRight size={14} />
                        {/if}
                        <span>{$t('modules.db.views')}</span>
                      </button>
                      {#if viewsOpen}
                        {#each schema.views as view (view)}
                          {@const item = { database: db.name, schema: schema.name, table: view, relation: 'view' as const }}
                          <button
                            class="node table deeper"
                            class:active={activeKey === tableKey(item)}
                            type="button"
                            onclick={() => void selectTable(item)}
                            oncontextmenu={(e) => openMenu(e, item)}
                          >
                            <Table2 size={14} />
                            <span>{view}</span>
                          </button>
                        {/each}
                      {/if}
                    {/if}
                  {:else}
                    {#each schema.tables as table (table)}
                      {@const item = { database: db.name, schema: schema.name, table, relation: 'table' as const }}
                      <button
                        class="node table"
                        class:active={activeKey === tableKey(item)}
                        type="button"
                        onclick={() => void selectTable(item)}
                        oncontextmenu={(e) => openMenu(e, item)}
                      >
                        <Table2 size={14} />
                        <span>{table}</span>
                      </button>
                    {/each}
                  {/if}
                {/if}
              {/each}
            {/if}
          {/each}
        </div>
      {:else}
        <button class="rail" type="button" title={$t('modules.db.expandSchema')} aria-label={$t('modules.db.expandSchema')} onclick={() => (schemaOpen = true)}>
          <ChevronRight size={16} />
        </button>
      {/if}
    </aside>
  </div>
{/if}

<ContextMenu open={menuOpen} x={menuX} y={menuY} items={menuItems} onClose={() => (menuOpen = false)} />

<Dialog open={renameOpen} title={$t('modules.db.renameTitle')} openFocus="#db-rename" onClose={() => (renameOpen = false)}>
  <label class="field">
    <span>{$t('modules.db.newName')}</span>
    <input
      id="db-rename"
      bind:value={renameValue}
      spellcheck="false"
      autocomplete="off"
      onkeydown={(e) => e.key === 'Enter' && void submitRename()}
    />
  </label>
  {#if renameError}<p class="err">{renameError}</p>{/if}
  <div class="dialog-actions">
    <button class="btn btn-ghost" type="button" onclick={() => (renameOpen = false)}>{$t('modules.common.cancel')}</button>
    <button class="btn" type="button" onclick={() => void submitRename()}>{$t('modules.common.ok')}</button>
  </div>
</Dialog>

<style>
  .missing,
  .db-app {
    height: 100%;
    min-height: 0;
  }

  .missing {
    display: grid;
    place-items: center;
    color: var(--fg-muted);
  }

  .db-app {
    display: grid;
    grid-template-columns: 11rem minmax(0, 1fr) 15rem;
    grid-template-rows: minmax(0, 1fr) minmax(7.5rem, 32%);
  }

  .db-app.schema-collapsed {
    grid-template-columns: 11rem minmax(0, 1fr) 2rem;
  }

  .side {
    grid-row: 1 / span 2;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--border);
    background: var(--bg);
  }

  .side.schema {
    grid-column: 3;
    border-right: none;
    border-left: 1px solid var(--border);
  }

  .head-tools {
    display: flex;
    align-items: center;
    gap: 0.1rem;
  }

  .schema-title {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    min-width: 0;
  }

  .tool.on {
    color: var(--fg);
    background: var(--bg-elevated);
  }

  .schema-filter {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    margin: 0.35rem 0.4rem 0;
    padding: 0 0.35rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
  }

  .schema-filter:focus-within {
    border-color: var(--accent-hover, var(--accent));
  }

  .schema-filter > :global(svg) {
    flex-shrink: 0;
    color: var(--fg-muted);
  }

  .schema-filter input {
    flex: 1;
    min-width: 0;
    padding: 0.28rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-size: 0.8rem;
    text-transform: none;
    letter-spacing: normal;
  }

  .schema-filter input::-webkit-search-cancel-button {
    display: none;
  }

  .rail {
    flex: 1;
    border: none;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 0.45rem;
  }

  .rail:hover {
    color: var(--fg);
    background: var(--bg-hover);
  }

  .text-tool {
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 6px;
    padding: 0.15rem 0.45rem;
    font: inherit;
    font-size: 0.75rem;
    cursor: pointer;
  }

  .text-tool:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .text-tool:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .center {
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }

  .results {
    grid-column: 2;
    min-height: 0;
    overflow: auto;
    border-top: 1px solid var(--border);
    padding: 0.4rem 0.55rem;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.4rem;
    padding: 0.35rem 0.5rem;
    border-bottom: 1px solid var(--border);
    font-size: 0.75rem;
    color: var(--fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .side ul {
    list-style: none;
    margin: 0;
    padding: 0.25rem;
    overflow: auto;
  }

  .side li {
    display: flex;
    align-items: stretch;
    gap: 0.1rem;
  }

  .side li > button:first-child {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.05rem;
    border: none;
    background: transparent;
    color: var(--fg);
    text-align: left;
    border-radius: 6px;
    padding: 0.3rem 0.4rem;
    cursor: pointer;
  }

  .side li > button:first-child.active,
  .node.table.active {
    background: var(--accent-muted);
  }

  .where,
  .type,
  .hint {
    color: var(--fg-muted);
    font-size: 0.72rem;
  }

  .x,
  .tool {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }

  .x:hover,
  .tool:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--fg);
  }

  .tool:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.3rem 0.45rem;
    border-bottom: 1px solid var(--border);
  }

  .modes {
    display: flex;
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }

  .modes button {
    border: none;
    background: transparent;
    color: var(--fg-muted);
    padding: 0.2rem 0.55rem;
    cursor: pointer;
  }

  .modes button.on {
    background: var(--bg-elevated);
    color: var(--fg);
  }

  .spacer {
    flex: 1;
  }

  .page {
    min-width: 3.5rem;
    text-align: center;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .sql-db {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    color: var(--fg-muted);
    font-size: 0.8rem;
  }

  .sql-db select {
    font: inherit;
    color: var(--fg);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 0.15rem 0.35rem;
  }

  .stage {
    position: relative;
    min-height: 0;
  }

  .grid-wrap,
  .sql-wrap {
    position: absolute;
    inset: 0;
    z-index: 1;
  }

  .grid-wrap {
    display: flex;
    flex-direction: column;
  }

  .where-bar {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    flex: none;
    padding: 0.25rem 0.45rem;
    border-bottom: 1px solid var(--border);
  }

  .where-label {
    color: var(--fg-muted);
    font-size: 0.75rem;
  }

  .where-host {
    flex: 1;
    min-width: 0;
    height: 1.8rem;
  }

  .where-host :global(.cm-editor) {
    background: transparent;
  }

  .where-host :global(.cm-placeholder) {
    color: var(--fg-muted);
  }

  .grid-wrap.off {
    visibility: hidden;
    pointer-events: none;
    z-index: 0;
  }

  .grid-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .grid-wrap .grid-scroll {
    user-select: none;
  }

  .results .grid-scroll {
    height: auto;
    max-height: 100%;
  }

  table {
    border-collapse: collapse;
    width: max-content;
    min-width: 100%;
    font-size: 0.8rem;
  }

  th,
  td {
    border-bottom: 1px solid var(--border);
    padding: 0.2rem 0.4rem;
    text-align: left;
    vertical-align: middle;
    white-space: nowrap;
  }

  th {
    position: sticky;
    top: 0;
    background: var(--bg-elevated);
    font-weight: 550;
  }

  th.sortable {
    cursor: pointer;
  }

  th .th-label {
    display: inline-flex;
    align-items: center;
    gap: 0.15rem;
  }

  th.col-selected,
  td.cell-selected {
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  th .type {
    display: block;
    font-weight: 400;
  }

  .row-actions {
    width: 2rem;
  }

  tbody tr.selected td {
    background: var(--accent-muted);
  }

  tr.deleted {
    opacity: 0.45;
  }

  tr.inserted td {
    box-shadow: inset 2px 0 0 var(--accent);
  }

  td.dirty input,
  td.dirty select,
  td.dirty .value {
    outline: 1px solid var(--accent);
  }

  .value.nil {
    color: var(--fg-muted);
  }

  .cell {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .cell input,
  .cell select {
    user-select: text;
    width: 9rem;
    font: inherit;
    color: var(--fg);
    background: transparent;
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 0.1rem 0.25rem;
  }

  .cell input[type='datetime-local'] {
    width: 12.5rem;
  }

  .log {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.75rem;
    color: var(--danger);
  }

  .cell input:focus,
  .cell select:focus {
    border-color: var(--border);
    outline: none;
  }

  .null {
    border: none;
    background: transparent;
    color: var(--fg-muted);
    font-size: 0.65rem;
    cursor: pointer;
  }

  .null.on {
    color: var(--accent);
  }

  .err {
    margin: 0.35rem 0.5rem;
    color: var(--danger);
    font-size: 0.8rem;
  }

  .hint {
    margin: 0.45rem 0.55rem;
  }

  .tree {
    overflow: auto;
    padding: 0.25rem 0;
  }

  .node {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    width: 100%;
    border: none;
    background: transparent;
    color: var(--fg);
    text-align: left;
    padding: 0.18rem 0.55rem;
    cursor: pointer;
    font: inherit;
    font-size: 0.8rem;
  }

  .node :global(svg) {
    flex: none;
  }

  .schema-name,
  .node.table {
    padding-left: 1.3rem;
  }

  .node.group-name {
    padding-left: 2rem;
  }

  .node.table.deeper {
    padding-left: 2.7rem;
  }

  .node.db {
    font-weight: 550;
  }

  .err.nest {
    margin-left: 1rem;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.8rem;
  }
</style>
