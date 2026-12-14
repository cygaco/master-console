#!/usr/bin/env node
import collector from "./lib/collect-sources.js";

process.exitCode = await collector.main(process.argv.slice(2));
