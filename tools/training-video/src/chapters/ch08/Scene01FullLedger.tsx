import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.35,
    endSec: 6.5,
    line1: "来到最后一章，咱们把查账、付款衔接、",
    line2: "归档下载和高频避坑一次打通",
  },
  {
    startSec: 6.7,
    endSec: 13.0,
    line1: "先看左侧「独立台账 → 合同台账」",
    line2: "已升级为全口径「已入账合同总台账」",
  },
  {
    startSec: 13.15,
    endSec: 19.0,
    line1: "四类正式生效合同在这里一目了然",
    line2: "草稿和审批中单据留在工作台，绝不干扰台账",
  },
  {
    startSec: 19.2,
    endSec: 26.65,
    line1: "顶部 4 张分口径统计卡物理隔离",
    line2: "表内、表外、对上与业主总包主合同各算各的账",
  },
  {
    startSec: 26.75,
    endSec: 30.25,
    line1: "绝不把对上或业主总包额混进下游分包总额",
  },
  {
    startSec: 30.45,
    endSec: 35.3,
    line1: "遇到无固定总价合同，单独注明份数、绝不计作 ¥0.00",
  },
  {
    startSec: 35.45,
    endSec: 43.4,
    line1: "查账时直接点卡片即可切换分类",
    line2: "叠加新签送审、已签补录、历史接管与项目筛选",
  },
  {
    startSec: 43.5,
    endSec: 47.7,
    line1: "点「导出当前筛选」，一键下载全口径 Excel 总表",
  },
];

const CHAPTER_TOPICS = [
  { num: "一", title: "全口径合同台账", desc: "四类物理隔离统计与导出", color: "#3B82F6" },
  { num: "二", title: "三类付款衔接", desc: "表内预警 · 表外拦出纳 · 对上锁死", color: "#F59E0B" },
  { num: "三", title: "主管第 4 节点与打包", desc: "三查心法 · 暂付款 · 电子归档", color: "#8B5CF6" },
  { num: "四", title: "高频避坑与口诀", desc: "四大踩坑提醒与三句实战口诀", color: "#10B981" },
];

export const Scene01FullLedger: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const introOverlayOpacity = interpolate(frame, [0, 12, 182, 198], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 8 章 · 全口径合同台账" />

      <UiShowcaseStage
        screenshotFile="ch08_full_contract_ledger.png"
        fadeInFrames={12}
        camera={[
          { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
          { frame: 195, zoom: 1.02, focusX: 50, focusY: 46 },
          { frame: 225, zoom: 1.08, focusX: 46, focusY: 28 },
          { frame: 575, zoom: 1.08, focusX: 52, focusY: 28 },
          { frame: 600, zoom: 1.14, focusX: 56, focusY: 31 },
          { frame: 805, zoom: 1.16, focusX: 68, focusY: 31 },
          { frame: 915, zoom: 1.14, focusX: 50, focusY: 34 },
          { frame: 1060, zoom: 1.14, focusX: 52, focusY: 38 },
          { frame: 1110, zoom: 1.18, focusX: 62, focusY: 54 },
          { frame: 1310, zoom: 1.24, focusX: 74, focusY: 52 },
        ]}
        spotlights={[
          // Breadcrumb & total ledger title (6.8s ~ 13.0s)
          {
            startFrame: 205,
            endFrame: 390,
            x: 18.4,
            y: 1.3,
            w: 11.2,
            h: 3.6,
            label: "独立台账 → 合同台账",
            labelSide: "right",
            color: "#2563EB",
          },
          {
            startFrame: 270,
            endFrame: 390,
            x: 16.5,
            y: 41.0,
            w: 16.5,
            h: 4.8,
            label: "已入账合同总台账",
            labelSide: "right",
            color: "#059669",
          },
          // Top info alert banner (13.15s ~ 19.0s)
          {
            startFrame: 395,
            endFrame: 575,
            x: 16.3,
            y: 12.2,
            w: 82.4,
            h: 8.8,
            label: "只收 4 类正式生效合同 · 草稿与审批中留在工作台",
            labelSide: "bottom",
            color: "#2563EB",
            dimOutside: true,
          },
          // All 4 isolated stat cards together (19.2s ~ 22.0s)
          {
            startFrame: 576,
            endFrame: 660,
            x: 16.2,
            y: 22.0,
            w: 82.6,
            h: 17.6,
            label: "4 张分口径统计卡物理隔离",
            labelSide: "bottom",
            color: "#2563EB",
            dimOutside: true,
          },
          // Sequential stat card highlights (22.0s ~ 26.7s)
          {
            startFrame: 661,
            endFrame: 705,
            x: 16.4,
            y: 22.2,
            w: 20.4,
            h: 17.2,
            label: "表内：我方 ↔ 下游",
            labelSide: "bottom",
            color: "#2563EB",
          },
          {
            startFrame: 706,
            endFrame: 745,
            x: 37.2,
            y: 22.2,
            w: 20.4,
            h: 17.2,
            label: "表外：施工企业 ↔ 下游",
            labelSide: "bottom",
            color: "#D97706",
          },
          {
            startFrame: 746,
            endFrame: 804,
            x: 58.0,
            y: 22.2,
            w: 20.4,
            h: 17.2,
            label: "对上：单独小计",
            labelSide: "bottom",
            color: "#7C3AED",
          },
          {
            startFrame: 765,
            endFrame: 804,
            x: 78.8,
            y: 22.2,
            w: 19.9,
            h: 17.2,
            label: "业主主合同：超额基准",
            labelSide: "bottom",
            color: "#059669",
          },
          // Upstream + Owner isolation red wall (26.8s ~ 30.3s)
          {
            startFrame: 805,
            endFrame: 912,
            x: 58.0,
            y: 22.2,
            w: 40.7,
            h: 17.2,
            label: "单独口径 · 绝不混入下游分包总额",
            labelSide: "bottom",
            color: "#EF4444",
            dimOutside: true,
          },
          // Uncapped contract card highlight (30.4s ~ 35.4s)
          {
            startFrame: 913,
            endFrame: 1062,
            x: 37.2,
            y: 22.2,
            w: 20.4,
            h: 17.2,
            label: "单独注明无固定总价份数",
            labelSide: "top",
            color: "#059669",
            dimOutside: true,
          },
          // Filter bar multi-dimensional dropdowns (38.0s ~ 43.4s)
          {
            startFrame: 1140,
            endFrame: 1304,
            x: 37.4,
            y: 46.5,
            w: 42.3,
            h: 4.2,
            label: "分类 + 入账来源 + 项目 组合筛选",
            labelSide: "top",
            color: "#2563EB",
          },
          // Export current filter button (43.5s ~ 48.3s)
          {
            startFrame: 1305,
            endFrame: 1450,
            x: 85.0,
            y: 46.5,
            w: 6.7,
            h: 4.2,
            label: "一键导出全口径表格",
            labelSide: "top",
            color: "#059669",
            dimOutside: true,
          },
        ]}
        cursor={[
          { frame: 1055, x: 34.0, y: 31.0 },
          { frame: 1085, x: 26.5, y: 31.0, click: true },
          { frame: 1155, x: 58.5, y: 48.6, click: true },
          { frame: 1245, x: 72.5, y: 48.6 },
          { frame: 1320, x: 88.3, y: 48.6, click: true },
        ]}
        magnifiers={[
          {
            startFrame: 925,
            endFrame: 1062,
            targetX: 46.2,
            targetY: 34.2,
            boxX: 460,
            boxY: 470,
            boxW: 660,
            boxH: 215,
            zoom: 2.05,
            title: "高清放大 · 无固定总价单独注份数，不计作 ¥0.00",
          },
        ]}
      />

      {/* Opening floating 4-topic chapter roadmap overlay (0s ~ 6.5s) */}
      {frame < 200 ? (
        <div
          style={{
            position: "absolute",
            left: 210,
            right: 210,
            bottom: 132,
            background: "rgba(13, 25, 48, 0.94)",
            borderRadius: 20,
            border: "1.5px solid rgba(96, 165, 250, 0.36)",
            boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
            padding: "20px 26px",
            zIndex: 44,
            opacity: introOverlayOpacity,
          }}
        >
          <div style={{ fontSize: 22, fontWeight: 800, color: "#93C5FD", marginBottom: 14 }}>
            收官章四步全打通
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 16 }}>
            {CHAPTER_TOPICS.map((item, idx) => {
              const enter = spring({
                frame: Math.max(0, frame - (10 + idx * 8)),
                fps,
                config: { damping: 16, stiffness: 140 },
              });
              return (
                <div
                  key={item.num}
                  style={{
                    padding: "14px 16px",
                    borderRadius: 12,
                    background: "rgba(255, 255, 255, 0.06)",
                    borderTop: `3.5px solid ${item.color}`,
                    transform: `translateY(${interpolate(enter, [0, 1], [12, 0])}px)`,
                    opacity: interpolate(enter, [0, 1], [0, 1]),
                  }}
                >
                  <div style={{ fontSize: 21, fontWeight: 800, color: "#FFFFFF" }}>
                    {item.num}、{item.title}
                  </div>
                  <div style={{ fontSize: 17, color: "#CBD5E1", marginTop: 4 }}>{item.desc}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Closing export tip card (43.5s ~ 48.3s) */}
      {frame >= 1310 ? (
        <CalloutCard
          title="全口径导出要点"
          text="导出结果自动携带「合同分类」「入账来源」「无固定总价」标识列，全程写入审计日志，方便对账与内审。"
          tone="green"
          placement={{ bottom: 132, left: 210, maxWidth: 620 }}
          enterFrame={1310}
        />
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
