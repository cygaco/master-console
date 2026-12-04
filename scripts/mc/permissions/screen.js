#!/usr/bin/env node
"use strict";
const { ENGINE_COMMANDS, DEFAULT_ROWS, BOOKKEEPING_ROW } = require("./sets.js");

const files = require("./settings-files.js");

let stillWins = "";
function otherRules() {
  try {
    const root = files.projectRoot();
    stillWins = files.stillWins(root);
    return files.allowedBeyondBookkeeping(root);
  } catch {
    return null;
  }
}

const standing = (others) =>
  others === null
    ? "This project's settings could not be read, so what stays allowed is not known."
    : `Allowed now besides the bookkeeping commands: ${others.join(", ")}${stillWins}. A rule Master Console did not add stays in force.`;

const screen = (others) => {
  const clean = others !== null && others.length === 0;
  const back = clean
    ? "You can switch to asking first at any time by typing:  /mc:permissions ask-first"
    : `To take back what Master Console added, type:  /mc:permissions ask-first\n${wrap("", standing(others), "").trim()}`;
  const ask = clean
    ? `have the agent ask before it edits files or runs any command but its bookkeeping
           commands`
    : "take back the permissions Master Console added";
  return `Master Console: how much the agent may do without asking you

The default lets the agent edit this project's files and run git, Master Console's builder
command and its bookkeeping commands without asking you first.
That is how Master Console is built to work.

What keeps you covered: commit your work often, and keep Claude Code's safety check (auto mode) on
if your plan has it; not every plan does.
${back}

Worth knowing: text the agent reads (web pages, issues, files from others) can mislead it into running a program or throwing away uncommitted work.
Would you like to continue with the default?
  yes      continue with the default (Claude Code then asks you once to confirm, unless its auto
           mode or a rule of your own already allows it)
  change   see what the default allows, and leave parts out
  ask      ${ask}
`;
};

function wrap(first, text, indent = "       ") {
  const out = [];
  let line = first;
  for (const word of text.split(" ")) {
    if (line.length + word.length + 1 > 96) {
      out.push(line);
      line = indent + word;
    } else line += (line.endsWith(" ") ? "" : " ") + word;
  }
  out.push(line);
  return out.join("\n");
}

function chart(others) {
  const clean = others !== null && others.length === 0;
  const choose = clean
    ? ` To have the agent ask before
everything above except the bookkeeping commands, choose ask.`
    : `
To take back what Master Console added, choose ask.
${wrap("", standing(others), "").trim()}`;
  const bookkeeping = { ...BOOKKEEPING_ROW, plain: `${BOOKKEEPING_ROW.plain}, ${ENGINE_COMMANDS.length} named commands` };
  const rows = [...DEFAULT_ROWS, bookkeeping].map(
    (row) =>
      `${wrap(`${row.id.padEnd(4)} The agent may:`, row.plain)}\n` +
      wrap("     What it means for you:", row.implication),
  );
  return `What the default allows

${rows.join("\n\n")}

To leave parts out, say which (for example "leave out R2").${choose}
`;
}

const args = process.argv.slice(2);
if (args.length === 0) process.stdout.write(screen(otherRules()));
else if (args.length === 1 && args[0] === "--chart") process.stdout.write(chart(otherRules()));
else {
  process.stderr.write("usage: screen.js [--chart]\n");
  process.exitCode = 2;
}
