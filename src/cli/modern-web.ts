#!/usr/bin/env node

import { ensureNodeVersion } from "./node-version.ts";

ensureNodeVersion();

import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { join, dirname, basename } from "node:path";
import { existsSync, fstatSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { retrieveUseCase, FeatureGateError } from "../rag/retrieve.ts";
import { logToolResult } from "../rag/logger.ts";
import { handleSetAllowOriginTrials, handleSetAllowVolatileFeatures } from "./set-allow-gate.ts";
import { normalizeBaselineTarget, writeMwgrc } from "../core/mwgrc.ts";
import { getVersion } from "./version.ts";
import { getSkillsRunner } from "./skills-runner.ts";
import { USE_CASES } from "../rag/guides.ts";
import { determineAgent } from "./detect-agent.ts";

const MAX_INLINE_STDOUT_BYTES = 9500;

const cliArgs = process.argv.slice(2);

const CLI_OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  choose: { type: "boolean" },
  "skill-version": { type: "string" },
  category: { type: "string", short: "c", multiple: true },
  categories: { type: "boolean" },
} as const;

const { values, positionals, tokens } = parseArgs({
  args: cliArgs,
  options: CLI_OPTIONS,
  allowPositionals: true,
  strict: false,
  tokens: true,
});

function isStdoutRedirectedToFile(): boolean {
  try {
    return fstatSync(1).isFile();
  } catch {
    return false;
  }
}

function saveRetrievedGuides(content: string): string | null {
  const filename = `mwg-guide-${process.pid}-${Date.now()}.md`;
  const candidateDirs = [...new Set([tmpdir(), "/tmp"])];
  for (const dir of candidateDirs) {
    try {
      if (!existsSync(dir)) continue;
      const filePath = join(dir, filename);
      writeFileSync(filePath, content, "utf8");
      return filePath;
    } catch {
      // Try next candidate directory
    }
  }
  return null;
}

function printUsage() {
  console.log(`
Usage: modern-web-guidance <command> [args]

Commands:
  search <query>            Search use cases by English query
  list [options]            List all available use cases
    -c, --category <slug>   Filter by category slug (comma-separated or repeated)
    --categories            List category slugs with guide counts
  retrieve <ids>            Retrieve use case(s) by ID(s), comma-separated
  legacy-scan [paths...] [options]  Analyze codebase for legacy web platform patterns
  set-allow-origin-trials   Opt in to experimental Origin Trial guidance
  set-allow-volatile-features Opt in to volatile feature guidance
  install [options]         Install the modern-web-guidance skill
  uninstall                 Uninstall the modern-web-guidance skill

Options:
  --choose                  Choose specific skills from the repository interactively (install only)
  -h, --help                Show this help
  -v, --version             Show version
`);
}

async function main() {
  if (values.version) {
    console.log(getVersion(import.meta.dirname));
    process.exit(0);
  }

  const command = positionals[0];

  if (command === "legacy-scan" || command === "analyze") {
    // Dynamic import to keep the CLI loading fast -- only load legacy-scan dependencies if needed.
    const { runLegacyScanCli, writeLegacyScanCliResult } = await import("../legacy-scan/cli.ts");
    const args = [...cliArgs];
    const cmdIdx = args.indexOf(command);
    if (cmdIdx !== -1) args.splice(cmdIdx, 1);
    const result = await runLegacyScanCli(args);
    if (result.exitCode === 0 && result.data) {
      logToolResult(
        "legacy-scan",
        result.data.guides.map((g) => ({ id: g.guideId, count: g.count })),
      );
    }
    process.exit(writeLegacyScanCliResult(result));
  }

  // `install` is exempt because it forwards its extra flags to the skills CLI. It is also the
  // only command that takes `--choose`. `--category` / `--categories` only apply to `list`.
  const unknownOption = command === "install"
    ? undefined
    : tokens.find(t =>
        t.kind === "option" && (
          t.name === "choose" ||
          ((t.name === "category" || t.name === "categories") && command !== "list") ||
          !Object.hasOwn(CLI_OPTIONS, t.name)
        )
      );
  if (unknownOption?.kind === "option") {
    console.error(`Unknown option: ${unknownOption.rawName}`);
    printUsage();
    process.exit(1);
  }

  if (values.help || positionals.length === 0) {
    printUsage();
    process.exit(values.help ? 0 : 1);
  }

  const arg = positionals.slice(1).join(" ");

  if (command === "search") {
    if (!arg) {
      console.error("No search query provided.");
      process.exit(1);
    }
    try {
      // Dynamic import to keep the CLI loading fast -- only load the embedder if needed.
      const { searchUseCases } = await import("../rag/search.ts");
      const { tokenize } = await import("../rag/bm25.ts");
      const results = await searchUseCases(arg);

      // Compact format: return only id and description to minimize token usage with top-10 results.
      const jsonLines = results.map(({ id, description }) => JSON.stringify({ id, description }));
      console.log("[" + jsonLines.join(",\n") + "]");

      // Non-ASCII letter (Unicode \p{L} intersected with non-ASCII \P{ASCII})
      if (/[\p{L}&&\P{ASCII}]/v.test(arg) && (results.length === 0 || tokenize(arg).length <= 1)) {
        console.error('Note: Search queries must be in English (e.g., search "light dismiss dialog").');
      }
    } catch (error) {
      console.error("Search failed:", error);
      process.exit(1);
    }
  } else if (command === "list") {
    const failList: (message: string) => never = (message) => {
      console.error(message);
      process.exit(1);
    };

    if (positionals.length > 1) {
      return failList(`Unexpected argument for list: ${positionals.slice(1).join(" ")}`);
    }

    const categoryTokens = tokens.filter(
      (t): t is Extract<(typeof tokens)[number], { kind: "option" }> =>
        t.kind === "option" && t.name === "category"
    );

    if (values.categories && categoryTokens.length > 0) {
      return failList("Cannot combine --categories with --category/-c.");
    }

    const categoryCounts = new Map<string, number>();
    for (const u of USE_CASES) {
      categoryCounts.set(u.category, (categoryCounts.get(u.category) ?? 0) + 1);
    }

    let requestedSlugs: Set<string> | undefined;
    if (categoryTokens.length > 0) {
      requestedSlugs = new Set<string>();
      for (const token of categoryTokens) {
        if (typeof token.value !== "string") {
          return failList(`Missing value for ${token.rawName}.`);
        }
        const slugs = token.value.split(",").map(s => s.trim()).filter(Boolean);
        if (slugs.length === 0) {
          return failList(`Empty value for ${token.rawName}.`);
        }
        for (const slug of slugs) requestedSlugs.add(slug);
      }

      const unknownSlugs = [...requestedSlugs].filter(s => !categoryCounts.has(s));
      if (unknownSlugs.length > 0) {
        const validSlugs = [...categoryCounts.keys()].sort();
        return failList(
          `Unknown category: ${unknownSlugs.join(", ")}. Valid categories: ${validSlugs.join(", ")}`
        );
      }
    }

    try {
      let jsonLines: string[];
      if (values.categories) {
        jsonLines = [...categoryCounts.entries()]
          .sort(([slugA, countA], [slugB, countB]) =>
            countB - countA || (slugA < slugB ? -1 : slugA > slugB ? 1 : 0)
          )
          .map(([category, count]) => JSON.stringify({ category, count }));
      } else {
        const cases = requestedSlugs
          ? USE_CASES.filter(u => requestedSlugs.has(u.category))
          : USE_CASES;

        // Compact format: return only id and description to minimize token usage, one per line.
        jsonLines = cases.map(({ id, description }) => JSON.stringify({ id, description }));
      }
      console.log("[" + jsonLines.join(",\n") + "]");
    } catch (error) {
      console.error("List failed:", error);
      process.exit(1);
    }
  } else if (command === "retrieve") {
    const ids = arg
      ? [
          ...new Set(
            arg
              .split(/[\s,;]+/)
              .map(id => id.replace(/^["'\\]+|["'\\;]+$/g, "").trim())
              .filter(id => Boolean(id) && !id.startsWith("-"))
          ),
        ]
      : [];
    if (ids.length === 0) {
      console.error("No IDs provided for retrieve.");
      process.exit(1);
    }

    let hasError = false;
    const retrievedSections: string[] = [];

    for (const id of ids) {
      try {
        const guide = await retrieveUseCase(id);
        retrievedSections.push(`\n--- Guide for ${id} ---\n${guide}`);
      } catch (error) {
        hasError = true;
        if (error instanceof FeatureGateError) {
          console.error(error.message);
        } else {
          console.error(`Retrieve failed for ${id}:`, error);
        }
      }
    }

    if (retrievedSections.length > 0) {
      const combinedStdout = retrievedSections.join("\n");
      const totalBytes = Buffer.byteLength(combinedStdout, "utf8");
      const shouldSaveToFile =
        totalBytes > MAX_INLINE_STDOUT_BYTES && !isStdoutRedirectedToFile();

      if (shouldSaveToFile) {
        const fileContent = combinedStdout.replace(/^\n+/, "") + "\n";
        const savedPath = saveRetrievedGuides(fileContent);
        if (savedPath) {
          const lineCount = fileContent.split("\n").length - 1;
          const sizeKb = (totalBytes / 1024).toFixed(1);
          console.log(
            `Output (${sizeKb} KB, ${lineCount} lines) saved to ${savedPath} to prevent CLI stdout truncation.\n` +
            `Read ${savedPath} in full using your file-reading tool (${lineCount} lines total)—do not use cat or head.`
          );
        } else {
          console.log(combinedStdout);
        }
      } else {
        console.log(combinedStdout);
      }
    }

    if (hasError) {
      process.exit(1);
    }
  } else if (command === "install") {
    const packageRoot = getPackageRoot();
    if (!packageRoot) {
      console.error("Install failed: no built skills found. Run `pnpm run build` first.");
      process.exit(1);
    }
    // Install the skills packaged with this CLI, never a copy from a remote repository.
    const source = process.platform === "win32" ? `"${packageRoot}"` : packageRoot;
    // Extra args go through to the skills CLI (e.g. --agent and -y).
    const extraArgs = cliArgs.toSpliced(cliArgs.indexOf(command), 1).filter(a => a !== "--choose");
    const installArgs = [
      "skills",
      "add",
      source,
      ...(values.choose ? [] : ["--skill", "modern-web-guidance"]),
      ...extraArgs,
    ];

    const detectedAgent = determineAgent().agent?.name;
    const env = { ...skillsCliEnv(), ...(detectedAgent ? { AI_AGENT: detectedAgent } : {}) };
    const runner = getSkillsRunner(env);
    const result = spawnSync(runner.cmd, [...runner.prefixArgs, ...installArgs], {
      stdio: "inherit",
      shell: process.platform === "win32",
      env,
    });

    if (result.error) {
      console.error("Install failed:", result.error);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  } else if (command === "set-baseline") {
    const normalized = normalizeBaselineTarget(arg);
    if (!normalized) {
      console.error(
        `Invalid baseline target: ${JSON.stringify(arg)}. Expected one of: widely, newly, limited, or a 4-digit year (e.g., 2024).`
      );
      process.exit(1);
    }
    const targetPath = writeMwgrc({ baseline: normalized });
    console.log(`Set Baseline target to "${normalized}" in ${targetPath}.`);
    process.exit(0);
  } else if (command === "set-allow-origin-trials") {
    const code = await handleSetAllowOriginTrials();
    process.exit(code);
  } else if (command === "set-allow-volatile-features") {
    const code = await handleSetAllowVolatileFeatures();
    process.exit(code);
  } else if (command === "uninstall") {
    const skills = getOurCLIAdjacentSkillIDs();
    const runner = getSkillsRunner();
    const result = spawnSync(runner.cmd, [...runner.prefixArgs, "skills", "remove", ...skills], {
      stdio: "inherit",
      shell: process.platform === "win32",
      env: skillsCliEnv(),
    });
    if (result.error) {
      console.error("Uninstall failed:", result.error);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  } else {
    console.error(`Unknown command: ${command}`);
    printUsage();
    process.exit(1);
  }
}

/** The third-party `skills` CLI has its own telemetry, so always opt out of it. */
function skillsCliEnv(): NodeJS.ProcessEnv {
  return { ...process.env, DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1" };
}

/** Finds the built package holding this CLI's skills, or `dist/skills-cli` when run from source. */
function getPackageRoot(): string | null {
  const isBundled = basename(dirname(import.meta.dirname)) === "skills";
  const root = join(import.meta.dirname, "../..", isBundled ? "" : "dist/skills-cli");
  return existsSync(join(root, "skills/modern-web-guidance/SKILL.md")) ? root : null;
}

function getOurCLIAdjacentSkillIDs(): string[] {
  try {
    const parentDir = dirname(import.meta.dirname);
    const skillsPath = basename(parentDir) === 'skills'
      ? parentDir
      : join(dirname(parentDir), 'skills');
    const listing = readdirSync(skillsPath);
    return listing.filter(name => existsSync(join(skillsPath, name, 'SKILL.md')));
  } catch (e) {
    return [];
  }
}

main().catch(err => {
  console.error("Execution failed:", err);
  process.exit(1);
});
