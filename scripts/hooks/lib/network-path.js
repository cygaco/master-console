"use strict";
function isNetworkPath(value) {
  if (typeof value !== "string" || value.length < 2) return false;
  const a = value.charCodeAt(0);
  const b = value.charCodeAt(1);
  return (a === 0x2f || a === 0x5c) && (b === 0x2f || b === 0x5c);
}

const REFUSAL_MESSAGE = (where) => `a network path is refused: ${where}`;

module.exports = { isNetworkPath, REFUSAL_MESSAGE };
