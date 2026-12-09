import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { COLORS, FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.15,
    endSec: 5.35,
    line1: "第 6 章：老项目上系统最省心的功能",
    line2: "「历史合同接管」三类全面打通",
  },
  {
    startSec: 5.6,
    endSec: 13.25,
    line1: "老项目线下早就签好，且已有历史结算、已付或已收款",
  },
  {
    startSec: 13.35,
    endSec: 20.45,
    line1: "表内、表外、对上三类全面打通",
    line2: "全部从左侧「历史合同接管」统一接入",
  },
  {
    startSec: 20.7,
    endSec: 25.75,
    line1: "老项目已签的表内合同，哪怕一分钱还没结",
    line2: "同样统一走「历史合同接管」入口",
  },
  {
    startSec: 25.9,
    endSec: 31.95,
    line1: "整个流程精简成两步：专员先录信息传扫描件",
    line2: "再推给财务核对期初金额",
  },
  {
    startSec: 32.15,
    endSec: 35.8,
    line1: "最后由合同部主管复核归档，一次入账到位",
  },
];

const THREE_TYPES = [
  {
    tag: "表内合同 · HT-",
    parties: "我方公司 ↔ 下游单位",
    opening: "期初：历史已结 + 历史已付",
    color: "#2563EB",
    enterFrame: 382,
  },
  {
    tag: "表外合同 · BW-",
    parties: "施工企业 ↔ 下游单位",
    opening: "期初：历史已结 + 历史已付",
    color: "#D97706",
    enterFrame: 400,
  },
  {
    tag: "对上合同 · DS-",
    parties: "施工企业 ↔ 我方公司",
    opening: "期初：历史已结 + 历史已收",
    color: "#7C3AED",
    enterFrame: 418,
  },
];

const TWO_STEP_FLOW = [
  {
    badge: "第 1 步 · 专员做",
    title: "录入信息并传扫描件",
    desc: "选合同关系与金额，上传 1～20 份扫描件，填报或留空期初",
    color: "#2563EB",
    activeFrom: 825,
    activeEnd: 900,
  },
  {
    badge: "第 2 步上 · 财务核对",
    title: "核对或补填历史期初",
    desc: "会计或财务主管核验历史已结 / 已付 / 已收并转交主管",
    color: "#059669",
    activeFrom: 900,
    activeEnd: 965,
  },
  {
    badge: "第 2 步下 · 主管审",
    title: "复核通过并归档入账",
    desc: "核验扫描件与期初数，生效并自动打上「历史接管」标签",
    color: "#D97706",
    activeFrom: 965,
    activeEnd: 1092,
  },
];

export const Scene01TakeoverOverview: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const showUi = frame >= 475; // 15.83s: switch to real takeover workbench
  const overviewOpacity = interpolate(frame, [455, 482], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const scenario1Active = frame >= 165 && frame < 385;
  const typesActive = frame >= 385;

  const flowCardEnter = spring({
    frame: Math.max(0, frame - 775),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 6 章 · 历史合同接管总览" />

      {/* Phase 1: Applicable Scenarios & 3-Type Unified Access Card (0s ~ 16s) */}
      {frame < 488 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 92,
            opacity: overviewOpacity,
          }}
        >
          <div
            style={{
              width: 1520,
              padding: "42px 54px 44px",
              borderRadius: 26,
              background: "rgba(13, 25, 48, 0.94)",
              border: "1.5px solid rgba(96, 165, 250, 0.30)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.58)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-end",
                marginBottom: 28,
              }}
            >
              <div>
                <div style={{ fontSize: 22, fontWeight: 700, color: "#93C5FD", marginBottom: 8 }}>
                  老项目上线接管唯一统一入口
                </div>
                <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF" }}>
                  什么时候走「历史合同接管」？
                </div>
              </div>
              <div
                style={{
                  padding: "10px 22px",
                  borderRadius: 999,
                  background: "rgba(16, 185, 129, 0.16)",
                  border: "1px solid rgba(52, 211, 153, 0.42)",
                  color: "#6EE7B7",
                  fontSize: 21,
                  fontWeight: 700,
                }}
              >
                表内 / 表外 / 对上全面打通
              </div>
            </div>

            {/* Two Applicable Scenarios */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 24,
                marginBottom: 26,
              }}
            >
              <div
                style={{
                  padding: "26px 28px",
                  borderRadius: 18,
                  background: scenario1Active
                    ? "rgba(37, 99, 235, 0.24)"
                    : "rgba(255, 255, 255, 0.05)",
                  border: scenario1Active
                    ? "2px solid #60A5FA"
                    : "1px solid rgba(255, 255, 255, 0.12)",
                  boxShadow: scenario1Active ? "0 16px 36px rgba(37, 99, 235, 0.26)" : "none",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
                  <span
                    style={{
                      padding: "4px 14px",
                      borderRadius: 999,
                      background: "#DBEAFE",
                      color: "#1E40AF",
                      fontSize: 18,
                      fontWeight: 800,
                    }}
                  >
                    适用场景一
                  </span>
                  <span style={{ fontSize: 26, fontWeight: 800, color: "#FFFFFF" }}>
                    老项目已签、且已有历史结收付款
                  </span>
                </div>
                <div style={{ fontSize: 21, color: "#E2E8F0", lineHeight: 1.55 }}>
                  上线前线下已签完，并且已经发生过历史结算、历史已付或历史已收款的存量合同，内置财务期初核对环节。
                </div>
              </div>

              <div
                style={{
                  padding: "26px 28px",
                  borderRadius: 18,
                  background: "rgba(255, 255, 255, 0.05)",
                  border: "1px solid rgba(255, 255, 255, 0.14)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
                  <span
                    style={{
                      padding: "4px 14px",
                      borderRadius: 999,
                      background: "#FEF3C7",
                      color: "#92400E",
                      fontSize: 18,
                      fontWeight: 800,
                    }}
                  >
                    适用场景二
                  </span>
                  <span style={{ fontSize: 26, fontWeight: 800, color: "#FFFFFF" }}>
                    老项目线下已签表内合同（哪怕未结）
                  </span>
                </div>
                <div style={{ fontSize: 21, color: "#E2E8F0", lineHeight: 1.55 }}>
                  表内合同不开放免审补录；老项目线下已签表内合同即使暂未结算，也统一走此入口经财务与主管核对入账。
                </div>
              </div>
            </div>

            {/* Three Contract Types Unified Bar */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 20 }}>
              {THREE_TYPES.map((item) => {
                const pop = spring({
                  frame: Math.max(0, frame - (typesActive ? item.enterFrame : 14)),
                  fps,
                  config: { damping: 15, stiffness: 145 },
                });
                return (
                  <div
                    key={item.tag}
                    style={{
                      padding: "20px 22px",
                      borderRadius: 16,
                      background: typesActive
                        ? "rgba(255, 255, 255, 0.10)"
                        : "rgba(255, 255, 255, 0.04)",
                      borderTop: `4px solid ${item.color}`,
                      borderRight: typesActive
                        ? `1.5px solid ${item.color}`
                        : "1px solid rgba(255,255,255,0.10)",
                      borderBottom: typesActive
                        ? `1.5px solid ${item.color}`
                        : "1px solid rgba(255,255,255,0.10)",
                      borderLeft: typesActive
                        ? `1.5px solid ${item.color}`
                        : "1px solid rgba(255,255,255,0.10)",
                      transform: `scale(${typesActive ? interpolate(pop, [0, 1], [0.95, 1.01]) : 1})`,
                    }}
                  >
                    <div style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF", marginBottom: 6 }}>
                      {item.tag}
                    </div>
                    <div style={{ fontSize: 20, fontWeight: 700, color: "#93C5FD", marginBottom: 6 }}>
                      {item.parties}
                    </div>
                    <div style={{ fontSize: 18, color: "#CBD5E1" }}>{item.opening}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {/* Phase 2: Real Historical Contract Takeover Workbench (15.83s ~ 36.4s) */}
      {showUi ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch06_takeover_list.png"
            fadeInFrames={14}
            camera={[
              { frame: 475, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 515, zoom: 1.2, focusX: 22, focusY: 54 },
              { frame: 625, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 775, zoom: 1.0, focusX: 50, focusY: 50 },
            ]}
            spotlights={[
              {
                startFrame: 485,
                endFrame: 620,
                x: 0.5,
                y: 56.6,
                w: 14.3,
                h: 3.9,
                label: "左侧「历史合同接管」入口",
                labelSide: "right",
                color: COLORS.accentRed,
                dimOutside: true,
              },
              {
                startFrame: 628,
                endFrame: 774,
                x: 16.5,
                y: 27.6,
                w: 82.0,
                h: 18.2,
                label: "对上（DS-）与表内（HT-）同台接管",
                labelSide: "bottom",
                color: COLORS.brandBlueLight,
              },
              {
                startFrame: 642,
                endFrame: 774,
                x: 87.6,
                y: 12.1,
                w: 10.1,
                h: 3.6,
                label: "点击新建接管",
                labelSide: "left",
                color: COLORS.accentRed,
              },
              {
                startFrame: 776,
                endFrame: 1092,
                x: 17.5,
                y: 22.8,
                w: 19.0,
                h: 3.8,
                label: "快捷页签追踪办理进度",
                labelSide: "right",
                color: COLORS.accentGreen,
              },
            ]}
            cursor={
              frame < 765
                ? [
                    { frame: 488, x: 14.0, y: 62.0 },
                    { frame: 515, x: 7.5, y: 58.6, click: true },
                    { frame: 650, x: 54.8, y: 34.4 },
                    { frame: 710, x: 54.8, y: 41.2 },
                  ]
                : []
            }
          />

          {/* Clean Two-Step Pipeline Overlay placed in the empty bottom half of the workbench */}
          {frame >= 775 ? (
            <div
              style={{
                position: "absolute",
                left: 220,
                right: 220,
                bottom: 138,
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 20,
                border: "1.5px solid rgba(96, 165, 250, 0.38)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.56)",
                padding: "22px 28px 24px",
                zIndex: 44,
                opacity: interpolate(flowCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(flowCardEnter, [0, 1], [20, 0])}px)`,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 16,
                }}
              >
                <div style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>
                  极简两步接管全流程
                </div>
                <div style={{ fontSize: 19, fontWeight: 700, color: "#93C5FD" }}>
                  专员录入 → 财务核期初 → 主管复核归档
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 18 }}>
                {TWO_STEP_FLOW.map((step) => {
                  const isActive = frame >= step.activeFrom && frame < step.activeEnd;
                  const isPassed = frame >= step.activeFrom;
                  return (
                    <div
                      key={step.badge}
                      style={{
                        padding: "16px 20px",
                        borderRadius: 14,
                        background: isActive
                          ? "rgba(37, 99, 235, 0.30)"
                          : isPassed
                          ? "rgba(255, 255, 255, 0.08)"
                          : "rgba(255, 255, 255, 0.04)",
                        borderTop: `4px solid ${step.color}`,
                        borderRight: isActive
                          ? "1.5px solid #60A5FA"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                        borderBottom: isActive
                          ? "1.5px solid #60A5FA"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                        borderLeft: isActive
                          ? "1.5px solid #60A5FA"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 17,
                          fontWeight: 800,
                          color: isActive ? "#93C5FD" : "#CBD5E1",
                          marginBottom: 6,
                        }}
                      >
                        {step.badge}
                      </div>
                      <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF", marginBottom: 6 }}>
                        {step.title}
                      </div>
                      <div style={{ fontSize: 18, color: "#E2E8F0", lineHeight: 1.45 }}>
                        {step.desc}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
