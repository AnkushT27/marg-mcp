#!/usr/bin/env node
/**
 * Build a one-click Claude Desktop Extension (.mcpb) bundle for marg-mcp.
 * Output: dist/marg-mcp-<version>.mcpb
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version;

if (!existsSync(join(root, "lib", "index.js"))) {
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
}

const distDir = join(root, "dist");
mkdirSync(distDir, { recursive: true });
const outFile = join(distDir, `marg-mcp-${version}.mcpb`);
if (existsSync(outFile)) rmSync(outFile);

const stage = mkdtempSync(join(tmpdir(), "marg-mcpb-"));
try {
  cpSync(join(root, "lib"), join(stage, "lib"), { recursive: true });
  cpSync(join(root, "skills"), join(stage, "skills"), { recursive: true });
  cpSync(join(root, "README.md"), join(stage, "README.md"));
  cpSync(join(root, "LICENSE"), join(stage, "LICENSE"));

  const bundlePkg = {
    name: pkg.name,
    version: pkg.version,
    type: pkg.type,
    main: pkg.main,
    dependencies: pkg.dependencies,
  };
  writeFileSync(join(stage, "package.json"), JSON.stringify(bundlePkg, null, 2) + "\n");
  if (existsSync(join(root, "package-lock.json"))) {
    cpSync(join(root, "package-lock.json"), join(stage, "package-lock.json"));
  }

  execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: stage,
    stdio: "inherit",
  });
  rmSync(join(stage, "package-lock.json"), { force: true });

  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  manifest.version = version;
  writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  execFileSync(
    "python3",
    [
      "-c",
      `import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root_dir, dirs, files in os.walk(src):
        dirs.sort()
        files.sort()
        for f in files:
            full = os.path.join(root_dir, f)
            rel = os.path.relpath(full, src)
            zf.write(full, rel)
`,
      stage,
      outFile,
    ],
    { stdio: "inherit" },
  );

  const bytes = statSync(outFile).size;
  const sha256 = createHash("sha256").update(readFileSync(outFile)).digest("hex");
  console.log(`Built ${outFile} (${(bytes / 1024).toFixed(1)} KB, sha256: ${sha256})`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
