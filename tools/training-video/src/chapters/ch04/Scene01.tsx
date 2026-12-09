import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  { startSec: 0.25, endSec: 3.75, line1: "第 4 章：独立「已签合同补录」专页" },
  {
    startSec: 3.85,
    endSec: 8.85,
    line1: "什么时候用这个页面？记住一个核心前提：",
    line2: "合同线下已经签完",
  },
  {
    startSec: 8.95,
    endSec: 13.15,
    line1: "而且到目前为止，还没有发生过历史结算或收付款",
  },
  {
    startSec: 13.45,
    endSec: 19.6,
    line1: "老项目已有历史结算和收付款 → 点右上角切去「历史合同接管」",
  },
  {
    startSec: 19.75,
    endSec: 23.05,
    line1: "还没签章须先送审 → 点右上角「前往新建合同（送审）」",
  },
  {
    startSec: 23.3,
    endSec: 28.75,
    line1: "左侧菜单「已签合同补录」或工作台顶部下拉都能直接进来",
  },
  {
    startSec: 28.85,
    endSec: 31.45,
    line1: "合同员与合同部主管全都能直接办理",
  },
  {
    startSec: 31.7,
    endSec: 35.65,
    line1: "进入后先在顶部选好「星海科创园综合楼施工项目」",
  },
  {
    startSec: 35.85,
    endSec: 41.8,
    line1: "下方整齐排着三个独立页签：表外合同补录、对上合同补录",
  },
  {
    startSec: 41.9,
    endSec: 45.65,
    line1: "以及业主主合同登记与补充协议",
  },
  {
    startSec: 45.85,
    endSec: 50.55,
    line1: "三类合同按签约双方严格分区，互相独立，绝不混录",
  },
];

const THREE_TABS = [
  {
    idx: "页签 1",
    name: "表外合同补录",
    parties: "施工企业 ↔ 下游单位",
    note: "计入下游成本 · 提交即自动建合作单位",
    color: "#2563EB",
    activeFrom: 1145,
    activeEnd: 1205,
  },
  {
    idx: "页签 2",
    name: "对上合同补录",
    parties: "施工企业 ↔ 我方公司",
    note: "仅内部往来 · 绝非业主主合同",
    color: "#7C3AED",
    activeFrom: 1205,
    activeEnd: 1260,
  },
  {
    idx: "页签 3",
    name: "业主主合同登记与补充协议",
    parties: "业主单位 ↔ 施工企业",
    note: "总包基准额 · 下游累计超额预警线",
    color: "#059669",
    activeFrom: 1260,
    activeEnd: 1527,
  },
];

export const Scene01: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "premise" | "entrances" | "three_tabs" =
    frame < 695 ? "premise" : frame < 945 ? "entrances" : "three_tabs";

  const tabStripEnter = spring({
    frame: Math.max(0, frame - 1075),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 4 章 · 专页入口与三页签" />

      {/* 阶段 1：专页概览、唯一前提与右上角分流按钮 (0s ~ 23.17s) */}
      {phase === "premise" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch04_signed_record_page_overview.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 105, zoom: 1.04, focusX: 48, focusY: 28 },
              { frame: 140, zoom: 1.32, focusX: 44, focusY: 18 },
              { frame: 392, zoom: 1.32, focusX: 44, focusY: 18 },
              { frame: 425, zoom: 1.48, focusX: 82, focusY: 16 },
              { frame: 695, zoom: 1.48, focusX: 82, focusY: 16 },
            ]}
            spotlights={[
              {
                startFrame: 120,
                endFrame: 396,
                x: 17.6,
                y: 9.8,
                w: 47.6,
                h: 6.4,
                label: "唯一前提：线下已签 · 无历史结/收付款",
                labelSide: "bottom",
                color: "#D97706",
                dimOutside: true,
              },
              {
                startFrame: 405,
                endFrame: 588,
                x: 89.7,
                y: 11.1,
                w: 8.2,
                h: 3.3,
                label: "已有历史结付 → 走历史合同接管",
                labelSide: "left",
                color: "#EF4444",
                dimOutside: true,
              },
              {
                startFrame: 589,
                endFrame: 695,
                x: 79.6,
                y: 11.1,
                w: 9.9,
                h: 3.3,
                label: "未签章 → 走新建合同（送审）",
                labelSide: "left",
                color: "#2563EB",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 396, x: 74.0, y: 18.0 },
              { frame: 445, x: 93.8, y: 12.7, click: true },
              { frame: 590, x: 84.5, y: 12.7, click: true },
            ]}
          />

          {frame >= 145 && frame < 400 ? (
            <CalloutCard
              title="适用前提"
              text="仅用于「线下已签 + 至今无历史结算与收付款」的新补录场景；已有历史结付请直接走「历史合同接管」。"
              tone="amber"
              placement={{ bottom: 142, right: 205, maxWidth: 560 }}
              enterFrame={145}
            />
          ) : null}

          {frame >= 420 && frame < 695 ? (
            <CalloutCard
              title="右上角一键分流"
              text="走错页面不必返工：老项目带历史结付点「前往历史合同接管」，还没签章点「前往新建合同（送审）」。"
              tone="blue"
              placement={{ bottom: 142, left: 205, maxWidth: 580 }}
              enterFrame={420}
            />
          ) : null}
        </>
      ) : null}

      {/* 阶段 2：左侧菜单 + 合同工作台顶部下拉双入口直达 (23.17s ~ 31.50s) */}
      {phase === "entrances" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_top_three_dropdowns.png"
            fadeInFrames={8}
            camera={[
              { frame: 695, zoom: 1.28, focusX: 20, focusY: 50 },
              { frame: 775, zoom: 1.34, focusX: 20, focusY: 52 },
              { frame: 815, zoom: 1.46, focusX: 82, focusY: 20 },
              { frame: 945, zoom: 1.5, focusX: 82, focusY: 20 },
            ]}
            spotlights={[
              {
                startFrame: 702,
                endFrame: 786,
                x: 0.6,
                y: 52.5,
                w: 14.0,
                h: 3.9,
                label: "入口一：左侧菜单直达",
                labelSide: "right",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 787,
                endFrame: 945,
                x: 85.8,
                y: 8.4,
                w: 8.2,
                h: 19.6,
                label: "入口二：工作台顶部下拉",
                labelSide: "left",
                color: "#D97706",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 702, x: 10.5, y: 48.0 },
              { frame: 730, x: 7.2, y: 54.4, click: true },
              { frame: 825, x: 89.2, y: 9.8, click: true },
            ]}
            magnifiers={[
              {
                startFrame: 825,
                endFrame: 945,
                targetX: 89.8,
                targetY: 18.8,
                boxX: 850,
                boxY: 420,
                boxW: 410,
                boxH: 380,
                zoom: 2.2,
                title: "高清放大 · 工作台顶部补录下拉",
              },
            ]}
          />

          <CalloutCard
            title="双入口办理权限"
            text="左侧菜单「已签合同补录」与合同工作台顶部下拉均可一键进入，合同员与合同部主管全都能直接办理。"
            tone="green"
            placement={{ bottom: 140, left: 205, maxWidth: 560 }}
            enterFrame={705}
          />
        </>
      ) : null}

      {/* 阶段 3：选定所属项目 + 三独立页签按签约双方严格分区 (31.50s ~ 50.90s) */}
      {phase === "three_tabs" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch04_signed_record_page_overview.png"
            fadeInFrames={8}
            camera={[
              { frame: 945, zoom: 1.28, focusX: 48, focusY: 36 },
              { frame: 1068, zoom: 1.28, focusX: 48, focusY: 36 },
              { frame: 1110, zoom: 1.24, focusX: 48, focusY: 34 },
              { frame: 1527, zoom: 1.24, focusX: 48, focusY: 34 },
            ]}
            spotlights={[
              {
                startFrame: 952,
                endFrame: 1072,
                x: 17.2,
                y: 33.4,
                w: 80.5,
                h: 7.5,
                label: "第一步：先选定所属项目",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 1073,
                endFrame: 1144,
                x: 17.2,
                y: 45.2,
                w: 58.2,
                h: 4.9,
                label: "三个独立页签物理隔离",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 1145,
                endFrame: 1205,
                x: 17.2,
                y: 45.2,
                w: 17.8,
                h: 4.9,
                label: "页签 1：表外合同补录",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 1206,
                endFrame: 1260,
                x: 35.1,
                y: 45.2,
                w: 16.8,
                h: 4.9,
                label: "页签 2：对上合同补录",
                labelSide: "top",
                color: "#7C3AED",
                dimOutside: true,
              },
              {
                startFrame: 1261,
                endFrame: 1375,
                x: 52.0,
                y: 45.2,
                w: 23.0,
                h: 4.9,
                label: "页签 3：业主主合同与补充协议",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
              {
                startFrame: 1376,
                endFrame: 1527,
                x: 17.2,
                y: 19.3,
                w: 81.5,
                h: 10.7,
                label: "按签约双方严格分区 · 严禁混录",
                labelSide: "bottom",
                color: "#DC2626",
                dimOutside: false,
              },
              {
                startFrame: 1376,
                endFrame: 1527,
                x: 17.2,
                y: 45.2,
                w: 58.2,
                h: 4.9,
                color: "#DC2626",
                dimOutside: false,
              },
            ]}
            cursor={[
              { frame: 965, x: 38.0, y: 38.2, click: true },
              { frame: 1152, x: 26.1, y: 47.6, click: true },
              { frame: 1212, x: 43.5, y: 47.6, click: true },
              { frame: 1268, x: 63.5, y: 47.6, click: true },
            ]}
          />

          {/* 底部上方精炼三页签速查卡（不遮挡上方页签栏，也不压字幕） */}
          {frame >= 1075 ? (
            <div
              style={{
                position: "absolute",
                left: 205,
                right: 205,
                bottom: 132,
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 18,
                zIndex: 46,
                opacity: interpolate(tabStripEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(tabStripEnter, [0, 1], [18, 0])}px)`,
              }}
            >
              {THREE_TABS.map((t) => {
                const isHighlight =
                  (frame >= t.activeFrom && frame < t.activeEnd) || frame >= 1376;
                return (
                  <div
                    key={t.idx}
                    style={{
                      background: "rgba(13, 25, 48, 0.95)",
                      borderRadius: 16,
                      padding: "16px 20px",
                      borderTop: `4px solid ${t.color}`,
                      borderRight: isHighlight
                        ? `1.5px solid ${t.color}`
                        : "1px solid rgba(148, 163, 184, 0.25)",
                      borderBottom: isHighlight
                        ? `1.5px solid ${t.color}`
                        : "1px solid rgba(148, 163, 184, 0.25)",
                      borderLeft: isHighlight
                        ? `1.5px solid ${t.color}`
                        : "1px solid rgba(148, 163, 184, 0.25)",
                      boxShadow: isHighlight
                        ? `0 18px 40px ${t.color}55`
                        : "0 14px 32px rgba(2, 6, 23, 0.50)",
                      transform: `scale(${isHighlight && frame < 1376 ? 1.03 : 1})`,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 6,
                      }}
                    >
                      <span
                        style={{
                          background: t.color,
                          color: "#FFFFFF",
                          fontSize: 16,
                          fontWeight: 800,
                          padding: "2px 10px",
                          borderRadius: 999,
                        }}
                      >
                        {t.idx}
                      </span>
                      <span style={{ fontSize: 17, fontWeight: 700, color: "#93C5FD" }}>
                        {t.parties}
                      </span>
                    </div>
                    <div style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF", marginBottom: 4 }}>
                      {t.name}
                    </div>
                    <div style={{ fontSize: 17, color: "#CBD5E1", fontWeight: 500 }}>{t.note}</div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
