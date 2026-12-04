"use strict";
const fs = require("fs");
const path = require("path");

function freeSibling(root, rel) {
  if (!fs.existsSync(path.join(root, rel))) return rel;
  let n = 2;
  while (fs.existsSync(path.join(root, `${rel}.${n}`))) n++;
  return `${rel}.${n}`;
}

module.exports = { freeSibling };
