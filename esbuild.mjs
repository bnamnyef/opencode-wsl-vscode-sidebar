import { build } from "esbuild";

await build({
  entryPoints: ["src/vscode/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  outfile: "dist/extension.js",
  sourcemap: false,
  logLevel: "info",
});
