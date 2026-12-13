// 工作台（栈的第 2 层，与连接设置并列）：某个数据源里的表 / 视图浏览 + 数据 / 结构 / SQL。
//
// 高频动作都在这一页；从入口页进来才有「当前数据源」，没有就提示回入口页。
// 左右两栏之间有拽线：可操作的区块要能拖宽窄。
// 左侧表列表的顺序由服务端 schema 决定，不是用户排的，所以这里不设拖拽把手。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { Icon } from './icons/index.js';
import { useTarget } from './store.js';
import DataTab from './DataTab.js';
import StructureTab from './StructureTab.js';
import SqlTab from './SqlTab.js';
import type { DbOverview, QueryResult, TableInfo } from './types.js';
import { errText, prettyBytes, targetParams } from './utils.js';

type TabKey = 'data' | 'structure' | 'sql';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'data', label: '数据' },
  { key: 'structure', label: '结构' },
  { key: 'sql', label: 'SQL' },
];

const SIDE_MIN = 180;
const SIDE_MAX = 520;
/** 打开概览的 RPC 超时（毫秒）：宿主默认 30s，大库概览要更久。 */
const OPEN_TIMEOUT_MS = 120_000;

export default function DatabasePage({ api }: { api: PluginClientApi }) {
  const target = useTarget();
  const [overview, setOverview] = useState<DbOverview | null>(null);
  const [selectedName, setSelectedName] = useState('');
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<TabKey>('data');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sideWidth, setSideWidth] = useState(240);

  // SQL 状态放在外层：切换 tab 不丢输入与结果。
  const [sqlText, setSqlText] = useState('');
  const [sqlReadOnly, setSqlReadOnly] = useState(true);
  const [sqlResult, setSqlResult] = useState<QueryResult | null>(null);

  const params = useMemo(() => (target ? targetParams(target) : null), [target]);

  /**
   * 打开概览。
   *
   * 宿主对插件 RPC 默认 30s 超时；概览在大库上（几千张表要统计行数）可能更久，
   * 所以这里显式放宽 —— 宿主的 rpc 第三个参数就是 timeoutMs（SDK 的类型没写它）。
   */
  const rpcOverview = useCallback(
    (p: Record<string, string>) =>
      (
        api.rpc as unknown as (
          method: string,
          params: unknown,
          opts?: { timeoutMs?: number },
        ) => Promise<DbOverview>
      )('open', p, { timeoutMs: OPEN_TIMEOUT_MS }),
    [api],
  );

  const open = useCallback(async () => {
    if (!params) return;
    setBusy(true);
    setError('');
    try {
      const data = await rpcOverview(params);
      const first = data.tables[0] ?? data.views[0] ?? null;
      setOverview(data);
      setSelectedName(first ? first.name : '');
      setTab('data');
      setSqlResult(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, [rpcOverview, params]);

  useEffect(() => {
    if (!target) return;
    setOverview(null);
    setFilter('');
    void open();
  }, [target, open]);

  const refreshOverview = useCallback(async () => {
    if (!params) return;
    try {
      const data = await rpcOverview(params);
      setOverview(data);
      const all = [...data.tables, ...data.views];
      if (!all.some((table) => table.name === selectedName)) {
        const first = data.tables[0] ?? data.views[0] ?? null;
        setSelectedName(first ? first.name : '');
      }
    } catch (e) {
      setError(errText(e));
    }
  }, [rpcOverview, params, selectedName]);

  const tables = useMemo<TableInfo[]>(() => (overview ? [...overview.tables, ...overview.views] : []), [overview]);
  const selected = useMemo(() => tables.find((table) => table.name === selectedName) ?? null, [tables, selectedName]);
  const shown = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (!keyword) return tables;
    return tables.filter((table) => table.name.toLowerCase().includes(keyword));
  }, [tables, filter]);

  // 还在加载：别把「还没加载完」说成「没有匹配的表 / 视图」。
  // 远程库打开要几百毫秒到十几秒，这中间用户看到的就是这句话。
  const loading = busy && !overview;
  /** 侧栏空状态的一句话：区分「在加载」「打不开」「这个 schema 真的没表」「筛选没命中」。 */
  const emptyText = loading
    ? '正在加载表 / 视图…'
    : !overview
      ? error
        ? '打开失败，看上面的提示'
        : '没有表 / 视图'
      : tables.length === 0
        ? `schema「${overview.schema || 'public'}」里没有表 / 视图`
        : '没有匹配的表 / 视图';

  // 拽线：拖动分隔条改左栏宽度。
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const box = layoutRef.current?.getBoundingClientRect();
      if (!box) return;
      const width = ev.clientX - box.left;
      setSideWidth(Math.max(SIDE_MIN, Math.min(SIDE_MAX, width)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('kvdb-dragging');
    };
    document.body.classList.add('kvdb-dragging');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  if (!target) {
    return (
      <div className="kvdb-page">
        <div className="kvdb-head">
          <div className="title-block">
            <h2>
              <span className="plug-h2-ico">{api.renderIcon?.('database', 18)}</span>数据库
            </h2>
            <p className="kvdb-sub">还没有选数据源。</p>
          </div>
        </div>
        <div className="kvdb-empty">
          <button type="button" className="kvdb-btn" onClick={() => api.navigate('#/plugin/db/home')}>
            <Icon name="back" size={13} />
            回入口页选一个
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="kvdb-page">
      <div className="kvdb-head">
        <div className="title-block">
          <h2>
            <span className="plug-h2-ico">{api.renderIcon?.('database', 18)}</span>
            {target.label || overview?.target || '数据库'}
          </h2>
          <p className="kvdb-sub">
            <button type="button" className="kvdb-link-btn" onClick={() => api.navigate('#/plugin/db/home')}>
              <Icon name="back" size={12} />
              入口页
            </button>
            <span className="kvdb-dot" />
            {target.kind === 'postgres' ? 'PostgreSQL' : 'SQLite'}
            {overview ? (
              <>
                <span className="kvdb-dot" />
                {overview.tables.length} 表 · {overview.views.length} 视图
                {overview.kind === 'sqlite' ? (
                  <>
                    <span className="kvdb-dot" />
                    {prettyBytes(overview.size)}
                  </>
                ) : overview.schema ? (
                  <>
                    <span className="kvdb-dot" />
                    schema {overview.schema}
                  </>
                ) : null}
              </>
            ) : loading ? (
              <>
                <span className="kvdb-dot" />
                正在加载…
              </>
            ) : null}
          </p>
        </div>
        <button type="button" className="kvdb-btn" onClick={() => void refreshOverview()} disabled={busy}>
          <Icon name="refresh" size={13} />
          刷新
        </button>
      </div>

      {error ? <div className="kvdb-error">{error}</div> : null}

      <div className="kvdb-layout" ref={layoutRef} style={{ gridTemplateColumns: `${sideWidth}px 6px minmax(0, 1fr)` }}>
        <aside className="kvdb-side">
          <div className="kvdb-side-head">
            <input
              className="kvdb-input kvdb-input-sm"
              value={filter}
              placeholder="筛选表 / 视图"
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <div className="kvdb-side-list">
            {shown.map((table) => (
              <button
                type="button"
                key={`${table.type}:${table.name}`}
                className={`kvdb-table-row${table.name === selectedName ? ' is-active' : ''}`}
                title={`${table.name} · ${table.count} 行`}
                onClick={() => {
                  setSelectedName(table.name);
                  setTab('data');
                }}
              >
                <span className={`kvdb-table-type ${table.type}`}>{table.type === 'table' ? '表' : '视图'}</span>
                <span className="kvdb-table-text">{table.name}</span>
                <span className="kvdb-table-count">{table.count.toLocaleString()}</span>
              </button>
            ))}
            {!shown.length ? <div className="kvdb-muted kvdb-side-empty">{emptyText}</div> : null}
            {/* 列表末位恒是「添加」——这里加的是新表 */}
            <button
              type="button"
              className="kvdb-table-row kvdb-table-row-add"
              title="用 SQL 建一张新表"
              onClick={() => {
                setSqlText(
                  target.kind === 'postgres'
                    ? 'CREATE TABLE new_table (\n  id bigserial PRIMARY KEY,\n  name text NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now()\n);'
                    : 'CREATE TABLE new_table (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL,\n  created_at TEXT\n);',
                );
                setSqlResult(null);
                setTab('sql');
              }}
            >
              <span className="kvdb-table-type">表</span>
              <span className="kvdb-table-text">新建表（SQL）</span>
            </button>
          </div>
        </aside>

        {/* 拽线：分隔条可拖 */}
        <div
          className="kvdb-splitter"
          role="separator"
          aria-orientation="vertical"
          title="拖拽改宽度"
          onMouseDown={startDrag}
        />

        <section className="kvdb-main">
          <div className="kvdb-tabs">
            {TABS.map((item) => (
              <button
                type="button"
                key={item.key}
                className={`kvdb-tab${tab === item.key ? ' is-active' : ''}`}
                onClick={() => setTab(item.key)}
              >
                {item.label}
              </button>
            ))}
            <span className="kvdb-spacer" />
            {selected ? (
              <span className="kvdb-muted">
                {selected.name} · {selected.count.toLocaleString()} 行
              </span>
            ) : null}
          </div>

          <div className="kvdb-tab-body">
            {tab === 'sql' ? (
              /* SQL 页不依赖选中表：库里一张表都没有时也要能建表 */
              <SqlTab
                api={api}
                target={target}
                tableName={selected?.name ?? ''}
                sql={sqlText}
                setSql={setSqlText}
                readOnly={sqlReadOnly}
                setReadOnly={setSqlReadOnly}
                result={sqlResult}
                setResult={setSqlResult}
                onMutated={() => void refreshOverview()}
              />
            ) : !selected ? (
              <div className="kvdb-empty">{loading ? '正在打开数据库…' : '选择左侧的表或视图'}</div>
            ) : tab === 'data' ? (
              <DataTab
                key={`data:${selected.name}`}
                api={api}
                target={target}
                table={selected}
                onMutated={() => void refreshOverview()}
              />
            ) : (
              <StructureTab key={`structure:${selected.name}`} api={api} target={target} table={selected} />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
