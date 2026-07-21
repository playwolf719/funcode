import { readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type {
  WorkspaceFileEntry,
  WorkspaceFileBinaryResult,
  WorkspaceFileBinaryWritePayload,
  WorkspaceFileReadPayload,
  WorkspaceFileReadResult,
  WorkspaceFileWritePayload,
  WorkspaceFilesPayload,
  WorkspaceFilesResult,
} from "@testcline/protocol";

const DIRECTORY_LIMIT = 200;
const SEARCH_RESULT_LIMIT = 120;
const SEARCH_VISIT_LIMIT = 8_000;
const EDITABLE_FILE_LIMIT = 2 * 1024 * 1024;
const BINARY_FILE_LIMIT = 25 * 1024 * 1024;
const SEARCH_SKIP_DIRECTORIES = new Set([".git", "node_modules"]);
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export async function listWorkspaceFiles(
  payload: WorkspaceFilesPayload,
): Promise<WorkspaceFilesResult> {
  const workspace = payload.workspace.trim();
  if (!workspace || !isAbsolute(workspace)) {
    throw new Error("Choose an absolute workspace directory first.");
  }

  const root = resolve(workspace);
  const query = payload.query?.trim().toLocaleLowerCase();
  if (query) {
    return searchWorkspace(root, query);
  }

  const target = resolveWorkspacePath(root, payload.relativePath ?? "");
  const entries = await readDirectory(target, root);
  return {
    entries: entries.slice(0, DIRECTORY_LIMIT),
    truncated: entries.length > DIRECTORY_LIMIT,
  };
}

export async function readWorkspaceFile(
  payload: WorkspaceFileReadPayload,
): Promise<WorkspaceFileReadResult> {
  const { target, relativePath } = await resolveExistingWorkspaceFile(payload);
  const metadata = await stat(target);
  if (!metadata.isFile()) {
    throw new Error("Only regular files can be opened.");
  }
  if (metadata.size > EDITABLE_FILE_LIMIT) {
    throw new Error("This file is larger than the 2 MB editor limit.");
  }

  const bytes = await readFile(target);
  if (bytes.includes(0)) {
    throw new Error("This binary file cannot be edited as text.");
  }

  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("This file is not valid UTF-8 text and cannot be edited.");
  }
  return { relativePath, content };
}

export async function writeWorkspaceFile(
  payload: WorkspaceFileWritePayload,
): Promise<void> {
  if (Buffer.byteLength(payload.content, "utf8") > EDITABLE_FILE_LIMIT) {
    throw new Error("File content exceeds the 2 MB editor limit.");
  }
  const { target } = await resolveExistingWorkspaceFile(payload);
  const metadata = await stat(target);
  if (!metadata.isFile()) {
    throw new Error("Only regular files can be saved.");
  }
  await writeFile(target, payload.content, "utf8");
}

export async function readWorkspaceFileBinary(
  payload: WorkspaceFileReadPayload,
): Promise<WorkspaceFileBinaryResult> {
  const { target, relativePath } = await resolveExistingWorkspaceFile(payload);
  const metadata = await stat(target);
  if (!metadata.isFile()) {
    throw new Error("Only regular files can be opened.");
  }
  if (metadata.size > BINARY_FILE_LIMIT) {
    throw new Error("This file is larger than the 25 MB preview limit.");
  }
  const bytes = await readFile(target);
  return {
    relativePath,
    contentBase64: bytes.toString("base64"),
    mimeType: mimeTypeForFile(relativePath),
    size: bytes.length,
  };
}

export async function writeWorkspaceFileBinary(
  payload: WorkspaceFileBinaryWritePayload,
): Promise<void> {
  const bytes = decodeBase64(payload.contentBase64);
  if (bytes.length > BINARY_FILE_LIMIT) {
    throw new Error("File content exceeds the 25 MB editor limit.");
  }
  const { target } = await resolveExistingWorkspaceFile(payload);
  const metadata = await stat(target);
  if (!metadata.isFile()) {
    throw new Error("Only regular files can be saved.");
  }
  await writeFile(target, bytes);
}

async function searchWorkspace(
  root: string,
  query: string,
): Promise<WorkspaceFilesResult> {
  const matches: WorkspaceFileEntry[] = [];
  const pending = [root];
  let visited = 0;

  while (
    pending.length > 0 &&
    matches.length < SEARCH_RESULT_LIMIT &&
    visited < SEARCH_VISIT_LIMIT
  ) {
    const directory = pending.shift();
    if (!directory) {
      break;
    }

    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      visited += 1;
      const absolutePath = resolve(directory, entry.name);
      const relativePath = normalizeRelativePath(relative(root, absolutePath));
      const isDirectory = entry.isDirectory() && !entry.isSymbolicLink();

      if (entry.name.toLocaleLowerCase().includes(query)) {
        matches.push({
          name: entry.name,
          relativePath,
          kind: isDirectory ? "directory" : "file",
        });
        if (matches.length >= SEARCH_RESULT_LIMIT) {
          break;
        }
      }

      if (
        isDirectory &&
        !SEARCH_SKIP_DIRECTORIES.has(entry.name) &&
        visited < SEARCH_VISIT_LIMIT
      ) {
        pending.push(absolutePath);
      }
    }
  }

  matches.sort(compareEntries);
  return {
    entries: matches,
    truncated:
      matches.length >= SEARCH_RESULT_LIMIT || visited >= SEARCH_VISIT_LIMIT,
  };
}

async function readDirectory(
  target: string,
  root: string,
): Promise<WorkspaceFileEntry[]> {
  const entries = await readdir(target, { withFileTypes: true });
  return entries
    .map((entry): WorkspaceFileEntry => ({
      name: entry.name,
      relativePath: normalizeRelativePath(
        relative(root, resolve(target, entry.name)),
      ),
      kind:
        entry.isDirectory() && !entry.isSymbolicLink()
          ? "directory"
          : "file",
    }))
    .sort(compareEntries);
}

function resolveWorkspacePath(root: string, relativePath: string): string {
  const target = resolve(root, relativePath);
  const pathFromRoot = relative(root, target);
  if (
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new Error("Requested directory is outside the workspace.");
  }
  return target;
}

async function resolveExistingWorkspaceFile(payload: {
  workspace: string;
  relativePath: string;
}): Promise<{ target: string; relativePath: string }> {
  const workspace = payload.workspace.trim();
  if (!workspace || !isAbsolute(workspace)) {
    throw new Error("Choose an absolute workspace directory first.");
  }
  if (!payload.relativePath.trim()) {
    throw new Error("Choose a file inside the workspace.");
  }

  const root = await realpath(resolve(workspace));
  const candidate = resolveWorkspacePath(root, payload.relativePath);
  const target = await realpath(candidate);
  const pathFromRoot = relative(root, target);
  if (
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new Error("Requested file is outside the workspace.");
  }
  return {
    target,
    relativePath: normalizeRelativePath(relative(root, target)),
  };
}

function normalizeRelativePath(value: string): string {
  return value.split(sep).join("/");
}

function decodeBase64(value: string): Buffer {
  const normalized = value.replace(/\s/g, "");
  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    throw new Error("Invalid binary file content.");
  }
  const bytes = Buffer.from(normalized, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== normalized.replace(/=+$/, "")) {
    throw new Error("Invalid binary file content.");
  }
  return bytes;
}

function mimeTypeForFile(relativePath: string): string {
  const extension = relativePath.split(".").pop()?.toLocaleLowerCase();
  if (extension === "pdf") {
    return "application/pdf";
  }
  if (extension === "docx") {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  const imageMimeTypes: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    bmp: "image/bmp",
    ico: "image/x-icon",
    avif: "image/avif",
  };
  if (extension && imageMimeTypes[extension]) {
    return imageMimeTypes[extension];
  }
  return "application/octet-stream";
}

function compareEntries(left: WorkspaceFileEntry, right: WorkspaceFileEntry): number {
  if (left.kind !== right.kind) {
    return left.kind === "directory" ? -1 : 1;
  }
  return collator.compare(left.name, right.name);
}
