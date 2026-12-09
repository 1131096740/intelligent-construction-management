import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../components/SceneChrome";
import { UiShowcaseStage } from "../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  { startSec: 0.3, endSec: 2.3, line1: "最后讲两个全站通用规矩" },
  {
    startSec: 2.5,
    endSec: 10.4,
    line1: "按实结算的租赁或单价框架协议",
    line2: "全入口「计价方式」四选一选「无固定总价（按实结算）」",
  },
  {
    startSec: 10.5,
    endSec: 13.7,
    line1: "不用填总金额，台账里也绝不计作零元",
  },
  {
    startSec: 13.8,
    endSec: 16.7,
    line1: "约定预付时，填上「预付款固定上限」就行",
  },
  {
    startSec: 16.9,
    endSec: 23.9,
    line1: "合同部查合作单位，只在「合作单位档案」里直接搜索",
    line2: "下游表内和表外合同归档生效后自动建档",
  },
  {
    startSec: 24.1,
    endSec: 30.5,
    line1: "系统自动打上分类标签，对上合同与业主主合同绝不混入",
  },
  {
    startSec: 31.0,
    endSec: 37.3,
    line1: "菜单地图和四类合同全景理清了",
    line2: "下一章咱们正式进入表内新签实操",
  },
];

export const Scene05UncappedAndParties: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "uncapped_form" | "uncapped_ledger" | "parties" | "outro" =
    frame < 312
      ? "uncapped_form"
      : frame < 414
      ? "uncapped_ledger"
      : frame < 504
      ? "uncapped_form"
      : frame < 925
      ? "parties"
      : "outro";

  const outroEnter = spring({
    frame: Math.max(0, frame - 925),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 1 章 · 通用规矩与收官" />

      {/* Phase 1 & 3a: Uncapped contract form toggle & advance cap */}
      {phase === "uncapped_form" ? (
        <UiShowcaseStage
          screenshotFile="ch02_step1_basic_and_amount.png"
          fadeInFrames={frame < 30 ? 10 : 8}
          camera={[
            { frame: 0, zoom: 1.0, focusX: 40, focusY: 65 },
            { frame: 40, zoom: 1.32, focusX: 42, focusY: 74 },
            { frame: 414, zoom: 1.38, focusX: 40, focusY: 78 },
          ]}
          spotlights={[
            {
              startFrame: 95,
              endFrame: 312,
              x: 17.4,
              y: 64.5,
              w: 39.0,
              h: 15.8,
              label: "计价方式四选一：选「无固定总价（按实结算）」绝不写入 ¥0.00",
              labelSide: "top",
              color: "#2563EB",
              dimOutside: true,
            },
            {
              startFrame: 414,
              endFrame: 504,
              x: 17.5,
              y: 80.5,
              w: 38.5,
              h: 12.2,
              label: "未填预付款上限则默认禁止预付",
              labelSide: "top",
              color: "#D97706",
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 65, x: 20.5, y: 69.5 },
            { frame: 105, x: 26.4, y: 69.5, click: true },
            { frame: 420, x: 26.4, y: 86.2 },
          ]}
        />
      ) : null}

      {/* Phase 2: Real Ledger showing 另含 1 份无固定总价（不计作 ¥0.00） (10.4s ~ 13.8s) */}
      {phase === "uncapped_ledger" ? (
        <UiShowcaseStage
          screenshotFile="ch08_full_contract_ledger.png"
          fadeInFrames={8}
          camera={[
            { frame: 312, zoom: 1.28, focusX: 48, focusY: 30 },
            { frame: 410, zoom: 1.38, focusX: 48, focusY: 30 },
          ]}
          spotlights={[
            {
              startFrame: 316,
              endFrame: 414,
              x: 37.3,
              y: 21.5,
              w: 20.1,
              h: 18.0,
              label: "台账明确标注份数，不计作 ¥0.00",
              labelSide: "bottom",
              color: "#059669",
              dimOutside: true,
            },
          ]}
        />
      ) : null}

      {/* Phase 3: Business Parties auto-creation & read-only query (16.8s ~ 30.8s) */}
      {phase === "parties" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_business_parties.png"
            fadeInFrames={10}
            camera={[
              { frame: 504, zoom: 1.08, focusX: 46, focusY: 36 },
              { frame: 610, zoom: 1.18, focusX: 48, focusY: 38 },
            ]}
            spotlights={[
              {
                startFrame: 520,
                endFrame: 610,
                x: 17.2,
                y: 18.6,
                w: 50.0,
                h: 4.0,
                label: "只查不建，直接搜索或按分类筛选",
                labelSide: "bottom",
                color: "#2563EB",
              },
              {
                startFrame: 611,
                endFrame: 785,
                x: 31.0,
                y: 28.0,
                w: 13.5,
                h: 21.5,
                label: "表内/表外生效后自动建档",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
              {
                startFrame: 786,
                endFrame: 925,
                x: 16.6,
                y: 49.6,
                w: 81.8,
                h: 4.2,
                label: "对上与业主主合同绝不误入下游档案",
                labelSide: "bottom",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 520, x: 32.0, y: 20.6 },
              { frame: 615, x: 40.5, y: 34.0 },
              { frame: 790, x: 34.0, y: 51.5 },
            ]}
            magnifiers={[
              {
                startFrame: 620,
                endFrame: 785,
                targetX: 37.8,
                targetY: 38.8,
                boxX: 900,
                boxY: 220,
                boxW: 540,
                boxH: 460,
                zoom: 1.75,
                title: "高清放大 · 自动打标签入库",
              },
            ]}
          />
          {frame >= 620 && frame < 785 ? (
            <CalloutCard
              title="4 种自动建档来源"
              text="表内新签生效、表外新签生效、已签表外补录、历史接管（表内/表外）归档后自动入库。"
              tone="green"
              placement={{ bottom: 122, right: 205, maxWidth: 540 }}
              enterFrame={620}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 4: Chapter 1 Recap & Next Chapter Teaser (30.0s ~ 39.13s) */}
      {phase === "outro" ? (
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
              第 1 章要点回顾
            </div>
            <div style={{ fontSize: 46, fontWeight: 800, color: "#FFFFFF", marginBottom: 30 }}>
              菜单地图与四类合同全景
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 22, marginBottom: 34 }}>
              {[
                {
                  title: "找准菜单与待办",
                  desc: "合同岗 5 项覆盖日常；主管盯紧「审批中心 + 首页待办 + 短信专页」",
                  color: "#3B82F6",
                },
                {
                  title: "严守四类合同边界",
                  desc: "表外拦我方出纳、对上禁对外付款、业主主合同绝非对上合同",
                  color: "#EF4444",
                },
                {
                  title: "三大入口对号入座",
                  desc: "未签送审 / 已签补录 / 历史接管，全支持「无固定总价」与自动建档",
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
                下一章预告：第 2 章 · 表内新签合同全流程（HT-）
              </div>
              <div style={{ fontSize: 21, fontWeight: 700, color: "#93C5FD" }}>
                三步起草 → 六节点审批 → 用印归档
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
