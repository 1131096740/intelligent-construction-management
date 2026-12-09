#!/usr/bin/env node
/**
 * 渲染指定章节的 1080p 高清教学成片，并执行两遍式 EBU R128 响度统一（-16 LUFS）。
 * 用法：node scripts/render-chapter.mjs --chapter ch01
 */

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(PROJECT_DIR, "../..");
const OUT_DIR = resolve(PROJECT_DIR, "out");
const TRAINING_OUT_DIR = resolve(REPO_ROOT, "docs/training/contract-department/output");

function parseChapter(argv) {
  const idx = argv.indexOf("--chapter");
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : "ch01";
}

function twoPassLoudnorm(inputMp4, outputMp4) {
  // Pass 1: measure loudness stats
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

  // Pass 2: apply linear loudness normalization while copying H.264 video stream losslessly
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
  const chapterId = parseChapter(process.argv.slice(2));
  if (chapterId !== "ch01") {
    throw new Error(`当前仅启用第 1 章（ch01）样片渲染，收到：${chapterId}`);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(TRAINING_OUT_DIR, { recursive: true });

  console.log("[1/3] 同步截图、配音、配乐与精确帧时长...");
  execFileSync("node", ["scripts/prepare-assets.mjs", "--chapter", chapterId], {
    cwd: PROJECT_DIR,
    stdio: "inherit",
  });

  const timing = JSON.parse(readFileSync(resolve(PROJECT_DIR, "src/generated/ch01-timing.json"), "utf8"));
  const rawMp4 = resolve(OUT_DIR, `${chapterId}-raw.mp4`);
  const finalName = `建工智管-合同部实战指南-第1章-${timing.title}.mp4`;
  const finalMp4 = resolve(OUT_DIR, finalName);
  const trainingOutMp4 = resolve(TRAINING_OUT_DIR, finalName);

  console.log(`[2/3] Remotion 渲染 1080p MP4 (${timing.totalFrames} 帧, ${timing.totalDurationSec}s)...`);
  execFileSync(
    "npx",
    [
      "remotion",
      "render",
      "src/index.ts",
      "Chapter01",
      rawMp4,
      "--codec",
      "h264",
      "--crf",
      "18",
      "--pixel-format",
      "yuv420p",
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
