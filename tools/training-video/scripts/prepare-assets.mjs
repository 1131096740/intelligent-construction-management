#!/usr/bin/env node
/**
 * 同步教学截图、配音音频并生成精确帧时长数据与背景轻音乐/点击音效。
 * 支持多章节并行安全运行：每个章节仅写入自身的 public/audio/<chXX>/ 与 timing.json。
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(PROJECT_DIR, "../..");
const TRAINING_DIR = resolve(REPO_ROOT, "docs/training/contract-department");
const CAPTURES_SRC = resolve(TRAINING_DIR, "generated/captures");
const AUDIO_ROOT_SRC = resolve(homedir(), ".config/jiangkong-training/generated-audio");
const MASTER_SCRIPTS_JSON = resolve(TRAINING_DIR, "video-scripts.json");

const PUBLIC_CAPTURES = resolve(PROJECT_DIR, "public/captures");
const PUBLIC_AUDIO = resolve(PROJECT_DIR, "public/audio");
const GENERATED_DIR = resolve(PROJECT_DIR, "src/generated");

const FPS = 30;
const OPENING_CARD_SEC = 2.6;
const SCENE_BREATH_SEC = 0.55;
const OUTRO_TAIL_SEC = 2.6;

function parseArgs(argv) {
  const args = {
    chapter: "ch01",
    script: null,
    audioSrc: null,
    timingOut: null,
    regenBgm: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--chapter") args.chapter = argv[++i];
    else if (a === "--script") args.script = argv[++i];
    else if (a === "--audio-src") args.audioSrc = argv[++i];
    else if (a === "--timing-out") args.timingOut = argv[++i];
    else if (a === "--regen-bgm") args.regenBgm = true;
  }
  return args;
}

function ffprobeDurationMs(filePath) {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
    { encoding: "utf8" }
  ).trim();
  return Math.round(Number(out) * 1000);
}

function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function writeWavStereo(outPath, sampleRate, left, right) {
  const numSamples = left.length;
  const dataBytes = numSamples * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 44 + i * 4 + 2);
  }
  writeFileSync(outPath, buf);
}

function generateWarmCorporateBgm(outMp3Path) {
  const sr = 44100;
  const durationSec = 32;
  const totalSamples = sr * durationSec;
  const left = new Float64Array(totalSamples);
  const right = new Float64Array(totalSamples);

  const chords = [
    { start: 0, dur: 4, pad: [48, 55, 59, 62, 64], arp: [64, 67, 71, 74] },
    { start: 4, dur: 4, pad: [45, 52, 59, 60, 64], arp: [64, 67, 72, 76] },
    { start: 8, dur: 4, pad: [41, 48, 55, 57, 64], arp: [64, 69, 72, 76] },
    { start: 12, dur: 4, pad: [43, 50, 57, 59, 62], arp: [62, 67, 71, 74] },
    { start: 16, dur: 4, pad: [48, 55, 59, 62, 64], arp: [67, 71, 74, 79] },
    { start: 20, dur: 4, pad: [40, 47, 50, 55, 59], arp: [64, 67, 71, 76] },
    { start: 24, dur: 4, pad: [38, 45, 52, 53, 57], arp: [65, 69, 72, 76] },
    { start: 28, dur: 4, pad: [43, 50, 57, 60, 62], arp: [62, 67, 72, 74] },
  ];

  for (const ch of chords) {
    const startIdx = Math.floor(ch.start * sr);
    const lenSamples = Math.floor(ch.dur * sr);
    for (let nIdx = 0; nIdx < ch.pad.length; nIdx += 1) {
      const freq = midiToHz(ch.pad[nIdx]);
      const pan = ((nIdx % 3) - 1) * 0.22;
      const gainL = 0.045 * (1 - pan);
      const gainR = 0.045 * (1 + pan);
      for (let i = 0; i < lenSamples; i += 1) {
        const t = i / sr;
        const env = Math.sin((Math.PI * i) / lenSamples);
        const smoothEnv = Math.pow(env, 0.75);
        const sig =
          Math.sin(2 * Math.PI * freq * t) * 0.82 +
          Math.sin(2 * Math.PI * freq * 2 * t) * 0.14 +
          Math.sin(2 * Math.PI * freq * 0.5 * t) * 0.04;
        const pos = (startIdx + i) % totalSamples;
        left[pos] += sig * smoothEnv * gainL;
        right[pos] += sig * smoothEnv * gainR;
      }
    }

    for (let aIdx = 0; aIdx < ch.arp.length; aIdx += 1) {
      const noteStart = Math.floor((ch.start + aIdx * 1.0) * sr);
      const noteLen = Math.floor(2.2 * sr);
      const freq = midiToHz(ch.arp[aIdx]);
      const pan = (aIdx % 2 === 0 ? -1 : 1) * 0.28;
      const gainL = 0.048 * (1 - pan);
      const gainR = 0.048 * (1 + pan);
      for (let i = 0; i < noteLen; i += 1) {
        const t = i / sr;
        const attack = Math.min(1, t / 0.018);
        const decay = Math.exp(-t * 1.9);
        const env = attack * decay;
        const sig =
          Math.sin(2 * Math.PI * freq * t) * 0.86 +
          Math.sin(2 * Math.PI * freq * 2 * t) * 0.11 * Math.exp(-t * 4.5);
        const pos = (noteStart + i) % totalSamples;
        left[pos] += sig * env * gainL;
        right[pos] += sig * env * gainR;
      }
    }
  }

  const rawWav = outMp3Path.replace(/\.mp3$/, ".raw.wav");
  writeWavStereo(rawWav, sr, left, right);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      rawWav,
      "-af",
      "lowpass=f=1850,aecho=0.85:0.78:45|95:0.24|0.14,loudnorm=I=-20:TP=-2:LRA=6",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      outMp3Path,
    ],
    { stdio: "ignore" }
  );
  execFileSync("rm", ["-f", rawWav]);
}

function generateSubtleClickSfx(outWavPath) {
  const sr = 44100;
  const totalSamples = Math.floor(0.055 * sr);
  const left = new Float64Array(totalSamples);
  const right = new Float64Array(totalSamples);
  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sr;
    const pitch = 1150 * Math.exp(-t * 95) + 280;
    const body = Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t * 135);
    const transient = Math.sin(2 * Math.PI * 2400 * t) * Math.exp(-t * 420) * 0.35;
    const sample = (body * 0.36 + transient * 0.28) * Math.min(1, t / 0.0012);
    left[i] = sample;
    right[i] = sample;
  }
  const rawWav = outWavPath.replace(/\.wav$/, ".raw.wav");
  writeWavStereo(rawWav, sr, left, right);
  execFileSync(
    "ffmpeg",
    ["-y", "-i", rawWav, "-af", "highpass=f=220,lowpass=f=3600", outWavPath],
    { stdio: "ignore" }
  );
  execFileSync("rm", ["-f", rawWav]);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const chapterId = args.chapter;

  mkdirSync(PUBLIC_CAPTURES, { recursive: true });
  mkdirSync(PUBLIC_AUDIO, { recursive: true });
  mkdirSync(GENERATED_DIR, { recursive: true });

  // 1. Copy missing captures only (concurrency-safe when 7 chapter workers run in parallel)
  const captureFiles = readdirSync(CAPTURES_SRC).filter((f) => f.endsWith(".png"));
  for (const f of captureFiles) {
    const dst = resolve(PUBLIC_CAPTURES, f);
    if (!existsSync(dst)) {
      copyFileSync(resolve(CAPTURES_SRC, f), dst);
    }
  }

  // 2. Resolve master metadata + chapter script (supports isolated per-chapter script.json)
  const masterData = JSON.parse(readFileSync(MASTER_SCRIPTS_JSON, "utf8"));
  const defaultChapterScript = resolve(PROJECT_DIR, "src/chapters", chapterId, "script.json");
  const scriptPath = args.script
    ? resolve(args.script)
    : existsSync(defaultChapterScript)
    ? defaultChapterScript
    : MASTER_SCRIPTS_JSON;
  const loadedScript = JSON.parse(readFileSync(scriptPath, "utf8"));
  const chapter = Array.isArray(loadedScript.chapters)
    ? loadedScript.chapters.find((c) => c.chapterId === chapterId)
    : loadedScript;
  if (!chapter || chapter.chapterId !== chapterId) {
    throw new Error(`未在 ${scriptPath} 找到章节 ${chapterId}`);
  }

  // 3. Resolve audio source & per-chapter destination
  const perChapterSrc = resolve(AUDIO_ROOT_SRC, chapterId);
  const audioSrcDir = args.audioSrc
    ? resolve(args.audioSrc)
    : existsSync(perChapterSrc)
    ? perChapterSrc
    : AUDIO_ROOT_SRC;

  const isLegacyCh01 = chapterId === "ch01" && !args.timingOut;
  const audioDstSubdir = isLegacyCh01 ? "" : chapterId;
  const audioDstDir = audioDstSubdir ? resolve(PUBLIC_AUDIO, audioDstSubdir) : PUBLIC_AUDIO;
  mkdirSync(audioDstDir, { recursive: true });

  let cursorFrame = Math.round(OPENING_CARD_SEC * FPS);
  const openingFrames = cursorFrame;
  const scenes = [];

  for (let i = 0; i < chapter.scenes.length; i += 1) {
    const s = chapter.scenes[i];
    const srcMp3 = resolve(audioSrcDir, `${s.sceneId}.mp3`);
    if (!existsSync(srcMp3)) {
      throw new Error(`未找到配音文件：${srcMp3}（请先运行 synthesize-voice.mjs --chapter ${chapterId}）`);
    }
    const dstMp3 = resolve(audioDstDir, `${s.sceneId}.mp3`);
    copyFileSync(srcMp3, dstMp3);

    const audioDurationMs = ffprobeDurationMs(dstMp3);
    const isLast = i === chapter.scenes.length - 1;
    const tailSec = isLast ? OUTRO_TAIL_SEC : SCENE_BREATH_SEC;
    const audioFrames = Math.ceil((audioDurationMs / 1000) * FPS);
    const totalSceneFrames = audioFrames + Math.round(tailSec * FPS);

    scenes.push({
      sceneId: s.sceneId,
      title: s.title,
      roleBadge: s.roleBadge,
      visualType: s.visualType,
      screenshotKey: s.screenshotKey,
      calloutTip: s.calloutTip,
      subtitleLines: s.subtitleLines,
      narration: s.narration,
      audioFile: audioDstSubdir ? `audio/${audioDstSubdir}/${s.sceneId}.mp3` : `audio/${s.sceneId}.mp3`,
      audioDurationMs,
      audioFrames,
      startFrame: cursorFrame,
      durationInFrames: totalSceneFrames,
    });
    cursorFrame += totalSceneFrames;
  }

  // 4. Generate gentle corporate BGM & subtle click SFX only if missing or requested
  const bgmPath = resolve(PUBLIC_AUDIO, "bgm.mp3");
  const clickPath = resolve(PUBLIC_AUDIO, "click.wav");
  if (args.regenBgm || !existsSync(bgmPath)) {
    generateWarmCorporateBgm(bgmPath);
  }
  if (args.regenBgm || !existsSync(clickPath)) {
    generateSubtleClickSfx(clickPath);
  }

  const timing = {
    chapterId: chapter.chapterId,
    number: chapter.number,
    title: chapter.title,
    shortTitle: chapter.shortTitle,
    courseTitle: masterData.courseTitle,
    demoProject: masterData.demoProject,
    fps: FPS,
    width: 1920,
    height: 1080,
    openingFrames,
    totalFrames: cursorFrame,
    totalDurationSec: Number((cursorFrame / FPS).toFixed(2)),
    scenes,
  };

  const outJson = args.timingOut
    ? resolve(args.timingOut)
    : isLegacyCh01
    ? resolve(GENERATED_DIR, "ch01-timing.json")
    : resolve(PROJECT_DIR, "src/chapters", chapterId, "timing.json");
  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, JSON.stringify(timing, null, 2), "utf8");
  console.log(
    `Prepared ${chapterId}: ${scenes.length} scenes, totalFrames=${cursorFrame} (${timing.totalDurationSec}s) -> ${outJson}`
  );
}

main();
