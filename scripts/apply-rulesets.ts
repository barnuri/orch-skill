#!/usr/bin/env bun

import { buildRepositoryRulesetPlan, ghxApplyCommand } from "../src/server/github/rulesets";

interface CliOptions {
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly dryRun: boolean;
}

async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid arguments");
    usage();
    return 2;
  }

  const plan = buildRepositoryRulesetPlan({
    owner: options.owner,
    repo: options.repo,
    defaultBranch: options.branch,
  });
  if (options.dryRun) {
    printCommands(plan.commands);
    return 0;
  }

  for (const command of plan.commands) {
    const process = Bun.spawn(["ghx", ...command.args], {
      stdin: command.body === undefined ? "ignore" : new Blob([JSON.stringify(command.body)]),
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await process.exited;
    if (exitCode !== 0) {
      console.error(`${command.label} failed with exit code ${exitCode}`);
      return exitCode;
    }
  }
  return 0;
}

function parseArgs(args: readonly string[]): CliOptions {
  let branch = "master";
  let dryRun = false;
  let repository = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--branch") {
      branch = requiredOption(args, ++index, arg);
      continue;
    }
    if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (repository !== "") {
      throw new Error("Specify exactly one owner/repository argument");
    }
    repository = arg;
  }
  const [owner, repo, extra] = repository.split("/");
  if (owner === undefined || owner === "" || repo === undefined || repo === "" || extra !== undefined) {
    throw new Error("Repository must use owner/repository format");
  }
  return { owner, repo, branch, dryRun };
}

function requiredOption(args: readonly string[], index: number, option: string): string {
  const value = args[index];
  if (value === undefined || value === "" || value.startsWith("--")) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function printCommands(commands: ReturnType<typeof buildRepositoryRulesetPlan>["commands"]): void {
  for (const command of commands) {
    const payload = command.body === undefined ? undefined : JSON.stringify(command.body);
    console.log(ghxApplyCommand(command, payload));
  }
}

function usage(): void {
  console.error("Usage: bun scripts/apply-rulesets.ts owner/repository [--branch master] [--dry-run]");
}

process.exitCode = await main();
