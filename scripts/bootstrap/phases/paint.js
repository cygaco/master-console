#!/usr/bin/env node
"use strict";

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const existing = require("../lib/existing-project");

function defaultHttpGet(url) {
  return new Promise((resolve) => {
    let mod;
    try {
      const target = new URL(url);
      mod = target.protocol === "https:" ? https : http;
    } catch {
      resolve({ status: 0 });
      return;
    }
    let settled = false;
    const done = (status) => { if (!settled) { settled = true; resolve({ status }); } };
    const req = mod.get(url, { timeout: 5000 }, (res) => {
      const status = res.statusCode || 0;
      res.resume();
      done(status);
    });
    req.on("error", () => done(0));
    req.on("timeout", () => { req.destroy(); done(0); });
  });
}

function checkServeUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return { ok: false, reason: "the serve URL is not a valid URL" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "the serve URL must start with http:// or https://" };
  if (u.username || u.password) return { ok: false, reason: "the serve URL must not contain a user name or password" };
  if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return { ok: false, reason: "the serve URL must point at this computer (localhost, 127.0.0.1 or [::1])" };
  return { ok: true };
}

async function verifyServe(opts) {
  const o = opts || {};
  const serveUrl = o.serveUrl || null;
  const httpGet = typeof o.httpGet === "function" ? o.httpGet : defaultHttpGet;
  const checks = { http200: false };
  const reasons = [];

  if (!serveUrl) {
    reasons.push("serve FAILED (no serveUrl to probe; cannot confirm on-screen)");
    return { pass: false, checks, reasons };
  }
  const allowed = checkServeUrl(serveUrl);
  if (!allowed.ok) {
    reasons.push(`serve FAILED (${allowed.reason})`);
    return { pass: false, checks, reasons };
  }
  let probe;
  try { probe = await httpGet(serveUrl); }
  catch (e) { probe = { status: 0 }; reasons.push(`serve probe threw: ${e.message}`); }
  const status = probe && typeof probe.status === "number" ? probe.status : 0;
  checks.http200 = status === 200;
  reasons.push(checks.http200 ? `serve OK (HTTP 200 from ${serveUrl})` : `serve FAILED (HTTP ${status || "no-response"} from ${serveUrl})`);
  return { pass: checks.http200, checks, reasons };
}

async function run(ctx) {
  const { product, log, repoRoot, dryRun } = ctx;

  const isExisting = typeof ctx.existingProject === "boolean"
    ? ctx.existingProject
    : Boolean(repoRoot) && existing.isExistingProject(repoRoot);
  const wantServe = Boolean(ctx.args && ctx.args.serveUrl) && !dryRun;
  if (isExisting && repoRoot && !wantServe) {
    const d = existing.detectProject(repoRoot);
    const data = { appCommands: d.appCommands, existingProject: true };
    let message = existing.appCommandsSentence(d);
    const wanted = ctx.args && ctx.args.runApp;
    if (wanted && !dryRun) {
      if (fs.existsSync(path.join(repoRoot, "package.json"))) {
        const r = await existing.runAppScript(repoRoot, wanted, {});
        data.appRun = r;
        message = r.message;
      } else {
        data.appRun = { ran: false, script: wanted, message };
      }
    } else if (wanted) {
      message = `[dry-run] would run \`${existing.npmCommandText(wanted)}\`. ${message}`;
    }
    return { ok: true, status: "done", message, data };
  }

  let scaffoldNote = "";
  if (!dryRun && repoRoot && !isExisting) {
    try {
      const pkgPath = path.join(repoRoot, "package.json");
      if (!fs.existsSync(pkgPath)) {
        const { scaffoldApp } = require("../../scaffold/app");
        const slug = String(product || path.basename(repoRoot) || "app")
          .toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "");
        const res = scaffoldApp({ repoRoot, slug, install: false, log: log || (() => {}) });
        if (res && res.ok && !res.alreadyPresent) {
          scaffoldNote = ` — app scaffold materialized (${res.created.length} files; run npm install before serving)`;
          if (log) log(`paint: app scaffold materialized (${res.created.length} files)`);
        } else if (res && !res.ok) {
          scaffoldNote = ` — app scaffold not created: ${res.error}`;
          if (log) log(`paint: app scaffold not created: ${res.error}`);
        }
      }
    } catch (e) {
      scaffoldNote = ` — app scaffold failed: ${e.message}`;
      if (log) log(`paint: app scaffold failed: ${e.message}`);
    }
  }

  const args = ctx.args || {};
  if (args.serveUrl && !dryRun) {
    const v = await verifyServe({ serveUrl: args.serveUrl });
    const text = v.reasons.join("; ");
    if (v.pass) {
      return { ok: true, status: "done", message: text + scaffoldNote, data: { serveUrl: args.serveUrl } };
    }
    return { ok: false, status: "failed", message: text + scaffoldNote, data: { serveUrl: args.serveUrl } };
  }

  if (log) {
    log(product
      ? `paint target: Epic-1 first sprint for '${product}' (product-side execution)`
      : "paint target: Epic-1 first sprint (product-side execution)");
  }

  const pkgExists = Boolean(repoRoot) && fs.existsSync(path.join(repoRoot, "package.json"));
  let appPart;
  if (pkgExists) {
    appPart = "There is a package.json: read it first. If it has install-time scripts (preinstall, install, postinstall, prepare) " +
      "or dependencies you did not expect for this app, stop and ask the person before running anything. " +
      "Otherwise run `npm install` and start the app. ";
  } else {
    appPart = "There is no app yet (no package.json" + (scaffoldNote ? scaffoldNote.replace(/^ — /, "; ") : "") + "): create the app first. ";
  }
  return {
    ok: false,
    status: "needs_orchestration",
    message: "paint execution is product-side" + scaffoldNote,
    orchestration_prompt:
      "Execute Epic-1's first sprint product-side. " + appPart +
      "Then run the driver again with `--serve-url http://localhost:<port>` (re-invoke `paint --serve-url <url>`; the address may also be 127.0.0.1 or [::1]): " +
      "the step finishes only when that URL answers HTTP 200. It runs no build and no other check, so run and check the build yourself. " +
      "Do not claim success on anything less than that answer.",
    data: { firstAction: "Epic-1 S1: bring the first usable screen up locally from the generated scaffold." },
  };
}

module.exports = { name: "paint", verifyServe, checkServeUrl, run };
