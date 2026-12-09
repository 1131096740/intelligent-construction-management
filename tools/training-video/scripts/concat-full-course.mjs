#!/usr/bin/env node
/**
 * 将已通过 -16 LUFS 响度统一的 8 章高清 MP4 无损拼接为完整长视频，
 * 自动写入原生 MP4 章节书签（第 1 章～第 8 章），并复测成片规格与综合响度。
 *
 * 用法：node scripts/concat-full-course.mjs
 */

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(PROJECT_DIR, "../..");
const OUT_DIR = resolve(PROJECT_DIR, "out");
const TRAINING_OUT_DIR = resolve(REPO_ROOT, "docs/training/contract-department/output");

function sanitizeFilePart(text) {
  return text
    .replace(/[\\/:*?"<>|]/g, "·")
    .replace(/\s+/g, "")
    .replace(/·+/g, "·")
    .replace(/^·|·$/g, "");
}

function escapeMeta(text) {
  return String(text).replace(/[=;#\\\n]/g, (ch) => `\\${ch}`);
}

function probeDurationMs(filePath) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
    { encoding: "utf8" }
  ).trim();
  return Math.round(Number(out) * 1000);
}

function probeStreams(filePath) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate", "-of", "json", filePath],
    { encoding: "utf8" }
  );
  return JSON.parse(out).streams || [];
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(TRAINING_OUT_DIR, { recursive: true });

  const chapters = [];
  for (let n = 1; n <= 8; n += 1) {
    const chId = `ch0${n}`;
    const timingPath =
      n === 1
        ? resolve(PROJECT_DIR, "src/generated/ch01-timing.json")
        : resolve(PROJECT_DIR, `src/chapters/${chId}/timing.json`);
    const timing = JSON.parse(readFileSync(timingPath, "utf8"));
    const safeTitle = sanitizeFilePart(timing.title);
    const fileName = `建工智管-合同部实战指南-第${timing.number}章-${safeTitle}.mp4`;
    const filePath = resolve(TRAINING_OUT_DIR, fileName);
    if (!existsSync(filePath)) {
      throw new Error(`缺少第 ${n} 章成片：${filePath}`);
    }
    const durationMs = probeDurationMs(filePath);
    const streams = probeStreams(filePath);
    const v = streams.find((s) => s.codec_type === "video");
    const a = streams.find((s) => s.codec_type === "audio");
    if (!v || !a || v.width !== 1920 || v.height !== 1080 || v.r_frame_rate !== "30/1" || a.sample_rate !== "48000") {
      throw new Error(`第 ${n} 章流规格不一致: ${JSON.stringify(streams)}`);
    }
    chapters.push({
      number: timing.number,
      title: timing.title,
      fileName,
      filePath,
      durationMs,
    });
  }

  // Build concat demuxer list + FFMETADATA1 chapter markers
  const concatListPath = resolve(OUT_DIR, "full-course-concat.txt");
  const metaPath = resolve(OUT_DIR, "full-course-chapters.ffmeta");

  const concatLines = chapters.map((c) => `file '${c.filePath.replace(/'/g, "'\\''")}'`);
  writeFileSync(concatListPath, `${concatLines.join("\n")}\n`, "utf8");

  const metaLines = [
    ";FFMETADATA1",
    `title=${escapeMeta("建工智管 · 合同部实战操作指南（全 8 章完整版）")}`,
    `artist=${escapeMeta("建工智管合同部培训")}`,
    "",
  ];
  let cursorMs = 0;
  for (const c of chapters) {
    const startMs = cursorMs;
    const endMs = cursorMs + c.durationMs;
    metaLines.push(
      "[CHAPTER]",
      "TIMEBASE=1/1000",
      `START=${startMs}`,
      `END=${endMs}`,
      `title=${escapeMeta(`第 ${c.number} 章 · ${c.title}`)}`,
      ""
    );
    cursorMs = endMs;
  }
  writeFileSync(metaPath, `${metaLines.join("\n")}\n`, "utf8");

  const finalName = "建工智管-合同部实战操作指南-完整版（全8章）.mp4";
  const outMp4 = resolve(OUT_DIR, finalName);
  const trainingMp4 = resolve(TRAINING_OUT_DIR, finalName);

  console.log(`[1/2] 无损拼接全 8 章（总时长约 ${(cursorMs / 60000).toFixed(2)} 分钟）并写入原生章节书签...`);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatListPath,
      "-i",
      metaPath,
      "-map",
      "0:v",
      "-map",
      "0:a",
      "-map_metadata",
      "1",
      "-map_chapters",
      "1",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-movflags",
      "+faststart",
      outMp4,
    ],
    { stdio: "inherit" }
  );

  rmSync(concatListPath, { force: true });
  rmSync(metaPath, { force: true });

  console.log("[2/2] 复测全片综合响度（loudnorm）与流封装...");
  const check = spawnSync(
    "ffmpeg",
    ["-i", outMp4, "-af", "loudnorm=I=-16:TP=-1.5:LRA=9:print_format=json", "-f", "null", "-"],
    { encoding: "utf8" }
  );
  const match = (check.stderr || "").match(/\{\s*"input_i"[\s\S]*?\}/);
  const stats = match ? JSON.parse(match[0]) : null;
  if (stats) {
    console.log(
      `[full-course loudnorm] input_i=${stats.input_i} LUFS, input_tp=${stats.input_tp} dBTP, input_lra=${stats.input_lra} LU`
    );
  }

  copyFileSync(outMp4, trainingMp4);
  console.log(`Done! Full-course MP4: ${trainingMp4}`);
}

main();
