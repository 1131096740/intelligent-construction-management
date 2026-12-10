#!/usr/bin/env node
/**
 * 合同部教学视频配音批量合成工具
 *
 * - 主引擎：MiniMax 开放平台 speech-2.8-hd（使用已通过 30 秒盲听验收的定制复刻音色）
 * - 备选适配器：预留火山引擎豆包语音（volcengine）接口位，便于按需无缝切换
 * - 安全红线：API Key 与真人声纹配置仅读取本机隔离路径 ~/.config/jiangkong-training/，严禁提交入库
 *
 * 用法：
 *   node docs/training/contract-department/scripts/synthesize-voice.mjs --dry-run
 *   node docs/training/contract-department/scripts/synthesize-voice.mjs --chapter ch01 --out /path/to/local/audio
 *   node docs/training/contract-department/scripts/synthesize-voice.mjs --all --out /path/to/local/audio
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_JSON = resolve(HERE, "..", "video-scripts.json");
const CONFIG_DIR = resolve(homedir(), ".config/jiangkong-training");
const MINIMAX_ENV_PATH = resolve(CONFIG_DIR, "minimax.env");
const VOICE_PROFILE_PATH = resolve(CONFIG_DIR, "voice/voice_profile.json");

function parseArgs(argv) {
  const args = { dryRun: false, all: false, chapter: null, scene: null, provider: null, out: null, script: null, force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--all") args.all = true;
    else if (a === "--force") args.force = true;
    else if (a === "--chapter") args.chapter = argv[++i];
    else if (a === "--scene") args.scene = argv[++i];
    else if (a === "--provider") args.provider = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--script") args.script = argv[++i];
  }
  return args;
}

function loadEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
    out[k] = v;
  }
  return out;
}

function loadVoiceProfile() {
  if (!existsSync(VOICE_PROFILE_PATH)) {
    throw new Error(`未找到本机音色配置文件：${VOICE_PROFILE_PATH}（请先完成声音复刻）`);
  }
  return JSON.parse(readFileSync(VOICE_PROFILE_PATH, "utf8"));
}

async function synthesizeMiniMax({ apiBase, apiKey, model, voiceId, speed, text, pronunciationTone }) {
  const payload = {
    model,
    text,
    stream: false,
    language_boost: "Chinese",
    output_format: "hex",
    voice_setting: {
      voice_id: voiceId,
      speed,
      vol: 1.0,
      pitch: 0,
    },
    audio_setting: {
      sample_rate: 44100,
      bitrate: 128000,
      format: "mp3",
      channel: 1,
    },
  };
  if (Array.isArray(pronunciationTone) && pronunciationTone.length > 0) {
    payload.pronunciation_dict = { tone: pronunciationTone };
  }

  const res = await fetch(`${apiBase.replace(/\/$/, "")}/v1/t2a_v2`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`MiniMax HTTP ${res.status}: ${await res.text()}`);
  }
  const data = await res.json();
  if (data?.base_resp?.status_code !== 0) {
    throw new Error(`MiniMax API 错误: ${JSON.stringify(data?.base_resp)}`);
  }
  const audioHex = data?.data?.audio;
  if (!audioHex) {
    throw new Error("MiniMax 响应未包含音频数据");
  }
  return {
    buffer: Buffer.from(audioHex, "hex"),
    audioLengthMs: Number(data?.extra_info?.audio_length || 0),
    usageCharacters: Number(data?.extra_info?.usage_characters || 0),
  };
}

async function synthesizeVolcengineStub() {
  throw new Error(
    "火山引擎豆包语音（volcengine）备选适配器尚未启用。若需切换，请在 ~/.config/jiangkong-training/volcengine.env 配置凭证并启用该适配器。"
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const scriptPath = args.script ? resolve(args.script) : SCRIPTS_JSON;
  const scriptData = JSON.parse(readFileSync(scriptPath, "utf8"));
  const provider = args.provider || scriptData.voiceProfile?.provider || "minimax";

  const chapters = Array.isArray(scriptData.chapters) ? scriptData.chapters : [scriptData];
  const targets = [];
  for (const ch of chapters) {
    if (args.chapter && ch.chapterId !== args.chapter) continue;
    for (const s of ch.scenes) {
      if (args.scene && s.sceneId !== args.scene) continue;
      targets.push({ chapterId: ch.chapterId, scene: s });
    }
  }

  if (!args.all && !args.chapter && !args.scene && !args.dryRun) {
    console.error("请指定 --dry-run、--chapter <ch01>、--scene <ch01_s01> 或 --all");
    process.exit(1);
  }

  if (args.dryRun) {
    const totalChars = targets.reduce((acc, t) => acc + t.scene.narration.replace(/[\s\p{P}]/gu, "").length, 0);
    console.log(`[dry-run] provider=${provider}, targets=${targets.length} scenes, totalChars=${totalChars}`);
    for (const t of targets) {
      console.log(`  - ${t.scene.sceneId}: ${t.scene.title} (${t.scene.narration.length} chars)`);
    }
    return;
  }

  const outDir = resolve(args.out || resolve(CONFIG_DIR, "generated-audio"));
  mkdirSync(outDir, { recursive: true });
  const manifestPath = resolve(outDir, "audio-manifest.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { scenes: {} };

  if (provider === "volcengine") {
    await synthesizeVolcengineStub();
    return;
  }

  const env = loadEnvFile(MINIMAX_ENV_PATH);
  const apiBase = env.MINIMAX_API_BASE || "https://api.minimaxi.com";
  const apiKey = env.MINIMAX_API_KEY;
  if (!apiKey) {
    throw new Error(`未找到 MINIMAX_API_KEY，请检查 ${MINIMAX_ENV_PATH}`);
  }
  const profile = loadVoiceProfile();
  const model = profile.model || "speech-2.8-hd";
  const voiceId = profile.voice_id;
  const speed = Number(profile.speed || 1.08);

  for (const { chapterId, scene } of targets) {
    const hash = createHash("sha256")
      .update(JSON.stringify({ provider, model, voiceId, speed, text: scene.narration }))
      .digest("hex")
      .slice(0, 16);
    const outFile = resolve(outDir, `${scene.sceneId}.mp3`);
    const cached = manifest.scenes[scene.sceneId];

    if (!args.force && cached && cached.hash === hash && existsSync(outFile)) {
      console.log(`[cache-hit] ${scene.sceneId} (${cached.audioLengthMs}ms)`);
      continue;
    }

    const result = await synthesizeMiniMax({
      apiBase,
      apiKey,
      model,
      voiceId,
      speed,
      text: scene.narration,
      pronunciationTone: profile.pronunciation_tone || [],
    });
    writeFileSync(outFile, result.buffer);
    manifest.scenes[scene.sceneId] = {
      chapterId,
      sceneId: scene.sceneId,
      file: `${scene.sceneId}.mp3`,
      hash,
      model,
      voiceId,
      speed,
      audioLengthMs: result.audioLengthMs,
      usageCharacters: result.usageCharacters,
      bytes: result.buffer.length,
    };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    console.log(`[synthesized] ${scene.sceneId}: ${result.audioLengthMs}ms (${result.buffer.length} bytes)`);
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
