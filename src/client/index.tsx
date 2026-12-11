// 数据库插件 client：注册侧栏「数据库」整页（宿主提供全屏按钮）。
//
// 页面按「栈的深度」分两层，高频与低频分开：
//   home        入口页 —— 选数据源（高频，宿主侧栏唯一入口）
//   database    工作台 —— 浏览表 / 数据 / 结构 / SQL（高频，从入口页进）
//   connections 连接设置 —— 登记与整理 PostgreSQL 连接（低频，从入口页进）
//
// 侧栏只留一条：同一个插件不占宿主侧栏两个位置。工作台与设置页是入口页下的
// 并列第 2 层（栈深度 = 2），靠插件内部 navigate 进出，每一页都有回入口页的入口。
import type { PluginUiDefinition } from 'nx-kv/plugin-sdk/client';
import HomePage from './HomePage.js';
import DatabasePage from './DatabasePage.js';
import ConnectionsPage from './ConnectionsPage.js';
import './style.css';

const definition: PluginUiDefinition = {
  api: '^1',
  icon: 'database',
  components: { home: HomePage, database: DatabasePage, connections: ConnectionsPage },
  pages: {
    home: { title: '数据库', fullscreen: true },
    database: { title: '数据库 · 浏览', fullscreen: true },
    connections: { title: '数据库 · 连接设置', fullscreen: true },
  },
  sidebar: [{ id: 'db', label: '数据库', icon: 'database', page: 'home', order: 30 }],
};

if (window.NxkvPluginHost) {
  window.NxkvPluginHost.registerPlugin('db', definition);
} else {
  console.warn('[db] NxkvPluginHost 未注入，插件 UI 未注册');
}
