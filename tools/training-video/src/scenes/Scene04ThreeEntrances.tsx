import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../components/SceneChrome";
import { UiShowcaseStage } from "../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.2,
    endSec: 5.7,
    line1: "分清四类合同后，合同工作台顶部三个对称按钮",
    line2: "就能一键对号入座",
  },
  {
    startSec: 5.8,
    endSec: 12.1,
    line1: "还没签章要先送审 → 点「新建合同（送审）」",
    line2: "支持表内、表外和对上合同",
  },
  {
    startSec: 12.4,
    endSec: 22.4,
    line1: "线下已签且无历史结算和收付款 → 点「已签合同补录」",
    line2: "表外、对上与分隔线下的业主总包主合同都在这里",
  },
  {
    startSec: 22.8,
    endSec: 31.3,
    line1: "老项目早就签过、或有历史结算和收付款的",
    line2: "表内、表外、对上统一走「历史合同接管」",
  },
];

const DOORS = [
  {
    num: "1",
    name: "新建合同（送审）",
    when: "未签章，须先走审批",
    types: "表内 / 表外 / 对上",
    activeFrom: 175,
    activeEnd: 365,
  },
  {
    num: "2",
    name: "已签合同补录",
    when: "线下已签，无历史结收付款",
    types: "表外 / 对上 ｜ 业主主合同",
    activeFrom: 365,
    activeEnd: 678,
  },
  {
    num: "3",
    name: "历史合同接管",
    when: "老项目已签，或有历史结收付款",
    types: "表内 / 表外 / 对上（财务核期初）",
    activeFrom: 678,
    activeEnd: 957,
  },
];

export const Scene04ThreeEntrances: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const showDropdownShot = frame >= 386 && frame < 685;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 1 章 · 三大入口" />

      {/* Stage 1 & 3: Workbench top 3 buttons (0s ~ 12.87s, then 22.8s ~ 31.9s) */}
      {!showDropdownShot ? (
        <UiShowcaseStage
          screenshotFile="ch01_sidebar_and_workbench.png"
          fadeInFrames={frame < 30 ? 10 : 8}
          camera={[
            { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
            { frame: 35, zoom: 1.32, focusX: 74, focusY: 16 },
            { frame: 175, zoom: 1.56, focusX: 76, focusY: 16 },
            { frame: 685, zoom: 1.56, focusX: 80, focusY: 16 },
            { frame: 850, zoom: 1.24, focusX: 68, focusY: 20 },
          ]}
          spotlights={[
            {
              startFrame: 25,
              endFrame: 174,
              x: 77.2,
              y: 8.3,
              w: 21.8,
              h: 3.3,
              label: "三大对称主入口",
              labelSide: "bottom",
              dimOutside: true,
            },
            {
              startFrame: 175,
              endFrame: 386,
              x: 77.6,
              y: 8.5,
              w: 7.8,
              h: 2.9,
              label: "未签先送审：表内 / 表外 / 对上",
              labelSide: "left",
              color: "#2563EB",
              dimOutside: true,
            },
            {
              startFrame: 685,
              endFrame: 957,
              x: 92.3,
              y: 8.5,
              w: 6.3,
              h: 2.9,
              label: "老项目带历史结付或老表内合同",
              labelSide: "left",
              color: "#EF4444",
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 85, x: 64.0, y: 20.0 },
            { frame: 195, x: 81.5, y: 9.9, click: true },
            { frame: 365, x: 88.8, y: 9.9 },
            { frame: 685, x: 88.8, y: 9.9 },
            { frame: 705, x: 95.5, y: 9.9, click: true },
          ]}
        />
      ) : null}

      {/* Stage 2: Open Dropdown on 已签合同补录 with high-DPI Magnifier Loupe (12.87s ~ 22.8s) */}
      {showDropdownShot ? (
        <UiShowcaseStage
          screenshotFile="ch01_top_three_dropdowns.png"
          fadeInFrames={8}
          camera={[
            { frame: 386, zoom: 1.56, focusX: 78, focusY: 20 },
            { frame: 520, zoom: 1.66, focusX: 80, focusY: 22 },
          ]}
          spotlights={[
            {
              startFrame: 386,
              endFrame: 500,
              x: 85.8,
              y: 8.5,
              w: 8.2,
              h: 19.6,
              label: "已签合同补录下拉",
              labelSide: "left",
              color: "#D97706",
              dimOutside: true,
            },
            {
              startFrame: 500,
              endFrame: 685,
              x: 85.9,
              y: 19.6,
              w: 8.0,
              h: 7.8,
              label: "分隔线下：业主总包主合同",
              labelSide: "left",
              color: "#EF4444",
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 386, x: 88.8, y: 9.9, click: true },
            { frame: 515, x: 89.8, y: 24.8 },
          ]}
          magnifiers={[
            {
              startFrame: 425,
              endFrame: 685,
              targetX: 89.9,
              targetY: 20.0,
              boxX: 820,
              boxY: 420,
              boxW: 410,
              boxH: 405,
              zoom: 2.3,
              title: "高清放大 · 分隔线隔离业主主合同",
            },
          ]}
        />
      ) : null}

      {/* Left-side 3-Entry Quick Map Card */}
      <div
        style={{
          position: "absolute",
          left: 205,
          bottom: 124,
          width: 600,
          background: "rgba(13, 25, 48, 0.94)",
          borderRadius: 20,
          border: "1.5px solid rgba(96, 165, 250, 0.34)",
          boxShadow: "0 24px 60px rgba(2, 6, 23, 0.56)",
          padding: "20px 24px",
          zIndex: 44,
          opacity: interpolate(
            spring({ frame: Math.max(0, frame - 20), fps, config: { damping: 16, stiffness: 130 } }),
            [0, 1],
            [0, 1]
          ),
        }}
      >
        <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF", marginBottom: 12 }}>
          三大入口一眼对号入座
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {DOORS.map((d) => {
            const active = frame >= d.activeFrom && frame < d.activeEnd;
            return (
              <div
                key={d.num}
                style={{
                  padding: "11px 16px",
                  borderRadius: 12,
                  background: active ? "rgba(37, 99, 235, 0.32)" : "rgba(255, 255, 255, 0.06)",
                  border: active ? "1.5px solid #60A5FA" : "1px solid rgba(255, 255, 255, 0.12)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 21, fontWeight: 800, color: "#FFFFFF" }}>
                    入口 {d.num}：{d.name}
                  </span>
                  <span style={{ fontSize: 17, fontWeight: 700, color: "#93C5FD" }}>{d.types}</span>
                </div>
                <div style={{ fontSize: 18, color: "#E2E8F0", marginTop: 4 }}>{d.when}</div>
              </div>
            );
          })}
        </div>
      </div>

      {frame >= 690 ? (
        <CalloutCard
          title="选口口诀"
          text="未签走「新建送审」，已签无历史结付走「已签补录」，有历史结付或老表内合同走「历史接管」。"
          tone="red"
          placement={{ top: 260, left: 205, maxWidth: 600 }}
          enterFrame={690}
        />
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
