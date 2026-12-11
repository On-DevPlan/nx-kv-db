// SQL tab：多行编辑器 + 只读开关 + 多结果集（AG Grid 只读）+ 导出 + 最近 SQL。
import { useEffect, useMemo, useState } from 'react';
import type { ColDef } from 'ag-grid-community';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { DbGrid } from './Grid.js';
import { Icon } from './icons/index.js';
import type { DbTargetRef, QueryResult, RecentQuery, StatementResult } from './types.js';
import { downloadText, errText, oneLine, targetParams, toCsv } from './utils.js';

interface SqlTabProps {
  api: PluginClientApi;
  target: DbTargetRef;
  tableName: string;
  sql: string;
  setSql: (value: string) => void;
  readOnly: boolean;
  setReadOnly: (value: boolean) => void;
  result: QueryResult | null;
  setResult: (value: QueryResult | null) => void;
  /** 写模式下执行过后通知外层刷新概览（行数与表结构都可能变）。 */
  onMutated?: () => void;
}

function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function quoteLiteral(text: string): string {
  return `'${String(text).replace(/'/g, "''")}'`;
}

function ResultGrid({ statement }: { statement: StatementResult }) {
  const columnDefs = useMemo<ColDef<Record<string, unknown>>[]>(
    () =>
      statement.columns.map((name) => ({
        colId: name,
        field: name,
        headerName: name,
        editable: false,
        minWidth: 100,
      })),
    [statement.columns],
  );
  return (
    <div className="kvdb-result-grid">
      <DbGrid rowData={statement.rows} columnDefs={columnDefs} />
    </div>
  );
}

export default function SqlTab({
  api,
  target,
  tableName,
  sql,
  setSql,
  readOnly,
  setReadOnly,
  result,
  setResult,
  onMutated,
}: SqlTabProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<RecentQuery[]>([]);

  const table = tableName || 'your_table';
  // postgres 的表名是「schema.table」：示例里要拆成两段，别把整段当一个标识符
  // （信息模式按 schema + table 两个字段查，标识符要逐段转义）。
  const [pgSchema, pgTable] = useMemo(() => {
    const raw = String(tableName || '');
    const dot = raw.indexOf('.');
    if (dot > 0) return [raw.slice(0, dot), raw.slice(dot + 1)];
    return ['public', raw || 'your_table'];
  }, [tableName]);
  // 示例随数据库种类走：sqlite 的目录在 sqlite_master，postgres 在 information_schema。
  const examples = useMemo(() => {
    if (target.kind === 'postgres') {
      return [
        {
          label: '列出表与视图',
          sql: `SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = '${pgSchema.replace(/'/g, "''")}' ORDER BY table_name;`,
        },
        {
          label: '查看列',
          sql: `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = '${pgSchema.replace(/'/g, "''")}' AND table_name = '${pgTable.replace(/'/g, "''")}' ORDER BY ordinal_position;`,
        },
        { label: '前 50 行', sql: `SELECT * FROM ${quoteIdent(pgSchema)}.${quoteIdent(pgTable)} LIMIT 50;` },
        { label: '行数统计', sql: `SELECT count(*) AS n FROM ${quoteIdent(pgSchema)}.${quoteIdent(pgTable)};` },
        {
          label: '查看索引',
          sql: `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = '${pgSchema.replace(/'/g, "''")}' AND tablename = '${pgTable.replace(/'/g, "''")}' ORDER BY indexname;`,
        },
      ];
    }
    return [
      {
        label: '列出表与视图',
        sql: "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name;",
      },
      { label: '查看对象的建表语句', sql: `SELECT name, sql FROM sqlite_master WHERE name = ${quoteLiteral(table)};` },
      { label: '前 50 行', sql: `SELECT * FROM ${quoteIdent(table)} LIMIT 50;` },
      { label: '行数统计', sql: `SELECT count(*) AS n FROM ${quoteIdent(table)};` },
      {
        label: '查看索引',
        sql: "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY tbl_name, name;",
      },
    ];
  }, [table, target.kind, pgSchema, pgTable]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await api.rpc<RecentQuery[]>('queryHistoryList');
        if (alive) setHistory(Array.isArray(list) ? list : []);
      } catch {
        /* 历史读取失败不阻断 SQL 使用 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [api]);

  const run = async () => {
    const text = sql.trim();
    if (!text) {
      api.toast('SQL 为空');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.rpc<QueryResult>('query', { ...targetParams(target), sql: text, limit: 200, readOnly });
      setResult(res);
      const failed = res.statements.some((item) => item.error);
      if (!failed) {
        try {
          const list = await api.rpc<RecentQuery[]>('queryHistoryAdd', { sql: text });
          setHistory(Array.isArray(list) ? list : []);
        } catch {
          /* 历史写入失败不影响结果 */
        }
      }
      // DDL（建表 / 改结构）不报行数（changes=0），但表列表会变，
// 所以按「有写语句且没报错」判定刷新，不看影响行数。
      if (!readOnly && res.statements.some((item) => item.kind === 'change' && !item.error)) {
        onMutated?.();
      }
    } catch (e) {
      setResult(null);
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const clearHistory = async () => {
    try {
      await api.rpc('queryHistoryClear');
      setHistory([]);
    } catch (e) {
      setError(errText(e));
    }
  };

  const exportStatement = (statement: StatementResult, kind: 'csv' | 'json') => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (kind === 'csv') downloadText(`query-${stamp}.csv`, toCsv(statement), 'text/csv;charset=utf-8');
    else downloadText(`query-${stamp}.json`, JSON.stringify(statement.rows, null, 2), 'application/json');
  };

  return (
    <div className="kvdb-panel kvdb-sql">
      <div className="kvdb-bar">
        <button type="button" className="kvdb-btn kvdb-btn-strong" onClick={() => void run()} disabled={busy}>
          <Icon name="play" size={13} />
          {busy ? '执行中…' : '执行'}
        </button>
        <label className="kvdb-check" title="默认只读事务：写语句会被数据库拒绝">
          <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
          只读执行
        </label>
        <select
          className="kvdb-select"
          value=""
          onChange={(e) => {
            const index = Number(e.target.value);
            const example = examples[index];
            if (example) setSql(example.sql);
          }}
        >
          <option value="">示例…</option>
          {examples.map((example, index) => (
            <option key={example.label} value={index}>
              {example.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="kvdb-btn"
          onClick={() => {
            setSql('');
            setResult(null);
            setError('');
          }}
          disabled={busy}
        >
          <Icon name="eraser" size={13} />
          清空
        </button>
        <span className="kvdb-spacer" />
        {result ? <span className="kvdb-muted">耗时 {result.elapsedMs} ms · {result.statements.length} 条语句</span> : null}
      </div>

      {!readOnly ? <div className="kvdb-note kvdb-note-warn">写模式：语句会直接修改数据库，请确认后再执行。</div> : null}

      <textarea
        className="kvdb-sql-input"
        value={sql}
        spellCheck={false}
        placeholder={'-- 支持多语句，用分号分隔\nSELECT * FROM sqlite_master;'}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            void run();
          }
        }}
      />

      {history.length ? (
        <div className="kvdb-history">
          <span className="kvdb-history-label">最近 SQL</span>
          {history.map((item) => (
            <span className="kvdb-chip" key={`${item.at}-${item.sql}`}>
              <button type="button" className="kvdb-chip-open" title={item.sql} onClick={() => setSql(item.sql)}>
                {oneLine(item.sql, 60)}
              </button>
            </span>
          ))}
          <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => void clearHistory()}>
            <Icon name="eraser" size={12} />
            清空历史
          </button>
        </div>
      ) : null}

      {error ? <div className="kvdb-error">{error}</div> : null}

      <div className="kvdb-results">
        {result && result.statements.length ? (
          result.statements.map((statement, index) => (
            <div className="kvdb-stmt" key={`${index}-${statement.sql}`}>
              <div className="kvdb-stmt-head">
                <span className="kvdb-badge">#{index + 1}</span>
                <code className="kvdb-stmt-sql" title={statement.sql}>
                  {oneLine(statement.sql, 120)}
                </code>
                {statement.error ? <span className="kvdb-stmt-error">{statement.error}</span> : null}
                {!statement.error && statement.kind === 'rows' ? (
                  <span className="kvdb-muted">
                    {statement.rows.length} 行{statement.truncated ? '（已截断）' : ''}
                  </span>
                ) : null}
                {!statement.error && statement.kind === 'change' ? (
                  <span className="kvdb-muted">
                    影响 {statement.changes} 行
                    {statement.lastInsertRowid !== null ? ` · rowid ${statement.lastInsertRowid}` : ''}
                  </span>
                ) : null}
                <span className="kvdb-spacer" />
                {!statement.error && statement.kind === 'rows' ? (
                  <>
                    <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => exportStatement(statement, 'csv')}>
                      <Icon name="download" size={12} />
                      CSV
                    </button>
                    <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => exportStatement(statement, 'json')}>
                      <Icon name="download" size={12} />
                      JSON
                    </button>
                  </>
                ) : null}
              </div>
              {!statement.error && statement.kind === 'rows' && statement.columns.length ? (
                <ResultGrid statement={statement} />
              ) : null}
              {!statement.error && statement.kind === 'change' ? (
                <div className="kvdb-muted kvdb-stmt-ok">语句执行成功</div>
              ) : null}
            </div>
          ))
        ) : (
          <div className="kvdb-empty">{busy ? '执行中…' : '执行 SQL 后在这里查看结果'}</div>
        )}
      </div>
    </div>
  );
}
