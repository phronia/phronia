/**
 * Runtime harness-version probing.
 *
 * dsh exposes no version environment variable, so the plugin asks the host in
 * three ways before giving up:
 *
 * 1. the `pluginPackages` service dsh installs for deterministic package
 *    lookup (`packageOf(specifier, parentURL)`);
 * 2. Node module resolution from this module (dsh binds runtime packages on
 *    the process resolvers before profile rows mount);
 * 3. an ancestor `node_modules` walk from this package's directory, which
 *    covers pnpm layouts and CLI-installed profiles.
 *
 * `@deepseek-ai/dsh-app-boot` is asked first because dsh's own
 * `getDshRuntimeVersion()` reads that package's manifest; its version is the
 * runtime version. `@deepseek-ai/dsh` is the fallback for direct installs.
 * Anything unparseable is ignored so a stray package cannot poison evidence.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDshVersion } from "./compat.js";

export const HOST_VERSION_PACKAGES = [
  "@deepseek-ai/dsh-app-boot",
  "@deepseek-ai/dsh",
] as const;

export type HostVersionPackage = (typeof HOST_VERSION_PACKAGES)[number];

export interface HostVersionInput {
  /** Explicit `config.harnessVersion`; always wins. */
  explicit?: string | null;
  /** Host-provided lookup, e.g. `pluginPackages.packageOf(name, ...)`. */
  packageVersion?: (name: string) => string | null;
  /** Resolve a package manifest path; defaults to Node module resolution. */
  resolvePackageJson?: (name: string) => string | null;
  /** This plugin's package directory; enables the ancestor walk. */
  packageRoot?: string;
  /** Injectable file reader for tests. */
  readFile?: (path: string) => string | null;
}

export function detectHarnessVersion(
  input: HostVersionInput = {},
): string | null {
  const explicit = normalizeVersion(input.explicit);
  if (explicit !== null) return explicit;

  const readFile = input.readFile ?? readFileOrNull;
  const resolvePackageJson = input.resolvePackageJson ?? defaultResolvePackageJson;

  for (const name of HOST_VERSION_PACKAGES) {
    const fromHost = normalizeVersion(input.packageVersion?.(name) ?? null);
    if (fromHost !== null) return fromHost;

    const manifestPath = resolvePackageJson(name);
    if (manifestPath !== null) {
      const fromResolution = versionFromManifest(manifestPath, name, readFile);
      if (fromResolution !== null) return fromResolution;
    }

    if (input.packageRoot === undefined) continue;
    const fromAncestors = versionFromAncestors(input.packageRoot, name, readFile);
    if (fromAncestors !== null) return fromAncestors;
  }

  return null;
}

/** The directory that holds this package's `package.json`. */
export function pluginPackageRoot(): string {
  return fileURLToPath(new URL("..", import.meta.url));
}

function normalizeVersion(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return parseDshVersion(trimmed) === null ? null : trimmed;
}

function versionFromManifest(
  manifestPath: string,
  expectedName: string,
  readFile: (path: string) => string | null,
): string | null {
  const text = readFile(manifestPath);
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const manifest = parsed as { name?: unknown; version?: unknown };
    if (manifest.name !== expectedName) return null;
    return normalizeVersion(
      typeof manifest.version === "string" ? manifest.version : null,
    );
  } catch {
    return null;
  }
}

/**
 * Walk `node_modules` from `startDir` to the filesystem root. Scoped names are
 * path segments, so `@scope/name` becomes `node_modules/@scope/name`.
 */
function versionFromAncestors(
  startDir: string,
  packageName: string,
  readFile: (path: string) => string | null,
): string | null {
  const segments = packageName.split("/");
  let dir = startDir;
  for (;;) {
    const manifestPath = join(dir, "node_modules", ...segments, "package.json");
    const version = versionFromManifest(manifestPath, packageName, readFile);
    if (version !== null) return version;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function defaultResolvePackageJson(name: string): string | null {
  const require = createRequire(import.meta.url);
  try {
    return require.resolve(`${name}/package.json`);
  } catch {
    // The package may not export ./package.json; resolve its entry instead and
    // walk up to the owning manifest.
  }
  try {
    return owningManifest(require.resolve(name), name);
  } catch {
    return null;
  }
}

function owningManifest(entryPath: string, packageName: string): string | null {
  let dir = dirname(entryPath);
  for (;;) {
    const manifestPath = join(dir, "package.json");
    if (versionFromManifest(manifestPath, packageName, readFileOrNull) !== null) {
      return manifestPath;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readFileOrNull(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}
