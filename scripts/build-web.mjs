// Web 画面の JavaScript を作る。計算はブラウザで行うので、ソルバーと部品データもここに入る。
import { build } from "esbuild";

await build({
  entryPoints: ["src/web/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: false,
  loader: { ".yaml": "text" },
  outfile: "public/app.js",
  logLevel: "warning",
});
console.log("built public/app.js");
