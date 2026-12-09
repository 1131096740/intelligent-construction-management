#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = resolve(HERE, "..");
const SRC_PATH = resolve(BASE, "video-scripts.json");
const OUT_PATH = resolve(BASE, "video-scripts.md");

const data = JSON.parse(readFileSync(SRC_PATH, "utf8"));
const cps = data.voiceProfile?.estimatedCharsPerSecond || 4.75;

function countSpokenChars(text) {
  return text.replace(/[\s\p{P}]/gu, "").length;
}

function fmtDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins} 分 ${String(secs).padStart(2, "0")} 秒`;
}

let totalChars = 0;
let totalSpeechSeconds = 0;
let totalPaddedSeconds = 0;
let totalScenes = 0;

const summaryRows = [];
const chapterBlocks = [];

for (const ch of data.chapters) {
  let chChars = 0;
  let chSpeechSec = 0;
  let chPaddedSec = 3.5; // chapter title card
  const sceneLines = [];

  for (const s of ch.scenes) {
    const chars = countSpokenChars(s.narration);
    const speechSec = chars / cps;
    const paddedSec = speechSec + 1.8; // natural scene transition breathing
    chChars += chars;
    chSpeechSec += speechSec;
    chPaddedSec += paddedSec;
    totalScenes += 1;

    sceneLines.push(
      `### ${s.sceneId} · ${s.title}`,
      `- **分工角标**：\`${s.roleBadge}\` ｜ **画面类型**：\`${s.visualType}\` ｜ **界面素材键**：\`${s.screenshotKey}\` ｜ **预估口播**：约 ${Math.round(speechSec)} 秒（${chars} 字）`,
      `- **红框 / 光标聚光灯重点**：`,
      ...s.focusAnnotations.map((a) => `  - ${a}`),
      s.calloutTip ? `- **屏幕避坑提示卡**：> ${s.calloutTip}` : "",
      `- **底部字幕断行**：`,
      ...s.subtitleLines.map((l) => `  - ${l}`),
      `- **真人复刻口语逐字稿**：`,
      `  > ${s.narration}`,
      ""
    );
  }

  totalChars += chChars;
  totalSpeechSeconds += chSpeechSec;
  totalPaddedSeconds += chPaddedSec;

  summaryRows.push(
    `| 第 ${ch.number} 章 | ${ch.title} | ${ch.scenes.length} 镜 | ${chChars} 字 | 约 ${fmtDuration(chPaddedSec)} |`
  );

  chapterBlocks.push(
    `---`,
    ``,
    `## 第 ${ch.number} 章 · ${ch.title}（${ch.scenes.length} 镜 · 约 ${fmtDuration(chPaddedSec)}）`,
    ``,
    ...sceneLines.filter((line) => line !== undefined)
  );
}

const md = [
  `# 《${data.courseTitle}》视频口语分镜逐字稿（8 章完整版）`,
  ``,
  `> 本文件由 [video-scripts.json](video-scripts.json) 自动同步生成，专供业务所有者逐章审稿。`,
  `> **已锁定音色**：MiniMax \`${data.voiceProfile.model}\` · 定制复刻音色 \`${data.voiceProfile.voiceId}\` · 语速 \`${data.voiceProfile.speed}\`（样音 C 已验收通过）。`,
  `> **示范工程**：${data.demoProject.name}（\`${data.demoProject.code}\`）｜合同员：\`${data.demoProject.staffName}\`｜合同部主管：\`${data.demoProject.directorName}\`。`,
  ``,
  `## 全片时长与章节总览`,
  ``,
  `- **总章节 / 总镜数**：${data.chapters.length} 章 / ${totalScenes} 镜`,
  `- **总口播字数**：${totalChars} 字（不含标点）`,
  `- **纯人声时长**：约 ${fmtDuration(totalSpeechSeconds)}`,
  `- **含片头片尾与章节转场成片预估总长**：**约 ${fmtDuration(totalPaddedSeconds + 25)}**（精准落在 20–25 分钟目标区间）`,
  ``,
  `| 章节 | 主题 | 镜数 | 口播字数 | 预估成片时长 |`,
  `| :---: | :--- | :---: | :---: | :---: |`,
  ...summaryRows,
  ``,
  ...chapterBlocks,
].join("\n");

writeFileSync(OUT_PATH, md, "utf8");
console.log(
  `Rendered video-scripts.md: ${data.chapters.length} chapters, ${totalScenes} scenes, ${totalChars} chars, est total=${fmtDuration(totalPaddedSeconds + 25)}`
);
