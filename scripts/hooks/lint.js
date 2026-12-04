#!/usr/bin/env node

const { spawnTool } = require("./lib/tool-path");
const { projectChecksAllowed } = require("./lib/project-checks");
const fs = require("fs");
const path = require("path");

function detectLintCommand(cwd) {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(cwd, "package.json"), "utf8"),
    );
    const scripts = pkg.scripts || {};
    if (scripts.lint) return { tool: "npm", args: ["run", "lint", "--"], perFile: false };
    if (scripts["lint:fix"])
      return { tool: "npm", args: ["run", "lint:fix", "--"], perFile: false };
  } catch {
  }

  try {
    if (fs.existsSync(path.join(cwd, "node_modules", "next"))) {
      return { tool: "npx", args: ["next", "lint", "--file", "{file}", "--no-cache"], perFile: true };
    }
  } catch {
  }

  try {
    if (fs.existsSync(path.join(cwd, "node_modules", ".bin", "eslint"))) {
      return { tool: "npx", args: ["eslint", "{file}"], perFile: true };
    }
  } catch {
  }

  return null;
}

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    const event = JSON.parse(input);
    const filePath =
      event.tool_input?.file_path || event.tool_input?.content?.file_path;

    if (!filePath || !/\.(ts|tsx|js|jsx)$/.test(filePath)) {
      process.exit(0);
    }

    const cwd = event.cwd || process.env.CLAUDE_PROJECT_DIR || ".";
    if (!projectChecksAllowed(process.env.CLAUDE_PROJECT_DIR || cwd)) process.exit(0);
    const lintConfig = detectLintCommand(cwd);

    if (!lintConfig) {
      process.exit(0);
    }

    const args = lintConfig.perFile
      ? lintConfig.args.map((a) => (a === "{file}" ? filePath : a))
      : [...lintConfig.args, filePath];

    const result = spawnTool(lintConfig.tool, args, {
      cwd,
      shims: true,
      encoding: "utf8",
      timeout: 15000,
    });
    const combined = `${result.stdout || ""}${result.stderr || ""}`;
    if (result.error || result.status !== 0) {
      const failure = new Error("lint failed");
      failure.stdout = combined;
      throw failure;
    }

    const output = combined.trim();
    if (output && !/No ESLint warnings or errors/.test(output)) {
      process.stderr.write(`Lint warnings in ${filePath}:\n${output}\n`);
    }

    process.exit(0);
  } catch (err) {
    if (err.stdout || err.stderr) {
      const output = (err.stdout || err.stderr).toString().trim();
      if (output && !/No ESLint warnings or errors/.test(output)) {
        process.stderr.write(`Lint issues:\n${output}\n`);
      }
    }
    process.exit(0);
  }
});
