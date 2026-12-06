#!/usr/bin/env node
/**
 * Runs the Khen CLI from any working directory:
 *
 *   node /path/to/khen/bin/khen-ppt.mjs check --main lyrics.txt
 *
 * File arguments are resolved against the directory you run it from. The
 * project's own files (tsconfig path aliases, images under public/) are
 * resolved against the Khen checkout.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");

const result = spawnSync(
  process.execPath,
  [
    tsxCli,
    "--tsconfig",
    path.join(projectRoot, "tsconfig.json"),
    path.join(projectRoot, "scripts", "khen-ppt.ts"),
    ...process.argv.slice(2),
  ],
  {
    stdio: "inherit",
    env: { ...process.env, KHEN_PROJECT_ROOT: projectRoot },
  },
);

process.exit(result.status ?? 1);
