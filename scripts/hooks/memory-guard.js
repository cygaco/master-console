#!/usr/bin/env node

const path = require("path");
const { PROJECT, relPath, PATHS } = require("./lib/paths");
const { logEvent } = require("./lib/logger");
const { readShellCommand } = require("./lib/shell-command");

const PROTECTED_FILES = [
  "events.jsonl",
  "learnings.jsonl",
  "systems.jsonl",
  "traces.jsonl",
];

const eventsDir =
  PATHS.events || path.join(PROJECT, ".claude", "project", "events");
const memoryDir =
  PATHS.memory || path.join(PROJECT, ".claude", "project", "memory");
const PROTECTED_PATHS = [
  relPath(path.join(eventsDir, "events.jsonl")),
  relPath(path.join(memoryDir, "learnings.jsonl")),
  relPath(path.join(memoryDir, "systems.jsonl")),
  relPath(path.join(memoryDir, "traces.jsonl")),
];

function block(reason) {
  logEvent("block", "system", "memory-guard-blocked", "", reason);
  console.log(JSON.stringify({ decision: "block", reason }));
  process.exit(0);
}

function isProtectedPath(filePath) {
  const rel = relPath(filePath);
  return PROTECTED_PATHS.some((p) => rel === p || rel.endsWith("/" + p));
}

function isProtectedFile(str) {
  return PROTECTED_FILES.some((f) => str.includes(f));
}

function stripNonTargetText(cmd) {
  let s = cmd;
  s = s.replace(/(^|\s)#[^\n]*/g, "$1");
  s = s.replace(
    /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[\s\S]*?^\s*\2\s*$/gm,
    " ",
  );
  s = s.replace(
    /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[\s\S]*?\\n\s*\2(?=\\n|$|\s)/g,
    " ",
  );
  s = s.replace(/(^|\s)(-a?m|--message)(\s+|=)(".*?"|'.*?'|\S+)/g, "$1");
  s = s.replace(/(^|\s)(-F|--file)(\s+|=)(".*?"|'.*?'|\S+)/g, "$1");
  return s;
}

function writeTargetsText(strippedCmd) {
  const s = strippedCmd.replace(/\bgit\s+(rm|mv|cp)\b/g, "git __vcs_$1__");
  const targets = [];
  const redir = /(?<!=)>>?\s*([^\s>&|;]+)/g;
  let m;
  while ((m = redir.exec(s)) !== null) {
    targets.push(m[1]);
  }
  const tee = /\btee\b((?:\s+(?:-\S+|[^\s|;&]+))*)/g;
  while ((m = tee.exec(s)) !== null) {
    for (const tok of m[1].split(/\s+/).filter(Boolean)) {
      if (!tok.startsWith("-")) targets.push(tok);
    }
  }
  const fileops = /\b(cp|mv|rm)\b((?:\s+(?:-\S+|[^\s|;&]+))*)/g;
  while ((m = fileops.exec(s)) !== null) {
    for (const tok of m[2].split(/\s+/).filter(Boolean)) {
      if (!tok.startsWith("-")) targets.push(tok);
    }
  }
  return targets.join(" ");
}

function truncateTargets(strippedCmd) {
  const out = [];
  const re = /\btruncate\b((?:\s+(?:-\S+|[^\s|;&]+))*)/g;
  let m;
  while ((m = re.exec(strippedCmd)) !== null) {
    for (const tok of m[1].split(/\s+/).filter(Boolean)) {
      if (tok.startsWith("-")) continue;
      out.push(tok);
    }
  }
  return out.join(" ");
}

function words(part) {
  return (part.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || []).map((w) => w.replace(/["']/g, ""));
}

function gitCall(args) {
  let i = 0;
  let plain = true;
  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "-C") {
      i += 2;
      continue;
    }
    if (args[i] !== "--no-pager") plain = false;
    i += args[i] === "-c" ? 2 : 1;
  }
  return { sub: args[i], rest: args.slice(i + 1), plain };
}

const GIT_READ = /^(status|log|diff|show|ls-files|grep|blame|rev-parse|cat-file|describe|branch)$/;
const FIND_ACTS = /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;

function isReadOnlyPart(part) {
  if (/^\s*$/.test(part)) return true;
  const [program, ...args] = words(part);
  if (/^(cd|cat|head|tail|more|wc|grep|ls)$/.test(program)) return true;
  if (program === "node") {
    return /(^|[\/\\])scripts[\/\\]events[\/\\]cli\.js$/.test(args[0] || "") && args[1] === "query";
  }
  if (part.includes("$")) return false;
  const bare = args.map((a) => a.replace(/\\/g, ""));
  if (program === "less") return !bare.some((a) => /^(-[A-Za-z]*[oO]|--log)/i.test(a));
  if (program === "rg") return !bare.some((a) => a.startsWith("--pre"));
  if (program === "find") return !bare.some((a) => FIND_ACTS.test(a));
  if (program === "git") {
    const g = gitCall(bare);
    if (!g.plain || !GIT_READ.test(g.sub || "")) return false;
    if (g.rest.some((a) => /^(--ou|--op|-O)/.test(a))) return false;
    return g.sub !== "branch" || g.rest.every((a) => /^(--list|-a|-r|-v|-vv)$/.test(a));
  }
  return false;
}

function optionNamesStore(args, re) {
  return args.some((a, i) => re.test(a) && (isProtectedFile(a) || isProtectedFile(args[i + 1] || "")));
}

function writesStore(part) {
  let w = words(part.replace(/>>\s*[^\s|;&]+/g, " "));
  while (w.length && /^([({]|sudo|env|command|nohup|time|then|do|xargs|[A-Za-z_]\w*=.*)$/.test(w[0])) w = w.slice(1);
  if (!w.length) return false;
  const program = w[0].replace(/^[({]+/, "").replace(/^.*\//, "").replace(/\\/g, "").replace(/\.exe$/i, "");
  const args = w.slice(1);
  if (!args.some(isProtectedFile)) return false;
  const has = (re) => args.some((a) => re.test(a));
  if (/^(rm|mv|truncate)$/.test(program)) return true;
  if (program === "cp") return isProtectedFile(args[args.length - 1]);
  if (program === "tee") return !has(/^(-a|--append)$/);
  if (program === "sed") return has(/^(-[A-Za-z]*i|--in-place)/);
  if (program === "less") return optionNamesStore(args, /^(-[A-Za-z]*[oO]|--log)/i);
  if (program === "find") {
    if (has(/^-delete$/) || optionNamesStore(args, /^-(fprint0?|fprintf|fls)$/)) return true;
    return args.some(
      (a, i) => /^-(exec|execdir|ok|okdir)$/.test(a) && !/^(cat|head|tail|wc|grep|ls)$/.test(args[i + 1] || ""),
    );
  }
  if (program !== "git") return false;
  const { sub, rest } = gitCall(args);
  const flag = (re) => rest.some((a) => re.test(a));
  if (optionNamesStore(rest, /^--ou/)) return true;
  if (!rest.some(isProtectedFile)) return false;
  if (sub === "rm") return !flag(/^--cached$/);
  if (sub === "restore") return !flag(/^(--staged|-S)$/) || flag(/^(--worktree|-W)$/);
  if (sub === "reset") return flag(/^--(hard|merge|keep)$/);
  if (sub === "clean") return !flag(/^(--dry-run|-[A-Za-z]*n[A-Za-z]*)$/);
  if (sub === "apply") return !flag(/^--(check|stat|numstat)$/);
  if (sub === "stash" || sub === "worktree") return !/^(list|show)$/.test(rest[0] || "");
  return /^(checkout|switch|mv|am|merge|pull|cherry-pick|revert|rebase)$/.test(sub || "");
}

let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    const event = JSON.parse(input);
    const toolName = event.tool_name || "";

    if (event.tool_response !== undefined) {
      process.exit(0);
    }

    const sc = readShellCommand(event);
    if (sc) {
      const command = sc.command;
      const cmd = command.trim();

      if (!cmd || !isProtectedFile(cmd)) {
        process.exit(0);
      }

      if (/appendFileSync/.test(cmd) && !/writeFileSync/.test(cmd)) {
        process.exit(0);
      }

      if (cmd.includes("setup-system")) {
        process.exit(0);
      }

      const fastPathText = cmd.replace(/\d?>&\d+/g, "").replace(/\d?>\s*\/dev\/(null|stderr|stdout)/g, "");
      const plainChain = !/[;|\r\n`>]|\$\(|<\(|(?<!&)&(?!&)/.test(fastPathText);
      const subCmds = cmd.split(/\s*&&\s*/);
      const allSafe = plainChain && subCmds.every(isReadOnlyPart);
      if (allSafe) {
        process.exit(0);
      }

      const cmdNoProse = stripNonTargetText(cmd);
      const cmdForRedirectCheck = cmdNoProse
        .replace(/\d?>&\d+/g, "")
        .replace(/\d?>\s*\/dev\/(null|stderr|stdout)/g, "");

      const targets = writeTargetsText(cmdForRedirectCheck);
      const targetsProtected = (f) => targets.includes(f);

      const storeWrite = cmdForRedirectCheck.split(/&&|\|\||[;|&\r\n`]|\$\(|<\(/).find(writesStore);
      const nodeWrite =
        /\bnode\b[\s\S]*\s(-e|-p|-pe|--eval|--print)\b/.test(cmdNoProse) &&
        PROTECTED_FILES.some((f) => {
          const name = f.replace(/\./g, "\\.");
          return new RegExp(
            "\\b(?:(?:unlink|rm|rename|truncate|createWriteStream)(?:Sync)?\\s*\\([^)]*|copyFile(?:Sync)?\\s*\\([^),]*,[^)]*)" + name,
          ).test(cmdNoProse);
        });
      if (storeWrite !== undefined || nodeWrite) {
        block("A command that writes or deletes a protected store is blocked. These files are append-only.");
      }

      if (
        />>/.test(cmdForRedirectCheck) &&
        !/(?<![>])>\s*[^>]/.test(cmdForRedirectCheck.replace(/>>/g, ""))
      ) {
        process.exit(0);
      }

      if (
        /(?<!=)>\s*[^>&]/.test(cmdForRedirectCheck) &&
        !/>>/.test(cmdForRedirectCheck.split(">")[0] + ">")
      ) {
        for (const f of PROTECTED_FILES) {
          const overwriteTarget = /(?<!=)(?<!>)>\s*([^\s>&|;]+)/.exec(
            cmdForRedirectCheck,
          );
          if (overwriteTarget && overwriteTarget[1].includes(f)) {
            block(
              `Overwrite redirect to ${f} blocked. Use logger.js for events or appendFileSync for memory files.`,
            );
          }
        }
      }

      if (/writeFileSync/.test(cmdNoProse)) {
        for (const f of PROTECTED_FILES) {
          const wfsArg = new RegExp(
            "writeFileSync\\s*\\(\\s*[`'\"][^`'\"]*" +
              f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
          );
          if (wfsArg.test(cmdNoProse)) {
            block(
              `writeFileSync on ${f} blocked. These files are append-only. Use logger.js or appendFileSync.`,
            );
          }
        }
      }

      if (/\btruncate\b/.test(cmdNoProse)) {
        for (const f of PROTECTED_FILES) {
          if (targetsProtected(f) || truncateTargets(cmdNoProse).includes(f)) {
            block(`truncate on ${f} blocked. These files are append-only.`);
          }
        }
      }

      if (/\brm\b/.test(cmdNoProse)) {
        for (const f of PROTECTED_FILES) {
          if (targetsProtected(f)) {
            block(`rm on ${f} blocked. These files are append-only.`);
          }
        }
      }

      if (
        /\b(echo|printf)\b/.test(cmdNoProse) &&
        /(?<!=)(?<!>)>\s*[^>&]/.test(cmdForRedirectCheck)
      ) {
        for (const f of PROTECTED_FILES) {
          const overwriteTarget = /(?<!=)(?<!>)>\s*([^\s>&|;]+)/.exec(
            cmdForRedirectCheck,
          );
          if (overwriteTarget && overwriteTarget[1].includes(f)) {
            block(
              `echo/printf redirect to ${f} blocked. These files are append-only.`,
            );
          }
        }
      }

      process.exit(0);
    }

    if (toolName === "Edit" || toolName === "Write") {
      const filePath = (event.tool_input || {}).file_path || "";

      if (!filePath) {
        process.exit(0);
      }

      try {
        if (require("../turbo/walkaway.js").isWalkawayPath(filePath)) {
          block(
            "The walk-away folder is written only by its own command and the prompt hook, never by an edit.",
          );
        }
      } catch (e2) {
        if (e2 && e2.code === "MODULE_NOT_FOUND") {
        } else {
          throw e2;
        }
      }

      let recordFolder = false;
      try {
        recordFolder = require("./lib/plain/asked.js").pathInFolder(filePath) === true;
      } catch {
        recordFolder = false;
      }
      if (recordFolder) {
        block(
          "The plain-language record folder is written only by the prompt hook, never by an edit.",
        );
      }

      if (filePath.includes("events.jsonl") && isProtectedPath(filePath)) {
        block(
          "Direct Edit/Write to events.jsonl blocked. Use logger.js (appendFileSync) for event logging.",
        );
      }

      if (toolName === "Write" && isProtectedPath(filePath)) {
        block(
          `Write (full overwrite) to ${path.basename(filePath)} blocked. Use Edit for surgical changes or appendFileSync for appending.`,
        );
      }

      process.exit(0);
    }

    process.exit(0);
  } catch (e) {
    logEvent(
      "block",
      "system",
      "memory-guard-parse-error",
      "",
      String(e).slice(0, 200),
    );
    console.log(
      JSON.stringify({
        decision: "block",
        reason:
          "memory-guard: parse error (fail-closed) — " +
          String(e).slice(0, 100),
      }),
    );
    process.exit(0);
  }
});
