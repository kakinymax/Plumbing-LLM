// Web 画面の JavaScript を作る。計算はブラウザで行うので、ソルバーと部品データもここに入る。
// 部品データはここで検査（zod）してから JSON にして埋め込む。ブラウザでは YAML も zod も読まない。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

// 1. 部品データを読み込んで検査する（Node で一度だけ動かす）
const loader = await build({
  stdin: {
    contents: `import { loadCatalog } from "./src/catalog/node.ts"; export default loadCatalog(${JSON.stringify(resolve("data"))});`,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  packages: "external", // yaml や zod は node_modules からそのまま読む
  format: "esm",
  write: false,
  logLevel: "warning",
});
const cacheDir = resolve("node_modules/.cache/plumbing-llm");
mkdirSync(cacheDir, { recursive: true });
const loaderFile = join(cacheDir, `catalog-loader-${Date.now()}.mjs`);
writeFileSync(loaderFile, loader.outputFiles[0].text);
const mod = await import(pathToFileURL(loaderFile).href);
rmSync(loaderFile);
const catalogJson = JSON.stringify(mod.default);

// 2. 画面の JavaScript を作る。"virtual:catalog" を検査済みの JSON に置き換える
await build({
  entryPoints: ["src/web/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: false,
  outfile: "public/app.js",
  logLevel: "warning",
  plugins: [
    {
      name: "virtual-catalog",
      setup(b) {
        b.onResolve({ filter: /^virtual:catalog$/ }, () => ({ path: "catalog", namespace: "virtual" }));
        b.onLoad({ filter: /.*/, namespace: "virtual" }, () => ({ contents: catalogJson, loader: "json" }));
      },
    },
  ],
});
console.log("built public/app.js");
