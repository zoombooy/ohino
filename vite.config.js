import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { resolve } from "path";
import { createReadStream, readFileSync } from "node:fs";

const PDFJS_WASM_FILES = ['openjpeg.wasm', 'jbig2.wasm'];
const pdfjsWasmDir = resolve(__dirname, 'node_modules/pdfjs-dist/wasm');

function pdfjsWasmAssets() {
  return {
    name: 'pdfjs-wasm-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs/wasm', (req, res, next) => {
        const fileName = (req.url || '').replace(/^\//, '');
        if (!PDFJS_WASM_FILES.includes(fileName)) return next();
        res.setHeader('Content-Type', 'application/wasm');
        createReadStream(resolve(pdfjsWasmDir, fileName)).pipe(res);
      });
    },
    generateBundle() {
      for (const fileName of PDFJS_WASM_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `pdfjs/wasm/${fileName}`,
          source: readFileSync(resolve(pdfjsWasmDir, fileName))
        });
      }
    }
  };
}

export default defineConfig(() => ({
  // 固定依赖预构建缓存目录：默认的 node_modules/.vite 在受限环境里可能
  // 因无法删除旧缓存而启动失败；这里给一个独立目录，npm 脚本无需再手工
  // 带 VITE_CACHE_DIR。依赖升级后仍可通过环境变量指向新的空目录。
  cacheDir: process.env.VITE_CACHE_DIR || "node_modules/.vite-openui",
  // 只扫描应用入口，避免把 app-data / public/skills 里的浏览器 profile
  // 与模板 HTML 误当成依赖入口（会产生大量无意义的解析错误）。
  optimizeDeps: {
    entries: ["index.html"],
  },
  plugins: [
    vue(),
    pdfjsWasmAssets(),
  ],
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
    },
    // Tiptap extensions and the app both consume ProseMirror through
    // different package entry points. Keep one runtime copy so generated
    // anonymous plugin keys remain unique across the whole editor.
    dedupe: [
      "@tiptap/pm",
      "prosemirror-state",
      "prosemirror-model",
      "prosemirror-view",
      "prosemirror-transform",
    ],
  },

  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    // 开发环境下 Electron 把 userData（含被锁定的 leveldb 临时文件）、
    // 日志、knowledge 等运行时数据写在项目内的 app-data/ 目录。
    // 若让 chokidar 监听该目录，Electron 锁定 leveldb 时会抛 EBUSY 并
    // 使 Vite 直接退出（随后 Electron 连不上 5173 → 白屏）。
    // app-data 不是源码目录，忽略它不影响 HMR。
    watch: {
      // 用正则而非 glob：Vite 重启时 anymatch 对 Windows 反斜杠绝对路径
      // （D:\...\app-data\...）的 glob 匹配会失效，导致 chokidar 监听被
      // Electron 锁住的 Cookies / leveldb 文件抛 EBUSY 并使 Vite 退出。
      // 正则直接对路径字符串做 test，正反斜杠都能命中。
      ignored: [/[\\/]app-data[\\/]/],
    },
    hmr: {
      protocol: "ws",
      host: "localhost",
      port: 5173,
    },
  },
  base: "./",
  build: {
    outDir: "dist",
    minify: true,
    esbuild: {
      drop: ["console", "debugger"],
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("@tiptap")) return "vendor-tiptap";
            if (id.includes("@schedule-x")) return "vendor-schedule";
            if (id.includes("pdfjs-dist")) return "vendor-pdfjs";
            if (id.includes("@somecat/epub-reader") || id.includes("foliate-js")) return "vendor-epub";
            if (id.includes("lucide-vue-next")) return "vendor-icons";
            if (id.includes("@antv/x6")) return "vendor-x6";
            if (id.includes("marked")) return "vendor-marked";
            if (
              id.includes("vue/") ||
              id.includes("vue-router") ||
              id.includes("pinia") ||
              id.includes("vue-i18n")
            )
              return "vendor-vue";
          }
        },
      },
    },
  },
}));
