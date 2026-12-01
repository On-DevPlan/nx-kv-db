// 数据库插件主页：路径栏 + 最近文件 + 左侧表/视图 + 右侧 数据 / 结构 / SQL。
// 全屏按钮由宿主根据 pages.home.fullscreen 提供，这里只负责内容布局。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import DataTab from './DataTab.js';
import StructureTab from './StructureTab.js';
import SqlTab from './SqlTab.js';
import type { DbOverview, QueryResult, RecentFile, TableInfo } from './types.js';
import { errText, prettyBytes, shortPath } from './utils.js';

type TabKey = 'data' | 'structure' | 'sql';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'data', label: '数据' },
  { key: 'structure', label: '结构' },
  { key: 'sql', label: 'SQL' },
];

export default function DbHome({ api }: { api: PluginClientApi }) {
  const [pathInput, setPathInput] = useState('');
  const [overview, setOverview] = useState<DbOverview | null>(null);
  const [selectedName, setSelectedName] = useState('');
  const [recents, setRecents] = useState<RecentFile[]>([]);
  const [defaultPath, setDefaultPath] = useState('');
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<TabKey>('data');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // SQL 状态放在外层：切换 tab 不丢输入与结果。
  const [sqlText, setSqlText] = useState('');
  const [sqlReadOnly, setSqlReadOnly] = useState(true);
  const [sqlResult, setSqlResult] = useState<QueryResult | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [appPath, list] = await Promise.all([
          api.rpc<string>('defaultPath'),
          api.rpc<RecentFile[]>('recentsList'),
        ]);
        if (!alive) return;
        const appDb = String(appPath || '');
        setDefaultPath(appDb);
        setPathInput((prev) => prev || appDb);
        setRecents(Array.isArray(list) ? list : []);
      } catch (e) {
        if (alive) setError(errText(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [api]);

  const openAt = useCallback(
    async (target: string) => {
      const value = String(target || '').trim();
      if (!value) {
        setError('请输入数据库文件的绝对路径');
        return;
      }
      setBusy(true);
      setError('');
      try {
        const data = await api.rpc<DbOverview>('open', { path: value });
        const first = data.tables[0] ?? data.views[0] ?? null;
        setOverview(data);
        setPathInput(data.path);
        setSelectedName(first ? first.name : '');
        setTab('data');
        setSqlResult(null);
        const list = await api.rpc<RecentFile[]>('recentsAdd', { path: data.path });
        setRecents(Array.isArray(list) ? list : []);
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    [api],
  );

  const refreshOverview = useCallback(async () => {
    if (!overview) return;
    try {
      const data = await api.rpc<DbOverview>('open', { path: overview.path });
      setOverview(data);
      const all = [...data.tables, ...data.views];
      if (!all.some((table) => table.name === selectedName)) {
        const first = data.tables[0] ?? data.views[0] ?? null;
        setSelectedName(first ? first.name : '');
      }
    } catch (e) {
      setError(errText(e));
    }
  }, [api, overview, selectedName]);

  const removeRecent = async (path: string) => {
    try {
      const list = await api.rpc<RecentFile[]>('recentsRemove', { path });
      setRecents(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(errText(e));
    }
  };

  const tables = useMemo<TableInfo[]>(() => (overview ? [...overview.tables, ...overview.views] : []), [overview]);
  const selected = useMemo(() => tables.find((table) => table.name === selectedName) ?? null, [tables, selectedName]);
  const shown = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (!keyword) return tables;
    return tables.filter((table) => table.name.toLowerCase().includes(keyword));
  }, [tables, filter]);

  return (
    <div className="kvdb-page">
      {/* 页头沿用宿主的页框口径（图标 + 标题 + 说明），与目录批注 / 技能引用两个设置页对齐（#225） */}
      <div className="kvdb-head">
        <div className="title-block">
          <h2>
            <span className="plug-h2-ico">{api.renderIcon?.('database', 18)}</span>数据库管理
          </h2>
          <p className="kvdb-sub">浏览 / 编辑本机 SQLite 库：数据网格、结构与 SQL。</p>
        </div>
      </div>

      <div className="kvdb-topbar">
        <input
          className="kvdb-input"
          value={pathInput}
          spellCheck={false}
          placeholder="SQLite 文件绝对路径，例如 D:\data\app.db"
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void openAt(pathInput);
          }}
        />
        <button type="button" className="kvdb-btn kvdb-btn-primary" onClick={() => void openAt(pathInput)} disabled={busy}>
          {busy ? '打开中…' : '打开'}
        </button>
        <button
          type="button"
          className="kvdb-btn"
          onClick={() => void openAt(defaultPath)}
          disabled={busy || !defaultPath}
          title={defaultPath ? `打开 ${defaultPath}` : '当前应用库路径不可用'}
        >
          打开当前应用库
        </button>
      </div>

      {recents.length ? (
        <div className="kvdb-recents">
          <span className="kvdb-recents-label">最近</span>
          {recents.map((item) => (
            <span className="kvdb-chip" key={item.path}>
              <button type="button" className="kvdb-chip-open" title={item.path} onClick={() => void openAt(item.path)}>
                {shortPath(item.path)}
              </button>
              <button type="button" className="kvdb-chip-x" title="从最近移除" onClick={() => void removeRecent(item.path)}>
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {error ? <div className="kvdb-error">{error}</div> : null}

      {!overview ? (
        <div className="kvdb-welcome">
          <h3 className="kvdb-welcome-title">浏览本机 SQLite 数据库</h3>
          <p className="kvdb-muted">
            输入数据库文件的绝对路径后点击「打开」，或直接打开当前应用库。路径必须是绝对路径，且文件头需要是 SQLite 3。
          </p>
          <ul className="kvdb-welcome-list">
            <li>数据：AG Grid 行内编辑，普通 rowid 表可增删改；视图与 WITHOUT ROWID 表只读。</li>
            <li>结构：DDL、列、索引与外键。</li>
            <li>SQL：多语句、多结果集，默认只读执行；结果可导出 CSV / JSON。</li>
          </ul>
        </div>
      ) : (
        <>
          <div className="kvdb-overview">
            <span className="kvdb-file" title={overview.path}>
              {overview.path}
            </span>
            <span className="kvdb-badge">{overview.tables.length} 表</span>
            <span className="kvdb-badge">{overview.views.length} 视图</span>
            <span className="kvdb-muted">{prettyBytes(overview.size)}</span>
            <span className="kvdb-muted">user_version {overview.userVersion}</span>
            <span className="kvdb-spacer" />
            <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => void refreshOverview()}>
              刷新概览
            </button>
          </div>

          <div className="kvdb-layout">
            <aside className="kvdb-side">
              <div className="kvdb-side-head">
                <input
                  className="kvdb-input kvdb-input-sm"
                  value={filter}
                  placeholder="搜索表 / 视图"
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
                {!shown.length ? <div className="kvdb-muted kvdb-side-empty">没有匹配的表 / 视图</div> : null}
              </div>
            </aside>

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
                  <SqlTab
                    api={api}
                    dbPath={overview.path}
                    tableName={selected ? selected.name : ''}
                    sql={sqlText}
                    setSql={setSqlText}
                    readOnly={sqlReadOnly}
                    setReadOnly={setSqlReadOnly}
                    result={sqlResult}
                    setResult={setSqlResult}
                    onMutated={() => void refreshOverview()}
                  />
                ) : !selected ? (
                  <div className="kvdb-empty">选择左侧的表或视图</div>
                ) : tab === 'data' ? (
                  <DataTab key={`data:${selected.name}`} api={api} dbPath={overview.path} table={selected} />
                ) : (
                  <StructureTab key={`structure:${selected.name}`} api={api} dbPath={overview.path} table={selected} />
                )}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
