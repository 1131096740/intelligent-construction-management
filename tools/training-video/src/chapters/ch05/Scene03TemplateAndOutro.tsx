import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 5.7,
    line1: "最后来看看左侧菜单的「合同模板库」",
    line2: "这里是合同部主管的专属维护阵地",
  },
  {
    startSec: 5.9,
    endSec: 13.4,
    line1: "打开「合同正文模板工作室」，主管可维护 6 大类标准合同的",
    line2: "开头、标准条款与签署说明",
  },
  {
    startSec: 13.65,
    endSec: 19.8,
    line1: "改完后点「实时预览样稿 A4 PDF」检查排版",
    line2: "确认无误一键「保存并发布」",
  },
  {
    startSec: 20.1,
    endSec: 24.1,
    line1: "也可以在主管维护页上传和更新 Word 版式模板",
  },
  {
    startSec: 24.4,
    endSec: 28.6,
    line1: "合同员点进页面只能看到只读提示，没法改动",
  },
  {
    startSec: 28.75,
    endSec: 39.8,
    line1: "新签起草第 2 步点「一键生成正文」，系统自动套用主管最新版模板",
    line2: "全公司合同口径一下子就统一了",
  },
  {
    startSec: 40.2,
    endSec: 49.0,
    line1: "合同变更、日常维护和模板库就全部理清了",
    line2: "下一章咱们一起来看老项目最省心的「历史合同接管」",
  },
];

const STUDIO_ACTIONS = [
  {
    num: "1",
    title: "实时预览样稿 A4 PDF",
    desc: "条款改完立刻预览真实排版，所见即所得",
    activeFrom: 413,
    activeEnd: 535,
  },
  {
    num: "2",
    title: "一键「保存并发布」",
    desc: "新版立即生效；已保存的正文与归档件保留原内容",
    activeFrom: 535,
    activeEnd: 605,
  },
  {
    num: "3",
    title: "主管维护页 · Word 版式模板",
    desc: "同步支持上传与更新标准 Word 版式模板",
    activeFrom: 605,
    activeEnd: 733,
  },
];

export const Scene03TemplateAndOutro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const isOutro = frame >= 1200;

  const studioCardEnter = spring({
    frame: Math.max(0, frame - 413),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const roleCardsEnter = spring({
    frame: Math.max(0, frame - 733),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const outroEnter = spring({
    frame: Math.max(0, frame - 1200),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  const staffReadOnlyActive = frame >= 733 && frame < 865;
  const autoApplyActive = frame >= 865 && frame < 1200;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="主管审" chapterTag="第 5 章 · 合同模板库与收官" />

      {/* Phase 1: Real Template Studio UI (0s ~ 40s) */}
      {!isOutro ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch05_template_studio.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 40, zoom: 1.18, focusX: 30, focusY: 64 },
              { frame: 185, zoom: 1.06, focusX: 52, focusY: 36 },
              { frame: 315, zoom: 1.06, focusX: 52, focusY: 52 },
              { frame: 420, zoom: 1.03, focusX: 50, focusY: 38 },
              { frame: 740, zoom: 1.0, focusX: 50, focusY: 42 },
            ]}
            spotlights={[
              {
                startFrame: 18,
                endFrame: 175,
                x: 0.4,
                y: 69.4,
                w: 14.5,
                h: 4.2,
                label: "合同部主管专属维护阵地",
                labelSide: "right",
                color: "#D97706",
                dimOutside: true,
              },
              {
                startFrame: 180,
                endFrame: 315,
                x: 16.4,
                y: 20.0,
                w: 82.4,
                h: 9.8,
                label: "6 大类标准合同模板自由切换",
                labelSide: "bottom",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 316,
                endFrame: 412,
                x: 16.4,
                y: 39.2,
                w: 82.4,
                h: 41.6,
                label: "维护合同开头、标准条款（最多 20 条）与签署说明",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
              {
                startFrame: 413,
                endFrame: 732,
                x: 16.4,
                y: 12.6,
                w: 82.4,
                h: 6.8,
                color: "#2563EB",
              },
            ]}
            cursor={
              frame < 720
                ? [
                    { frame: 16, x: 18.0, y: 58.0 },
                    { frame: 48, x: 7.6, y: 71.5, click: true },
                    { frame: 165, x: 7.6, y: 71.5 },
                    { frame: 195, x: 32.0, y: 24.8 },
                    { frame: 310, x: 32.0, y: 24.8 },
                    { frame: 335, x: 34.0, y: 45.0 },
                    { frame: 410, x: 34.0, y: 45.0 },
                    { frame: 440, x: 46.0, y: 16.0, click: true },
                  ]
                : []
            }
          />

          {/* Floating Studio Actions Card (13.7s ~ 24.4s) */}
          {frame >= 413 && frame < 733 ? (
            <div
              style={{
                position: "absolute",
                bottom: 138,
                right: 204,
                width: 620,
                background: "rgba(13, 25, 48, 0.94)",
                borderRadius: 20,
                border: "1.5px solid rgba(96, 165, 250, 0.36)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.58)",
                padding: "20px 24px",
                zIndex: 44,
                opacity: interpolate(studioCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(studioCardEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF", marginBottom: 12 }}>
                模板工作室三大发布能力
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {STUDIO_ACTIONS.map((item) => {
                  const active = frame >= item.activeFrom && frame < item.activeEnd;
                  return (
                    <div
                      key={item.num}
                      style={{
                        padding: "12px 16px",
                        borderRadius: 12,
                        background: active ? "rgba(37, 99, 235, 0.36)" : "rgba(255, 255, 255, 0.06)",
                        border: active ? "2px solid #60A5FA" : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                    >
                      <div style={{ fontSize: 21, fontWeight: 800, color: "#FFFFFF" }}>
                        {item.num}. {item.title}
                      </div>
                      <div style={{ fontSize: 18, color: "#E2E8F0", marginTop: 3 }}>{item.desc}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Dual Role Effect Cards (24.4s ~ 40.0s) */}
          {frame >= 733 ? (
            <div
              style={{
                position: "absolute",
                left: 204,
                right: 204,
                bottom: 142,
                display: "grid",
                gridTemplateColumns: "1fr 1.06fr",
                gap: 28,
                zIndex: 44,
                opacity: interpolate(roleCardsEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(roleCardsEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.95)",
                  borderRadius: 20,
                  padding: "22px 26px",
                  border: staffReadOnlyActive ? "3px solid #F59E0B" : "1.5px solid rgba(148, 163, 184, 0.28)",
                  boxShadow: staffReadOnlyActive
                    ? "0 20px 52px rgba(245, 158, 11, 0.36)"
                    : "0 18px 42px rgba(2, 6, 23, 0.50)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <span
                    style={{
                      padding: "4px 12px",
                      borderRadius: 999,
                      background: "#FEF3C7",
                      color: "#92400E",
                      fontSize: 17,
                      fontWeight: 800,
                    }}
                  >
                    权限保护
                  </span>
                  <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>合同员只读不可改</span>
                </div>
                <div style={{ fontSize: 20, color: "#E2E8F0", lineHeight: 1.5 }}>
                  合同员进入模板库仅展示只读提示，严防误改公司标准条款，所有修改发布均由合同部主管统一把关。
                </div>
              </div>

              <div
                style={{
                  background: "rgba(13, 25, 48, 0.95)",
                  borderRadius: 20,
                  padding: "22px 26px",
                  border: autoApplyActive ? "3px solid #10B981" : "1.5px solid rgba(148, 163, 184, 0.28)",
                  boxShadow: autoApplyActive
                    ? "0 20px 52px rgba(16, 185, 129, 0.38)"
                    : "0 18px 42px rgba(2, 6, 23, 0.50)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <span
                    style={{
                      padding: "4px 12px",
                      borderRadius: 999,
                      background: "#D1FAE5",
                      color: "#065F46",
                      fontSize: 17,
                      fontWeight: 800,
                    }}
                  >
                    全司统一
                  </span>
                  <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>新签自动套用最新版</span>
                </div>
                <div style={{ fontSize: 20, color: "#E2E8F0", lineHeight: 1.5 }}>
                  合同员在新签起草第 2 步点击「一键生成正文」时，自动加载主管刚发布的最新标准模板，全司口径一次统一。
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Phase 2: Chapter 5 Recap & Chapter 6 Teaser Outro Card (40.0s ~ 51.6s) */}
      {isOutro ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 70,
          }}
        >
          <div
            style={{
              width: 1460,
              padding: "50px 64px",
              borderRadius: 26,
              background: "rgba(15, 29, 54, 0.94)",
              border: "1.5px solid rgba(96, 165, 250, 0.34)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.62)",
              transform: `scale(${interpolate(outroEnter, [0, 1], [0.94, 1])})`,
              opacity: interpolate(outroEnter, [0, 1], [0, 1]),
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 700, color: "#6EE7B7", marginBottom: 10 }}>
              第 5 章要点回顾
            </div>
            <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF", marginBottom: 30 }}>
              合同变更、已签补充协议、税务完工与模板库
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 22, marginBottom: 34 }}>
              {[
                {
                  title: "变更双通道留痕",
                  desc: "严禁原地涂改；未签走五节点审批再用印归档，已双签点「补充/变更」主管单级复核即生效",
                  color: "#3B82F6",
                },
                {
                  title: "税务修订与通用履约",
                  desc: "税务修订由主管确认更正（接管合同回接管台）；「履约登记与确认」仅限表内通用合同三职责并审",
                  color: "#F59E0B",
                },
                {
                  title: "模板库统一全司口径",
                  desc: "主管专属维护 6 类正文条款、实时预览 A4 PDF 与 Word 版式，新签起草自动套用最新版",
                  color: "#10B981",
                },
              ].map((box) => (
                <div
                  key={box.title}
                  style={{
                    padding: "24px 24px",
                    borderRadius: 16,
                    background: "rgba(255, 255, 255, 0.06)",
                    borderTop: `4px solid ${box.color}`,
                    borderRight: "1px solid rgba(255,255,255,0.12)",
                    borderBottom: "1px solid rgba(255,255,255,0.12)",
                    borderLeft: "1px solid rgba(255,255,255,0.12)",
                  }}
                >
                  <div style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF", marginBottom: 10 }}>
                    {box.title}
                  </div>
                  <div style={{ fontSize: 20, color: "#CBD5E1", lineHeight: 1.5 }}>{box.desc}</div>
                </div>
              ))}
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "18px 26px",
                borderRadius: 14,
                background: "rgba(0, 82, 217, 0.28)",
                border: "1px solid rgba(96, 165, 250, 0.42)",
              }}
            >
              <div style={{ fontSize: 24, fontWeight: 700, color: "#FFFFFF" }}>
                下一章预告：第 6 章 · 历史合同接管（表内 / 表外 / 对上全打通）
              </div>
              <div style={{ fontSize: 21, fontWeight: 700, color: "#93C5FD" }}>
                录信息传件 → 财务核期初 → 主管归档
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
