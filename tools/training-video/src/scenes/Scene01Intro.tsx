import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../components/SceneChrome";
import { UiShowcaseStage } from "../components/UiShowcaseStage";
import { COLORS, FONT_FAMILY, type SubtitleCue } from "../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  { startSec: 0.2, endSec: 4.1, line1: "大家好，欢迎来到建工智管合同部实战操作课" },
  {
    startSec: 4.3,
    endSec: 9.6,
    line1: "今天不照着说明书念按钮",
    line2: "直接用「星海科创园综合楼」示范项目手把手实操",
  },
  {
    startSec: 9.7,
    endSec: 15.0,
    line1: "把合同部日常真实业务，从新签讲到结算付款",
    line2: "一步一步全部理顺",
  },
  {
    startSec: 15.2,
    endSec: 21.4,
    line1: "每一步谁来办、谁来审，右上角都会标清楚",
    line2: "大家跟着走一遍就能直接上手",
  },
];

const WORKFLOW_PILLS = [
  { title: "1. 新签送审", desc: "三步起草与审批", color: "#3B82F6" },
  { title: "2. 用印归档", desc: "双签原件核对生效", color: "#8B5CF6" },
  { title: "3. 补录与接管", desc: "老项目与业主主合同", color: "#F59E0B" },
  { title: "4. 已签结算", desc: "复核入账防重校验", color: "#10B981" },
  { title: "5. 付款衔接", desc: "表内正常付·表外拦出纳", color: "#EF4444" },
];

export const Scene01Intro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const showUi = frame >= 285; // ~9.5s crossfade to real UI panorama
  const heroOpacity = interpolate(frame, [265, 295], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const highlightProject = frame >= 132 && frame < 285;
  const highlightBadge = frame >= 456;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 1 章 · 菜单地图与四类合同全景" />

      {/* Phase 1: Course & Demo Project Hero Card (0s ~ 9.8s) */}
      {frame < 300 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 90,
            opacity: heroOpacity,
          }}
        >
          <div
            style={{
              width: 1500,
              padding: "46px 56px",
              borderRadius: 24,
              background: "rgba(15, 29, 54, 0.92)",
              border: "1.5px solid rgba(96, 165, 250, 0.28)",
              boxShadow: "0 28px 72px rgba(2, 6, 23, 0.55)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 30 }}>
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, color: "#93C5FD", marginBottom: 8 }}>
                  贯穿全书与全片的虚构脱敏示范工程
                </div>
                <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF" }}>
                  星海科创园综合楼施工项目（JGXM-2026-01）
                </div>
              </div>
              <div
                style={{
                  padding: "14px 24px",
                  borderRadius: 14,
                  background: highlightProject ? "rgba(37, 99, 235, 0.34)" : "rgba(255,255,255,0.06)",
                  border: highlightProject
                    ? "2px solid #60A5FA"
                    : "1px solid rgba(255,255,255,0.14)",
                  textAlign: "right",
                }}
              >
                <div style={{ fontSize: 20, color: "#CBD5E1", fontWeight: 600 }}>示范演职人员</div>
                <div style={{ fontSize: 23, color: "#FFFFFF", fontWeight: 700, marginTop: 4 }}>
                  合同员 林小晴 ｜ 主管 陈明远
                </div>
              </div>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(5, 1fr)",
                gap: 18,
                marginTop: 12,
              }}
            >
              {WORKFLOW_PILLS.map((pill, i) => {
                const enter = spring({
                  frame: Math.max(0, frame - (12 + i * 8)),
                  fps,
                  config: { damping: 16, stiffness: 140 },
                });
                return (
                  <div
                    key={pill.title}
                    style={{
                      padding: "22px 20px",
                      borderRadius: 16,
                      background: "rgba(255, 255, 255, 0.06)",
                      borderTop: `4px solid ${pill.color}`,
                      borderRight: "1px solid rgba(255,255,255,0.10)",
                      borderBottom: "1px solid rgba(255,255,255,0.10)",
                      borderLeft: "1px solid rgba(255,255,255,0.10)",
                      transform: `translateY(${interpolate(enter, [0, 1], [16, 0])}px)`,
                      opacity: interpolate(enter, [0, 1], [0, 1]),
                    }}
                  >
                    <div style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF", marginBottom: 8 }}>
                      {pill.title}
                    </div>
                    <div style={{ fontSize: 19, color: "#CBD5E1", fontWeight: 500 }}>{pill.desc}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {/* Phase 2: Real Panorama UI Showcase (9.5s ~ 22.07s) */}
      {showUi ? (
        <UiShowcaseStage
          screenshotFile="ch01_sidebar_and_workbench.png"
          fadeInFrames={16}
          camera={[
            { frame: 285, zoom: 1.0, focusX: 50, focusY: 50 },
            { frame: 650, zoom: 1.05, focusX: 48, focusY: 36 },
          ]}
          spotlights={[
            {
              startFrame: 310,
              endFrame: 460,
              x: 16.5,
              y: 19.6,
              w: 82.4,
              h: 15.8,
              label: "四类合同同屏分口径管理",
              labelSide: "bottom",
              color: COLORS.brandBlueLight,
            },
          ]}
        />
      ) : null}

      {/* Right-top role guide pulse when narrator says "每一步谁来办、谁来审，右上角都会标清楚" */}
      {highlightBadge ? (
        <>
          <div
            style={{
              position: "absolute",
              top: 12,
              right: 16,
              width: 156,
              height: 64,
              borderRadius: 999,
              border: "3.5px solid #EF4444",
              boxShadow: "0 0 28px rgba(239, 68, 68, 0.72)",
              pointerEvents: "none",
              zIndex: 45,
            }}
          />
          <CalloutCard
            title="分工标识"
            text="画面右上角实时标注「专员做」「主管审」或「双人配合」，各岗位看标识即可快速上手。"
            tone="blue"
            placement={{ bottom: 132, right: 205, maxWidth: 480 }}
            enterFrame={456}
          />
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
