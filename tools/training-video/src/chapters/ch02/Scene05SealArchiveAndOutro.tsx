import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 8.5,
    line1: "审批全部通过后合同变为「待盖章」",
    line2: "系统自动通知综合部主管线下用印，无需再走用印审批",
  },
  {
    startSec: 8.8,
    endSec: 14.3,
    line1: "综合部盖好我方公章并在详情页点「确认已盖章」",
    line2: "合同随即进入「待归档」",
  },
  {
    startSec: 14.7,
    endSec: 21.7,
    line1: "最关键一步：合同员将双方都盖好章的正式扫描件",
    line2: "转成 PDF 上传至「盖章与签章归档」",
  },
  {
    startSec: 21.8,
    endSec: 26.3,
    line1: "严禁直接复用正文 PDF 或乙方单方盖章件",
    line2: "系统会自动拦截，确保双签原件真实完整",
  },
  {
    startSec: 26.5,
    endSec: 34.7,
    line1: "合同部主管点「下载核对」确认清晰无漏页",
    line2: "再点「确认归档并生效」，合同正式落地",
  },
  {
    startSec: 34.8,
    endSec: 38.0,
    line1: "下游单位宏达建材同步自动写入「合作单位档案」",
  },
  {
    startSec: 38.3,
    endSec: 47.4,
    line1: "唯一例外：仅当主管本人是本单冻结经办人时可一步自确认",
    line2: "他人经办的合同一律双人复核",
  },
  {
    startSec: 47.5,
    endSec: 52.5,
    line1: "表内新签合同全流程讲透了",
    line2: "下一章咱们看表外与对上新签",
  },
];

const SEAL_STEPS = [
  {
    step: "阶段 1",
    role: "综合部主管",
    title: "待盖章 · 线下用印",
    desc: "六节点审批全部通过后，系统自动通知综合部主管线下用印，无需再发起独立用印审批。",
    color: "#DB2777",
    softBg: "#FCE7F3",
    textCol: "#9D174D",
    activeFrom: 10,
    activeEnd: 262,
  },
  {
    step: "阶段 2",
    role: "综合部主管",
    title: "点击「确认已盖章」",
    desc: "盖好我方公章后，在合同详情页「盖章与签章归档」点击「确认已盖章」，状态流转至「待归档」。",
    color: "#2563EB",
    softBg: "#DBEAFE",
    textCol: "#1E40AF",
    activeFrom: 262,
    activeEnd: 435,
  },
  {
    step: "阶段 3",
    role: "合同员 + 主管",
    title: "双签原件 PDF 归档生效",
    desc: "合同员上传双方均已盖章的完整扫描件 PDF，主管下载核对无漏页后点「确认归档并生效」。",
    color: "#059669",
    softBg: "#D1FAE5",
    textCol: "#065F46",
    activeFrom: 435,
    activeEnd: 9999,
  },
];

export const Scene05SealArchiveAndOutro: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "seal_flow" | "archive_ui" | "outro" =
    frame < 435 ? "seal_flow" : frame < 1425 ? "archive_ui" : "outro";

  const sealOpacity = interpolate(frame, [415, 438], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const outroEnter = spring({
    frame: Math.max(0, frame - 1425),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 2 章 · 用印归档与全章回顾" />

      {/* Phase 1: Offline Seal to Pending Archive Handoff Diagram (0s ~ 14.5s) */}
      {frame < 440 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: "64px 86px 150px",
            opacity: sealOpacity,
          }}
        >
          <div style={{ textAlign: "center", marginBottom: 30 }}>
            <div style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF" }}>
              终审通过后的用印与归档闭环
            </div>
            <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 8 }}>
              审批通过免重走用印审 · 综合部确认已盖章 → 合同部双人归档生效
            </div>
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              display: "grid",
              gridTemplateColumns: "1fr 56px 1fr 56px 1fr",
              alignItems: "center",
            }}
          >
            {SEAL_STEPS.map((s, idx) => {
              const enter = spring({
                frame: Math.max(0, frame - (8 + idx * 10)),
                fps,
                config: { damping: 16, stiffness: 135 },
              });
              const active = frame >= s.activeFrom && frame < s.activeEnd;
              const dimmed = frame >= 20 && !active;

              return (
                <React.Fragment key={s.step}>
                  <div
                    style={{
                      background: "rgba(255, 255, 255, 0.97)",
                      borderRadius: 22,
                      overflow: "hidden",
                      border: active ? `3.5px solid ${s.color}` : "1.5px solid rgba(255,255,255,0.22)",
                      boxShadow: active
                        ? `0 24px 60px ${s.color}55, 0 0 0 4px rgba(255,255,255,0.35)`
                        : "0 16px 38px rgba(2, 6, 23, 0.40)",
                      transform: `scale(${
                        interpolate(enter, [0, 1], [0.94, 1]) * (active ? 1.03 : 0.98)
                      })`,
                      opacity: interpolate(enter, [0, 1], [0, 1]) * (dimmed ? 0.62 : 1),
                      minHeight: 330,
                      display: "flex",
                      flexDirection: "column",
                    }}
                  >
                    <div
                      style={{
                        background: s.color,
                        padding: "16px 24px",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>{s.step}</span>
                      <span
                        style={{
                          background: "rgba(255,255,255,0.22)",
                          color: "#FFFFFF",
                          fontSize: 16,
                          fontWeight: 700,
                          padding: "4px 12px",
                          borderRadius: 999,
                        }}
                      >
                        {s.role}
                      </span>
                    </div>
                    <div style={{ padding: "26px 26px 28px", flex: 1, display: "flex", flexDirection: "column" }}>
                      <div style={{ fontSize: 28, fontWeight: 800, color: "#0F172A", marginBottom: 14 }}>
                        {s.title}
                      </div>
                      <div style={{ fontSize: 20, fontWeight: 600, color: "#334155", lineHeight: 1.56 }}>
                        {s.desc}
                      </div>
                      <div
                        style={{
                          marginTop: "auto",
                          paddingTop: 18,
                        }}
                      >
                        <div
                          style={{
                            padding: "9px 14px",
                            borderRadius: 10,
                            background: s.softBg,
                            color: s.textCol,
                            fontSize: 18,
                            fontWeight: 800,
                            textAlign: "center",
                          }}
                        >
                          {idx === 0
                            ? "状态：待盖章"
                            : idx === 1
                            ? "状态流转：待盖章 → 待归档"
                            : "状态流转：待归档 → 正式生效"}
                        </div>
                      </div>
                    </div>
                  </div>

                  {idx < 2 ? (
                    <div style={{ display: "flex", justifyContent: "center", alignItems: "center" }}>
                      <svg width="48" height="40" viewBox="0 0 48 40" fill="none">
                        <path
                          d="M4 20H40M40 20L27 8M40 20L27 32"
                          stroke="#60A5FA"
                          strokeWidth="4.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                  ) : null}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Phase 2: Real Archive Confirm UI as Director 陈明远 (14.5s ~ 47.5s) */}
      {phase === "archive_ui" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch02_seal_and_archive_confirm.png"
            fadeInFrames={10}
            camera={[
              { frame: 435, zoom: 1.06, focusX: 50, focusY: 36 },
              { frame: 520, zoom: 1.24, focusX: 48, focusY: 34 },
              { frame: 790, zoom: 1.24, focusX: 48, focusY: 34 },
              { frame: 825, zoom: 1.44, focusX: 34, focusY: 44 },
              { frame: 1035, zoom: 1.44, focusX: 34, focusY: 44 },
              { frame: 1070, zoom: 1.26, focusX: 68, focusY: 78 },
              { frame: 1140, zoom: 1.26, focusX: 68, focusY: 78 },
              { frame: 1175, zoom: 1.24, focusX: 44, focusY: 22 },
              { frame: 1425, zoom: 1.24, focusX: 44, focusY: 22 },
            ]}
            spotlights={[
              {
                startFrame: 455,
                endFrame: 650,
                x: 17.2,
                y: 24.0,
                w: 80.8,
                h: 16.5,
                label: "合同员上传：双方均已盖章的完整扫描件 PDF",
                labelSide: "bottom",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 651,
                endFrame: 795,
                x: 17.2,
                y: 35.4,
                w: 80.8,
                h: 9.2,
                label: "严禁复用正文 PDF 或乙方单方盖章件",
                labelSide: "top",
                color: "#EF4444",
                dimOutside: true,
              },
              {
                startFrame: 810,
                endFrame: 935,
                x: 18.2,
                y: 40.6,
                w: 6.2,
                h: 3.4,
                label: "① 主管先点「下载核对」查清无漏页",
                labelSide: "right",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 936,
                endFrame: 1045,
                x: 17.2,
                y: 46.2,
                w: 9.4,
                h: 4.1,
                label: "② 点击「确认归档并生效」落地",
                labelSide: "right",
                color: "#059669",
                dimOutside: true,
              },
              {
                startFrame: 1055,
                endFrame: 1145,
                x: 57.8,
                y: 69.8,
                w: 39.2,
                h: 19.8,
                label: "生效后自动写入「合作单位档案」",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
              {
                startFrame: 1152,
                endFrame: 1425,
                x: 17.0,
                y: 5.6,
                w: 12.6,
                h: 4.0,
                label: "仅限本人为冻结经办人时允许自确认",
                labelSide: "right",
                color: "#7C3AED",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 805, x: 28.0, y: 38.0 },
              { frame: 840, x: 21.2, y: 42.3, click: true },
              { frame: 935, x: 21.2, y: 42.3 },
              { frame: 960, x: 21.9, y: 48.2, click: true },
              { frame: 1140, x: 21.9, y: 48.2 },
              { frame: 1185, x: 23.2, y: 8.4 },
            ]}
          />

          {/* Anti-reuse redline callout (21.7s ~ 26.5s) */}
          {frame >= 651 && frame < 798 ? (
            <CalloutCard
              title="系统防复用红线"
              text="严禁将第 2 步正文 PDF 或第 3 步乙方单方盖章件再次上传！必须上传双方均已盖章的扫描原件 PDF，否则系统自动拦截。"
              tone="red"
              placement={{ bottom: 138, right: 205, maxWidth: 600 }}
              enterFrame={651}
            />
          ) : null}

          {/* Director self-confirm exception rule callout (38.4s ~ 47.5s) */}
          {frame >= 1152 ? (
            <CalloutCard
              title="主管自确认唯一例外"
              text="仅当合同部主管本人就是本单「冻结经办人」时，才允许一步上传并自确认归档；他人经办的合同一律双人复核，不可越权代审。"
              tone="blue"
              placement={{ bottom: 138, right: 205, maxWidth: 620 }}
              enterFrame={1152}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 3: Chapter 2 Recap & Chapter 3 Teaser Outro Card (47.5s ~ 55.2s) */}
      {phase === "outro" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 72,
          }}
        >
          <div
            style={{
              width: 1460,
              padding: "50px 64px",
              borderRadius: 26,
              background: "rgba(15, 29, 54, 0.95)",
              border: "1.5px solid rgba(96, 165, 250, 0.34)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.62)",
              transform: `scale(${interpolate(outroEnter, [0, 1], [0.94, 1])})`,
              opacity: interpolate(outroEnter, [0, 1], [0, 1]),
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 700, color: "#6EE7B7", marginBottom: 10 }}>
              第 2 章要点回顾
            </div>
            <div style={{ fontSize: 46, fontWeight: 800, color: "#FFFFFF", marginBottom: 30 }}>
              表内新签合同全流程（HT-）
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 22, marginBottom: 34 }}>
              {[
                {
                  title: "三步起草与敞口口径",
                  desc: "自动分 HT- 编号；固定总价导 Excel 汇总，无固定总价按需填预付款上限，三项全绿送审",
                  color: "#3B82F6",
                },
                {
                  title: "六节点并行与风险把关",
                  desc: "首节点按类型分流，终审董事长 / 总经理或签，缺业主主合同或下游超额须勾选风险确认",
                  color: "#F59E0B",
                },
                {
                  title: "用印双签与严禁复用",
                  desc: "综合部确认已盖章 → 传双签原件 PDF → 主管核对生效（仅本人经办允许一步自确认）",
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
                下一章预告：第 3 章 · 表外（BW-）与对上（DS-）新签用印前审批
              </div>
              <div style={{ fontSize: 21, fontWeight: 700, color: "#93C5FD" }}>
                锁施工企业甲方 → 用印分叉 → 对上红线
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
