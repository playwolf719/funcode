import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const command = args[0];

if (command === "dev" || command === "build") {
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const preparation = spawnSync(npmCommand, ["run", "sidecar:build"], {
    cwd: projectRoot,
    env: process.env,
    stdio: "inherit",
  });

  if (preparation.status !== 0) {
    process.exit(preparation.status ?? 1);
  }
}

const tauriBinary = join(
  projectRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tauri.cmd" : "tauri",
);
const child = spawn(tauriBinary, args, {
  cwd: projectRoot,
  env: process.env,
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

const exitCode = await new Promise((resolve) => {
  child.on("exit", (code) => resolve(code ?? 1));
  child.on("error", (error) => {
    console.error(error);
    resolve(1);
  });
});

process.exitCode = exitCode;
