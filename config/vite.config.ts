import { releaseLogPlugin } from "./releaseLog";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { createReadStream, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

/**
 * 标准字体与预定义 CMap 来自同一份 pdfjs-dist。开发和打包均只暴露包中
 * 实际存在的资源和声明。按文件名原样输出，PDF.js 按需请求，不进入首屏 JS。
 */
function providePdfResources(): Plugin {
  const require = createRequire(import.meta.url);
  const worker = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const root = resolve(dirname(worker), "..", "..");
  const files = new Map<string, string>();
  for (const dir of ["standard_fonts", "cmaps"]) {
    const source = join(root, dir);
    for (const file of readdirSync(source, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      files.set(`/${dir}/${file.name}`, join(source, file.name));
    }
  }

  return {
    name: "faropdf:pdf-resources",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?", 1)[0];
        if (!path.startsWith("/standard_fonts/") && !path.startsWith("/cmaps/")) {
          next();
          return;
        }
        const file = files.get(path);
        if (!file) {
          res.statusCode = 404;
          res.end("not found");
          return;
        }
        res.setHeader("Content-Type", file.endsWith(".ttf") ? "font/ttf" : "application/octet-stream");
        res.setHeader("Cache-Control", "no-cache");
        createReadStream(file).on("error", next).pipe(res);
      });
    },
    generateBundle() {
      // 交由 Vite 采用当前 outDir，包含独立构建和桌面嵌入所用的输出目录。
      for (const [path, file] of files) {
        this.emitFile({ type: "asset", fileName: path.slice(1), source: readFileSync(file) });
      }
    },
  };
}

// 写入线程作为同一构建的独立入口，依赖同时计入 Vite 许可清单。主线程只拿到
// 文件地址，调用输出时才启动。开发环境由 Vite 自带的 ?url 返回源模块地址。
function reviewWorkerEntry(): Plugin {
  const worker = resolve("src/modules/export/pdf-writer-engine.ts");
  const virtual = "\0faropdf:pdf-writer-url";
  return {
    name: "faropdf:pdf-writer",
    enforce: "pre",
    apply: "build",
    resolveId(id) {
      return id === "./pdf-writer-engine.ts?url" ? virtual : undefined;
    },
    load(id) {
      if (id !== virtual) return;
      const ref = this.emitFile({ type: "chunk", id: worker, name: "pdf-writer-engine" });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
}

// 不重写 Rollup 的共享导入，首屏依赖由产物遍历和真实请求分别验证。
const LAZY_CHUNK_NAME_ALIASES: Record<string, string> = {
  writerGate: "pdf-writer-engine",
  PageOrganizerWorkspace: "pages-workbench",
};

export default defineConfig(async () => ({
  plugins: [react(), providePdfResources(), reviewWorkerEntry(), releaseLogPlugin()],

  // 构建戳：每次 vite build 生成新时间戳，前端启动时 console 打出
  // 「[FaroPDF] frontend build: …」——用于真机 devtools 一眼确认
  // 打包产物嵌的是哪版前端（tauri 资产嵌入是压缩的，静态 grep 不可靠；
  // 2026-08-14 QA-02 第 3 版真机排查时定位「产物嵌入新旧不明」用）。
  define: {
    __FAROPDF_BUILD_ID__: JSON.stringify(new Date().toISOString()),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 阅读入口、页面整理工作台和写入线程由各自的实际使用时机触发。
  build: {
    // 与当前产物一同生成实际打入前端的依赖声明，独立于项目自身的使用许可。
    license: { fileName: "THIRD-PARTY-FRONTEND.md" },
    rollupOptions: {
      output: {
        manualChunks: (id: string) => id.includes("commonjsHelpers") ? "cjs-interop" : undefined,
        chunkFileNames: (chunkInfo: { name: string }) => {
          const name = LAZY_CHUNK_NAME_ALIASES[chunkInfo.name] ?? chunkInfo.name;
          return `assets/${name}-[hash].js`;
        },
        // 同 chunkFileNames：lazy chunk 的 CSS 产物（如 PageOrganizerWorkspace.css）
        // 文件名若带冻结签名，entry 的 mapDeps URL 字符串会撞门禁签名扫描。
        // 注：函数形态下 assetInfo.name 自带扩展名（如 "index.css"），需先剥掉
        // 再查别名，保持与默认 [name]-[hash][extname] 一致的产物命名。
        assetFileNames: (assetInfo: { name: string }) => {
          const ext = assetInfo.name.match(/\.[a-z0-9]+$/i)?.[0] ?? "";
          const base = ext ? assetInfo.name.slice(0, -ext.length) : assetInfo.name;
          const name = LAZY_CHUNK_NAME_ALIASES[base] ?? base;
          return `assets/${name}-[hash]${ext}`;
        },
      },
    },
  },

  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
