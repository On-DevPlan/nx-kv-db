// 连接设置页（栈的第 2 层，与工作台并列；低频）：登记 / 改 / 删 PostgreSQL 连接。
//
// 高频动作（打开库、浏览数据）在入口页与工作台页，这里只放「不想天天点的」的事。
// 列表口径：筛选框 → 连接列表 → **末位是「添加」**；行首有拖拽手柄（可排序）。
// 删除不反复确认：软删进回收箱，顶部给「撤回」。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { Icon } from './icons/index.js';
import type { PgConnection, PgConnectionForm } from './types.js';
import { errText, moveItem } from './utils.js';

const EMPTY_FORM: PgConnectionForm = {
  name: '',
  host: '127.0.0.1',
  port: 5432,
  user: 'postgres',
  password: '',
  passwordEnv: '',
  database: '',
  schema: 'public',
  ssl: false,
};

export default function ConnectionsPage({ api }: { api: PluginClientApi }) {
  const [connections, setConnections] = useState<PgConnection[]>([]);
  const [trash, setTrash] = useState<PgConnection[]>([]);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState<PgConnectionForm | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragKey, setDragKey] = useState('');
  const [overKey, setOverKey] = useState('');
  const [lastRemoved, setLastRemoved] = useState<PgConnection | null>(null);
  /** 彻底删除不可撤回：先点一次进入待确认态，再点才真删。 */
  const [confirmPurgeId, setConfirmPurgeId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError('');
    setConfirmPurgeId(null);
    try {
      const [list, trashed] = await Promise.all([
        api.rpc<PgConnection[]>('connectionsList'),
        api.rpc<PgConnection[]>('connectionsTrash'),
      ]);
      setConnections(Array.isArray(list) ? list : []);
      setTrash(Array.isArray(trashed) ? trashed : []);
    } catch (e) {
      setError(errText(e));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (!keyword) return connections;
    return connections.filter(
      (item) =>
        item.name.toLowerCase().includes(keyword) ||
        item.host.toLowerCase().includes(keyword) ||
        item.database.toLowerCase().includes(keyword),
    );
  }, [connections, filter]);

  const patch = (next: Partial<PgConnectionForm>) => setForm((prev) => (prev ? { ...prev, ...next } : prev));

  const saveForm = async () => {
    if (!form) return;
    setBusy(true);
    setError('');
    try {
      if (form.id) {
        await api.rpc('connectionsUpdate', {
          id: form.id,
          name: form.name,
          host: form.host,
          port: form.port,
          user: form.user,
          // 口令留空 = 不改：空串不发，服务端只在收到 undefined 时保留原值。
          ...(form.password ? { password: form.password } : {}),
          passwordEnv: form.passwordEnv,
          database: form.database,
          schema: form.schema,
          ssl: form.ssl,
        });
        api.toast('连接已更新');
      } else {
        await api.rpc('connectionsAdd', {
          name: form.name,
          host: form.host,
          port: form.port,
          user: form.user,
          password: form.password,
          passwordEnv: form.passwordEnv,
          database: form.database,
          schema: form.schema,
          ssl: form.ssl,
        });
        api.toast('连接已登记');
      }
      setForm(null);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const testForm = async () => {
    if (!form) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.rpc<{ ok: boolean; message: string }>('connectionsTest', {
        id: form.id,
        host: form.host,
        port: form.port,
        user: form.user,
        password: form.password,
        passwordEnv: form.passwordEnv,
        database: form.database,
        schema: form.schema,
        ssl: form.ssl,
      });
      setNotice(res?.ok ? `连接成功：${res.message}` : `连接失败：${res?.message || '未知错误'}`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** 软删 → 回收箱；顶部给「撤回」。 */
  const remove = async (item: PgConnection) => {
    setBusy(true);
    setError('');
    try {
      await api.rpc('connectionsRemove', { id: item.id });
      setLastRemoved(item);
      setNotice(`已删除连接「${item.name}」`);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const undoRemove = async (item: PgConnection) => {
    setBusy(true);
    try {
      await api.rpc('connectionsRestore', { id: item.id });
      setLastRemoved(null);
      setNotice('');
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const purge = async (item: PgConnection) => {
    setBusy(true);
    setConfirmPurgeId(null);
    try {
      await api.rpc('connectionsPurge', { id: item.id });
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /**
   * 拖拽换位。
   *
   * 写的是连接表自己的 sort_order（connectionsList 按它排），不是入口页那份
   * kvdb_target_order —— 两处顺序互不干扰：设置页只管连接之间的先后。
   */
  const dropOn = async (targetId: string) => {
    setOverKey('');
    if (!dragKey || dragKey === targetId) {
      setDragKey('');
      return;
    }
    const ids = connections.map((item) => item.id);
    const next = moveItem(ids, ids.indexOf(dragKey), ids.indexOf(targetId));
    setDragKey('');
    const previous = connections;
    setConnections(next.map((id) => previous.find((item) => item.id === id)!).filter(Boolean));
    try {
      const list = await api.rpc<PgConnection[]>('connectionsReorder', { ids: next });
      if (Array.isArray(list)) setConnections(list);
    } catch (e) {
      setError(errText(e));
      await load();
    }
  };

  const startEdit = (item: PgConnection) => {
    setNotice('');
    setForm({
      id: item.id,
      name: item.name,
      host: item.host,
      port: item.port,
      user: item.user,
      password: '',
      passwordEnv: item.passwordEnv,
      database: item.database,
      schema: item.schema,
      ssl: item.ssl,
    });
  };

  return (
    <div className="kvdb-page kvdb-page-settings">
      <div className="kvdb-head">
        <div className="title-block">
          <h2>
            <span className="plug-h2-ico">{api.renderIcon?.('database', 18)}</span>连接设置
          </h2>
          <p className="kvdb-sub">
            登记 PostgreSQL 连接（低频操作）。口令只留在插件自己的库里，不回传到界面。
          </p>
        </div>
        <button type="button" className="kvdb-btn" onClick={() => api.navigate('#/plugin/db/home')}>
          <Icon name="back" size={13} />
          回入口页
        </button>
      </div>

      {error ? <div className="kvdb-error">{error}</div> : null}
      {notice ? (
        <div className="kvdb-notice-bar">
          <span className="kvdb-muted">{notice}</span>
          <span className="kvdb-spacer" />
          {lastRemoved ? (
            <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => void undoRemove(lastRemoved)} disabled={busy}>
              <Icon name="undo" size={12} />
              撤回
            </button>
          ) : null}
          <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => setNotice('')}>
            知道了
          </button>
        </div>
      ) : null}

      <div className="kvdb-list-head">
        <input
          className="kvdb-input kvdb-input-sm"
          value={filter}
          placeholder="筛选连接"
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="kvdb-muted">{shown.length} / {connections.length}</span>
      </div>

      <div className="kvdb-list">
        {shown.map((item) => (
          <div
            key={item.id}
            className={`kvdb-row${overKey === item.id ? ' is-over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOverKey(item.id);
            }}
            onDragLeave={() => setOverKey((key) => (key === item.id ? '' : key))}
            onDrop={(e) => {
              e.preventDefault();
              void dropOn(item.id);
            }}
          >
            <span
              className="kvdb-grip"
              draggable
              title="拖拽排序"
              onDragStart={(e) => {
                setDragKey(item.id);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', item.id);
              }}
              onDragEnd={() => {
                setDragKey('');
                setOverKey('');
              }}
            >
              <Icon name="grip" size={14} />
            </span>
            <button type="button" className="kvdb-row-main" onClick={() => startEdit(item)}>
              <span className="kvdb-row-icon postgres">
                <Icon name="server" size={15} />
              </span>
              <span className="kvdb-row-text">
                <span className="kvdb-row-title">{item.name}</span>
                <span className="kvdb-row-sub">
                  postgres://{item.user}@{item.host}:{item.port}/{item.database} · schema {item.schema}
                  {item.passwordKind === 'env' ? ` · 口令取自 $${item.passwordEnv}` : ''}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="kvdb-icon-btn"
              title="编辑"
              aria-label="编辑"
              onClick={() => startEdit(item)}
            >
              <Icon name="edit" size={15} />
            </button>
            <button
              type="button"
              className="kvdb-icon-btn"
              title="删除（进回收箱，可撤回）"
              aria-label="删除"
              onClick={() => void remove(item)}
              disabled={busy}
            >
              <Icon name="trash" size={15} />
            </button>
          </div>
        ))}

        {!shown.length ? <div className="kvdb-muted kvdb-list-empty">还没有登记连接</div> : null}
      </div>

      {/* 列表末位恒是「添加」——放在滚动区外，条目再多也看得见 */}
      <div className="kvdb-row kvdb-row-add kvdb-list-add">
        <span className="kvdb-grip" aria-hidden="true" />
        <button type="button" className="kvdb-row-main" onClick={() => { setNotice(''); setForm({ ...EMPTY_FORM }); }}>
          <span className="kvdb-row-icon">
            <Icon name="plus" size={15} />
          </span>
          <span className="kvdb-row-text">
            <span className="kvdb-row-title">添加连接</span>
            <span className="kvdb-row-sub">登记一个 PostgreSQL 服务</span>
          </span>
        </button>
      </div>

      {form ? (
        <div className="kvdb-panel-block">
          <div className="kvdb-form">
            <label className="kvdb-field">
              <span>名称</span>
              <input className="kvdb-input kvdb-input-sm" value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder="例如 生产主库" />
            </label>
            <label className="kvdb-field">
              <span>主机</span>
              <input className="kvdb-input kvdb-input-sm" value={form.host} onChange={(e) => patch({ host: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>端口</span>
              <input className="kvdb-input kvdb-input-sm" type="number" value={form.port} onChange={(e) => patch({ port: Number(e.target.value) || 5432 })} />
            </label>
            <label className="kvdb-field">
              <span>用户</span>
              <input className="kvdb-input kvdb-input-sm" value={form.user} onChange={(e) => patch({ user: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>数据库</span>
              <input className="kvdb-input kvdb-input-sm" value={form.database} onChange={(e) => patch({ database: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>schema</span>
              <input className="kvdb-input kvdb-input-sm" value={form.schema} onChange={(e) => patch({ schema: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>口令</span>
              <input
                className="kvdb-input kvdb-input-sm"
                type="password"
                value={form.password}
                placeholder={form.id ? '留空 = 不改' : ''}
                onChange={(e) => patch({ password: e.target.value })}
              />
            </label>
            <label className="kvdb-field">
              <span>口令环境变量</span>
              <input
                className="kvdb-input kvdb-input-sm"
                value={form.passwordEnv}
                placeholder="PGPASSWORD（填了就优先用它）"
                onChange={(e) => patch({ passwordEnv: e.target.value })}
              />
            </label>
            <label className="kvdb-check kvdb-field">
              <input type="checkbox" checked={form.ssl} onChange={(e) => patch({ ssl: e.target.checked })} />
              用 SSL
            </label>
          </div>
          <div className="kvdb-bar">
            <button type="button" className="kvdb-btn" onClick={() => void testForm()} disabled={busy}>
              <Icon name="link" size={13} />
              测试连接
            </button>
            <button type="button" className="kvdb-btn" onClick={() => void saveForm()} disabled={busy}>
              <Icon name="save" size={13} />
              保存
            </button>
            <button type="button" className="kvdb-btn" onClick={() => setForm(null)} disabled={busy}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      <section className="kvdb-sec">
        <h4 className="kvdb-sec-title">
          <Icon name="trash-bin" size={14} />
          回收箱 · {trash.length}
        </h4>
        {trash.length ? (
          trash.map((item) => (
            <div key={item.id} className="kvdb-row kvdb-row-trash">
              <span className="kvdb-grip" aria-hidden="true" />
              <span className="kvdb-row-main">
                <span className="kvdb-row-icon">
                  <Icon name="server" size={15} />
                </span>
                <span className="kvdb-row-text">
                  <span className="kvdb-row-title">{item.name}</span>
                  <span className="kvdb-row-sub">
                    postgres://{item.user}@{item.host}:{item.port}/{item.database}
                  </span>
                </span>
              </span>
              <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => void undoRemove(item)} disabled={busy}>
                <Icon name="undo" size={12} />
                撤回
              </button>
              {confirmPurgeId === item.id ? (
                <button
                  type="button"
                  className="kvdb-btn kvdb-btn-sm"
                  title="再点一次就永久删除，不可撤回"
                  onClick={() => void purge(item)}
                  disabled={busy}
                >
                  <Icon name="alert" size={12} />
                  确认彻底删除
                </button>
              ) : (
                <button
                  type="button"
                  className="kvdb-icon-btn"
                  title="彻底删除（不可撤回）"
                  aria-label="彻底删除"
                  onClick={() => setConfirmPurgeId(item.id)}
                  disabled={busy}
                >
                  <Icon name="trash" size={15} />
                </button>
              )}
            </div>
          ))
        ) : (
          <div className="kvdb-muted">回收箱是空的</div>
        )}
      </section>
    </div>
  );
}
