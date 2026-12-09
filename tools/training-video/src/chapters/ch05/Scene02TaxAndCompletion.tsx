import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.35,
    endSec: 3.7,
    line1: "在同一个详情页里，还有两项日常维护功能",
  },
  {
    startSec: 4.0,
    endSec: 10.4,
    line1: "第一项点「税务资料」按钮",
    line2: "供应商改开不同税率的专票或普票时在这里修订",
  },
  {
    startSec: 10.6,
    endSec: 18.4,
    line1: "合同员提交新发票类型、税率与资料依据",
    line2: "由合同部主管点「确认更正」后生效",
  },
  {
    startSec: 18.55,
    endSec: 26.35,
    line1: "注意：历史合同接管转入的合同，税务修订须回「历史接管工作台」办理",
    line2: "系统会自动拦截并提示",
  },
  {
    startSec: 26.5,
    endSec: 36.2,
    line1: "第二项「履约登记与确认」仅限表内通用合同使用",
    line2: "采购、租赁和分包统一走「结算工作台」",
  },
  {
    startSec: 36.6,
    endSec: 41.2,
    line1: "通用合同到达节点或完工时，点「登记已完成工作」",
  },
  {
    startSec: 41.3,
    endSec: 49.3,
    line1: "填好完工内容和履约金额提交，由合同部主管、项目经理",
    line2: "与财务主管三职责并行确认通过",
  },
  {
    startSec: 49.45,
    endSec: 52.3,
    line1: "一旦超额，系统会立刻给出超额警示",
  },
];

const THREE_ROLES = [
  { name: "合同部主管", sub: "核验合同范围与履约条款", activeFrom: 1310, color: "#2563EB" },
  { name: "项目经理", sub: "确认现场节点或完工实绩", activeFrom: 1372, color: "#059669" },
  { name: "财务主管", sub: "复核履约金额与资金边界", activeFrom: 1412, color: "#D97706" },
];

export const Scene02TaxAndCompletion: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Phase 1a: 0 ~ 318 (0s ~ 10.6s) 税务资料 button location + magnifier
  // Phase 1b: 318 ~ 792 (10.6s ~ 26.4s) Tax fields + 2-step workflow + takeover exception
  // Phase 2: 792 ~ 1586 (26.4s ~ 52.87s) 表内通用合同 履约登记与确认 & 三职责并行确认
  const phase: "tax_button" | "tax_flow" | "completion" =
    frame < 318 ? "tax_button" : frame < 792 ? "tax_flow" : "completion";

  const taxCardEnter = spring({
    frame: Math.max(0, frame - 328),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const completionEnter = spring({
    frame: Math.max(0, frame - 792),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const taxStep1Active = frame >= 320 && frame < 465;
  const taxStep2Active = frame >= 465 && frame < 558;

  const scopeGeneralActive = frame >= 850 && frame < 955;
  const scopeExcludedActive = frame >= 955 && frame < 1095;
  const execStep1Active = frame >= 1100 && frame < 1300;
  const execStep2Active = frame >= 1300 && frame < 1480;
  const execStep3Active = frame >= 1480;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 5 章 · 税务修订与通用合同履约" />

      {/* Phase 1a: 税务资料 Button Spotlight */}
      {phase === "tax_button" ? (
        <UiShowcaseStage
          screenshotFile="ch05_change_vs_signed_supplement.png"
          fadeInFrames={10}
          camera={[
            { frame: 0, zoom: 1.0, focusX: 52, focusY: 54 },
            { frame: 105, zoom: 1.38, focusX: 80, focusY: 59 },
            { frame: 310, zoom: 1.46, focusX: 82, focusY: 59 },
          ]}
          spotlights={[
            {
              startFrame: 115,
              endFrame: 318,
              x: 90.6,
              y: 57.6,
              w: 6.7,
              h: 4.3,
              label: "点击「税务资料」提交修订",
              labelSide: "left",
              color: "#2563EB",
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 95, x: 76.0, y: 55.0 },
            { frame: 145, x: 94.0, y: 59.8, click: true },
          ]}
          magnifiers={[
            {
              startFrame: 155,
              endFrame: 318,
              targetX: 94.6,
              targetY: 59.8,
              boxX: 480,
              boxY: 130,
              boxW: 320,
              boxH: 195,
              zoom: 2.25,
              title: "高清放大 · 「税务资料」入口",
            },
          ]}
        />
      ) : null}

      {/* Phase 1b: Real Contract Tax Fields + Revision Flow + Takeover Exception */}
      {phase === "tax_flow" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch05_effective_contract_header_zip.png"
            fadeInFrames={10}
            camera={[
              { frame: 318, zoom: 1.04, focusX: 52, focusY: 64 },
              { frame: 550, zoom: 1.08, focusX: 52, focusY: 66 },
            ]}
            spotlights={[
              {
                startFrame: 325,
                endFrame: 792,
                x: 17.5,
                y: 76.6,
                w: 13.0,
                h: 6.4,
                label: "发票类型修订",
                labelSide: "right",
                color: "#2563EB",
              },
              {
                startFrame: 350,
                endFrame: 792,
                x: 70.8,
                y: 70.0,
                w: 7.4,
                h: 6.0,
                label: "税率修订（%）",
                labelSide: "right",
                color: "#059669",
              },
            ]}
          />

          {/* Top-right Tax Revision 2-Step Card */}
          <div
            style={{
              position: "absolute",
              top: 98,
              right: 204,
              width: 560,
              background: "rgba(13, 25, 48, 0.94)",
              borderRadius: 20,
              border: "1.5px solid rgba(96, 165, 250, 0.36)",
              boxShadow: "0 24px 56px rgba(2, 6, 23, 0.56)",
              padding: "20px 24px",
              zIndex: 44,
              opacity: interpolate(taxCardEnter, [0, 1], [0, 1]),
              transform: `translateY(${interpolate(taxCardEnter, [0, 1], [14, 0])}px)`,
            }}
          >
            <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF", marginBottom: 14 }}>
              税务资料修订两步走
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  padding: "13px 16px",
                  borderRadius: 12,
                  background: taxStep1Active ? "rgba(37, 99, 235, 0.34)" : "rgba(255, 255, 255, 0.06)",
                  border: taxStep1Active ? "2px solid #60A5FA" : "1px solid rgba(255,255,255,0.12)",
                }}
              >
                <div style={{ fontSize: 20, fontWeight: 800, color: "#93C5FD" }}>1. 合同员提交修订</div>
                <div style={{ fontSize: 18, color: "#F1F5F9", marginTop: 4 }}>
                  填写变更后的发票类型、税率与资料依据并提交复核
                </div>
              </div>
              <div
                style={{
                  padding: "13px 16px",
                  borderRadius: 12,
                  background: taxStep2Active ? "rgba(5, 150, 105, 0.34)" : "rgba(255, 255, 255, 0.06)",
                  border: taxStep2Active ? "2px solid #34D399" : "1px solid rgba(255,255,255,0.12)",
                }}
              >
                <div style={{ fontSize: 20, fontWeight: 800, color: "#6EE7B7" }}>2. 合同部主管确认更正</div>
                <div style={{ fontSize: 18, color: "#F1F5F9", marginTop: 4 }}>
                  主管核验依据后点「确认更正」即生效，有误可驳回
                </div>
              </div>
            </div>
          </div>

          {/* Historical Takeover Exception Callout */}
          {frame >= 556 ? (
            <CalloutCard
              title="历史接管合同例外"
              text="由「历史合同接管」转入的合同，税务资料修订须返回历史接管工作台办理，详情页会自动拦截提示。"
              tone="amber"
              placement={{ top: 102, left: 204, maxWidth: 620 }}
              enterFrame={556}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 2: 表内通用合同 履约登记与确认 + 三职责并行确认 */}
      {phase === "completion" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "82px 96px 154px",
            opacity: interpolate(completionEnter, [0, 1], [0, 1]),
          }}
        >
          {/* Header */}
          <div style={{ textAlign: "center", marginBottom: 20 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 16 }}>
              <span style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF" }}>
                履约登记与确认（三职责并行把关）
              </span>
              <span
                style={{
                  padding: "7px 20px",
                  borderRadius: 999,
                  background: "#DC2626",
                  color: "#FFFFFF",
                  fontSize: 20,
                  fontWeight: 800,
                  border: "2px solid rgba(255,255,255,0.85)",
                  boxShadow: "0 8px 24px rgba(220, 38, 38, 0.52)",
                }}
              >
                仅限表内通用合同
              </span>
            </div>
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              display: "flex",
              flexDirection: "column",
              gap: 22,
              flex: 1,
            }}
          >
            {/* Upper Row: Scope Boundary */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24 }}>
              <div
                style={{
                  background: "rgba(255, 255, 255, 0.96)",
                  borderRadius: 18,
                  padding: "20px 26px",
                  borderLeft: "8px solid #059669",
                  border: scopeGeneralActive ? "3px solid #10B981" : "1.5px solid rgba(255,255,255,0.22)",
                  boxShadow: scopeGeneralActive
                    ? "0 18px 46px rgba(16, 185, 129, 0.42)"
                    : "0 12px 30px rgba(2, 6, 23, 0.34)",
                  color: "#0F172A",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span
                    style={{
                      background: "#D1FAE5",
                      color: "#065F46",
                      fontSize: 18,
                      fontWeight: 800,
                      padding: "4px 12px",
                      borderRadius: 999,
                    }}
                  >
                    ✓ 适用范围
                  </span>
                  <span style={{ fontSize: 25, fontWeight: 800, color: "#065F46" }}>仅限「表内通用合同」</span>
                </div>
                <div style={{ fontSize: 20, fontWeight: 600, color: "#334155", lineHeight: 1.45 }}>
                  执行到约定节点或完工时，在合同详情页「履约登记与确认」区登记履约成果
                </div>
              </div>

              <div
                style={{
                  background: "rgba(255, 255, 255, 0.96)",
                  borderRadius: 18,
                  padding: "20px 26px",
                  border: scopeExcludedActive ? "3px solid #EF4444" : "1.5px solid rgba(255,255,255,0.22)",
                  boxShadow: scopeExcludedActive
                    ? "0 18px 46px rgba(239, 68, 68, 0.42)"
                    : "0 12px 30px rgba(2, 6, 23, 0.34)",
                  color: "#0F172A",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span
                    style={{
                      background: "#FEE2E2",
                      color: "#991B1B",
                      fontSize: 18,
                      fontWeight: 800,
                      padding: "4px 12px",
                      borderRadius: 999,
                    }}
                  >
                    ✕ 勿用此入口
                  </span>
                  <span style={{ fontSize: 25, fontWeight: 800, color: "#991B1B" }}>采购 / 租赁 / 分包合同</span>
                </div>
                <div style={{ fontSize: 20, fontWeight: 600, color: "#334155", lineHeight: 1.45 }}>
                  所有需结算类合同统一走「结算工作台 → 已签结算登记」，不走通用履约登记
                </div>
              </div>
            </div>

            {/* Lower Row: 3-Step Execution + Three Roles Parallel Confirmation */}
            <div
              style={{
                flex: 1,
                display: "grid",
                gridTemplateColumns: "1.05fr 1.45fr 0.95fr",
                gap: 24,
                alignItems: "stretch",
              }}
            >
              {/* Column 1: Specialist Submit */}
              <div
                style={{
                  background: "rgba(15, 29, 54, 0.94)",
                  borderRadius: 20,
                  padding: "24px 26px",
                  border: execStep1Active ? "3px solid #60A5FA" : "1.5px solid rgba(148, 163, 184, 0.28)",
                  boxShadow: execStep1Active ? "0 20px 50px rgba(59, 130, 246, 0.38)" : "none",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: "#93C5FD", marginBottom: 6 }}>
                    第一步 · 合同员登记
                  </div>
                  <div style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF", marginBottom: 16 }}>
                    点击「登记已完成工作」
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {[
                      "填写「已完成工作描述」",
                      "填报本次「履约金额（元）」",
                      "核对无误后「提交三职责确认」",
                    ].map((item) => (
                      <div
                        key={item}
                        style={{
                          padding: "12px 16px",
                          borderRadius: 12,
                          background: "rgba(255, 255, 255, 0.08)",
                          color: "#F1F5F9",
                          fontSize: 20,
                          fontWeight: 600,
                        }}
                      >
                        • {item}
                      </div>
                    ))}
                  </div>
                </div>
                <div style={{ fontSize: 18, color: "#93C5FD", fontWeight: 700, marginTop: 12 }}>
                  支持先存草稿，核准后再提交
                </div>
              </div>

              {/* Column 2: Three Roles Parallel Confirmation */}
              <div
                style={{
                  background: "rgba(255, 255, 255, 0.97)",
                  borderRadius: 20,
                  padding: "24px 26px",
                  border: execStep2Active ? "3.5px solid #2563EB" : "1.5px solid rgba(255,255,255,0.22)",
                  boxShadow: execStep2Active ? "0 24px 56px rgba(37, 99, 235, 0.42)" : "none",
                  color: "#0F172A",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: "#2563EB", marginBottom: 6 }}>
                    第二步 · 三方同步把关
                  </div>
                  <div style={{ fontSize: 27, fontWeight: 800, color: "#0F172A", marginBottom: 16 }}>
                    三职责并行确认
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    {THREE_ROLES.map((r) => {
                      const lit = frame >= r.activeFrom;
                      return (
                        <div
                          key={r.name}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "13px 18px",
                            borderRadius: 14,
                            background: lit ? "#EFF6FF" : "#F1F5F9",
                            border: lit ? `2.5px solid ${r.color}` : "1.5px solid #CBD5E1",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                            <span
                              style={{
                                width: 12,
                                height: 12,
                                borderRadius: "50%",
                                background: lit ? r.color : "#94A3B8",
                              }}
                            />
                            <span style={{ fontSize: 23, fontWeight: 800, color: "#0F172A" }}>{r.name}</span>
                          </div>
                          <span style={{ fontSize: 18, fontWeight: 600, color: "#475569" }}>{r.sub}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div
                  style={{
                    marginTop: 12,
                    padding: "10px 14px",
                    borderRadius: 10,
                    background: "#DBEAFE",
                    color: "#1E40AF",
                    fontSize: 19,
                    fontWeight: 800,
                    textAlign: "center",
                  }}
                >
                  三职责全部确认通过 → 状态正式变为「已确认」
                </div>
              </div>

              {/* Column 3: Over-limit Alert */}
              <div
                style={{
                  background: execStep3Active ? "rgba(153, 27, 27, 0.94)" : "rgba(15, 29, 54, 0.94)",
                  borderRadius: 20,
                  padding: "24px 26px",
                  border: execStep3Active ? "3.5px solid #FCA5A5" : "1.5px solid rgba(148, 163, 184, 0.28)",
                  boxShadow: execStep3Active ? "0 24px 60px rgba(220, 38, 38, 0.56)" : "none",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 700,
                      color: execStep3Active ? "#FECACA" : "#FCA5A5",
                      marginBottom: 6,
                    }}
                  >
                    第三步 · 自动风控校验
                  </div>
                  <div style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF", marginBottom: 16 }}>
                    超额实时警示
                  </div>
                  <div style={{ fontSize: 20, color: "#F8FAFC", lineHeight: 1.6, fontWeight: 600 }}>
                    累计履约金额一旦超出合同约定上限，系统会立刻高亮给出超额警示，防止盲目超付。
                  </div>
                </div>
                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: 12,
                    background: execStep3Active ? "#FFFFFF" : "rgba(239, 68, 68, 0.22)",
                    color: execStep3Active ? "#991B1B" : "#FECACA",
                    fontSize: 20,
                    fontWeight: 800,
                    textAlign: "center",
                  }}
                >
                  ⚠ 超合同时立即标红警示
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
