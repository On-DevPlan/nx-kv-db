// 数据 tab：服务端分页 200/页 + AG Grid 行内编辑 + dirty 累计 + 新增 / 删除 / 保存。
//
// 行身份（__rowid__）原样透传给服务端：sqlite 是 rowid 数字，postgres 是主键值的 JSON。
// 客户端不解释它，只当不透明串用 —— 免得两边对「行是什么」的理解跑偏。
//
// 删除不反复确认：删完给「撤回」（保留被删的行快照，重插回去）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CellValueChangedEvent, ColDef, GridApi } from 'ag-grid-community';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { Icon } from './icons/index.js';
import { DbGrid } from './Grid.js';
import type { DbTargetRef, RowChange, TableInfo, TablePage } from './types.js';
import { errText, targetParams } from './utils.js';

const PAGE_SIZE = 200;

interface DataTabProps {
  api: PluginClientApi;
  target: DbTargetRef;
  table: TableInfo;
  /** 行被增删改之后通知外层刷新概览（左侧表行数与 tabs 右侧计数）。 */
  onMutated?: () => void;
}

interface NewRow {
  id: string;
  values: Record<string, unknown>;
}

/** 被删掉的行（留着撤回用）。 */
interface DeletedRow {
  values: Record<string, unknown>;
}

export default function DataTab({ api, target, table, onMutated }: DataTabProps) {
  const [page, setPage] = useState<TablePage | null>(null);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState<Record<string, Record<string, unknown>>>({});
  const [newRows, setNewRows] = useState<NewRow[]>([]);
  const [deleted, setDeleted] = useState<DeletedRow[]>([]);
  const gridApiRef = useRef<GridApi<Record<string, unknown>> | null>(null);
  const tempSeq = useRef(0);

  const params = useMemo(() => targetParams(target), [target]);

  const load = useCallback(
    async (nextOffset: number) => {
      setBusy(true);
      setError('');
      try {
        const res = await api.rpc<TablePage>('rows', {
          ...params,
          table: table.name,
          limit: PAGE_SIZE,
          offset: nextOffset,
        });
        setPage(res);
        setOffset(nextOffset);
        setDirty({});
        setNewRows([]);
        // 已删行的快照留着等「撤回」—— 刷新列表不该把撤回的机会一起刷掉。
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    [api, params, table.name],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  const editable = !!page?.editable;

  const readonlyReason = !page
    ? ''
    : page.type === 'view'
      ? '视图是只读的'
      : !page.rowid
        ? target.kind === 'postgres'
          ? '这张表没有主键，不支持行编辑'
          : '该表没有 rowid（WITHOUT ROWID），不支持行编辑'
        : !page.editable
          ? '当前对象不可编辑'
          : '';

  const rowData = useMemo(() => {
    const base = page?.rows ?? [];
    const extra = newRows.map((row) => ({ __rowid__: row.id, __new__: true, ...row.values }));
    return [...base, ...extra];
  }, [page, newRows]);

  const columnDefs = useMemo<ColDef<Record<string, unknown>>[]>(() => {
    const defs: ColDef<Record<string, unknown>>[] = [
      { colId: '__rowid__', field: '__rowid__', headerName: 'rowid', hide: true, editable: false },
    ];
    for (const column of page?.columns ?? []) {
      const hint = [
        column.name,
        column.type || 'TEXT',
        column.pk ? '主键（只读）' : '',
        column.notNull ? 'NOT NULL' : '',
        column.defaultValue !== null && column.defaultValue !== undefined ? `默认 ${column.defaultValue}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      defs.push({
        colId: column.name,
        field: column.name,
        headerName: column.name,
        headerTooltip: hint,
        // 主键列不允许改已有行；新增行仍需能填主键（如 TEXT 主键）。
        editable: (params) => editable && (!column.pk || !!params.data?.__new__),
        minWidth: 100,
      });
    }
    return defs;
  }, [page, editable]);

  const onCellValueChanged = (event: CellValueChangedEvent<Record<string, unknown>>) => {
    const row = event.data;
    const column = String(event.colDef.colId || '');
    if (!row || !column || column === '__rowid__') return;
    if (event.newValue === event.oldValue) return;
    if (row.__new__) {
      const id = String(row.__rowid__);
      setNewRows((prev) =>
        prev.map((item) => (item.id === id ? { ...item, values: { ...item.values, [column]: event.newValue } } : item)),
      );
      return;
    }
    const rowid = String(row.__rowid__ ?? '');
    if (!rowid) return;
    setDirty((prev) => ({ ...prev, [rowid]: { ...(prev[rowid] || {}), [column]: event.newValue } }));
  };

  const pending = Object.keys(dirty).length + newRows.length;

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      let changed = 0;
      for (const row of newRows) {
        const values: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row.values)) {
          if (value === undefined) continue;
          if (typeof value === 'string' && value === '') continue; // 空串交给默认值 / NULL
          values[key] = value;
        }
        if (!Object.keys(values).length) continue;
        const res = await api.rpc<RowChange>('rowInsert', { ...params, table: table.name, values });
        changed += res.changed;
      }
      for (const [rowid, changes] of Object.entries(dirty)) {
        if (!Object.keys(changes).length) continue;
        const res = await api.rpc<RowChange>('rowUpdate', {
          ...params,
          table: table.name,
          rowid,
          changes,
        });
        changed += res.changed;
      }
      api.toast(`已保存 ${changed} 行改动`);
      await load(offset);
      if (changed) onMutated?.();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const addRow = () => {
    tempSeq.current += 1;
    const id = `new-${Date.now()}-${tempSeq.current}`;
    setNewRows((prev) => [...prev, { id, values: {} }]);
  };

  /** 撤销未保存的改动（顺带放弃撤回机会：用户选择往前走）。 */
  const undo = () => {
    setDirty({});
    setNewRows([]);
    setDeleted([]);
    void load(offset);
  };

  /** 删掉选中的行；不弹确认框，删完给「撤回」。 */
  const removeSelected = async () => {
    const selected = (gridApiRef.current?.getSelectedRows() ?? []) as Record<string, unknown>[];
    if (!selected.length) {
      api.toast('先勾选要删除的行');
      return;
    }
    const existing = selected.filter((row) => !row.__new__);
    const tempIds = new Set(selected.filter((row) => row.__new__).map((row) => String(row.__rowid__)));

    setBusy(true);
    setError('');
    try {
      let changed = 0;
      const removed: DeletedRow[] = [];
      for (const row of existing) {
        const res = await api.rpc<RowChange>('rowDelete', {
          ...params,
          table: table.name,
          rowid: row.__rowid__,
        });
        changed += res.changed;
        const values: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) {
          if (key === '__rowid__' || key === '__new__') continue;
          values[key] = value;
        }
        removed.push({ values });
      }
      if (tempIds.size) setNewRows((prev) => prev.filter((row) => !tempIds.has(row.id)));
      if (removed.length) setDeleted((prev) => [...prev, ...removed]);
      api.toast(changed ? `已删除 ${changed} 行` : '已移除未保存的新行');
      if (existing.length) await load(offset);
      if (changed) onMutated?.();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** 撤回删除：把刚才删掉的行重新插回去。 */
  const restoreDeleted = async () => {
    if (!deleted.length) return;
    setBusy(true);
    setError('');
    try {
      let changed = 0;
      for (const item of deleted) {
        const values: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(item.values)) {
          if (value === undefined) continue;
          values[key] = value;
        }
        if (!Object.keys(values).length) continue;
        const res = await api.rpc<RowChange>('rowInsert', { ...params, table: table.name, values });
        changed += res.changed;
      }
      setDeleted([]);
      api.toast(`已撤回 ${changed} 行`);
      await load(offset);
      if (changed) onMutated?.();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const total = page?.count ?? 0;
  const from = total === 0 ? 0 : offset + 1;
  const to = page ? Math.min(offset + page.rows.length, total) : 0;

  return (
    <div className="kvdb-panel">
      <div className="kvdb-bar">
        <span className="kvdb-table-name">{table.name}</span>
        <span className="kvdb-badge">{table.type === 'table' ? '表' : '视图'}</span>
        <span className="kvdb-muted">{total.toLocaleString()} 行</span>
        <span className="kvdb-spacer" />
        <button type="button" className="kvdb-btn" onClick={() => void save()} disabled={!editable || pending === 0 || busy}>
          <Icon name="save" size={13} />
          保存改动{pending > 0 ? ` (${pending})` : ''}
        </button>
        <button type="button" className="kvdb-btn" onClick={undo} disabled={pending === 0 || busy}>
          <Icon name="undo" size={13} />
          撤销
        </button>
        <button type="button" className="kvdb-btn" onClick={addRow} disabled={!editable || busy}>
          <Icon name="plus" size={13} />
          新增行
        </button>
        <button type="button" className="kvdb-btn" onClick={() => void removeSelected()} disabled={!editable || busy}>
          <Icon name="trash" size={13} />
          删除选中行
        </button>
        <button type="button" className="kvdb-btn" onClick={() => void load(offset)} disabled={busy}>
          <Icon name="refresh" size={13} />
          刷新
        </button>
      </div>

      {/* 这三块是条件渲染：给 key，别让「撤回条」的出现/消失把网格容器重建一遍（会丢选中与焦点）。 */}
      {readonlyReason ? (
        <div key="readonly" className="kvdb-note">
          只读：{readonlyReason}
        </div>
      ) : null}
      {error ? (
        <div key="error" className="kvdb-error">
          {error}
        </div>
      ) : null}

      {deleted.length ? (
        <div key="undo" className="kvdb-undo-bar">
          <span className="kvdb-muted">已删除 {deleted.length} 行</span>
          <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => void restoreDeleted()} disabled={busy}>
            <Icon name="undo" size={12} />
            撤回
          </button>
        </div>
      ) : null}

      <div className="kvdb-grid-wrap">
        {page ? (
          <DbGrid
            rowData={rowData}
            columnDefs={columnDefs}
            selectable={editable}
            onCellValueChanged={onCellValueChanged}
            onReady={(gridApi) => {
              gridApiRef.current = gridApi;
            }}
            getRowId={(row) => String(row.__rowid__)}
          />
        ) : (
          <div className="kvdb-empty">{busy ? '加载中…' : '暂无数据'}</div>
        )}
      </div>

      <div className="kvdb-pager">
        <button type="button" className="kvdb-btn" onClick={() => void load(Math.max(offset - PAGE_SIZE, 0))} disabled={busy || offset <= 0}>
          上一页
        </button>
        <span className="kvdb-muted">
          {total > 0 ? `${from}–${to} / ${total.toLocaleString()}` : '0 行'} · 第 {total > 0 ? Math.floor(offset / PAGE_SIZE) + 1 : 0} 页 · 每页 {PAGE_SIZE}
        </span>
        <button
          type="button"
          className="kvdb-btn"
          onClick={() => void load(offset + PAGE_SIZE)}
          disabled={busy || offset + PAGE_SIZE >= total}
        >
          下一页
        </button>
        {busy ? <span className="kvdb-muted">加载中…</span> : null}
      </div>
    </div>
  );
}
