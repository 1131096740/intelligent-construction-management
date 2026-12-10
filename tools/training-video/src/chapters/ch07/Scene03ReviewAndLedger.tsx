import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.4,
    endSec: 6.9,
    line1: "合同部主管收到短信提醒，直达「已签结算登记」点「复核」",
  },
  {
    startSec: 7.0,
    endSec: 11.1,
    line1: "核对双方已签附件的金额和签章，确认没问题",
  },
  {
    startSec: 11.2,
    endSec: 15.4,
    line1: "点一下「通过并入账」，这笔结算就正式变为「已确认」",
  },
  {
    startSec: 15.6,
    endSec: 21.1,
    line1: "系统还会自动做跨源防重复校验，防止新旧结算重复计账",
  },
  {
    startSec: 21.2,
    endSec: 25.9,
    line1: "要是发现有误，主管点「驳回」写明原因退回重改就行",
  },
  {
    startSec: 26.1,
    endSec: 31.4,
    line1: "预览下载双签附件，或主管复核本人提交的单据时",
  },
  {
    startSec: 31.5,
    endSec: 35.6,
    line1: "系统都会要求输入登录密码和操作原因留痕",
  },
  {
    startSec: 35.8,
    endSec: 40.4,
    line1: "所有生效结算汇聚左侧「独立台账 → 结算台账」",
  },
  {
    startSec: 40.5,
    endSec: 47.4,
    line1: "支持按条件筛选和「查看原单」，点右上角「导出当前筛选」一键导出",
  },
  {
    startSec: 47.6,
    endSec: 57.0,
    line1: "到这里，已签结算登记和查账就全打通了",
    line2: "下一章：全口径合同台账、付款衔接与高频避坑",
  },
];

const REVIEW_STEPS = [
  {
    num: "一",
    title: "短信直达本页点「复核」",
    desc: "不进审批中心队列，在下方「已签结算单」直接点「复核」",
    activeFrom: 0,
    activeEnd: 336,
    color: "#3B82F6",
  },
  {
    num: "二",
    title: "核对双签附件 →「通过并入账」",
    desc: "正式变为「已确认」，系统自动执行跨源防重复校验防重复计账",
    activeFrom: 336,
    activeEnd: 635,
    color: "#10B981",
  },
  {
    num: "三",
    title: "有误点「驳回」写明原因",
    desc: "退回后专员点「继续填写」修正金额或附件再重提",
    activeFrom: 635,
    activeEnd: 785,
    color: "#F59E0B",
  },
  {
    num: "四",
    title: "敏感操作强校验留痕",
    desc: "预览/下载双签附件及主管自审本人单据，均须输密码与原因",
    activeFrom: 785,
    activeEnd: 1075,
    color: "#EF4444",
  },
];

export const Scene03ReviewAndLedger: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "review" | "ledger" | "outro" =
    frame < 1075 ? "review" : frame < 1428 ? "ledger" : "outro";

  const reviewPanelEnter = spring({
    frame: Math.max(0, frame - 12),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const ledgerSummaryEnter = spring({
    frame: Math.max(0, frame - 1095),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const outroEnter = spring({
    frame: Math.max(0, frame - 1428),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge
        roleBadge={phase === "outro" ? "全员" : "主管审"}
        chapterTag={phase === "outro" ? "第 7 章 · 要点回顾与预告" : "第 7 章 · 主管复核与台账"}
      />

      {/* Phase 1: Director Review & Cross-source Dedup & Password Audit (0s ~ 35.83s) */}
      {phase === "review" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch07_signed_settlement_form.png"
            camera={[
              { frame: 0, zoom: 1.04, focusX: 52, focusY: 72 },
              { frame: 120, zoom: 1.12, focusX: 54, focusY: 78 },
              { frame: 1075, zoom: 1.12, focusX: 54, focusY: 78 },
            ]}
            spotlights={[
              {
                startFrame: 35,
                endFrame: 335,
                x: 19.4,
                y: 80.2,
                w: 76.2,
                h: 4.8,
                label: "短信直达本页 → 主管点「复核」核验双签附件",
                labelSide: "top",
                color: "#D97706",
                dimOutside: true,
              },
              {
                startFrame: 336,
                endFrame: 634,
                x: 19.4,
                y: 90.0,
                w: 76.2,
                h: 4.8,
                label: "「通过并入账」正式生效 · 自动跨源防重复校验",
                labelSide: "top",
                color: "#10B981",
                dimOutside: true,
              },
              {
                startFrame: 635,
                endFrame: 784,
                x: 19.4,
                y: 80.2,
                w: 76.2,
                h: 4.8,
                label: "数据有误点「驳回」退回重改",
                labelSide: "top",
                color: "#F59E0B",
                dimOutside: true,
              },
              {
                startFrame: 785,
                endFrame: 1075,
                x: 19.4,
                y: 80.2,
                w: 76.2,
                h: 14.6,
                label: "附件预览/下载与自审均须密码 + 原因留痕",
                labelSide: "top",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 95, x: 78.0, y: 82.6 },
              { frame: 185, x: 93.2, y: 82.6, click: true },
              { frame: 360, x: 46.0, y: 92.4 },
            ]}
          />

          {/* Director Review 4-Step Guide Card in upper clean area */}
          <div
            style={{
              position: "absolute",
              left: 225,
              top: 104,
              width: 1470,
              background: "rgba(13, 25, 48, 0.95)",
              borderRadius: 20,
              border: "1.5px solid rgba(245, 158, 11, 0.45)",
              boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
              padding: "22px 26px",
              zIndex: 44,
              opacity: interpolate(reviewPanelEnter, [0, 1], [0, 1]),
              transform: `translateY(${interpolate(reviewPanelEnter, [0, 1], [-12, 0])}px)`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <span
                  style={{
                    background: "#FEF3C7",
                    color: "#92400E",
                    fontSize: 17,
                    fontWeight: 800,
                    padding: "4px 12px",
                    borderRadius: 999,
                  }}
                >
                  主管复核全链路
                </span>
                <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
                  合同部主管核验入账与安全风控要点
                </span>
              </div>
              <span style={{ fontSize: 18, fontWeight: 700, color: "#FCD34D" }}>
                短信提醒直达 · 全程审计留痕
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
              {REVIEW_STEPS.map((step) => {
                const active = frame >= step.activeFrom && frame < step.activeEnd;
                const passed = frame >= step.activeFrom;
                return (
                  <div
                    key={step.num}
                    style={{
                      padding: "14px 18px",
                      borderRadius: 14,
                      background: active
                        ? "rgba(245, 158, 11, 0.20)"
                        : passed
                        ? "rgba(255, 255, 255, 0.08)"
                        : "rgba(255, 255, 255, 0.03)",
                      border: active
                        ? `2px solid ${step.color}`
                        : "1px solid rgba(255, 255, 255, 0.12)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 5 }}>
                      <span
                        style={{
                          padding: "2px 10px",
                          borderRadius: 999,
                          background: active ? step.color : "#334155",
                          color: "#FFFFFF",
                          fontSize: 15,
                          fontWeight: 800,
                        }}
                      >
                        要点{step.num}
                      </span>
                      <span style={{ fontSize: 21, fontWeight: 800, color: "#FFFFFF" }}>
                        {step.title}
                      </span>
                    </div>
                    <div style={{ fontSize: 18, color: "#E2E8F0", lineHeight: 1.46 }}>
                      {step.desc}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {frame >= 790 ? (
            <CalloutCard
              title="敏感操作强校验"
              text="预览/下载已签结算附件，或主管复核本人提交的单据时，系统均会弹窗要求输入登录密码与操作原因。"
              tone="amber"
              placement={{ top: 448, right: 225, maxWidth: 620 }}
              enterFrame={790}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 2: Independent Ledger -> 结算台账 Filter & One-Click Export (35.83s ~ 47.50s) */}
      {phase === "ledger" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch07_settlement_ledger.png"
            fadeInFrames={10}
            camera={[
              { frame: 1075, zoom: 1.0, focusX: 50, focusY: 28 },
              { frame: 1125, zoom: 1.12, focusX: 54, focusY: 24 },
              { frame: 1298, zoom: 1.12, focusX: 54, focusY: 24 },
              { frame: 1335, zoom: 1.28, focusX: 74, focusY: 18 },
              { frame: 1428, zoom: 1.28, focusX: 74, focusY: 18 },
            ]}
            spotlights={[
              {
                startFrame: 1085,
                endFrame: 1214,
                x: 16.4,
                y: 24.4,
                w: 82.4,
                h: 12.6,
                label: "已复核生效结算自动汇聚「结算台账」",
                labelSide: "bottom",
                color: "#2563EB",
              },
              {
                startFrame: 1215,
                endFrame: 1304,
                x: 17.4,
                y: 19.0,
                w: 34.0,
                h: 3.8,
                label: "按条件多维筛选",
                labelSide: "right",
                color: "#2563EB",
              },
              {
                startFrame: 1245,
                endFrame: 1304,
                x: 91.8,
                y: 28.2,
                w: 6.0,
                h: 8.2,
                label: "查看原单溯源",
                labelSide: "left",
                color: "#059669",
              },
              {
                startFrame: 1305,
                endFrame: 1428,
                x: 92.2,
                y: 8.0,
                w: 6.8,
                h: 3.5,
                label: "一键导出当前筛选报表",
                labelSide: "left",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 1110, x: 35.0, y: 34.0 },
              { frame: 1225, x: 41.8, y: 21.0 },
              { frame: 1265, x: 94.6, y: 34.2 },
              { frame: 1335, x: 95.5, y: 9.8, click: true },
            ]}
            magnifiers={[
              {
                startFrame: 1312,
                endFrame: 1428,
                targetX: 95.3,
                targetY: 9.9,
                boxX: 965,
                boxY: 468,
                boxW: 530,
                boxH: 205,
                zoom: 2.35,
                title: "高清放大 · 一键导出当前筛选",
              },
            ]}
          />

          <div
            style={{
              position: "absolute",
              left: 225,
              bottom: 148,
              width: 850,
              background: "rgba(13, 25, 48, 0.94)",
              borderRadius: 18,
              border: "1.5px solid rgba(96, 165, 250, 0.36)",
              boxShadow: "0 20px 50px rgba(2, 6, 23, 0.56)",
              padding: "20px 26px",
              zIndex: 44,
              opacity: interpolate(ledgerSummaryEnter, [0, 1], [0, 1]),
              transform: `translateY(${interpolate(ledgerSummaryEnter, [0, 1], [14, 0])}px)`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span
                style={{
                  background: "#DBEAFE",
                  color: "#1E40AF",
                  fontSize: 16,
                  fontWeight: 800,
                  padding: "3px 12px",
                  borderRadius: 999,
                }}
              >
                独立台账 · 结算台账
              </span>
              <span style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF" }}>
                已复核入账结算统一查账与导出
              </span>
            </div>
            <div style={{ fontSize: 19, color: "#E2E8F0", lineHeight: 1.56 }}>
              仅展示已复核入账的正式结算记录（草稿与待复核留在工作台）；支持按项目、合同、关键词筛选，点击「查看原单」快速溯源，点右上角「导出当前筛选」一键下载 Excel 报表。
            </div>
          </div>
        </>
      ) : null}

      {/* Phase 3: Chapter 7 Recap & Chapter 8 Teaser Outro Card (47.50s ~ 59.23s) */}
      {phase === "outro" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 78,
          }}
        >
          <div
            style={{
              width: 1480,
              padding: "48px 62px",
              borderRadius: 26,
              background: "rgba(15, 29, 54, 0.95)",
              border: "1.5px solid rgba(96, 165, 250, 0.36)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.64)",
              transform: `scale(${interpolate(outroEnter, [0, 1], [0.94, 1])})`,
              opacity: interpolate(outroEnter, [0, 1], [0, 1]),
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 700, color: "#6EE7B7", marginBottom: 10 }}>
              第 7 章要点回顾
            </div>
            <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF", marginBottom: 28 }}>
              结算工作台：已签结算登记与归档生效
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 22, marginBottom: 32 }}>
              {[
                {
                  title: "唯一主入口与硬红线",
                  desc: "新结算统一走「已签结算登记」；未生效合同绝对选不到，固定与无固定总价登记方式完全一致",
                  color: "#3B82F6",
                },
                {
                  title: "填报实操与高频避坑",
                  desc: "勿给通用直接付款合同录结算；支持负数冲减且累计不小于零；提交后不可自撤，填错须主管驳回重改",
                  color: "#F59E0B",
                },
                {
                  title: "主管复核与台账导出",
                  desc: "短信直达本页「通过并入账」自动跨源防重；附件与自审须密码留痕，生效记录入「结算台账」一键导出",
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
                  <div style={{ fontSize: 19, color: "#CBD5E1", lineHeight: 1.54 }}>{box.desc}</div>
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
              <div style={{ fontSize: 23, fontWeight: 700, color: "#FFFFFF" }}>
                下一章预告：第 8 章 · 全口径合同台账、付款衔接、归档下载与高频避坑
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, color: "#93C5FD", whiteSpace: "nowrap" }}>
                全口径查账 → 三类付款 → 避坑收官
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
