// 数据库插件 client：注册侧栏「数据库」整页（宿主提供全屏按钮）。
import type { PluginUiDefinition } from 'nx-kv/plugin-sdk/client';
import DbHome from './DbHome.js';
import './style.css';

const definition: PluginUiDefinition = {
  api: '^1',
  icon: 'database',
  components: { home: DbHome },
  pages: {
    home: { title: '数据库', fullscreen: true },
  },
  sidebar: [{ id: 'db', label: '数据库', icon: 'database', page: 'home', order: 30 }],
};

if (window.NxkvPluginHost) {
  window.NxkvPluginHost.registerPlugin('db', definition);
} else {
  console.warn('[db] NxkvPluginHost 未注入，插件 UI 未注册');
}
