#!/usr/bin/env node
/**
 * 渲染指定章节（ch01～ch08）的 1080p 高清教学成片，并执行两遍式 EBU R128 响度统一（-16 LUFS）。
 * 用法：
 *   node scripts/render-chapter.mjs --chapter ch02
 *   node scripts/render-chapter.mjs --chapter ch02 --concurrency 2
 */

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(PROJECT_DIR, "../..");
const OUT_DIR = resolve(PROJECT_DIR, "out");
const TRAINING_OUT_DIR = resolve(REPO_ROOT, "docs/training/contract-department/output");

function parseArgs(argv) {
  const args = {
    chapter: "ch01",
    entry: null,
    composition: null,
    concurrency: "2",
    port: null,
    skipPrepare: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--chapter") args.chapter = argv[++i];
    else if (a === "--entry") args.entry = argv[++i];
    else if (a === "--composition") args.composition = argv[++i];
    else if (a === "--concurrency") args.concurrency = argv[++i];
    else if (a === "--port") args.port = argv[++i];
    else if (a === "--skip-prepare") args.skipPrepare = true;
  }
  return args;
}

function sanitizeFilePart(text) {
  return text
    .replace(/[\\/:*?"<>|]/g, "·")
    .replace(/\s+/g, "")
    .replace(/·+/g, "·")
    .replace(/^·|·$/g, "");
}

function twoPassLoudnorm(inputMp4, outputMp4) {
  const pass1 = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      inputMp4,
      "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=9:print_format=json",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" }
  );
  const stderr = pass1.stderr || "";
  const match = stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!match) {
    throw new Error(`loudnorm 分析失败:\n${stderr.slice(-800)}`);
  }
  const stats = JSON.parse(match[0]);
  console.log(
    `[loudnorm] measured_I=${stats.input_i} LUFS, measured_TP=${stats.input_tp} dBTP, offset=${stats.target_offset}`
  );

  const af = [
    `loudnorm=I=-16:TP=-1.5:LRA=9`,
    `measured_I=${stats.input_i}`,
    `measured_TP=${stats.input_tp}`,
    `measured_LRA=${stats.input_lra}`,
    `measured_thresh=${stats.input_thresh}`,
    `offset=${stats.target_offset}`,
    `linear=true`,
  ].join(":");

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      inputMp4,
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-af",
      af,
      "-movflags",
      "+faststart",
      outputMp4,
    ],
    { stdio: "inherit" }
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const chapterId = args.chapter;
  const numMatch = /^ch0?(\d+)$/.exec(chapterId);
  if (!numMatch) {
    throw new Error(`章节编号格式无效：${chapterId}（示例：ch01～ch08）`);
  }
  const numStr = String(Number(numMatch[1])).padStart(2, "0");

  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(TRAINING_OUT_DIR, { recursive: true });

  if (!args.skipPrepare) {
    console.log(`[1/3] 同步 ${chapterId} 截图、配音与精确帧时长...`);
    execFileSync("node", ["scripts/prepare-assets.mjs", "--chapter", chapterId], {
      cwd: PROJECT_DIR,
      stdio: "inherit",
    });
  }

  const timingPath =
    chapterId === "ch01"
      ? resolve(PROJECT_DIR, "src/generated/ch01-timing.json")
      : resolve(PROJECT_DIR, "src/chapters", chapterId, "timing.json");
  if (!existsSync(timingPath)) {
    throw new Error(`未找到时序文件：${timingPath}`);
  }
  const timing = JSON.parse(readFileSync(timingPath, "utf8"));

  const defaultEntry =
    chapterId === "ch01" ? "src/index.ts" : `src/chapters/${chapterId}/entry.ts`;
  const entry = args.entry || defaultEntry;
  const composition = args.composition || `Chapter${numStr}`;

  const rawMp4 = resolve(OUT_DIR, `${chapterId}-raw.mp4`);
  const safeTitle = sanitizeFilePart(timing.title);
  const finalName = `建工智管-合同部实战指南-第${timing.number}章-${safeTitle}.mp4`;
  const finalMp4 = resolve(OUT_DIR, finalName);
  const trainingOutMp4 = resolve(TRAINING_OUT_DIR, finalName);

  const port = args.port || String(3100 + Number(numMatch[1]));

  console.log(
    `[2/3] Remotion 渲染 ${composition} 1080p MP4 (${timing.totalFrames} 帧, ${timing.totalDurationSec}s, concurrency=${args.concurrency}, port=${port})...`
  );
  execFileSync(
    "npx",
    [
      "remotion",
      "render",
      entry,
      composition,
      rawMp4,
      "--codec",
      "h264",
      "--crf",
      "18",
      "--pixel-format",
      "yuv420p",
      "--concurrency",
      String(args.concurrency),
      "--port",
      port,
    ],
    { cwd: PROJECT_DIR, stdio: "inherit" }
  );

  console.log("[3/3] 执行 -16 LUFS 响度统一与 faststart 封装...");
  twoPassLoudnorm(rawMp4, finalMp4);
  copyFileSync(finalMp4, trainingOutMp4);

  console.log(`Done! Output: ${finalMp4}`);
  console.log(`Copied to: ${trainingOutMp4}`);
}

main();
