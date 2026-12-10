import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.4,
    endSec: 4.65,
    line1: "合同和结算生效后，三类合同衔接付款各有专道",
  },
  {
    startSec: 4.8,
    endSec: 10.4,
    line1: "表内合同（HT-）：直接点「发起付款」",
    line2: "按已确认结算或合同预付款提单",
  },
  {
    startSec: 10.7,
    endSec: 20.15,
    line1: "资金红线一：固定总价预付款超过合同总额 30%",
    line2: "系统弹红框预警提醒各级审批人",
  },
  {
    startSec: 20.4,
    endSec: 27.25,
    line1: "资金红线二：无固定总价未填预付款上限会被直接拦死",
    line2: "填写上限后严格按上限封顶控制",
  },
  {
    startSec: 27.35,
    endSec: 30.9,
    line1: "示范案例：恒通机械无固定总价合同最多预付 8 万元",
  },
  {
    startSec: 31.15,
    endSec: 37.7,
    line1: "表外合同（BW-）：走「施工企业付款需求审批单」",
    line2: "页面顶部亮出醒目横幅拦截我方出纳",
  },
  {
    startSec: 37.75,
    endSec: 43.45,
    line1: "审批通过绝不进我方出纳打款队列",
    line2: "由项目财务登记施工企业实际对外付款",
  },
  {
    startSec: 43.75,
    endSec: 48.65,
    line1: "对上合同（DS-）：系统彻底锁死对外付款入口",
    line2: "绝不会付错钱",
  },
];

interface PaymentLaneSpec {
  id: string;
  title: string;
  code: string;
  entry: string;
  docType: string;
  rule: string;
  color: string;
  badgeBg: string;
  badgeColor: string;
  badge: string;
}

const LANES: PaymentLaneSpec[] = [
  {
    id: "in",
    title: "表内合同",
    code: "HT- 开头",
    entry: "合同工作台 / 详情点「发起付款」",
    docType: "常规付款申请（我方出纳执行）",
    rule: "按已签结算或合同预付款提单；严守 30% 预警与敞口预付上限",
    color: "#2563EB",
    badgeBg: "#DBEAFE",
    badgeColor: "#1E40AF",
    badge: "我方出纳正常打款",
  },
  {
    id: "out",
    title: "表外合同",
    code: "BW- 开头",
    entry: "表外看板点「发起付款需求」",
    docType: "施工企业付款需求审批单",
    rule: "顶部横幅强提醒，审批通过不进我方出纳队列，由项目财务登记施工企业实付",
    color: "#D97706",
    badgeBg: "#FEF3C7",
    badgeColor: "#92400E",
    badge: "双重拦截我方出纳",
  },
  {
    id: "up",
    title: "对上合同",
    code: "DS- 开头",
    entry: "无任何对外付款按钮",
    docType: "主体内部往来，不走付款工作台",
    rule: "前后端双重锁死对外付款入口，只作内部往来小计",
    color: "#DC2626",
    badgeBg: "#FEE2E2",
    badgeColor: "#991B1B",
    badge: "彻底锁死严禁付款",
  },
];

export const Scene02PaymentHandoff: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Phase 1: 0s ~ 31.1s (frames 0..933) -> 3-lane payment architecture + 2 advance redline cards
  // Phase 2: 31.1s ~ 43.7s (frames 933..1311) -> Real UI screenshot of 表外付款需求拦截
  // Phase 3: 43.7s ~ 49.3s (frames 1311..1479) -> 对上合同彻底锁死收口卡
  const showUiStage = frame >= 925;
  const diagramOpacity = interpolate(frame, [910, 933], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const showRedlinePanel = frame >= 320 && frame < 933;
  const isRedline2 = frame >= 605;
  const redlineEnter = spring({
    frame: Math.max(0, frame - 320),
    fps,
    config: { damping: 16, stiffness: 135 },
  });
  const redline2Enter = spring({
    frame: Math.max(0, frame - 605),
    fps,
    config: { damping: 16, stiffness: 135 },
  });
  const lockEnter = spring({
    frame: Math.max(0, frame - 1311),
    fps,
    config: { damping: 15, stiffness: 140 },
  });

  // Animated progress bar for >30% advance warning
  const barPercent = interpolate(frame, [340, 420], [18, 36], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 8 章 · 三类合同付款衔接" />

      {/* Phase 1: Vector 3-Lane Routing + Two Advance Payment Redlines (0s ~ 31.1s) */}
      {frame < 940 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "62px 92px 150px",
            opacity: diagramOpacity,
          }}
        >
          <div style={{ textAlign: "center", marginBottom: 24 }}>
            <div style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              三类合同付款衔接与资金红线
            </div>
            <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 6 }}>
              生效合同各走专道 · 预付预警与出纳拦截前后端硬控
            </div>
          </div>

          {/* 3-Lane Horizontal Cards */}
          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              display: "grid",
              gridTemplateColumns: "repeat(3, 1fr)",
              gap: 24,
              marginBottom: 24,
            }}
          >
            {LANES.map((lane, idx) => {
              const enter = spring({
                frame: Math.max(0, frame - (8 + idx * 8)),
                fps,
                config: { damping: 16, stiffness: 140 },
              });
              const focusIn = frame >= 140 && frame < 933;
              const isHighlighted = !focusIn || lane.id === "in";
              return (
                <div
                  key={lane.id}
                  style={{
                    background: "rgba(255, 255, 255, 0.97)",
                    borderRadius: 20,
                    overflow: "hidden",
                    border:
                      focusIn && lane.id === "in"
                        ? `3.5px solid ${lane.color}`
                        : "1.5px solid rgba(255,255,255,0.20)",
                    boxShadow:
                      focusIn && lane.id === "in"
                        ? "0 20px 54px rgba(37, 99, 235, 0.50)"
                        : "0 14px 36px rgba(2, 6, 23, 0.36)",
                    transform: `translateY(${interpolate(enter, [0, 1], [18, 0])}px) scale(${
                      focusIn && lane.id === "in" ? 1.02 : focusIn ? 0.97 : 1
                    })`,
                    opacity: interpolate(enter, [0, 1], [0, 1]) * (isHighlighted ? 1 : 0.58),
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <div
                    style={{
                      background: lane.color,
                      padding: "14px 22px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <span style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF" }}>
                      {lane.title}
                    </span>
                    <span
                      style={{
                        background: "rgba(255,255,255,0.22)",
                        color: "#FFFFFF",
                        padding: "3px 13px",
                        borderRadius: 999,
                        fontSize: 18,
                        fontWeight: 700,
                      }}
                    >
                      {lane.code}
                    </span>
                  </div>
                  <div style={{ padding: "18px 22px 20px", color: "#0F172A", flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 18, fontWeight: 700, color: "#64748B", marginBottom: 4 }}>
                        发起入口与单据
                      </div>
                      <div style={{ fontSize: 21, fontWeight: 800, color: "#0F172A", marginBottom: 4 }}>
                        {lane.entry}
                      </div>
                      <div style={{ fontSize: 19, fontWeight: 700, color: lane.color, marginBottom: 12 }}>
                        → {lane.docType}
                      </div>
                      <div style={{ fontSize: 18, color: "#334155", lineHeight: 1.48, marginBottom: 14 }}>
                        {lane.rule}
                      </div>
                    </div>
                    <div
                      style={{
                        padding: "9px 14px",
                        borderRadius: 10,
                        background: lane.badgeBg,
                        color: lane.badgeColor,
                        fontSize: 19,
                        fontWeight: 800,
                        textAlign: "center",
                      }}
                    >
                      {lane.badge}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Lower Redline Showcase Panel (appears at 10.7s when discussing 30% & uncapped cap) */}
          {showRedlinePanel ? (
            <div
              style={{
                width: "100%",
                maxWidth: 1680,
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 24,
                opacity: interpolate(redlineEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(redlineEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              {/* Redline 1: Fixed price > 30% red alert */}
              <div
                style={{
                  borderRadius: 20,
                  padding: "24px 28px",
                  background: !isRedline2 ? "rgba(254, 242, 242, 0.98)" : "rgba(15, 29, 54, 0.88)",
                  border: !isRedline2
                    ? "3px solid #EF4444"
                    : "1.5px solid rgba(148, 163, 184, 0.25)",
                  boxShadow: !isRedline2
                    ? "0 20px 50px rgba(239, 68, 68, 0.36)"
                    : "0 12px 30px rgba(2, 6, 23, 0.35)",
                  color: !isRedline2 ? "#0F172A" : "#CBD5E1",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                  <span
                    style={{
                      background: "#DC2626",
                      color: "#FFFFFF",
                      padding: "4px 14px",
                      borderRadius: 999,
                      fontSize: 18,
                      fontWeight: 800,
                    }}
                  >
                    资金红线一 · 固定总价合同
                  </span>
                  <span
                    style={{
                      fontSize: 22,
                      fontWeight: 800,
                      color: !isRedline2 ? "#DC2626" : "#FCA5A5",
                    }}
                  >
                    预付款超总额 30% 弹红框预警
                  </span>
                </div>

                {/* Progress Bar with 30% redline marker */}
                <div style={{ marginTop: 12, marginBottom: 16 }}>
                  <div
                    style={{
                      position: "relative",
                      height: 30,
                      borderRadius: 999,
                      background: !isRedline2 ? "#E2E8F0" : "rgba(255,255,255,0.12)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${barPercent * 2}%`,
                        height: "100%",
                        background:
                          barPercent > 30
                            ? "linear-gradient(90deg, #F59E0B 0%, #EF4444 70%, #DC2626 100%)"
                            : "#2563EB",
                        borderRadius: 999,
                      }}
                    />
                    <div
                      style={{
                        position: "absolute",
                        left: "60%",
                        top: 0,
                        bottom: 0,
                        width: 4,
                        background: "#0F172A",
                      }}
                    />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginTop: 8,
                      fontSize: 18,
                      fontWeight: 700,
                    }}
                  >
                    <span>当前预付占比：{Math.round(barPercent)}%</span>
                    <span style={{ color: !isRedline2 ? "#DC2626" : "#FCA5A5" }}>
                      ▲ 30% 预警线 · 自动红框提醒各级审批人
                    </span>
                  </div>
                </div>

                <div style={{ fontSize: 19, fontWeight: 600, lineHeight: 1.45 }}>
                  固定总价合同发起预付款超过总额 30% 时，系统在表单与审批页同步弹出醒目红框预警。
                </div>
              </div>

              {/* Redline 2: Uncapped contract advance cap */}
              <div
                style={{
                  borderRadius: 20,
                  padding: "24px 28px",
                  background: isRedline2 ? "rgba(255, 251, 235, 0.98)" : "rgba(15, 29, 54, 0.88)",
                  border: isRedline2
                    ? "3px solid #D97706"
                    : "1.5px solid rgba(148, 163, 184, 0.25)",
                  boxShadow: isRedline2
                    ? "0 20px 50px rgba(217, 119, 6, 0.36)"
                    : "0 12px 30px rgba(2, 6, 23, 0.35)",
                  color: isRedline2 ? "#0F172A" : "#CBD5E1",
                  opacity: isRedline2 ? interpolate(redline2Enter, [0, 1], [0.65, 1]) : 0.72,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                  <span
                    style={{
                      background: "#D97706",
                      color: "#FFFFFF",
                      padding: "4px 14px",
                      borderRadius: 999,
                      fontSize: 18,
                      fontWeight: 800,
                    }}
                  >
                    资金红线二 · 无固定总价合同
                  </span>
                  <span
                    style={{
                      fontSize: 22,
                      fontWeight: 800,
                      color: isRedline2 ? "#B45309" : "#FCD34D",
                    }}
                  >
                    严守「预付款固定上限」
                  </span>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 14 }}>
                  <div
                    style={{
                      padding: "12px 14px",
                      borderRadius: 12,
                      background: isRedline2 ? "#FEE2E2" : "rgba(239,68,68,0.16)",
                      border: "1.5px solid #EF4444",
                    }}
                  >
                    <div style={{ fontSize: 18, fontWeight: 800, color: isRedline2 ? "#991B1B" : "#FCA5A5" }}>
                      未填预付上限
                    </div>
                    <div style={{ fontSize: 17, fontWeight: 600, marginTop: 4, color: isRedline2 ? "#7F1D1D" : "#E2E8F0" }}>
                      系统直接硬拦截，禁止发起预付款
                    </div>
                  </div>
                  <div
                    style={{
                      padding: "12px 14px",
                      borderRadius: 12,
                      background: isRedline2 ? "#D1FAE5" : "rgba(16,185,129,0.16)",
                      border: "1.5px solid #10B981",
                    }}
                  >
                    <div style={{ fontSize: 18, fontWeight: 800, color: isRedline2 ? "#065F46" : "#6EE7B7" }}>
                      已填固定上限
                    </div>
                    <div style={{ fontSize: 17, fontWeight: 600, marginTop: 4, color: isRedline2 ? "#064E3B" : "#E2E8F0" }}>
                      按上限封顶，恒通机械最多预付 ¥80,000
                    </div>
                  </div>
                </div>

                <div style={{ fontSize: 19, fontWeight: 600, lineHeight: 1.45 }}>
                  敞口合同未设上限默认禁预付，设了上限则在后端事务中按累计预付严格封顶校验。
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 2 & 3: Real UI Screenshot — 表外合同「施工企业付款需求审批单」拦截我方出纳 */}
      {showUiStage ? (
        <UiShowcaseStage
          screenshotFile="ch08_payment_handoff_and_caps.png"
          fadeInFrames={10}
          camera={[
            { frame: 925, zoom: 1.0, focusX: 54, focusY: 46 },
            { frame: 970, zoom: 1.12, focusX: 56, focusY: 44 },
            { frame: 1310, zoom: 1.14, focusX: 56, focusY: 45 },
          ]}
          spotlights={[
            {
              startFrame: 940,
              endFrame: 1125,
              x: 45.2,
              y: 30.8,
              w: 24.6,
              h: 4.5,
              label: "已选表外合同（施工企业签约）",
              labelSide: "top",
              color: "#D97706",
            },
            {
              startFrame: 965,
              endFrame: 1129,
              x: 19.7,
              y: 39.5,
              w: 75.8,
              h: 9.5,
              label: "施工企业付款需求审批单 · 拦截我方出纳",
              labelSide: "bottom",
              color: "#EF4444",
              dimOutside: true,
            },
            {
              startFrame: 1130,
              endFrame: 1310,
              x: 19.7,
              y: 39.5,
              w: 75.8,
              h: 9.5,
              color: "#EF4444",
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 945, x: 57.0, y: 33.0, click: true },
            { frame: 1050, x: 21.8, y: 44.3 },
          ]}
          magnifiers={[
            {
              startFrame: 1130,
              endFrame: 1310,
              targetX: 57.6,
              targetY: 44.3,
              boxX: 130,
              boxY: 540,
              boxW: 1320,
              boxH: 205,
              zoom: 1.06,
              title: "高清放大 · 表外付款需求横幅（绝不进入我方出纳队列）",
            },
          ]}
        />
      ) : null}

      {/* Phase 3 Overlay (43.7s ~ 49.3s): 对上合同彻底锁死对外付款 */}
      {frame >= 1311 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(9, 19, 36, 0.72)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 90,
            zIndex: 48,
            opacity: interpolate(lockEnter, [0, 1], [0, 1]),
          }}
        >
          <div
            style={{
              width: 1240,
              padding: "42px 52px",
              borderRadius: 24,
              background: "rgba(15, 29, 54, 0.96)",
              border: "3px solid #EF4444",
              boxShadow: "0 30px 80px rgba(2, 6, 23, 0.75)",
              transform: `scale(${interpolate(lockEnter, [0, 1], [0.92, 1])})`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 20 }}>
              <div
                style={{
                  width: 58,
                  height: 58,
                  borderRadius: 16,
                  background: "#DC2626",
                  color: "#FFFFFF",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 32,
                  fontWeight: 900,
                }}
              >
                ✕
              </div>
              <div>
                <div style={{ fontSize: 20, fontWeight: 700, color: "#FCA5A5" }}>
                  对上合同（DS- 开头 · 施工企业 ↔ 我方）
                </div>
                <div style={{ fontSize: 38, fontWeight: 800, color: "#FFFFFF", marginTop: 2 }}>
                  系统彻底锁死对外付款入口，绝不付错钱
                </div>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 18, marginTop: 24 }}>
              <div
                style={{
                  padding: "16px 20px",
                  borderRadius: 14,
                  background: "rgba(37, 99, 235, 0.20)",
                  border: "1px solid rgba(96, 165, 250, 0.40)",
                }}
              >
                <div style={{ fontSize: 21, fontWeight: 800, color: "#93C5FD" }}>表内合同（HT-）</div>
                <div style={{ fontSize: 18, color: "#E2E8F0", marginTop: 6 }}>
                  我方出纳付 · 超 30% 红框预警 · 敞口严守上限
                </div>
              </div>
              <div
                style={{
                  padding: "16px 20px",
                  borderRadius: 14,
                  background: "rgba(217, 119, 6, 0.22)",
                  border: "1px solid rgba(251, 191, 36, 0.45)",
                }}
              >
                <div style={{ fontSize: 21, fontWeight: 800, color: "#FCD34D" }}>表外合同（BW-）</div>
                <div style={{ fontSize: 18, color: "#E2E8F0", marginTop: 6 }}>
                  施工企业付款需求单 · 严禁进我方出纳队列
                </div>
              </div>
              <div
                style={{
                  padding: "16px 20px",
                  borderRadius: 14,
                  background: "rgba(220, 38, 38, 0.26)",
                  border: "1.5px solid #EF4444",
                }}
              >
                <div style={{ fontSize: 21, fontWeight: 800, color: "#FCA5A5" }}>对上合同（DS-）</div>
                <div style={{ fontSize: 18, color: "#FFFFFF", marginTop: 6, fontWeight: 700 }}>
                  无对外付款入口 · 后端硬拦截禁止付错
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {frame >= 1130 && frame < 1311 ? (
        <CalloutCard
          title="表外付款铁律"
          text="提单禁选我方出纳主体；审批通过后不进我方出纳队列，由项目财务登记施工企业实际付款。"
          tone="amber"
          placement={{ top: 112, right: 205, maxWidth: 460 }}
          enterFrame={1130}
        />
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
