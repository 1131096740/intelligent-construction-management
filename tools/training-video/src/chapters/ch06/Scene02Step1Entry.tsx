import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { COLORS, FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.35,
    endSec: 3.9,
    line1: "点右上角「新建历史合同接管」，先看第 1 步",
  },
  {
    startSec: 4.0,
    endSec: 8.2,
    line1: "先选「合同关系」：表内、表外、对上都能切换",
  },
  {
    startSec: 8.3,
    endSec: 15.1,
    line1: "例：接管鑫源市政的表内桩基分包",
    line2: "或华筑建工与我方的对上技术服务协议",
  },
  {
    startSec: 15.4,
    endSec: 20.9,
    line1: "切到「对上合同」时，甲方自动锁定施工企业",
    line2: "乙方直接选择我方参与公司",
  },
  {
    startSec: 21.0,
    endSec: 25.8,
    line1: "「计价方式」同样是统一四选一，按实结算选「无固定总价」",
  },
  {
    startSec: 25.9,
    endSec: 29.6,
    line1: "往下先把 1～20 份已签合同扫描件传上去（必填）",
  },
  {
    startSec: 29.8,
    endSec: 35.3,
    line1: "再看「接管前历史期初金额」",
    line2: "表内和表外填写「历史已结」与「历史已付」",
  },
  {
    startSec: 35.4,
    endSec: 43.9,
    line1: "对上合同自动切换专属字段：「接管前历史已收金额」",
    line2: "也就是施工企业之前已经付给我方的钱",
  },
  {
    startSec: 44.1,
    endSec: 50.6,
    line1: "手头对不准历史财务数也没关系",
    line2: "期初框完全可以留空，交由财务核对补填",
  },
];

const RELATIONS = [
  {
    id: "in",
    title: "表内合同（HT-）",
    parties: "甲方：我方公司 ↔ 乙方：下游单位",
    demo: "示范：鑫源市政 · 桩基及基坑支护专业分包",
    color: "#2563EB",
    activeStart: 165,
    activeEnd: 340,
  },
  {
    id: "out",
    title: "表外合同（BW-）",
    parties: "甲方：施工企业 ↔ 乙方：下游单位",
    demo: "适用：施工企业与下游存量带结付款合同",
    color: "#D97706",
    activeStart: 205,
    activeEnd: 245,
  },
  {
    id: "up",
    title: "对上合同（DS-）",
    parties: "甲方：施工企业（锁定）↔ 乙方：我方公司",
    demo: "示范：华筑建工 ↔ 中恒建设 · 对上技术服务协议",
    color: "#7C3AED",
    activeStart: 340,
    activeEnd: 625,
  },
];

export const Scene02Step1Entry: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "click_new" | "step1_relation" | "step1_amount" | "step1_upload_opening" =
    frame < 115
      ? "click_new"
      : frame < 625
      ? "step1_relation"
      : frame < 776
      ? "step1_amount"
      : "step1_upload_opening";

  const relationEnter = spring({
    frame: Math.max(0, frame - 122),
    fps,
    config: { damping: 16, stiffness: 135 },
  });

  const lockActive = frame >= 460;
  const boardEnter = spring({
    frame: Math.max(0, frame - 776),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const uploadFocused = frame >= 776 && frame < 895;
  const inOutOpeningFocused = frame >= 965 && frame < 1065;
  const upwardOpeningFocused = frame >= 1065 && frame < 1320;
  const blankTipFocused = frame >= 1320;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 6 章 · 第 1 步录入信息与扫描件" />

      {/* Phase 1: Click 新建历史合同接管 on Workbench (0s ~ 3.83s) */}
      {phase === "click_new" ? (
        <UiShowcaseStage
          screenshotFile="ch06_takeover_list.png"
          fadeInFrames={10}
          camera={[
            { frame: 0, zoom: 1.04, focusX: 60, focusY: 20 },
            { frame: 45, zoom: 1.38, focusX: 82, focusY: 16 },
          ]}
          spotlights={[
            {
              startFrame: 12,
              endFrame: 115,
              x: 87.6,
              y: 12.1,
              w: 10.1,
              h: 3.6,
              label: "点击「新建历史合同接管」",
              labelSide: "left",
              color: COLORS.accentRed,
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 18, x: 76.0, y: 22.0 },
            { frame: 55, x: 92.6, y: 13.9, click: true },
          ]}
        />
      ) : null}

      {/* Phase 2a & 2b: Real Step 1 Form (3.83s ~ 25.0s) */}
      {phase === "step1_relation" || phase === "step1_amount" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch06_takeover_step1_upward.png"
            fadeInFrames={frame < 130 ? 10 : 0}
            camera={[
              { frame: 115, zoom: 1.0, focusX: 50, focusY: 28 },
              { frame: 625, zoom: 1.0, focusX: 50, focusY: 28 },
              { frame: 660, zoom: 1.38, focusX: 36, focusY: 64 },
              { frame: 772, zoom: 1.38, focusX: 36, focusY: 64 },
            ]}
            spotlights={[
              {
                startFrame: 120,
                endFrame: 620,
                x: 18.0,
                y: 7.2,
                w: 17.3,
                h: 3.5,
                label: "第 1 步：录入信息与扫描件",
                labelSide: "right",
                color: COLORS.brandBlueLight,
              },
              {
                startFrame: 635,
                endFrame: 776,
                x: 17.7,
                y: 55.2,
                w: 19.0,
                h: 6.8,
                label: "计价方式四选一：按实结算选「无固定总价（按实结算）」",
                labelSide: "right",
                color: COLORS.brandBlue,
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 645, x: 20.6, y: 60.5 },
              { frame: 685, x: 26.7, y: 60.5, click: true },
            ]}
          />

          {/* Overlay for Contract Relation Switching & Upward Auto-Lock (3.83s ~ 20.8s) */}
          {phase === "step1_relation" ? (
            <div
              style={{
                position: "absolute",
                left: 260,
                right: 260,
                top: 196,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 22,
                border: "1.5px solid rgba(96, 165, 250, 0.38)",
                boxShadow: "0 28px 72px rgba(2, 6, 23, 0.65)",
                padding: "28px 34px 30px",
                zIndex: 44,
                opacity: interpolate(relationEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(relationEnter, [0, 1], [18, 0])}px)`,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 20,
                }}
              >
                <div style={{ fontSize: 28, fontWeight: 800, color: "#FFFFFF" }}>
                  第 1 步 · 选择「合同关系」与签约双方
                </div>
                <div
                  style={{
                    padding: "6px 16px",
                    borderRadius: 999,
                    background: "rgba(59, 130, 246, 0.22)",
                    border: "1px solid rgba(96, 165, 250, 0.45)",
                    color: "#93C5FD",
                    fontSize: 18,
                    fontWeight: 700,
                  }}
                >
                  表内 / 表外 / 对上同页切换
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 18 }}>
                {RELATIONS.map((rel) => {
                  const isActive =
                    rel.id === "in"
                      ? frame >= 245 && frame < 340
                      : rel.id === "out"
                      ? frame >= 180 && frame < 245
                      : frame >= 340;
                  return (
                    <div
                      key={rel.id}
                      style={{
                        padding: "20px 22px",
                        borderRadius: 16,
                        background: isActive
                          ? `${rel.color}33`
                          : "rgba(255, 255, 255, 0.05)",
                        borderTop: `4px solid ${rel.color}`,
                        borderRight: isActive
                          ? `2px solid ${rel.color}`
                          : "1px solid rgba(255, 255, 255, 0.12)",
                        borderBottom: isActive
                          ? `2px solid ${rel.color}`
                          : "1px solid rgba(255, 255, 255, 0.12)",
                        borderLeft: isActive
                          ? `2px solid ${rel.color}`
                          : "1px solid rgba(255, 255, 255, 0.12)",
                        transform: `scale(${isActive ? 1.02 : 0.99})`,
                      }}
                    >
                      <div style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF", marginBottom: 8 }}>
                        {rel.title}
                      </div>
                      <div style={{ fontSize: 19, fontWeight: 700, color: "#E2E8F0", marginBottom: 8 }}>
                        {rel.parties}
                      </div>
                      <div style={{ fontSize: 17, color: "#CBD5E1", lineHeight: 1.45 }}>
                        {rel.demo}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Upward Contract Party Auto-Lock Bar */}
              <div
                style={{
                  marginTop: 22,
                  padding: "18px 24px",
                  borderRadius: 16,
                  background: lockActive
                    ? "rgba(124, 58, 237, 0.24)"
                    : "rgba(255, 255, 255, 0.04)",
                  border: lockActive
                    ? "2px solid #A78BFA"
                    : "1px solid rgba(255, 255, 255, 0.12)",
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 20,
                }}
              >
                <div>
                  <div style={{ fontSize: 17, fontWeight: 800, color: "#C4B5FD", marginBottom: 4 }}>
                    切到「对上合同」自动防错锁定
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF" }}>
                    甲方自动锁定施工企业：华筑建工集团有限公司
                  </div>
                </div>
                <div style={{ borderLeft: "1px solid rgba(255,255,255,0.16)", paddingLeft: 20 }}>
                  <div style={{ fontSize: 17, fontWeight: 800, color: "#93C5FD", marginBottom: 4 }}>
                    乙方下拉直选我方参与公司
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF" }}>
                    乙方选择我方公司：中恒建设工程管理有限公司
                  </div>
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Phase 3: Step 1 Lower Modules — Scanned Files (1~20) & Opening Balance (25.0s ~ 50.4s) */}
      {phase === "step1_upload_opening" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 92,
          }}
        >
          <div
            style={{
              width: 1560,
              padding: "38px 48px 40px",
              borderRadius: 26,
              background: "rgba(13, 25, 48, 0.95)",
              border: "1.5px solid rgba(96, 165, 250, 0.34)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.62)",
              opacity: interpolate(boardEnter, [0, 1], [0, 1]),
              transform: `scale(${interpolate(boardEnter, [0, 1], [0.96, 1])})`,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
              <div>
                <div style={{ fontSize: 21, fontWeight: 700, color: "#93C5FD", marginBottom: 6 }}>
                  第 1 步下半部分核心填报区
                </div>
                <div style={{ fontSize: 40, fontWeight: 800, color: "#FFFFFF" }}>
                  上传已签扫描件 ＋ 填报接管前历史期初金额
                </div>
              </div>
              <div
                style={{
                  padding: "10px 20px",
                  borderRadius: 12,
                  background: "rgba(37, 99, 235, 0.24)",
                  border: "1px solid rgba(96, 165, 250, 0.42)",
                  color: "#DBEAFE",
                  fontSize: 20,
                  fontWeight: 700,
                }}
              >
                填完点击「保存并前往第 2 步」
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "0.9fr 1.25fr", gap: 24 }}>
              {/* Left: Scanned Contract Files Card */}
              <div
                style={{
                  padding: "26px 28px",
                  borderRadius: 18,
                  background: uploadFocused
                    ? "rgba(37, 99, 235, 0.24)"
                    : "rgba(255, 255, 255, 0.05)",
                  border: uploadFocused
                    ? "2.5px solid #60A5FA"
                    : "1px solid rgba(255, 255, 255, 0.14)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                    <span style={{ fontSize: 26, fontWeight: 800, color: "#FFFFFF" }}>
                      一、已签合同扫描件
                    </span>
                    <span
                      style={{
                        padding: "4px 14px",
                        borderRadius: 999,
                        background: "#FEE2E2",
                        color: "#991B1B",
                        fontSize: 17,
                        fontWeight: 800,
                      }}
                    >
                      必填 · 1～20 份
                    </span>
                  </div>
                  <div
                    style={{
                      padding: "26px 20px",
                      borderRadius: 14,
                      border: "2px dashed rgba(147, 197, 253, 0.55)",
                      background: "rgba(15, 23, 42, 0.45)",
                      textAlign: "center",
                      marginBottom: 16,
                    }}
                  >
                    <div style={{ fontSize: 24, fontWeight: 800, color: "#93C5FD", marginBottom: 8 }}>
                      ＋ 上传已签合同扫描件
                    </div>
                    <div style={{ fontSize: 19, color: "#E2E8F0" }}>
                      支持上传双方签章完整版扫描件或清晰照片
                    </div>
                  </div>
                </div>
                <div style={{ fontSize: 19, color: "#CBD5E1", lineHeight: 1.5 }}>
                  主合同与历次补充件可一次传齐（1～20 份），供主管复核归档留痕。
                </div>
              </div>

              {/* Right: Opening Historical Balance Card */}
              <div
                style={{
                  padding: "26px 28px",
                  borderRadius: 18,
                  background:
                    inOutOpeningFocused || upwardOpeningFocused
                      ? "rgba(255, 255, 255, 0.09)"
                      : "rgba(255, 255, 255, 0.05)",
                  border: upwardOpeningFocused
                    ? "2.5px solid #A78BFA"
                    : inOutOpeningFocused
                    ? "2.5px solid #60A5FA"
                    : "1px solid rgba(255, 255, 255, 0.14)",
                }}
              >
                <div style={{ fontSize: 26, fontWeight: 800, color: "#FFFFFF", marginBottom: 16 }}>
                  二、接管前历史期初金额（按合同关系自动切换）
                </div>

                {/* In-table / Off-table Row */}
                <div
                  style={{
                    padding: "16px 20px",
                    borderRadius: 14,
                    background: inOutOpeningFocused
                      ? "rgba(37, 99, 235, 0.28)"
                      : "rgba(255, 255, 255, 0.05)",
                    border: inOutOpeningFocused
                      ? "2px solid #60A5FA"
                      : "1px solid rgba(255, 255, 255, 0.12)",
                    marginBottom: 14,
                  }}
                >
                  <div style={{ fontSize: 18, fontWeight: 800, color: "#93C5FD", marginBottom: 8 }}>
                    表内（HT-）与表外（BW-）填写项
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
                    <div
                      style={{
                        padding: "10px 14px",
                        borderRadius: 10,
                        background: "rgba(15, 23, 42, 0.55)",
                        fontSize: 20,
                        fontWeight: 700,
                        color: "#FFFFFF",
                      }}
                    >
                      接管前历史已结算金额
                    </div>
                    <div
                      style={{
                        padding: "10px 14px",
                        borderRadius: 10,
                        background: "rgba(15, 23, 42, 0.55)",
                        fontSize: 20,
                        fontWeight: 700,
                        color: "#FFFFFF",
                      }}
                    >
                      接管前历史已付金额
                    </div>
                  </div>
                </div>

                {/* Upward Contract Exclusive Row */}
                <div
                  style={{
                    padding: "18px 20px",
                    borderRadius: 14,
                    background: upwardOpeningFocused
                      ? "rgba(124, 58, 237, 0.30)"
                      : "rgba(124, 58, 237, 0.12)",
                    border: upwardOpeningFocused
                      ? "2.5px solid #C4B5FD"
                      : "1.5px solid rgba(167, 139, 250, 0.42)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <span style={{ fontSize: 19, fontWeight: 800, color: "#DDD6FE" }}>
                      对上合同（DS-）自动切换专属字段
                    </span>
                    <span
                      style={{
                        padding: "3px 12px",
                        borderRadius: 999,
                        background: "#EDE9FE",
                        color: "#5B21B6",
                        fontSize: 16,
                        fontWeight: 800,
                      }}
                    >
                      施工企业已付我方
                    </span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "0.85fr 1.15fr", gap: 14 }}>
                    <div
                      style={{
                        padding: "10px 14px",
                        borderRadius: 10,
                        background: "rgba(15, 23, 42, 0.62)",
                        fontSize: 20,
                        fontWeight: 700,
                        color: "#FFFFFF",
                      }}
                    >
                      历史已结（例 ¥200,000）
                    </div>
                    <div
                      style={{
                        padding: "10px 14px",
                        borderRadius: 10,
                        background: "#5B21B6",
                        border: "1.5px solid #DDD6FE",
                        fontSize: 20,
                        fontWeight: 800,
                        color: "#FFFFFF",
                      }}
                    >
                      接管前历史已收金额（例 ¥150,000）
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Bottom Highlight Strip: Blank Allowed for Finance to Fill */}
            <div
              style={{
                marginTop: 22,
                padding: "18px 26px",
                borderRadius: 16,
                background: blankTipFocused
                  ? "rgba(16, 185, 129, 0.24)"
                  : "rgba(255, 255, 255, 0.05)",
                border: blankTipFocused
                  ? "2.5px solid #34D399"
                  : "1px solid rgba(255, 255, 255, 0.14)",
                display: "flex",
                alignItems: "center",
                gap: 18,
              }}
            >
              <span
                style={{
                  padding: "6px 16px",
                  borderRadius: 999,
                  background: "#D1FAE5",
                  color: "#065F46",
                  fontSize: 19,
                  fontWeight: 800,
                  flexShrink: 0,
                }}
              >
                期初可留空
              </span>
              <div style={{ fontSize: 22, fontWeight: 700, color: "#FFFFFF" }}>
                合同员手头若对不准历史财务数，期初金额框完全可以先留空，推送后直接交由财务核对补填！
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
