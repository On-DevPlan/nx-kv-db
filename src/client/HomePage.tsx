// 入口页（栈的第 1 层）：选一个数据源进去。
//
// 这一页只放高频动作 —— 「打开最近用过的库」与「加一个数据源」。
// 低频动作（登记 / 改 PostgreSQL 连接）去「连接设置」页，别堆在这一页。
//
// 列表口径：上面是筛选框，中间是数据源，**最后一项是「添加」**。
// 展示入口的列表可以拖拽排序（拖拽手柄在行首），顺序存在插件自己的表里。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { Icon } from './icons/index.js';
import { setTarget } from './store.js';
import type { DbKind, PgConnection, RecentTarget } from './types.js';
import { baseName, errText, moveItem, shortPath } from './utils.js';

/** 列表里的一项（sqlite 文件与 postgres 连接混排）。 */
interface Entry {
  key: string;
  kind: DbKind;
  label: string;
  sub: string;
  icon: string;
}

export default function HomePage({ api }: { api: PluginClientApi }) {
  const [recents, setRecents] = useState<RecentTarget[]>([]);
  const [connections, setConnections] = useState<PgConnection[]>([]);
  const [order, setOrder] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [dragKey, setDragKey] = useState('');
  const [overKey, setOverKey] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [recentList, connList, orderList] = await Promise.all([
        api.rpc<RecentTarget[]>('recentsList'),
        api.rpc<PgConnection[]>('connectionsList'),
        api.rpc<string[]>('targetsOrder'),
      ]);
      setRecents(Array.isArray(recentList) ? recentList : []);
      setConnections(Array.isArray(connList) ? connList : []);
      setOrder(Array.isArray(orderList) ? orderList : []);
    } catch (e) {
      setError(errText(e));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 数据源清单：sqlite 最近文件 + 已登记的 postgres 连接。 */
  const entries = useMemo<Entry[]>(() => {
    const list: Entry[] = [];
    for (const item of recents) {
      if (item.kind !== 'sqlite') continue;
      list.push({
        key: item.key,
        kind: 'sqlite',
        label: baseName(item.key) || item.key,
        sub: shortPath(item.key),
        icon: 'file',
      });
    }
    for (const conn of connections) {
      if (conn.deleted) continue;
      list.push({
        key: `pg:${conn.id}`,
        kind: 'postgres',
        label: conn.name,
        sub: `postgres://${conn.user}@${conn.host}:${conn.port}/${conn.database}`,
        icon: 'server',
      });
    }
    // 排序表里的顺序优先；没登记过的按最近打开时间 / 名称排在后面。
    const rank = new Map(order.map((key, index) => [key, index]));
    list.sort((a, b) => {
      const ra = rank.get(a.key);
      const rb = rank.get(b.key);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return a.label.localeCompare(b.label);
    });
    return list;
  }, [recents, connections, order]);

  const shown = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (!keyword) return entries;
    return entries.filter(
      (item) => item.label.toLowerCase().includes(keyword) || item.sub.toLowerCase().includes(keyword),
    );
  }, [entries, filter]);

  const enter = async (entry: Entry) => {
    setBusy(true);
    setError('');
    try {
      const target =
        entry.kind === 'postgres'
          ? { kind: 'postgres' as DbKind, connectionId: entry.key.slice(3), label: entry.label }
          : { kind: 'sqlite' as DbKind, path: entry.key, label: entry.label };
      setTarget(target);
      await api.rpc('recentsAdd', entry.kind === 'postgres' ? { kind: 'postgres', connectionId: target.connectionId } : { kind: 'sqlite', path: entry.key });
      api.navigate('#/plugin/db/database');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const openSqlite = async () => {
    const path = pathInput.trim();
    if (!path) {
      setError('请输入数据库文件的绝对路径');
      return;
    }
    setBusy(true);
    setError('');
    try {
      setTarget({ kind: 'sqlite', path, label: baseName(path) || path });
      await api.rpc('recentsAdd', { kind: 'sqlite', path });
      setPathInput('');
      setAdding(false);
      api.navigate('#/plugin/db/database');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** 拖拽换位：把 dragKey 挪到 overKey 的位置，整份顺序落库。 */
  const dropOn = async (targetKey: string) => {
    setOverKey('');
    if (!dragKey || dragKey === targetKey) {
      setDragKey('');
      return;
    }
    const keys = entries.map((item) => item.key);
    const next = moveItem(keys, keys.indexOf(dragKey), keys.indexOf(targetKey));
    setDragKey('');
    setOrder(next);
    try {
      await api.rpc('targetsReorder', { keys: next });
    } catch (e) {
      setError(errText(e));
    }
  };

  return (
    <div className="kvdb-page kvdb-page-home">
      <div className="kvdb-head">
        <div className="title-block">
          <h2>
            <span className="plug-h2-ico">{api.renderIcon?.('database', 18)}</span>数据库
          </h2>
          <p className="kvdb-sub">选一个数据源进入：SQLite 文件或已登记的 PostgreSQL 连接。</p>
        </div>
        <button type="button" className="kvdb-btn" onClick={() => api.navigate('#/plugin/db/connections')}>
          <Icon name="settings" size={13} />
          连接设置
        </button>
      </div>

      {error ? <div className="kvdb-error">{error}</div> : null}

      <div className="kvdb-list-head">
        <input
          className="kvdb-input kvdb-input-sm"
          value={filter}
          placeholder="筛选数据源"
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="kvdb-muted">{shown.length} / {entries.length}</span>
      </div>

      <div className="kvdb-list">
        {shown.map((entry) => (
          <div
            key={entry.key}
            className={`kvdb-row${overKey === entry.key ? ' is-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOverKey(entry.key);
            }}
            onDragLeave={() => setOverKey((key) => (key === entry.key ? '' : key))}
            onDrop={(e) => {
              e.preventDefault();
              void dropOn(entry.key);
            }}
          >
            <span
              className="kvdb-grip"
              draggable
              title="拖拽排序"
              onDragStart={(e) => {
                setDragKey(entry.key);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', entry.key);
              }}
              onDragEnd={() => {
                setDragKey('');
                setOverKey('');
              }}
            >
              <Icon name="grip" size={14} />
            </span>
            <button type="button" className="kvdb-row-main" onClick={() => void enter(entry)} disabled={busy}>
              <span className={`kvdb-row-icon ${entry.kind}`}>
                <Icon name={entry.icon} size={15} />
              </span>
              <span className="kvdb-row-text">
                <span className="kvdb-row-title">{entry.label}</span>
                <span className="kvdb-row-sub">{entry.sub}</span>
              </span>
            </button>
            <span className="kvdb-row-kind">{entry.kind === 'postgres' ? 'PostgreSQL' : 'SQLite'}</span>
            <button
              type="button"
              className="kvdb-icon-btn"
              title="进入"
              aria-label="进入"
              onClick={() => void enter(entry)}
              disabled={busy}
            >
              <Icon name="chevron-right" size={15} />
            </button>
          </div>
        ))}

        {!shown.length ? <div className="kvdb-muted kvdb-list-empty">没有匹配的数据源</div> : null}
      </div>

      {/* 列表末位恒是「添加」——放在滚动区外，条目再多也看得见 */}
      <div className="kvdb-row kvdb-row-add kvdb-list-add">
        <span className="kvdb-grip" aria-hidden="true" />
        <button type="button" className="kvdb-row-main" onClick={() => setAdding((v) => !v)}>
          <span className="kvdb-row-icon">
            <Icon name="plus" size={15} />
          </span>
          <span className="kvdb-row-text">
            <span className="kvdb-row-title">添加数据源</span>
            <span className="kvdb-row-sub">打开本机 SQLite 文件，或登记 PostgreSQL 连接</span>
          </span>
        </button>
      </div>

      {adding ? (
        <div className="kvdb-panel-block">
          <div className="kvdb-bar">
            <input
              className="kvdb-input"
              value={pathInput}
              spellCheck={false}
              placeholder="SQLite 文件绝对路径，例如 D:\data\app.db"
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void openSqlite();
              }}
            />
            <button type="button" className="kvdb-btn" onClick={() => void openSqlite()} disabled={busy}>
              打开
            </button>
            <span className="kvdb-spacer" />
            <button type="button" className="kvdb-btn" onClick={() => api.navigate('#/plugin/db/connections')}>
              登记 PostgreSQL 连接
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
