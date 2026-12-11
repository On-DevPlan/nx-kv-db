// 结构 tab：DDL / 列 / 索引 / 外键。
import { useEffect, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import type { DbTargetRef, TableInfo, TableStructure } from './types.js';
import { errText, targetParams } from './utils.js';

interface StructureTabProps {
  api: PluginClientApi;
  target: DbTargetRef;
  table: TableInfo;
}

export default function StructureTab({ api, target, table }: StructureTabProps) {
  const [structure, setStructure] = useState<TableStructure | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setStructure(null);
    setError('');
    void (async () => {
      try {
        const res = await api.rpc<TableStructure>('structure', { ...targetParams(target), table: table.name });
        if (alive) setStructure(res);
      } catch (e) {
        if (alive) setError(errText(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, target, table.name]);

  if (error) return <div className="kvdb-error">{error}</div>;
  if (!structure) return <div className="kvdb-empty">加载结构…</div>;

  return (
    <div className="kvdb-structure">
      <section className="kvdb-sec">
        <h4 className="kvdb-sec-title">
          DDL <span className="kvdb-badge">{structure.type === 'table' ? '表' : '视图'}</span>
        </h4>
        <pre className="kvdb-code">{structure.sql || '（视图没有 DDL）'}</pre>
      </section>

      <section className="kvdb-sec">
        <h4 className="kvdb-sec-title">列 · {structure.columns.length}</h4>
        <table className="kvdb-tbl">
          <thead>
            <tr>
              <th>#</th>
              <th>名称</th>
              <th>类型</th>
              <th>非空</th>
              <th>主键</th>
              <th>默认值</th>
            </tr>
          </thead>
          <tbody>
            {structure.columns.map((column) => (
              <tr key={column.cid}>
                <td className="kvdb-num">{column.cid}</td>
                <td><code>{column.name}</code></td>
                <td>{column.type || '—'}</td>
                <td>{column.notNull ? '是' : ''}</td>
                <td>{column.pk ? '是' : ''}</td>
                <td>{column.defaultValue === null || column.defaultValue === undefined ? '—' : <code>{String(column.defaultValue)}</code>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="kvdb-sec">
        <h4 className="kvdb-sec-title">索引 · {structure.indexes.length}</h4>
        {structure.indexes.length ? (
          <table className="kvdb-tbl">
            <thead>
              <tr>
                <th>名称</th>
                <th>唯一</th>
                <th>列</th>
                <th>SQL</th>
              </tr>
            </thead>
            <tbody>
              {structure.indexes.map((index) => (
                <tr key={index.name}>
                  <td><code>{index.name}</code></td>
                  <td>{index.unique ? '是' : ''}</td>
                  <td>{index.columns.join(', ')}</td>
                  <td className="kvdb-sql-cell"><code>{index.sql || '—'}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="kvdb-muted">没有索引</div>
        )}
      </section>

      <section className="kvdb-sec">
        <h4 className="kvdb-sec-title">外键 · {structure.foreignKeys.length}</h4>
        {structure.foreignKeys.length ? (
          <table className="kvdb-tbl">
            <thead>
              <tr>
                <th>本表列</th>
                <th>引用表</th>
                <th>引用列</th>
                <th>ON UPDATE</th>
                <th>ON DELETE</th>
              </tr>
            </thead>
            <tbody>
              {structure.foreignKeys.map((fk, index) => (
                <tr key={`${fk.from}-${fk.table}-${fk.to}-${index}`}>
                  <td><code>{fk.from}</code></td>
                  <td><code>{fk.table}</code></td>
                  <td><code>{fk.to}</code></td>
                  <td>{fk.onUpdate || 'NO ACTION'}</td>
                  <td>{fk.onDelete || 'NO ACTION'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="kvdb-muted">没有外键</div>
        )}
      </section>
    </div>
  );
}
