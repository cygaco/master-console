const fs = require("fs");
const { PATHS } = require("./paths");

function readOneshotStore(storePath = PATHS.oneshotStore) {
  let raw;
  try {
    raw = fs.readFileSync(storePath, "utf8");
  } catch {
    return {};
  }
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function readRetroDirs(retrosDir = PATHS.oneshotRetros) {
  try {
    return fs.readdirSync(retrosDir);
  } catch {
    return [];
  }
}

const NO_STORE_LINE =
  "Oneshot rebuilds a product from its written specs, and this project has no oneshot build set up yet. To start a new project, use /mode:sprint.";

function oneshotStoreExists(storePath = PATHS.oneshotStore) {
  try {
    return fs.statSync(storePath).isFile();
  } catch {
    return false;
  }
}

function readStoreOrExit(storePath = PATHS.oneshotStore) {
  if (!oneshotStoreExists(storePath)) {
    console.error(NO_STORE_LINE);
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(storePath, "utf8"));
}

module.exports = {
  readOneshotStore,
  readRetroDirs,
  oneshotStoreExists,
  readStoreOrExit,
  NO_STORE_LINE,
};

if (require.main === module && process.argv.includes("--check")) {
  readStoreOrExit();
}
