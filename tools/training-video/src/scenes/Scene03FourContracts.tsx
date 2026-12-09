import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../components/SceneChrome";
import { UiShowcaseStage } from "../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 6.4,
    line1: "接下来这条红线务必记牢",
    line2: "系统把四类合同按签字双方彻底分开",
  },
  {
    startSec: 6.6,
    endSec: 14.0,
    line1: "第一类表内合同（HT-）：我方公司与下游单位签约",
    line2: "计入项目下游成本",
  },
  {
    startSec: 14.3,
    endSec: 21.8,
    line1: "第二类表外合同（BW-）：施工企业与下游单位签约",
    line2: "同样计入下游成本，但免我方用印",
  },
  {
    startSec: 22.0,
    endSec: 28.5,
    line1: "付款走施工企业付款需求单，并拦截我方出纳出款",
  },
  {
    startSec: 28.8,
    endSec: 38.2,
    line1: "第三类对上合同（DS-）：施工企业与我方内部签约",
    line2: "单独小计不入下游成本，严禁对外付款",
  },
  {
    startSec: 38.5,
    endSec: 46.8,
    line1: "第四类业主主合同：业主单位与施工企业签约",
    line2: "只做下游超额预警基准，绝对不是对上合同",
  },
];

interface ContractCardSpec {
  id: string;
  title: string;
  prefix: string;
  partyLeft: string;
  partyRight: string;
  color: string;
  softBg: string;
  bullets: string[];
  badge: string;
  badgeBg: string;
  badgeColor: string;
  activeStart: number;
  activeEnd: number;
}

const CARDS: ContractCardSpec[] = [
  {
    id: "in",
    title: "1. 表内合同",
    prefix: "编号 HT- 开头",
    partyLeft: "我方公司",
    partyRight: "下游单位",
    color: "#2563EB",
    softBg: "rgba(37, 99, 235, 0.16)",
    bullets: ["计入项目下游成本", "须我方综合部用印", "归档生效自动建下游档案"],
    badge: "我方出纳正常执行付款",
    badgeBg: "#DBEAFE",
    badgeColor: "#1E40AF",
    activeStart: 200,
    activeEnd: 430,
  },
  {
    id: "out",
    title: "2. 表外合同",
    prefix: "编号 BW- 开头",
    partyLeft: "施工企业",
    partyRight: "下游单位",
    color: "#D97706",
    softBg: "rgba(217, 119, 6, 0.16)",
    bullets: ["计入项目下游成本", "免我方用印（施工企业盖章）", "走施工企业付款需求审批单"],
    badge: "拦截我方出纳出款",
    badgeBg: "#FEF3C7",
    badgeColor: "#92400E",
    activeStart: 430,
    activeEnd: 865,
  },
  {
    id: "up",
    title: "3. 对上合同",
    prefix: "编号 DS- 开头",
    partyLeft: "施工企业",
    partyRight: "我方公司",
    color: "#7C3AED",
    softBg: "rgba(124, 58, 237, 0.18)",
    bullets: ["主体内部往来，单独小计", "须我方综合部用印", "不计入下游成本与下游档案"],
    badge: "严禁发起任何对外付款",
    badgeBg: "#FEE2E2",
    badgeColor: "#991B1B",
    activeStart: 865,
    activeEnd: 1155,
  },
  {
    id: "owner",
    title: "4. 业主主合同",
    prefix: "纸面编号（如 YZ-2026-001）",
    partyLeft: "业主单位",
    partyRight: "施工企业",
    color: "#059669",
    softBg: "rgba(5, 150, 105, 0.16)",
    bullets: ["有效总包额与补充协议调额", "作下游累计超额预警基准", "不并入下游分包总额"],
    badge: "铁律：绝对不是对上合同",
    badgeBg: "#D1FAE5",
    badgeColor: "#065F46",
    activeStart: 1155,
    activeEnd: 1300,
  },
];

export const Scene03FourContracts: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const showLedgerProof = frame >= 1290;
  const diagramOpacity = interpolate(frame, [1270, 1300], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const showRedWall = frame >= 1190 && frame < 1300;
  const wallEnter = spring({
    frame: Math.max(0, frame - 1190),
    fps,
    config: { damping: 14, stiffness: 150 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 1 章 · 四类合同全景" />

      {/* Phase 1: Animated Vector Architecture Diagram (0s ~ 43s) */}
      {frame < 1310 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "64px 96px 170px",
            opacity: diagramOpacity,
          }}
        >
          <div style={{ textAlign: "center", marginBottom: 20, minHeight: 96 }}>
            <div style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              四类合同签字双方与财务边界
            </div>
            {showRedWall ? (
              <div
                style={{
                  display: "inline-block",
                  marginTop: 10,
                  transform: `scale(${interpolate(wallEnter, [0, 1], [0.85, 1])})`,
                  background: "#DC2626",
                  color: "#FFFFFF",
                  padding: "8px 28px",
                  borderRadius: 999,
                  fontSize: 23,
                  fontWeight: 800,
                  border: "2.5px solid #FFFFFF",
                  boxShadow: "0 12px 32px rgba(220, 38, 38, 0.72)",
                }}
              >
                ✕ 绝对红线：业主主合同 ≠ 对上合同
              </div>
            ) : (
              <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 8 }}>
                按签字双方物理隔离 · 严禁混用口径
              </div>
            )}
          </div>

          <div
            style={{
              position: "relative",
              width: "100%",
              maxWidth: 1680,
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 24,
            }}
          >
            {CARDS.map((card, i) => {
              const enter = spring({
                frame: Math.max(0, frame - (10 + i * 7)),
                fps,
                config: { damping: 16, stiffness: 140 },
              });
              const isFocused = frame >= card.activeStart && frame < card.activeEnd;
              const isDimmed = frame >= 200 && !isFocused;

              return (
                <div
                  key={card.id}
                  style={{
                    background: "rgba(255, 255, 255, 0.97)",
                    borderRadius: 20,
                    overflow: "hidden",
                    border: isFocused ? `3.5px solid ${card.color}` : "1.5px solid rgba(255,255,255,0.22)",
                    boxShadow: isFocused
                      ? `0 24px 60px ${card.color}66, 0 0 0 4px rgba(255,255,255,0.35)`
                      : "0 14px 36px rgba(2, 6, 23, 0.38)",
                    transform: `scale(${
                      interpolate(enter, [0, 1], [0.95, 1]) * (isFocused ? 1.025 : isDimmed ? 0.985 : 1)
                    })`,
                    opacity: interpolate(enter, [0, 1], [0, 1]) * (isDimmed ? 0.56 : 1),
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {/* Card Header */}
                  <div
                    style={{
                      background: card.color,
                      padding: "16px 26px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <div style={{ fontSize: 28, fontWeight: 800, color: "#FFFFFF" }}>{card.title}</div>
                    <div
                      style={{
                        background: "rgba(255, 255, 255, 0.22)",
                        color: "#FFFFFF",
                        padding: "4px 14px",
                        borderRadius: 999,
                        fontSize: 19,
                        fontWeight: 700,
                      }}
                    >
                      {card.prefix}
                    </div>
                  </div>

                  {/* Card Body */}
                  <div style={{ padding: "22px 28px 24px", color: "#0F172A" }}>
                    {/* Bilateral Signing Parties Bar */}
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        background: "#F1F5F9",
                        borderRadius: 14,
                        padding: "14px 20px",
                        marginBottom: 18,
                      }}
                    >
                      <span style={{ fontSize: 25, fontWeight: 800, color: "#0F172A" }}>
                        {card.partyLeft}
                      </span>
                      <span style={{ fontSize: 26, fontWeight: 800, color: card.color }}>↔</span>
                      <span style={{ fontSize: 25, fontWeight: 800, color: "#0F172A" }}>
                        {card.partyRight}
                      </span>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 18 }}>
                      {card.bullets.map((b) => (
                        <div
                          key={b}
                          style={{
                            fontSize: 21,
                            fontWeight: 600,
                            color: "#334155",
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                          }}
                        >
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: "50%",
                              backgroundColor: card.color,
                              flexShrink: 0,
                            }}
                          />
                          <span>{b}</span>
                        </div>
                      ))}
                    </div>

                    <div
                      style={{
                        padding: "10px 16px",
                        borderRadius: 10,
                        background: card.badgeBg,
                        color: card.badgeColor,
                        fontSize: 21,
                        fontWeight: 800,
                        textAlign: "center",
                      }}
                    >
                      {card.badge}
                    </div>
                  </div>
                </div>
              );
            })}

          </div>
        </div>
      ) : null}

      {/* Phase 2: Real Ledger Isolation Proof (43s ~ 47.47s) */}
      {showLedgerProof ? (
        <UiShowcaseStage
          screenshotFile="ch08_full_contract_ledger.png"
          fadeInFrames={12}
          camera={[
            { frame: 1290, zoom: 1.06, focusX: 52, focusY: 32 },
            { frame: 1410, zoom: 1.12, focusX: 56, focusY: 32 },
          ]}
          spotlights={[
            {
              startFrame: 1295,
              endFrame: 1424,
              x: 58.1,
              y: 21.5,
              w: 20.1,
              h: 18.0,
              label: "对上：内部单独小计",
              labelSide: "bottom",
              color: "#7C3AED",
            },
            {
              startFrame: 1295,
              endFrame: 1424,
              x: 78.9,
              y: 21.5,
              w: 20.1,
              h: 18.0,
              label: "业主主合同：超额预警基准",
              labelSide: "bottom",
              color: "#DC2626",
            },
          ]}
        />
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
