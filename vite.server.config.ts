import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIR = fileURLToPath(new URL('.', import.meta.url));

// server 半侧打成单文件 ESM：SDK 等依赖内联，发布后不依赖 node_modules 里的 nx-kv。
// 不做目录清理，保留 tsc 先产出的 index.d.ts（package.json exports 的 types 指向它）。
export default defineConfig({
  root: PACKAGE_DIR,
  logLevel: 'warn',
  build: {
    outDir: 'dist/server',
    emptyOutDir: false,
    target: 'node22',
    minify: false,
    lib: {
      entry: 'src/server/index.ts',
      formats: ['es'],
      fileName: () => 'index.js',
    },
    rollupOptions: {
      // pg 是运行期依赖（CJS + 可选原生模块），不内联：随 npm 包一起装，宿主加载插件时解析得到。
      external: [/^node:/, 'pg'],
    },
  },
});
