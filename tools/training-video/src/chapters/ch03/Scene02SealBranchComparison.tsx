import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 7.1,
    line1: "表外与对上走完六节点审批后，流程在此分叉",
    line2: "大家务必分清是否需要我方用印",
  },
  {
    startSec: 7.5,
    endSec: 12.3,
    line1: "表外合同（BW-）是施工企业与下游签约，不用盖我方公章",
  },
  {
    startSec: 12.4,
    endSec: 17.3,
    line1: "终审通过直达「待传双签件」，省去我方用印环节",
  },
  {
    startSec: 17.8,
    endSec: 22.6,
    line1: "对上合同（DS-）是施工企业与我方签约，必须盖我方公章",
  },
  {
    startSec: 22.9,
    endSec: 28.4,
    line1: "终审通过先停在「已批待用印」，等待综合部主管盖我方公章",
  },
  {
    startSec: 28.9,
    endSec: 35.6,
    line1: "综合部主管输密码点「确认我方用章已完成」后",
    line2: "才正式进入「待传双签件」",
  },
  {
    startSec: 35.9,
    endSec: 42.3,
    line1: "表外合同属于下游成本，终审同步核查业主主合同缺失或超额",
  },
  {
    startSec: 42.4,
    endSec: 46.5,
    line1: "对上合同不属于下游，不会触发下游超额拦截",
  },
];

interface StepItem {
  num: string;
  label: string;
  sub: string;
  highlight?: boolean;
}

const OUTSIDE_STEPS: StepItem[] = [
  { num: "1", label: "起草与上传文档", sub: "传未签草稿 · 自动编 BW-" },
  { num: "2", label: "我方审批链审批", sub: "六节点审批 · 查业主主合同" },
  { num: "3", label: "双方签章归档确认", sub: "免我方用印 · 直达待传双签件", highlight: true },
  { num: "4", label: "正式生效入账", sub: "计入下游成本 · 自动建档" },
];

const UPWARD_STEPS: StepItem[] = [
  { num: "1", label: "起草与上传文档", sub: "传未签草稿 · 自动编 DS-" },
  { num: "2", label: "我方审批链审批", sub: "六节点审批 · 不触下游拦截" },
  { num: "3", label: "已批待用印（综合部）", sub: "盖我方公章 · 输密码确认用章", highlight: true },
  { num: "4", label: "双方签章归档确认", sub: "用章确认后进入待传双签件" },
  { num: "5", label: "正式生效入账", sub: "对上单独小计 · 严禁对外付款" },
];

export const Scene02SealBranchComparison: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "diagram" | "outside_proof" | "upward_proof" =
    frame < 1075 ? "diagram" : frame < 1275 ? "outside_proof" : "upward_proof";

  const focusOutside = frame >= 220 && frame < 530;
  const focusUpward = frame >= 530 && frame < 1075;
  const showBypassBadge = frame >= 370;
  const showSealPasswordAction = frame >= 865 && frame < 1075;

  const diagramEnter = spring({ frame, fps, config: { damping: 16, stiffness: 130 } });
  const bypassEnter = spring({
    frame: Math.max(0, frame - 370),
    fps,
    config: { damping: 14, stiffness: 150 },
  });
  const sealActionEnter = spring({
    frame: Math.max(0, frame - 865),
    fps,
    config: { damping: 14, stiffness: 150 },
  });

  const pulse = 1 + Math.sin((frame / fps) * 5) * 0.02;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="综合部用印" chapterTag="第 3 章 · 表外与对上用印分叉" />

      {/* Phase 1: Animated Vector 4-Step vs 5-Step Branching Diagram (0.0s ~ 35.8s) */}
      {phase === "diagram" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "70px 100px 160px",
            opacity: interpolate(diagramEnter, [0, 1], [0, 1]),
          }}
        >
          {/* Header */}
          <div style={{ textAlign: "center", marginBottom: 22 }}>
            <div style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              核心分叉点：表外免我方用印与对上须综合部用印
            </div>
            <div style={{ fontSize: 21, fontWeight: 600, color: "#93C5FD", marginTop: 8 }}>
              走完六节点审批后按签约主体自动分流 · 一目了然四步与五步差异
            </div>
          </div>

          {/* Lane A: Outside Contract (BW-) - 4 Steps */}
          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              background: "rgba(255, 255, 255, 0.97)",
              borderRadius: 20,
              overflow: "hidden",
              border: focusOutside ? "3.5px solid #059669" : "1.5px solid rgba(255, 255, 255, 0.22)",
              boxShadow: focusOutside
                ? "0 24px 60px rgba(5, 150, 105, 0.42), 0 0 0 4px rgba(167, 243, 208, 0.4)"
                : "0 14px 36px rgba(2, 6, 23, 0.35)",
              opacity: focusUpward ? 0.56 : 1,
              transform: `scale(${focusOutside ? 1.015 : focusUpward ? 0.99 : 1})`,
              marginBottom: 24,
            }}
          >
            {/* Lane Header */}
            <div
              style={{
                background: "linear-gradient(90deg, #D97706 0%, #B45309 100%)",
                padding: "14px 28px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF" }}>
                  表外合同（BW-）· 4 步进度条
                </span>
                <span
                  style={{
                    background: "rgba(255, 255, 255, 0.22)",
                    color: "#FFFFFF",
                    padding: "4px 14px",
                    borderRadius: 999,
                    fontSize: 18,
                    fontWeight: 700,
                  }}
                >
                  施工企业 ↔ 下游合作单位
                </span>
              </div>
              <div
                style={{
                  background: "#ECFDF5",
                  color: "#065F46",
                  padding: "6px 18px",
                  borderRadius: 999,
                  fontSize: 19,
                  fontWeight: 800,
                }}
              >
                免我方用印 · 终审直达待传双签件
              </div>
            </div>

            {/* Lane Steps */}
            <div style={{ padding: "24px 28px 26px", position: "relative" }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 48px 1fr 140px 1fr 48px 1fr",
                  alignItems: "center",
                }}
              >
                {OUTSIDE_STEPS.map((st, idx) => (
                  <React.Fragment key={st.num}>
                    <div
                      style={{
                        background:
                          st.highlight && showBypassBadge ? "#ECFDF5" : "#F8FAFC",
                        border:
                          st.highlight && showBypassBadge
                            ? "2.5px solid #059669"
                            : "1.5px solid #CBD5E1",
                        borderRadius: 14,
                        padding: "16px 18px",
                        transform:
                          st.highlight && focusOutside && showBypassBadge
                            ? `scale(${pulse})`
                            : "scale(1)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                        <span
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: "50%",
                            background: st.highlight && showBypassBadge ? "#059669" : "#D97706",
                            color: "#FFFFFF",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 17,
                            fontWeight: 800,
                            flexShrink: 0,
                          }}
                        >
                          {st.num}
                        </span>
                        <span style={{ fontSize: 21, fontWeight: 800, color: "#0F172A" }}>
                          {st.label}
                        </span>
                      </div>
                      <div style={{ fontSize: 17, fontWeight: 600, color: "#475569", lineHeight: 1.4 }}>
                        {st.sub}
                      </div>
                    </div>

                    {idx === 0 || idx === 2 ? (
                      <div style={{ textAlign: "center", fontSize: 28, fontWeight: 800, color: "#94A3B8" }}>
                        →
                      </div>
                    ) : idx === 1 ? (
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          justifyContent: "center",
                          padding: "0 6px",
                        }}
                      >
                        <div
                          style={{
                            background: "#059669",
                            color: "#FFFFFF",
                            fontSize: 15,
                            fontWeight: 800,
                            padding: "5px 10px",
                            borderRadius: 8,
                            whiteSpace: "nowrap",
                            transform: `scale(${interpolate(bypassEnter, [0, 1], [0.8, 1])})`,
                            opacity: showBypassBadge ? interpolate(bypassEnter, [0, 1], [0, 1]) : 0.35,
                            boxShadow: "0 6px 16px rgba(5, 150, 105, 0.35)",
                            marginBottom: 6,
                          }}
                        >
                          跳过用印
                        </div>
                        <div style={{ fontSize: 28, fontWeight: 900, color: "#059669", lineHeight: 1 }}>
                          ━━▶
                        </div>
                      </div>
                    ) : null}
                  </React.Fragment>
                ))}
              </div>
            </div>
          </div>

          {/* Lane B: Upward Contract (DS-) - 5 Steps */}
          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              background: "rgba(255, 255, 255, 0.97)",
              borderRadius: 20,
              overflow: "hidden",
              border: focusUpward ? "3.5px solid #DB2777" : "1.5px solid rgba(255, 255, 255, 0.22)",
              boxShadow: focusUpward
                ? "0 24px 60px rgba(219, 39, 119, 0.42), 0 0 0 4px rgba(251, 207, 232, 0.45)"
                : "0 14px 36px rgba(2, 6, 23, 0.35)",
              opacity: focusOutside ? 0.56 : 1,
              transform: `scale(${focusUpward ? 1.015 : focusOutside ? 0.99 : 1})`,
            }}
          >
            {/* Lane Header */}
            <div
              style={{
                background: "linear-gradient(90deg, #7C3AED 0%, #6D28D9 100%)",
                padding: "14px 28px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <span style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF" }}>
                  对上合同（DS-）· 5 步进度条
                </span>
                <span
                  style={{
                    background: "rgba(255, 255, 255, 0.22)",
                    color: "#FFFFFF",
                    padding: "4px 14px",
                    borderRadius: 999,
                    fontSize: 18,
                    fontWeight: 700,
                  }}
                >
                  施工企业 ↔ 我方公司
                </span>
              </div>
              <div
                style={{
                  background: "#FCE7F3",
                  color: "#9D174D",
                  padding: "6px 18px",
                  borderRadius: 999,
                  fontSize: 19,
                  fontWeight: 800,
                }}
              >
                须综合部用章 · 输密码确认后才进待传双签件
              </div>
            </div>

            {/* Lane Steps */}
            <div style={{ padding: "24px 28px 24px" }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 30px 1fr 30px 1.28fr 30px 1fr 30px 1fr",
                  alignItems: "center",
                }}
              >
                {UPWARD_STEPS.map((st, idx) => {
                  const isSealStep = Boolean(st.highlight);
                  return (
                    <React.Fragment key={st.num}>
                      <div
                        style={{
                          background: isSealStep ? "#FDF2F8" : "#F8FAFC",
                          border: isSealStep
                            ? "3px solid #DB2777"
                            : "1.5px solid #CBD5E1",
                          borderRadius: 14,
                          padding: "16px 16px",
                          boxShadow:
                            isSealStep && focusUpward
                              ? "0 12px 28px rgba(219, 39, 119, 0.28)"
                              : "none",
                          transform:
                            isSealStep && focusUpward ? `scale(${pulse})` : "scale(1)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                          <span
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: "50%",
                              background: isSealStep ? "#DB2777" : "#7C3AED",
                              color: "#FFFFFF",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: 16,
                              fontWeight: 800,
                              flexShrink: 0,
                            }}
                          >
                            {st.num}
                          </span>
                          <span
                            style={{
                              fontSize: isSealStep ? 20 : 19,
                              fontWeight: 800,
                              color: isSealStep ? "#9D174D" : "#0F172A",
                            }}
                          >
                            {st.label}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 16,
                            fontWeight: 600,
                            color: isSealStep ? "#831843" : "#475569",
                            lineHeight: 1.4,
                          }}
                        >
                          {st.sub}
                        </div>
                      </div>

                      {idx < UPWARD_STEPS.length - 1 ? (
                        <div
                          style={{
                            textAlign: "center",
                            fontSize: 24,
                            fontWeight: 800,
                            color: idx === 1 || idx === 2 ? "#DB2777" : "#94A3B8",
                          }}
                        >
                          →
                        </div>
                      ) : null}
                    </React.Fragment>
                  );
                })}
              </div>

              {/* Dynamic Password Confirmation Bar inside Lane B */}
              <div
                style={{
                  marginTop: 18,
                  padding: "14px 24px",
                  borderRadius: 12,
                  background: showSealPasswordAction
                    ? "linear-gradient(90deg, #9D174D 0%, #BE185D 100%)"
                    : "#F1F5F9",
                  color: showSealPasswordAction ? "#FFFFFF" : "#475569",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  transform: showSealPasswordAction
                    ? `translateY(${interpolate(sealActionEnter, [0, 1], [10, 0])}px)`
                    : "none",
                }}
              >
                <div style={{ fontSize: 20, fontWeight: 800 }}>
                  综合部主管用章确认动作：盖完我方公章 → 系统输入登录密码 → 点击「确认我方用章已完成」
                </div>
                <div
                  style={{
                    background: showSealPasswordAction ? "#FFFFFF" : "#E2E8F0",
                    color: showSealPasswordAction ? "#9D174D" : "#334155",
                    padding: "6px 16px",
                    borderRadius: 999,
                    fontSize: 18,
                    fontWeight: 800,
                    whiteSpace: "nowrap",
                  }}
                >
                  确认后解锁「待传双签件」
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Phase 2a: Real Outside Detail Progress Bar & Owner Cap Check (35.8s ~ 42.5s) */}
      {phase === "outside_proof" ? (
        <UiShowcaseStage
          screenshotFile="ch03_outside_detail.png"
          fadeInFrames={10}
          camera={[
            { frame: 1075, zoom: 1.08, focusX: 55, focusY: 26 },
            { frame: 1255, zoom: 1.15, focusX: 55, focusY: 24 },
          ]}
          spotlights={[
            {
              startFrame: 1078,
              endFrame: 1142,
              x: 17.5,
              y: 16.4,
              w: 80.2,
              h: 4.9,
              label: "表外（BW-）真实 4 步进度条：无我方用印环节",
              labelSide: "bottom",
              color: "#059669",
              dimOutside: true,
            },
            {
              startFrame: 1143,
              endFrame: 1275,
              x: 17.8,
              y: 22.0,
              w: 79.6,
              h: 6.8,
              label: "表外属下游成本 · 终审同步核查业主主合同超额风险",
              labelSide: "bottom",
              color: "#2563EB",
              dimOutside: true,
            },
          ]}
        />
      ) : null}

      {/* Phase 2b: Real Upward Detail (Passed Seal -> Archive Ready, No Downstream Cap Block) (42.5s ~ 47.1s) */}
      {phase === "upward_proof" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch03_upward_detail_and_self_confirm.png"
            fadeInFrames={8}
            camera={[
              { frame: 1275, zoom: 1.06, focusX: 54, focusY: 42 },
              { frame: 1400, zoom: 1.1, focusX: 54, focusY: 46 },
            ]}
            spotlights={[
              {
                startFrame: 1280,
                endFrame: 1412,
                x: 17.5,
                y: 11.4,
                w: 80.0,
                h: 7.4,
                label: "对上合同（DS-）：综合部用章确认后进入待传双签件",
                labelSide: "top",
                color: "#7C3AED",
              },
            ]}
          />
          <CalloutCard
            title="对上无下游超额拦截"
            text="对上合同属于主体内部往来，不计入下游成本，终审不触发业主主合同超额预警或拦截。"
            tone="green"
            placement={{ bottom: 132, right: 205, maxWidth: 530 }}
            enterFrame={1282}
          />
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
