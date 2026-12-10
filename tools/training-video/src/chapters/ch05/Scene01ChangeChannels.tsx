import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.4,
    endSec: 7.6,
    line1: "合同归档生效后，如需增减金额或调整条款",
    line2: "系统绝对不允许原地直接涂改",
  },
  {
    startSec: 7.7,
    endSec: 14.2,
    line1: "在表内合同详情页的「合同变更与完工」区",
    line2: "提供了两条清清楚楚的合规通道",
  },
  {
    startSec: 14.6,
    endSec: 22.2,
    line1: "通道一「起草变更或补充协议」：适合还没签章的正式变更",
    line2: "走五节点并行审批",
  },
  {
    startSec: 22.4,
    endSec: 32.1,
    line1: "合同部主管、项目经理、财务主管、副总经理 + 董事长/总经理或签",
    line2: "没有预算主管必经节点",
  },
  {
    startSec: 32.4,
    endSec: 35.8,
    line1: "审批通过后，同样由综合部用印再双签归档生效",
  },
  {
    startSec: 36.0,
    endSec: 43.0,
    line1: "通道二特别高效：线下双方已签章的补充协议",
    line2: "直接点击「补充/变更」按钮",
  },
  {
    startSec: 43.1,
    endSec: 49.4,
    line1: "上传双方已签 PDF，增项填正数、减项填负数、不调额填 0",
  },
  {
    startSec: 49.5,
    endSec: 57.7,
    line1: "合同部主管单级复核即生效，免总经理审批、免再用印",
    line2: "当场自动更新合同有效总额",
  },
  {
    startSec: 57.9,
    endSec: 63.0,
    line1: "历史结算与付款始终保留老版本，全链路账目清清爽爽",
  },
];

const FIVE_NODES = [
  { label: "合同部主管", activeFrom: 672 },
  { label: "项目经理", activeFrom: 728 },
  { label: "财务主管", activeFrom: 762 },
  { label: "副总经理", activeFrom: 796 },
  { label: "董事长 / 总经理（或签）", activeFrom: 832 },
];

export const Scene01ChangeChannels: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Phase 1: 0 ~ 438 (0s ~ 14.6s) Real UI location + red line callout + magnifier
  // Phase 2: 438 ~ 1728 (14.6s ~ 57.6s) Dual-channel vector comparison
  // Phase 3: 1728 ~ 1908 (57.6s ~ 63.6s) Real UI version & settlement traceability
  const phase: "ui_entry" | "dual_channels" | "version_trace" =
    frame < 438 ? "ui_entry" : frame < 1728 ? "dual_channels" : "version_trace";

  const dualEnter = spring({
    frame: Math.max(0, frame - 438),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const ch1Focused = frame >= 438 && frame < 1080;
  const ch2Focused = frame >= 1080 && frame < 1728;

  const noBudgetEnter = spring({
    frame: Math.max(0, frame - 890),
    fps,
    config: { damping: 15, stiffness: 150 },
  });

  const sealTrailActive = frame >= 972;
  const amountRuleActive = frame >= 1335;
  const directorReviewActive = frame >= 1485;
  const fastEffectActive = frame >= 1580;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 5 章 · 合同变更双通道" />

      {/* Phase 1: Real UI Stage showing 合同变更与完工区 */}
      {phase === "ui_entry" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch05_change_vs_signed_supplement.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 48 },
              { frame: 70, zoom: 1.04, focusX: 51, focusY: 52 },
              { frame: 235, zoom: 1.06, focusX: 53, focusY: 54 },
              { frame: 435, zoom: 1.08, focusX: 54, focusY: 55 },
            ]}
            spotlights={[
              {
                startFrame: 235,
                endFrame: 438,
                x: 16.4,
                y: 49.8,
                w: 82.4,
                h: 13.8,
                label: "合同变更与完工区 · 两大合规入口",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 295,
                endFrame: 438,
                x: 72.3,
                y: 57.6,
                w: 18.2,
                h: 4.3,
                color: "#EF4444",
              },
            ]}
            cursor={[
              { frame: 255, x: 54.0, y: 54.0 },
              { frame: 320, x: 78.0, y: 59.8, click: true },
              { frame: 390, x: 87.2, y: 59.8 },
            ]}
            magnifiers={[
              {
                startFrame: 285,
                endFrame: 438,
                targetX: 81.4,
                targetY: 59.75,
                boxX: 880,
                boxY: 96,
                boxW: 620,
                boxH: 250,
                zoom: 2.05,
                title: "高清放大 · 两条合规变更按钮",
              },
            ]}
          />

          <CalloutCard
            title="核心红线 · 禁原地涂改"
            text="合同归档生效后严禁原地修改金额或条款！所有变更须经「合同变更与完工」区规范留痕。"
            tone="red"
            placement={{ top: 108, left: 204, maxWidth: 530 }}
            enterFrame={78}
          />
        </>
      ) : null}

      {/* Phase 2: Vector Dual-Channel Architecture Comparison */}
      {phase === "dual_channels" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "82px 96px 158px",
            opacity: interpolate(dualEnter, [0, 1], [0, 1]),
          }}
        >
          <div style={{ textAlign: "center", marginBottom: 22 }}>
            <div style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              已生效合同两条合规变更通道对比
            </div>
            <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 8 }}>
              严禁原地涂改 · 按「是否已线下双签」对号选通道
            </div>
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              flex: 1,
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 32,
              alignItems: "stretch",
            }}
          >
            {/* Channel 1 Card */}
            <div
              style={{
                background: "rgba(255, 255, 255, 0.97)",
                borderRadius: 22,
                overflow: "hidden",
                border: ch1Focused ? "4px solid #2563EB" : "1.5px solid rgba(255,255,255,0.22)",
                boxShadow: ch1Focused
                  ? "0 26px 64px rgba(37, 99, 235, 0.45), 0 0 0 4px rgba(255,255,255,0.3)"
                  : "0 14px 36px rgba(2, 6, 23, 0.36)",
                transform: `scale(${ch1Focused ? 1.018 : 0.985})`,
                opacity: ch1Focused ? 1 : 0.56,
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div
                style={{
                  background: "#1D4ED8",
                  padding: "20px 28px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: "#BFDBFE" }}>通道一 · 尚未签章的正式变更</div>
                  <div style={{ fontSize: 30, fontWeight: 800, color: "#FFFFFF", marginTop: 2 }}>
                    起草变更或补充协议
                  </div>
                </div>
                <div
                  style={{
                    background: "rgba(255, 255, 255, 0.22)",
                    color: "#FFFFFF",
                    padding: "6px 16px",
                    borderRadius: 999,
                    fontSize: 19,
                    fontWeight: 800,
                  }}
                >
                  规范全审
                </div>
              </div>

              <div
                style={{
                  padding: "24px 28px",
                  color: "#0F172A",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  flex: 1,
                  gap: 16,
                }}
              >
                <div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 14,
                    }}
                  >
                    <span style={{ fontSize: 23, fontWeight: 800, color: "#1E3A8A" }}>
                      五节点并行审批
                    </span>
                    {frame >= 890 ? (
                      <span
                        style={{
                          background: "#FEF3C7",
                          color: "#92400E",
                          border: "1.5px solid #F59E0B",
                          padding: "5px 14px",
                          borderRadius: 999,
                          fontSize: 18,
                          fontWeight: 800,
                          transform: `scale(${interpolate(noBudgetEnter, [0, 1], [0.88, 1])})`,
                          opacity: interpolate(noBudgetEnter, [0, 1], [0, 1]),
                        }}
                      >
                        ✓ 无预算主管必经节点
                      </span>
                    ) : null}
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                    {FIVE_NODES.map((node, idx) => {
                      const lit = frame >= node.activeFrom;
                      return (
                        <div
                          key={node.label}
                          style={{
                            padding: "11px 18px",
                            borderRadius: 12,
                            background: lit ? "#DBEAFE" : "#F1F5F9",
                            border: lit ? "2px solid #2563EB" : "1.5px solid #CBD5E1",
                            color: lit ? "#1E3A8A" : "#475569",
                            fontSize: 21,
                            fontWeight: 800,
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <span
                            style={{
                              width: 26,
                              height: 26,
                              borderRadius: "50%",
                              background: lit ? "#2563EB" : "#94A3B8",
                              color: "#FFFFFF",
                              fontSize: 16,
                              fontWeight: 800,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            {idx + 1}
                          </span>
                          <span>{node.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Downstream trail */}
                <div
                  style={{
                    background: sealTrailActive ? "#EFF6FF" : "#F8FAFC",
                    border: sealTrailActive ? "2px solid #3B82F6" : "1.5px solid #E2E8F0",
                    borderRadius: 14,
                    padding: "16px 20px",
                  }}
                >
                  <div style={{ fontSize: 18, fontWeight: 700, color: "#64748B", marginBottom: 8 }}>
                    审批通过后闭环步骤
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      fontSize: 22,
                      fontWeight: 800,
                      color: sealTrailActive ? "#1D4ED8" : "#334155",
                    }}
                  >
                    <span>五节点批完</span>
                    <span>→</span>
                    <span>综合部用印</span>
                    <span>→</span>
                    <span>双签原件归档生效</span>
                  </div>
                </div>

                <div
                  style={{
                    padding: "12px 18px",
                    borderRadius: 12,
                    background: "#EFF6FF",
                    color: "#1E40AF",
                    fontSize: 20,
                    fontWeight: 700,
                    textAlign: "center",
                  }}
                >
                  适用场景：条款或金额变动尚未签章，须先走全流程风控
                </div>
              </div>
            </div>

            {/* Channel 2 Card */}
            <div
              style={{
                background: "rgba(255, 255, 255, 0.97)",
                borderRadius: 22,
                overflow: "hidden",
                border: ch2Focused ? "4px solid #059669" : "1.5px solid rgba(255,255,255,0.22)",
                boxShadow: ch2Focused
                  ? "0 26px 64px rgba(5, 150, 105, 0.45), 0 0 0 4px rgba(255,255,255,0.3)"
                  : "0 14px 36px rgba(2, 6, 23, 0.36)",
                transform: `scale(${ch2Focused ? 1.018 : 0.985})`,
                opacity: ch2Focused ? 1 : 0.56,
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div
                style={{
                  background: "#047857",
                  padding: "20px 28px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: "#A7F3D0" }}>通道二 · 线下已双签补充协议直录</div>
                  <div style={{ fontSize: 30, fontWeight: 800, color: "#FFFFFF", marginTop: 2 }}>
                    点击「补充/变更」直录
                  </div>
                </div>
                <div
                  style={{
                    background: "rgba(255, 255, 255, 0.22)",
                    color: "#FFFFFF",
                    padding: "6px 16px",
                    borderRadius: 999,
                    fontSize: 19,
                    fontWeight: 800,
                  }}
                >
                  极速生效
                </div>
              </div>

              <div
                style={{
                  padding: "24px 28px",
                  color: "#0F172A",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  flex: 1,
                  gap: 16,
                }}
              >
                {/* Step 1: Upload PDF & Amount Rules */}
                <div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: "#065F46", marginBottom: 12 }}>
                    1. 上传双方已签 PDF + 填报增减额
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
                    {[
                      { title: "增项变更", val: "填正数 (+)", bg: "#D1FAE5", border: "#10B981", text: "#065F46" },
                      { title: "减项变更", val: "填负数 (-)", bg: "#FEF3C7", border: "#F59E0B", text: "#92400E" },
                      { title: "条款变更不调额", val: "填 0", bg: "#E2E8F0", border: "#64748B", text: "#1E293B" },
                    ].map((chip) => (
                      <div
                        key={chip.title}
                        style={{
                          padding: "14px 12px",
                          borderRadius: 12,
                          background: amountRuleActive ? chip.bg : "#F8FAFC",
                          border: amountRuleActive ? `2px solid ${chip.border}` : "1.5px solid #CBD5E1",
                          textAlign: "center",
                        }}
                      >
                        <div style={{ fontSize: 18, fontWeight: 700, color: "#475569" }}>{chip.title}</div>
                        <div style={{ fontSize: 23, fontWeight: 800, color: chip.text, marginTop: 4 }}>
                          {chip.val}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Step 2: Single-level Director Review */}
                <div
                  style={{
                    background: directorReviewActive ? "#ECFDF5" : "#F8FAFC",
                    border: directorReviewActive ? "2.5px solid #059669" : "1.5px solid #E2E8F0",
                    borderRadius: 14,
                    padding: "16px 20px",
                  }}
                >
                  <div style={{ fontSize: 22, fontWeight: 800, color: "#065F46", marginBottom: 10 }}>
                    2. 合同部主管单级复核即刻生效
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    {[
                      "免总经理 / 董事长审批",
                      "免综合部再次盖章",
                      "当场自动更新合同有效总额",
                    ].map((tag) => (
                      <span
                        key={tag}
                        style={{
                          padding: "7px 14px",
                          borderRadius: 999,
                          background: fastEffectActive ? "#059669" : "#E2E8F0",
                          color: fastEffectActive ? "#FFFFFF" : "#334155",
                          fontSize: 18,
                          fontWeight: 700,
                        }}
                      >
                        ✓ {tag}
                      </span>
                    ))}
                  </div>
                </div>

                <div
                  style={{
                    padding: "12px 18px",
                    borderRadius: 12,
                    background: "#D1FAE5",
                    color: "#065F46",
                    fontSize: 20,
                    fontWeight: 700,
                    textAlign: "center",
                  }}
                >
                  同一合同同时仅限 1 条「待复核」记录 · 新旧版本完整留痕
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Phase 3: Real UI Version & Settlement Traceability */}
      {phase === "version_trace" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch05_effective_contract_header_zip.png"
            fadeInFrames={10}
            camera={[
              { frame: 1728, zoom: 1.05, focusX: 52, focusY: 35 },
              { frame: 1900, zoom: 1.1, focusX: 52, focusY: 36 },
            ]}
            spotlights={[
              {
                startFrame: 1735,
                endFrame: 1908,
                x: 27.6,
                y: 34.8,
                w: 7.4,
                h: 4.5,
                label: "新旧合同版本完整留痕",
                labelSide: "top",
                color: "#2563EB",
              },
              {
                startFrame: 1745,
                endFrame: 1908,
                x: 41.0,
                y: 34.8,
                w: 13.8,
                h: 4.5,
                label: "历史结算付款锁定原版本",
                labelSide: "bottom",
                color: "#059669",
              },
            ]}
          />
          <CalloutCard
            title="全链路可追溯"
            text="变更生效后自动生成新版本，历史结算与付款始终保留老合同版本与原付款条款，全链路可查。"
            tone="green"
            placement={{ bottom: 138, right: 204, maxWidth: 590 }}
            enterFrame={1740}
          />
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
