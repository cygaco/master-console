"use strict";

function journalOff() {
  try {
    return require("./project-config").getJournalSetting() === "off";
  } catch {
    return false;
  }
}

const JOURNAL_KINDS = Object.freeze(["prompt", "tool", "plan", "inbox"]);

module.exports = { journalOff, JOURNAL_KINDS };
