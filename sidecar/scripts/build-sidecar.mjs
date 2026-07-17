import { chmod, mkdir, readdir, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const targets = {
  "darwin-arm64": {
    pkg: "node22-macos-arm64",
    triple: "aarch64-apple-darwin",
    extension: "",
  },
  "darwin-x64": {
    pkg: "node22-macos-x64",
    triple: "x86_64-apple-darwin",
    extension: "",
  },
  "linux-arm64": {
    pkg: "node22-linux-arm64",
    triple: "aarch64-unknown-linux-gnu",
    extension: "",
  },
  "linux-x64": {
    pkg: "node22-linux-x64",
    triple: "x86_64-unknown-linux-gnu",
    extension: "",
  },
  "win32-x64": {
    pkg: "node22-win-x64",
    triple: "x86_64-pc-windows-msvc",
    extension: ".exe",
  },
};

const target = targets[`${process.platform}-${process.arch}`];
if (!target) {
  throw new Error(`Unsupported build platform: ${process.platform}-${process.arch}`);
}

const scriptPath = fileURLToPath(import.meta.url);
const sidecarRoot = dirname(dirname(scriptPath));
const projectRoot = dirname(sidecarRoot);
const binaryDirectory = join(projectRoot, "src-tauri", "binaries");
const binaryPath = join(
  binaryDirectory,
  `testcline-agent-${target.triple}${target.extension}`,
);
const pkgPath = join(projectRoot, "node_modules", ".bin", "pkg");

await mkdir(binaryDirectory, { recursive: true });

const watchedInputs = [
  join(sidecarRoot, "src"),
  join(sidecarRoot, "scripts"),
  join(sidecarRoot, "package.json"),
  join(projectRoot, "packages", "protocol", "src"),
  join(projectRoot, "packages", "protocol", "package.json"),
  join(projectRoot, "package-lock.json"),
];

if (
  process.env.TESTCLINE_FORCE_SIDECAR_BUILD !== "1" &&
  (await isUpToDate(binaryPath, watchedInputs))
) {
  console.log(`Sidecar is up to date: ${binaryPath}`);
  process.exit(0);
}

run(process.execPath, [join(sidecarRoot, "scripts", "bundle.mjs")]);
run(pkgPath, [
  join(sidecarRoot, "dist", "main.mjs"),
  "--targets",
  target.pkg,
  "--output",
  binaryPath,
  "--compress",
  "GZip",
]);

if (process.platform !== "win32") {
  await chmod(binaryPath, 0o755);
}

console.log(`Built sidecar: ${binaryPath}`);

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    stdio: "inherit",
    env: process.env,
  });

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

async function isUpToDate(outputPath, inputPaths) {
  try {
    const output = await stat(outputPath);
    const newestInput = Math.max(
      ...(await Promise.all(inputPaths.map((inputPath) => newestMtime(inputPath)))),
    );
    return output.mtimeMs >= newestInput;
  } catch {
    return false;
  }
}

async function newestMtime(inputPath) {
  const input = await stat(inputPath);
  if (!input.isDirectory()) {
    return input.mtimeMs;
  }

  const entries = await readdir(inputPath, { withFileTypes: true });
  const childTimes = await Promise.all(
    entries.map((entry) => newestMtime(join(inputPath, entry.name))),
  );
  return Math.max(input.mtimeMs, ...childTimes);
}
