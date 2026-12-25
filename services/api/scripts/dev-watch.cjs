#!/usr/bin/env node
"use strict";

const { spawn } = require("node:child_process");
const path = require("node:path");
const ts = require("typescript");

const apiRoot = path.resolve(__dirname, "..");
const configPath = ts.findConfigFile(apiRoot, ts.sys.fileExists, "tsconfig.build.json");
if (!configPath) {
  console.error("Failed to locate services/api/tsconfig.build.json");
  process.exit(1);
}

const entryFile = path.join(apiRoot, "dist", "main.js");
const passthroughArgs = process.argv.slice(2);

let child = null;
let stopping = false;
let pendingRestart = false;
let shuttingDown = false;
let killTimer = null;

function clearKillTimer() {
  if (killTimer) {
    clearTimeout(killTimer);
    killTimer = null;
  }
}

function startServer() {
  if (shuttingDown) {
    return;
  }
  const proc = spawn(process.execPath, ["--enable-source-maps", entryFile, ...passthroughArgs], {
    cwd: apiRoot,
    stdio: "inherit"
  });
  child = proc;

  proc.on("exit", (code, signal) => {
    clearKillTimer();
    if (child === proc) {
      child = null;
    }
    stopping = false;

    if (shuttingDown) {
      process.exit(code ?? 0);
      return;
    }

    if (pendingRestart) {
      pendingRestart = false;
      startServer();
    }
  });
}

function scheduleRestart() {
  if (shuttingDown) {
    return;
  }
  if (!child) {
    pendingRestart = false;
    startServer();
    return;
  }
  pendingRestart = true;
  if (stopping) {
    return;
  }
  stopping = true;
  child.kill("SIGTERM");
  killTimer = setTimeout(() => {
    if (child && !child.killed) {
      child.kill("SIGKILL");
    }
  }, 5000);
  killTimer.unref();
}

const reportDiagnostic = ts.createDiagnosticReporter(ts.sys, true);
const reportWatchStatus = ts.createWatchStatusReporter(ts.sys, true);

const host = ts.createWatchCompilerHost(
  configPath,
  {},
  ts.sys,
  ts.createEmitAndSemanticDiagnosticsBuilderProgram,
  reportDiagnostic,
  (diagnostic, newLine, options, errorCount) => {
    reportWatchStatus(diagnostic, newLine, options, errorCount);
    if (errorCount === 0) {
      scheduleRestart();
    }
  }
);

const watchProgram = ts.createWatchProgram(host);

function shutdown(signal) {
  if (shuttingDown) {
    if (child && !child.killed) {
      child.kill("SIGKILL");
    }
    process.exit(1);
    return;
  }
  shuttingDown = true;
  pendingRestart = false;
  watchProgram.close();

  if (!child) {
    process.exit(0);
    return;
  }

  child.kill(signal);
  killTimer = setTimeout(() => {
    if (child && !child.killed) {
      child.kill("SIGKILL");
    }
    process.exit(1);
  }, 5000);
  killTimer.unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("exit", () => {
  if (child && !child.killed) {
    child.kill("SIGKILL");
  }
});
