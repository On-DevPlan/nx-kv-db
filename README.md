# nx-kv-db

nx-kv 的外部数据库插件：在面板里浏览、编辑和查询本机 SQLite 数据库与 PostgreSQL 数据库。

## 功能

- **两种数据库，同一套界面**：SQLite 走文件路径，PostgreSQL 走已登记的连接；适配器层同形，界面不分叉。
- **两层页面（按栈的深度分高低频）**：入口页（选数据源，宿主侧栏唯一入口）→ 工作台（浏览表 / 数据 / 结构 / SQL）与连接设置（登记与整理连接，低频）。这两页从入口页进入，彼此并列。

- **概览与导航**：输入绝对路径打开任意 SQLite 文件；左侧列出表 / 视图，支持搜索、行数与类型标记；打开后自动概览并选中第一张表。
- **数据网格（AG Grid Community）**：普通 rowid 表支持行内编辑，单元格修改先累计为 dirty，可一键保存 / 撤销；支持新增行、勾选删除、刷新。服务端分页 200 行/页。
- **结构**：查看 DDL、列（类型 / 非空 / 主键 / 默认值）、索引与外键。
- **建表**：工作台左侧表列表末位是「新建表（SQL）」，点它跳到 SQL 页并填好建表模板（按库类型分别给 PostgreSQL 与 SQLite 的写法）。
- **SQL**：多行编辑器，支持多语句与多结果集；默认只读执行，可显式切换到写模式；显示每条语句的影响行数 / rowid / 错误 / 耗时；结果可导出 CSV / JSON。
- **最近记录**：最近打开的数据源与最近执行的 SQL 文本保存在插件自有存储里，入口页按它排序。
- **PostgreSQL 连接**：在「连接设置」页登记（主机 / 端口 / 用户 / 口令 / 数据库 / schema / SSL），可测试连通性、可拖拽排序；删除是软删（进回收箱，可撤回）。口令只留在插件自己的库里，不回传到界面。
- **连接串直接粘**：连接设置页可以粘一整条连接串（GoFrame 原样的 `用户:口令@tcp(主机:端口)/库名`、`pgsql:…` 或 `postgres://…`），点「解析」自动填好主机 / 端口 / 用户 / 库名 / schema / SSL / 时区等；连接串里的口令留在服务端，界面只见过脱敏形态。
- **schema 不会静默出错**：填的 schema 在服务器上不存在时直接报错，并把服务器上真实存在的 schema 名字一并列出来；连接设置页有「读取」按钮直接拉服务器上的 schema 清单。
- **打开库不卡**：概览里的列信息与行数是批量查的（一条语句查一批表，不是逐表往返），几十张表的远程库也是秒开；加载期间界面显示「正在加载…」，不会把「还没加载完」说成「没有匹配的表」。
- **全屏**：插件在宿主注册 `fullscreen: true` 的页面，由宿主提供全屏按钮（Esc 退出）。

## PostgreSQL 连接串

连接设置页的「连接串」支持四种形式（go-ah / GoFrame 的惯用写法与标准 URL 写法）：

```text
用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai
pgsql:用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai
postgres:用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai
postgres://用户:口令@主机:端口/库名?sslmode=disable&timezone=Asia/Shanghai
```

第一种是 GoFrame 配置里原样的写法 —— 协议前缀常常省略，粘进来就能用。

`postgres:` 前缀有歧义（`postgres` 本身也常是用户名）：前缀后面**还有冒号**才当协议；
没有就当用户名的一部分 —— `postgres:口令@tcp(主机:端口)/库名` 按「用户 postgres」解。

认识的参数：

| 参数 | 作用 |
| --- | --- |
| `sslmode` | `disable` / `allow` / `prefer` → 不开 SSL；`require` / `verify-ca` / `verify-full` → 开 SSL（不校验证书，与本插件既有口径一致）。`prefer` 按「不开」处理：node-postgres 的 SSL 协商不会在服务端不支持时回退，把 `prefer` 当 `require` 会让没开 SSL 的库直接连不上。 |
| `search_path` | 第一段作为本连接的 schema（决定列哪些表 / 视图）。 |
| `timezone` | 会话时区，通过 libpq `options` 传给服务端（`SHOW timezone` 能看到）。 |
| `connect_timeout` | 连接超时（秒）。 |
| `application_name` | 会话名，在 `pg_stat_activity` 里能看到。 |

不认识的参数不会被静默吞掉：解析时会列出来告诉你「这条参数本插件不认」。连接串原文（含口令）存在插件自己的库里，界面只看得到脱敏形态。

**连接串在场时它是连接参数的唯一真相**：主机 / 端口 / 用户 / 库名 / SSL / 时区都以它为准，下面的字段变成只读预览。schema 例外 —— 它是插件自己的概念（列哪些表），始终可以单独改。改连接参数请改连接串，或清空连接串改用逐字段填写。

![连接设置页：连接串与脱敏显示](docs/screenshots/postgres-connections.png)

## schema 填错是最常见的一种「看不到表」

表 / 视图列表只列**连接配置的 schema** 下的关系（一个连接一个 schema）。把库名当成 schema 填进去（比如库叫 `postgres`、schema 也写 `postgres`），目录查询会返回空集 —— 界面上只显示「0 表 · 0 视图」，看不出是哪里错了。

现在这种情况会直接报错，并列出服务器上真实存在的 schema：

![schema 填错时的报错](docs/screenshots/postgres-schema-wrong.png)

连接设置页的 schema 输入框旁边有「读取」按钮：拉一次服务器上的 schema 清单（含每个 schema 的表 / 视图数量）填进候选列表，填错之前就能看见。

![正常工作台：列出连接里的表](docs/screenshots/postgres-tables.png)

> 截图里的库是**本机的演示数据**（跑在 loopback 上的假 PostgreSQL，表名与地址都是假的），
> 用来说明界面长什么样；仓库里不出现任何真实环境的地址、库名与表名。


## 安装

作为外部插件登记到 nx-kv（插件目录位于 `$NX_KV_HOME/plugins`，默认 `%USERPROFILE%\.nx-kv\plugins`）：

```powershell
# 方式一：从 npm 安装并登记
nx-kv plugin add nx-kv-db

# 方式二：先安装到插件根目录，再让宿主扫描
npm install --prefix "$env:USERPROFILE\.nx-kv\plugins" nx-kv-db
```

安装后**重启 `nx-kv serve`**（插件在 serve 启动时加载，刷新面板不会生效），左侧栏出现「数据库」入口。

本地开发时也可以直接登记目录：

```powershell
nx-kv plugin add D:\path\to\nx-kv-db
```

## 开发

插件只依赖 nx-kv 宿主提供的 `nx-kv/plugin-sdk` 与 `nx-kv/plugin-sdk/client`（插件生命周期 / UI 类型），构建期从 npm 安装宿主包：

```json
{
  "devDependencies": { "nx-kv": "^0.76.0" }
}
```

这些子路径 SDK 在构建时会被内联进产物，因此发布出去的包不依赖宿主版本，运行期只要求宿主 API 版本匹配（`nxkv.api = "^1"`）。

SQLite 的解析、行级 CRUD 与 SQL 执行都在本仓库的 `src/server/sqlite*.ts`（公共底座 / 概览与结构 / 行与查询三个文件），属于插件自己的数据库实现；PostgreSQL 实现同理拆在 `src/server/pg-*.ts` 与 `src/server/postgres.ts`；
宿主 / 插件 SDK 只提供插件生命周期、UI 外壳与 pretask / gettask 切入点，不内置数据库适配器。

本地联调宿主未发布的新改动时，可临时改成 `file:` 依赖指向宿主仓库：

```json
{
  "devDependencies": { "nx-kv": "file:../nx-kv" }
}
```

此时宿主仓库需先构建 SDK（`cd ..\nx-kv` → `pnpm run build:packages`），再回到本仓库安装。

### 独立开发（无需 nx-kv 源码）

```powershell
pnpm install
pnpm dev          # = nx-kv plugin dev .：隔离存储 + 插件页 + RPC + 热刷新
pnpm dev:check    # = nx-kv plugin dev . --check：清单 / 产物 / 加载 / RPC 契约检查
```

`plugin dev` 只加载本插件，dev SQLite 落在系统临时目录，不写 `~/.nx-kv`、也不登记 `plugin add`；
修改 `dist/client` / `dist/server` 后自动刷新 / 重载。需要联调完整任务面板时，再
`nx-kv plugin add <本目录>` + `nx-kv serve`。

```powershell
pnpm install
pnpm build     # tsc 类型检查 / 声明 + 打包 server（单文件 ESM）与 client（IIFE）
pnpm test      # node:sqlite 造临时库；PostgreSQL 用 PGlite（WASM 真 Postgres）开 wire 端口，
               # pg 驱动真连真跑，覆盖概览 / 分页 / 结构 / CRUD / 多语句 / 只读兜底
npm pack --dry-run
```

构建产物：

- `dist/server/index.js`：server 半侧单文件 ESM（SDK 已内联，只外置 `node:` 内置模块）；
- `dist/server/index.d.ts`：类型声明（package `exports["./server"].types`）；
- `dist/client/client.js`：IIFE，向 `window.NxkvPluginHost.registerPlugin('db', …)` 自注册；
- `dist/client/style.css`：插件样式，前缀 `.kvdb-`，复用宿主 CSS 变量。

React / ReactDOM / jsx-runtime 由宿主通过全局 `NxkvReact` / `NxkvReactDOM` / `NxkvJsxRuntime` 注入，不打进插件 bundle。

## 安全说明

- **路径校验**：只接受绝对路径；文件必须存在且是普通文件；先校验 SQLite 3 文件头（`SQLite format 3`）再打开。
- **只读开关**：SQL 页默认使用只读事务（SQLite 用只读连接，PostgreSQL 用 `BEGIN READ ONLY` 并拒绝事务控制语句），写语句会被数据库拒绝；切换到写模式才会执行写入（写模式成功才 COMMIT，任一句出错则整批回滚）。
- **行编辑边界**：SQLite 只有普通 rowid 表、PostgreSQL 只有带主键的表允许行编辑；视图、`WITHOUT ROWID` 表、无主键表只读。更新时主键列与未知列会被忽略，不会拼进 SQL。
- **行身份**：SQLite 用 rowid，PostgreSQL 用主键值的 JSON（`ctid` 在 UPDATE 后会变，不能当身份）。客户端不解释行身份，原样透传给服务端。时间戳 / bytea 主键也按原始值参与身份（时间戳按文本取回，保留微秒）。
- **PostgreSQL 口令**：口令存在插件自己的 SQLite（`kvdb_connections`）里，明文；也可以填环境变量名（如 `PGPASSWORD`）改从环境变量取，避免落盘。连接串（`link` 列）同样明文存着它里面的口令。这是本机可信工具的取舍——要更强保证请用环境变量那一项。连接默认 `ssl` 关闭；开了 SSL 也不校验服务端证书（本机 / 内网工具取舍）。
- **口令不回传界面**：连接登记与连接串解析的返回值里都没有口令（只有 `hasPassword` 这种「有没有」的标志）；连接串回给界面的形态是脱敏的（口令换成 `***`）。
- **标识符转义**：表 / 视图名先查 `sqlite_master` 白名单，再用双引号转义；SQL 页是用户主动输入，属于本机可信操作，请自行确认后再执行写语句。
- **插件自有存储**：只记录最近文件路径与最近 SQL 文本，不复制用户数据库内容。
- **DB 适配器扩展**：服务端通过 `DbAdapter`（`kind` / `label` + open / rows / structure / CRUD / query）抽象驱动，已内置 `sqlite` 与 `postgres`；未来可新增 MySQL / Redis 适配器文件并在 `src/server/adapters/index.ts` 登记。适配器方法允许同步或异步返回（SQLite 同步、PostgreSQL 异步）。
- **结构页 DDL**：SQLite 给的是库里的原始建表语句；PostgreSQL 没有对应字段，按目录（列 / 主键 / 默认值）**近似重建**，不保证包含唯一约束、检查约束与外键——要精确 DDL 请用 `pg_dump`。
- **PostgreSQL 标识符**：表 / 视图先查 `pg_class` 白名单再逐段双引号转义；schema 限定名按目录里的实际关系解析，不靠字符串切分。

## 页面与全屏

`src/client/index.tsx` 注册三个页（宿主侧栏只挂一条）：

```ts
components: { home: HomePage, database: DatabasePage, connections: ConnectionsPage },
pages: {
  home: { title: '数据库', fullscreen: true },
  database: { title: '数据库 · 浏览', fullscreen: true },
  connections: { title: '数据库 · 连接设置', fullscreen: true },
},
sidebar: [{ id: 'db', label: '数据库', icon: 'database', page: 'home', order: 30 }],
```

进出路径：侧栏 → `home`（入口页）→ 选数据源 → `database`（工作台）；`home` 里还有「连接设置」→ `connections`（低频）。
`database` 与 `connections` 是入口页下的并列第 2 层，都有「回入口页」。刷新页面会丢当前数据源（模块级 store），工作台页会提示回入口页重选。

宿主据此在页面右下角显示「全屏 / 退出全屏」按钮，并支持 Esc 退出；全屏只改变宿主页面外壳，不卸载页面组件，编辑状态不会丢失。

## 许可

MIT
