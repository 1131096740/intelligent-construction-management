import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 5.6,
    line1: "这一章跟着合同员林小晴",
    line2: "完整走一遍表内新签合同全流程",
  },
  {
    startSec: 5.7,
    endSec: 12.5,
    line1: "在合同工作台顶部点「新建合同（送审）」",
    line2: "选择「表内合同」，进入三步起草页",
  },
  {
    startSec: 12.8,
    endSec: 21.1,
    line1: "第 1 步填写核心信息：选定示范项目、合同类型",
    line2: "以及我方公司和下游签约单位",
  },
  {
    startSec: 21.4,
    endSec: 28.8,
    line1: "合同编号免手编，首次保存草稿自动分配 HT- 编号",
    line2: "正式送审前也可按需手动修改",
  },
  {
    startSec: 28.9,
    endSec: 43.8,
    line1: "计价方式统一四选一：明确总价选「固定总价」",
    line2: "导入 Excel 清单自动汇总含税总额（如 128 万元）",
  },
  {
    startSec: 44.0,
    endSec: 53.8,
    line1: "按实结算租赁或框架协议，选「无固定总价（按实结算）」",
    line2: "合同清单可只填单价或直接留空",
  },
  {
    startSec: 54.0,
    endSec: 65.5,
    line1: "约定固定预付额度时，填写「预付款固定上限」",
    line2: "未填上限时，系统默认拦截预付款申请",
  },
];

const THREE_STEPS = [
  { num: "1", name: "填写核心信息与清单", desc: "项目、甲乙方、计价方式与清单" },
  { num: "2", name: "生成和编辑正文", desc: "套用标准模板、保存并下载 PDF" },
  { num: "3", name: "回传盖章件并审批", desc: "上传乙方盖章件、三项全绿送审" },
];

const CORE_FIELDS = [
  { label: "所属项目", value: "星海科创园综合楼施工项目（JGXM-2026-01）" },
  { label: "合同类型", value: "材料采购 / 设备租赁 / 劳务分包 / 通用等" },
  { label: "签约双方", value: "甲方：我方公司 ↔ 乙方：下游单位" },
];

export const Scene01Step1CoreInfo: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const isWorkbenchPhase = frame < 378; // 0s ~ 12.6s
  const showCoreCard = frame >= 390 && frame < 638;
  const showFixedExcelCard = frame >= 920 && frame < 1300;
  const showUncappedRuleCard = frame >= 1315 && frame < 1595;

  const entryCardProgress = spring({
    frame: Math.max(0, frame - 242),
    fps,
    config: { damping: 16, stiffness: 140 },
  });

  const coreCardProgress = spring({
    frame: Math.max(0, frame - 390),
    fps,
    config: { damping: 16, stiffness: 140 },
  });

  const excelCardProgress = spring({
    frame: Math.max(0, frame - 920),
    fps,
    config: { damping: 16, stiffness: 140 },
  });

  const uncappedCardProgress = spring({
    frame: Math.max(0, frame - 1315),
    fps,
    config: { damping: 16, stiffness: 140 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 2 章 · 第 1 步填写核心信息" />

      {/* Phase 1: Workbench top entry button -> 表内合同 (0s ~ 12.6s) */}
      {isWorkbenchPhase ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_sidebar_and_workbench.png"
            fadeInFrames={12}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 170, zoom: 1.06, focusX: 60, focusY: 22 },
              { frame: 220, zoom: 1.46, focusX: 78, focusY: 16 },
              { frame: 378, zoom: 1.46, focusX: 78, focusY: 16 },
            ]}
            spotlights={[
              {
                startFrame: 175,
                endFrame: 378,
                x: 77.5,
                y: 8.4,
                w: 8.0,
                h: 3.1,
                label: "点此发起 → 选「表内合同」",
                labelSide: "left",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 155, x: 64.0, y: 24.0 },
              { frame: 240, x: 81.5, y: 9.9, click: true },
              { frame: 360, x: 81.5, y: 15.0 },
            ]}
          />

          {/* Clean floating 3-step roadmap card once button is clicked */}
          {frame >= 242 ? (
            <div
              style={{
                position: "absolute",
                left: 205,
                bottom: 138,
                width: 640,
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 20,
                border: "1.5px solid rgba(96, 165, 250, 0.38)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.60)",
                padding: "22px 26px",
                zIndex: 44,
                opacity: interpolate(entryCardProgress, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(entryCardProgress, [0, 1], [16, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>
                  表内新签 · 三步起草流程
                </span>
                <span
                  style={{
                    fontSize: 16,
                    fontWeight: 700,
                    color: "#93C5FD",
                    background: "rgba(59, 130, 246, 0.22)",
                    padding: "4px 12px",
                    borderRadius: 999,
                  }}
                >
                  我方公司 ↔ 下游单位
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {THREE_STEPS.map((st, idx) => (
                  <div
                    key={st.num}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 14,
                      padding: "10px 14px",
                      borderRadius: 12,
                      background: idx === 0 ? "rgba(37, 99, 235, 0.34)" : "rgba(255, 255, 255, 0.06)",
                      border: idx === 0 ? "1.5px solid #60A5FA" : "1px solid rgba(255, 255, 255, 0.10)",
                    }}
                  >
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: "50%",
                        background: idx === 0 ? "#2563EB" : "#334155",
                        color: "#FFFFFF",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 18,
                        fontWeight: 800,
                        flexShrink: 0,
                      }}
                    >
                      {st.num}
                    </div>
                    <div>
                      <div style={{ fontSize: 20, fontWeight: 700, color: "#FFFFFF" }}>{st.name}</div>
                      <div style={{ fontSize: 16, color: "#CBD5E1", marginTop: 2 }}>{st.desc}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Phase 2: Real Step 1 Form — Core info, HT- auto code, Fixed vs Uncapped, Advance Cap */}
      {!isWorkbenchPhase ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch02_step1_basic_and_amount.png"
            fadeInFrames={10}
            camera={[
              { frame: 378, zoom: 1.04, focusX: 50, focusY: 28 },
              { frame: 635, zoom: 1.04, focusX: 50, focusY: 28 },
              { frame: 685, zoom: 1.38, focusX: 30, focusY: 20 },
              { frame: 865, zoom: 1.38, focusX: 30, focusY: 20 },
              { frame: 920, zoom: 1.36, focusX: 38, focusY: 74 },
              { frame: 1305, zoom: 1.36, focusX: 38, focusY: 74 },
              { frame: 1370, zoom: 1.38, focusX: 38, focusY: 75 },
              { frame: 1595, zoom: 1.38, focusX: 38, focusY: 75 },
              { frame: 1640, zoom: 1.42, focusX: 38, focusY: 85 },
              { frame: 1984, zoom: 1.42, focusX: 38, focusY: 85 },
            ]}
            spotlights={[
              {
                startFrame: 385,
                endFrame: 635,
                x: 17.8,
                y: 9.4,
                w: 13.0,
                h: 3.9,
                label: "第 1 步 · 核心信息与清单",
                labelSide: "right",
                color: "#2563EB",
              },
              {
                startFrame: 645,
                endFrame: 870,
                x: 17.1,
                y: 14.8,
                w: 19.6,
                h: 4.1,
                label: "首次保存草稿自动分配 HT- 编号",
                labelSide: "right",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 920,
                endFrame: 1305,
                x: 17.4,
                y: 64.5,
                w: 19.2,
                h: 6.8,
                label: "计价方式四选一：选「固定总价」可导入清单汇总",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 1310,
                endFrame: 1615,
                x: 17.4,
                y: 64.5,
                w: 39.0,
                h: 16.0,
                label: "选第 4 项「无固定总价（按实结算）」· 绝不计作 ¥0.00",
                labelSide: "top",
                color: "#7C3AED",
                dimOutside: true,
              },
              {
                startFrame: 1620,
                endFrame: 1984,
                x: 17.4,
                y: 81.2,
                w: 39.0,
                h: 11.8,
                label: "预付款固定上限（未填则默认拦预付）",
                labelSide: "top",
                color: "#D97706",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 950, x: 32.0, y: 69.3 },
              { frame: 1030, x: 20.5, y: 69.3, click: true },
              { frame: 1370, x: 20.5, y: 69.3 },
              { frame: 1425, x: 26.4, y: 69.3, click: true },
              { frame: 1625, x: 26.4, y: 78.0 },
              { frame: 1680, x: 24.5, y: 86.2, click: true },
            ]}
          />

          {/* Core info summary card during 13s ~ 21.3s */}
          {showCoreCard ? (
            <div
              style={{
                position: "absolute",
                right: 205,
                bottom: 138,
                width: 610,
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 18,
                border: "1.5px solid rgba(96, 165, 250, 0.36)",
                boxShadow: "0 22px 54px rgba(2, 6, 23, 0.56)",
                padding: "20px 24px",
                zIndex: 44,
                opacity: interpolate(coreCardProgress, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(coreCardProgress, [0, 1], [14, 0])}px)`,
              }}
            >
              <div style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF", marginBottom: 12 }}>
                第 1 步必选核心字段
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                {CORE_FIELDS.map((item) => (
                  <div
                    key={item.label}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      padding: "9px 14px",
                      borderRadius: 10,
                      background: "rgba(255, 255, 255, 0.06)",
                      border: "1px solid rgba(255, 255, 255, 0.10)",
                    }}
                  >
                    <span
                      style={{
                        fontSize: 17,
                        fontWeight: 800,
                        color: "#93C5FD",
                        minWidth: 82,
                      }}
                    >
                      {item.label}
                    </span>
                    <span style={{ fontSize: 18, fontWeight: 600, color: "#F1F5F9" }}>{item.value}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* HT- Auto Number Callout during 21.5s ~ 29s */}
          {frame >= 655 && frame < 875 ? (
            <CalloutCard
              title="编号规则"
              text="合同编号无需手工编排，首次保存草稿时系统自动分配 HT- 开头编号；发起审批前可按需微调。"
              tone="blue"
              placement={{ bottom: 138, right: 205, maxWidth: 540 }}
              enterFrame={655}
            />
          ) : null}

          {/* Fixed Total Price + Excel List Import Card during 30.7s ~ 41.5s */}
          {showFixedExcelCard ? (
            <div
              style={{
                position: "absolute",
                right: 205,
                top: 165,
                width: 590,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 20,
                border: "1.5px solid rgba(59, 130, 246, 0.45)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
                padding: "22px 26px",
                zIndex: 45,
                opacity: interpolate(excelCardProgress, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(excelCardProgress, [0, 1], [14, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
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
                  固定总价
                </span>
                <span style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF" }}>
                  合同清单导入 Excel 自动汇总
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div
                  style={{
                    padding: "12px 16px",
                    borderRadius: 12,
                    background: "rgba(37, 99, 235, 0.24)",
                    border: "1px solid rgba(96, 165, 250, 0.36)",
                    color: "#E2E8F0",
                    fontSize: 19,
                    fontWeight: 600,
                  }}
                >
                  1. 下方合同清单点击「导入 Excel (.xlsx / .csv)」
                </div>
                <div
                  style={{
                    padding: "12px 16px",
                    borderRadius: 12,
                    background: "rgba(16, 185, 129, 0.18)",
                    border: "1px solid rgba(52, 211, 153, 0.36)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <span style={{ fontSize: 19, fontWeight: 600, color: "#D1FAE5" }}>
                    2. 自动汇总含税合同总额
                  </span>
                  <span style={{ fontSize: 23, fontWeight: 800, color: "#6EE7B7" }}>
                    ¥1,280,000.00
                  </span>
                </div>
              </div>
            </div>
          ) : null}

          {/* Uncapped Open-Price Rule Card during 42.2s ~ 50.7s */}
          {showUncappedRuleCard ? (
            <div
              style={{
                position: "absolute",
                right: 205,
                top: 165,
                width: 590,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 20,
                border: "1.5px solid rgba(139, 92, 246, 0.50)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
                padding: "22px 26px",
                zIndex: 45,
                opacity: interpolate(uncappedCardProgress, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(uncappedCardProgress, [0, 1], [14, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                <span
                  style={{
                    background: "#EDE9FE",
                    color: "#5B21B6",
                    fontSize: 16,
                    fontWeight: 800,
                    padding: "3px 12px",
                    borderRadius: 999,
                  }}
                >
                  无固定总价
                </span>
                <span style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF" }}>
                  按实结算框架协议口径
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div
                  style={{
                    padding: "11px 16px",
                    borderRadius: 12,
                    background: "rgba(124, 58, 237, 0.22)",
                    border: "1px solid rgba(167, 139, 250, 0.36)",
                    color: "#F3E8FF",
                    fontSize: 19,
                    fontWeight: 600,
                  }}
                >
                  1. 不填固定合同总额，台账绝不写入 ¥0.00
                </div>
                <div
                  style={{
                    padding: "11px 16px",
                    borderRadius: 12,
                    background: "rgba(255, 255, 255, 0.07)",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    color: "#E2E8F0",
                    fontSize: 19,
                    fontWeight: 600,
                  }}
                >
                  2. 合同清单可只填单价（数量留空）或直接留空
                </div>
              </div>
            </div>
          ) : null}

          {/* Advance Cap Warning Callout during 53.7s ~ 65.5s */}
          {frame >= 1610 ? (
            <CalloutCard
              title="预付款硬拦截规则"
              text="无固定总价合同未填「预付款固定上限」时，系统默认禁止发起预付款；按合同填入固定上限（如 5 万元 / 8 万元）后严控累计预付。"
              tone="amber"
              placement={{ top: 185, right: 205, maxWidth: 560 }}
              enterFrame={1610}
            />
          ) : null}
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
