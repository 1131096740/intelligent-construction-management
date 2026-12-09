# 建工智管 · 合同部实战操作指南（Remotion 1080p 视频工程）

本目录为独立的 `1920×1080 / 30fps` Remotion 视频渲染工程（不纳入根目录 `pnpm-workspace.yaml`，不污染主业务前后端依赖）。

## 核心设计规范

- **数据源**：读取 `docs/training/contract-department/video-scripts.json`、脱敏截图 `docs/training/contract-department/generated/captures/` 与本机合成配音 `~/.config/jiangkong-training/generated-audio/`。
- **纯中文视觉**：画面标题、徽章、提示卡、字幕与动态矢量图全程使用纯中文业务表述，不添加多余英文装饰词。
- **无顶部进度条**：画面顶部不设章节进度导航条，右上方保留轻巧「专员做 / 主管审 / 双人配合 / 全员」角色徽章。
- **精准对帧**：`scripts/prepare-assets.mjs` 通过 `ffprobe` 自动测量每段配音的精确毫秒时长，并生成平滑商务背景轻音乐（约 8.5% 音量）与点击微音效。
- **响度统一**：`scripts/render-chapter.mjs` 在 Remotion 输出后调用 `ffmpeg` 执行两遍式 EBU R128 响度统一（`-16 LUFS`）。

## 常用命令

```bash
cd tools/training-video
npm install

# 1. 同步截图、音频并计算精确帧数
npm run prepare:assets

# 2. 打开 Remotion Studio 实时预览调试
npm run studio

# 3. 渲染第 1 章 1080p MP4 并统一响度（输出至 out/ 与 docs/training/contract-department/output/）
npm run render:ch01
```
