import { mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir(new URL("../dist", import.meta.url), { recursive: true });

await build({
  entryPoints: [new URL("../src/main.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: new URL("../dist/main.mjs", import.meta.url).pathname,
  sourcemap: false,
  treeShaking: true,
  banner: {
    js: [
      'import { createRequire as __testclineCreateRequire } from "node:module";',
      "const require = __testclineCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  logLevel: "info",
});
