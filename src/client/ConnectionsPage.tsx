// 连接设置页（栈的第 2 层，与工作台并列；低频）：登记 / 改 / 删 PostgreSQL 连接。
//
// 高频动作（打开库、浏览数据）在入口页与工作台页，这里只放「不想天天点的」的事。
// 列表口径：筛选框 → 连接列表 → **末位是「添加」**；行首有拖拽手柄（可排序）。
// 删除不反复确认：软删进回收箱，顶部给「撤回」。
//
// 两种填法：逐字段填，或直接粘一条连接串（GoFrame 原样的 用户:口令@tcp(主机:端口)/库名、
// pgsql:… / postgres://…）。
// 连接串在场时它是连接参数的唯一真相，下面的字段变成只读预览；schema 例外 ——
// 它是插件自己的概念（列哪些表），始终可以单独改。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PluginClientApi } from 'nx-kv/plugin-sdk/client';
import { Icon } from './icons/index.js';
import type { PgConnection, PgConnectionForm } from './types.js';
import { errText, moveItem } from './utils.js';

/** 服务端解析连接串的结果（不含口令）。 */
interface ParsedLink {
  host: string;
  port: number;
  user: string;
  database: string;
  schema: string;
  ssl: boolean;
  timezone: string;
  connectTimeoutMs: number;
  applicationName: string;
  hasPassword: boolean;
  unknown: string[];
  masked: string;
}

/** 服务器上的一个 schema。 */
interface SchemaInfo {
  name: string;
  tables: number;
  views: number;
  system: boolean;
}

const EMPTY_FORM: PgConnectionForm = {
  name: '',
  link: '',
  host: '127.0.0.1',
  port: 5432,
  user: 'postgres',
  password: '',
  passwordEnv: '',
  database: '',
  schema: 'public',
  ssl: false,
  timezone: '',
  connectTimeoutMs: 0,
  applicationName: '',
  schemaTouched: false,
};

export default function ConnectionsPage({ api }: { api: PluginClientApi }) {
  const [connections, setConnections] = useState<PgConnection[]>([]);
  const [trash, setTrash] = useState<PgConnection[]>([]);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState<PgConnectionForm | null>(null);
  const [schemas, setSchemas] = useState<SchemaInfo[]>([]);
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

  /** 有连接串时，连接参数以连接串为准，下面的字段只作预览。 */
  const linkActive = !!form?.link.trim();

  /** 解析连接串：把主机 / 端口 / 用户 / 库名 / SSL / 时区等填进表单。 */
  const parseLink = async () => {
    if (!form) return;
    const link = form.link.trim();
    if (!link) {
      setError('先粘一条连接串');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const parsed = await api.rpc<ParsedLink>('connectionsParseLink', { link });
      setForm((prev) =>
        prev
          ? {
              ...prev,
              host: parsed.host,
              port: parsed.port,
              user: parsed.user,
              database: parsed.database,
              ssl: parsed.ssl,
              timezone: parsed.timezone,
              connectTimeoutMs: parsed.connectTimeoutMs,
              applicationName: parsed.applicationName,
              schema: parsed.schema,
              schemaTouched: true,
            }
          : prev,
      );
      const unknown = parsed.unknown?.length ? `；不认识的参数：${parsed.unknown.join('、')}` : '';
      setNotice(
        `连接串已解析：${parsed.host}:${parsed.port} · 用户 ${parsed.user} · 库 ${parsed.database} · schema ${parsed.schema}` +
          `${parsed.hasPassword ? ' · 含口令' : ' · 无口令'}${unknown}`,
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** 读服务器上的 schema 清单：schema 填错是「连上了却一张表都没有」的头号原因。 */
  const loadSchemas = async () => {
    if (!form) return;
    setBusy(true);
    setError('');
    try {
      const list = await api.rpc<SchemaInfo[]>('connectionsSchemas', {
        id: form.id,
        link: form.link.trim(),
        host: form.host,
        port: form.port,
        user: form.user,
        password: form.password,
        passwordEnv: form.passwordEnv,
        database: form.database,
        schema: form.schema,
        ssl: form.ssl,
        timezone: form.timezone,
        connectTimeout: form.connectTimeoutMs,
      });
      const items = Array.isArray(list) ? list : [];
      setSchemas(items);
      const usable = items.filter((item) => !item.system);
      setNotice(
        usable.length
          ? `服务器上的 schema：${usable.map((item) => `${item.name}（${item.tables} 表）`).join('、')}`
          : '服务器上还没有用户 schema',
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveForm = async () => {
    if (!form) return;
    setBusy(true);
    setError('');
    try {
      const link = form.link.trim();
      let fields: PgConnectionForm = { ...form };
      if (link) {
        // 有连接串就先解析一次：解析失败要在保存前说清楚，而不是存进去之后连不上。
        const parsed = await api.rpc<ParsedLink>('connectionsParseLink', { link });
        fields = {
          ...fields,
          host: parsed.host,
          port: parsed.port,
          user: parsed.user,
          database: parsed.database,
          ssl: parsed.ssl,
          timezone: parsed.timezone,
          connectTimeoutMs: parsed.connectTimeoutMs,
          applicationName: parsed.applicationName,
          schema: fields.schemaTouched ? fields.schema : parsed.schema,
        };
      }
      // schema 没被用户改过时留空：让服务端按连接串的 search_path 决定。
      const schema = link && !fields.schemaTouched ? '' : fields.schema;
      const payload = {
        name: fields.name,
        link,
        host: fields.host,
        port: fields.port,
        user: fields.user,
        // 口令留空 = 不改：空串不发，服务端只在收到 undefined 时保留原值。
        ...(fields.password ? { password: fields.password } : {}),
        passwordEnv: fields.passwordEnv,
        database: fields.database,
        schema,
        ssl: fields.ssl,
        timezone: fields.timezone,
        connectTimeout: fields.connectTimeoutMs,
        applicationName: fields.applicationName,
      };
      if (fields.id) {
        await api.rpc('connectionsUpdate', { id: fields.id, ...payload });
        api.toast('连接已更新');
      } else {
        await api.rpc('connectionsAdd', payload);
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
        link: form.link.trim(),
        host: form.host,
        port: form.port,
        user: form.user,
        password: form.password,
        passwordEnv: form.passwordEnv,
        database: form.database,
        schema: form.schema,
        ssl: form.ssl,
        timezone: form.timezone,
        connectTimeout: form.connectTimeoutMs,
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
    setSchemas([]);
    setForm({
      id: item.id,
      name: item.name,
      // 显示脱敏形态：口令原文只在服务端。
      link: item.linkMasked || '',
      host: item.host,
      port: item.port,
      user: item.user,
      password: '',
      passwordEnv: item.passwordEnv,
      database: item.database,
      schema: item.schema,
      ssl: item.ssl,
      timezone: item.timezone,
      connectTimeoutMs: item.connectTimeoutMs,
      applicationName: item.applicationName,
      // 已登记的连接：schema 按存的值来，别被连接串里的 search_path 覆盖掉。
      schemaTouched: true,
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
            onDragLeave={(e) => setOverKey((key) => (key === item.id ? '' : key))}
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
                  {item.timezone ? ` · 时区 ${item.timezone}` : ''}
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
        <button type="button" className="kvdb-row-main" onClick={() => { setNotice(''); setSchemas([]); setForm({ ...EMPTY_FORM }); }}>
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
            {/* 连接串：粘一条就能填；口令留在服务端，界面只见过脱敏形态。 */}
            <label className="kvdb-field kvdb-field-wide">
              <span>连接串</span>
              <div className="kvdb-field-row">
                <input
                  className="kvdb-input kvdb-input-sm"
                  value={form.link}
                  spellCheck={false}
                  placeholder="用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai（也认 pgsql:… / postgres://…）"
                  onChange={(e) => patch({ link: e.target.value })}
                />
                <button type="button" className="kvdb-btn kvdb-btn-sm" onClick={() => void parseLink()} disabled={busy}>
                  <Icon name="link" size={12} />
                  解析
                </button>
              </div>
            </label>
            {linkActive ? (
              <p className="kvdb-muted kvdb-form-hint">
                填了连接串：主机 / 端口 / 用户 / 库名 / SSL 等以连接串为准，下面这些是预览（只读）。
                要改它们，改连接串；或者清空连接串改用下面的字段。schema 可以单独改。
              </p>
            ) : null}
            <label className="kvdb-field">
              <span>名称</span>
              <input className="kvdb-input kvdb-input-sm" value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder="例如 生产主库" />
            </label>
            <label className="kvdb-field">
              <span>主机</span>
              <input className="kvdb-input kvdb-input-sm" value={form.host} disabled={linkActive} onChange={(e) => patch({ host: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>端口</span>
              <input className="kvdb-input kvdb-input-sm" type="number" value={form.port} disabled={linkActive} onChange={(e) => patch({ port: Number(e.target.value) || 5432 })} />
            </label>
            <label className="kvdb-field">
              <span>用户</span>
              <input className="kvdb-input kvdb-input-sm" value={form.user} disabled={linkActive} onChange={(e) => patch({ user: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>数据库</span>
              <input className="kvdb-input kvdb-input-sm" value={form.database} disabled={linkActive} onChange={(e) => patch({ database: e.target.value })} />
            </label>
            <label className="kvdb-field">
              <span>schema</span>
              <div className="kvdb-field-row">
                <input
                  className="kvdb-input kvdb-input-sm"
                  value={form.schema}
                  list="kvdb-schema-options"
                  placeholder="public"
                  onChange={(e) => patch({ schema: e.target.value, schemaTouched: true })}
                />
                <button type="button" className="kvdb-btn kvdb-btn-sm" title="读服务器上的 schema 列表" onClick={() => void loadSchemas()} disabled={busy}>
                  <Icon name="refresh" size={12} />
                  读取
                </button>
              </div>
            </label>
            <datalist id="kvdb-schema-options">
              {schemas.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.tables} 表 / {item.views} 视图
                </option>
              ))}
            </datalist>
            <label className="kvdb-field">
              <span>口令</span>
              <input
                className="kvdb-input kvdb-input-sm"
                type="password"
                value={form.password}
                disabled={linkActive}
                placeholder={form.id ? '留空 = 不改' : ''}
                onChange={(e) => patch({ password: e.target.value })}
              />
            </label>
            <label className="kvdb-field">
              <span>口令环境变量</span>
              <input
                className="kvdb-input kvdb-input-sm"
                value={form.passwordEnv}
                disabled={linkActive}
                placeholder="PGPASSWORD（填了就优先用它）"
                onChange={(e) => patch({ passwordEnv: e.target.value })}
              />
            </label>
            <label className="kvdb-check kvdb-field">
              <input type="checkbox" checked={form.ssl} disabled={linkActive} onChange={(e) => patch({ ssl: e.target.checked })} />
              用 SSL
            </label>
            <label className="kvdb-field">
              <span>时区</span>
              <input
                className="kvdb-input kvdb-input-sm"
                value={form.timezone}
                disabled={linkActive}
                placeholder="Asia/Shanghai（连接串 timezone）"
                onChange={(e) => patch({ timezone: e.target.value })}
              />
            </label>
            <label className="kvdb-field">
              <span>连接超时（毫秒）</span>
              <input
                className="kvdb-input kvdb-input-sm"
                type="number"
                value={form.connectTimeoutMs}
                disabled={linkActive}
                placeholder="0 = 用默认 8000"
                onChange={(e) => patch({ connectTimeoutMs: Number(e.target.value) || 0 })}
              />
            </label>
            <label className="kvdb-field">
              <span>会话名</span>
              <input
                className="kvdb-input kvdb-input-sm"
                value={form.applicationName}
                disabled={linkActive}
                placeholder="application_name"
                onChange={(e) => patch({ applicationName: e.target.value })}
              />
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
