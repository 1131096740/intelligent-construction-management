import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  { startSec: 0.4, endSec: 4.1, line1: "合同生效以后，项目一到节点就要办结算" },
  {
    startSec: 4.2,
    endSec: 11.3,
    line1: "第 7 章讲结算工作台，先认准唯一现行主入口",
    line2: "点左侧「结算工作台」进入「已签结算登记」",
  },
  {
    startSec: 11.4,
    endSec: 17.9,
    line1: "现在所有新发生的结算统一都走这里",
    line2: "旧页签只用来查以前的老结算单",
  },
  {
    startSec: 18.1,
    endSec: 27.4,
    line1: "先记牢硬红线：选好项目后，合同下拉框只列已归档生效的",
    line2: "表内、表外和对上合同",
  },
  {
    startSec: 27.7,
    endSec: 33.6,
    line1: "合同还卡在「待盖章」或「待归档」，下拉框里绝对找不到",
  },
  {
    startSec: 33.8,
    endSec: 37.3,
    line1: "同样，未复核生效的结算也不能发起付款",
  },
  {
    startSec: 37.4,
    endSec: 42.8,
    line1: "不管是固定总价合同，还是恒通机械这类无固定总价租赁合同",
  },
  {
    startSec: 42.9,
    endSec: 48.1,
    line1: "登记方式完全一样，按双方实际签认的结算单如实填报就行",
  },
];

const REDLINES = [
  {
    idx: "红线一",
    title: "未归档生效的合同，下拉框里绝对找不到",
    desc: "仍处于「待盖章 / 待归档 / 待确认归档」的合同自动过滤，杜绝无合同先结算。",
    activeFrom: 615,
    color: "#EF4444",
  },
  {
    idx: "红线二",
    title: "未复核生效的结算，绝对不能发起付款",
    desc: "草稿与「待复核」结算不可被付款引用，必须经合同部主管「通过并入账」才生效。",
    activeFrom: 1015,
    color: "#F59E0B",
  },
];

export const Scene01EntryAndRedline: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "sidebar" | "form" | "same_way" =
    frame < 305 ? "sidebar" : frame < 1115 ? "form" : "same_way";

  const sidebarCardEnter = spring({
    frame: Math.max(0, frame - 115),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const redlineCardEnter = spring({
    frame: Math.max(0, frame - 545),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const compareEnter = spring({
    frame: Math.max(0, frame - 1120),
    fps,
    config: { damping: 16, stiffness: 125 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 7 章 · 唯一入口与红线" />

      {/* Phase 1: Left sidebar -> click 结算工作台 (0s ~ 10.17s) */}
      {phase === "sidebar" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_sidebar_and_workbench.png"
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 105, zoom: 1.06, focusX: 46, focusY: 54 },
              { frame: 185, zoom: 1.48, focusX: 16, focusY: 61 },
              { frame: 300, zoom: 1.52, focusX: 15, focusY: 62 },
            ]}
            spotlights={[
              {
                startFrame: 120,
                endFrame: 205,
                x: 0.5,
                y: 44.5,
                w: 14.3,
                h: 25.0,
                label: "左侧「合同岗」菜单",
                labelSide: "right",
                color: "#2563EB",
              },
              {
                startFrame: 206,
                endFrame: 305,
                x: 0.6,
                y: 60.8,
                w: 14.0,
                h: 3.9,
                label: "点这里直达「已签结算登记」",
                labelSide: "right",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 170, x: 12.0, y: 51.0 },
              { frame: 260, x: 7.4, y: 62.8, click: true },
            ]}
          />

          {frame >= 115 ? (
            <div
              style={{
                position: "absolute",
                right: 210,
                top: 165,
                width: 580,
                background: "rgba(13, 25, 48, 0.94)",
                borderRadius: 20,
                border: "1.5px solid rgba(96, 165, 250, 0.36)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.58)",
                padding: "26px 30px",
                zIndex: 44,
                opacity: interpolate(sidebarCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(sidebarCardEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                <span
                  style={{
                    background: "#DBEAFE",
                    color: "#1E40AF",
                    fontSize: 17,
                    fontWeight: 800,
                    padding: "4px 12px",
                    borderRadius: 999,
                  }}
                >
                  唯一现行主入口
                </span>
                <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
                  已签结算登记
                </span>
              </div>
              <div style={{ fontSize: 20, color: "#E2E8F0", lineHeight: 1.6 }}>
                点击左侧「合同岗 → 结算工作台」直接进入「已签结算登记」。
              </div>
              <div
                style={{
                  marginTop: 14,
                  padding: "12px 16px",
                  borderRadius: 12,
                  background: "rgba(59, 130, 246, 0.16)",
                  border: "1px solid rgba(96, 165, 250, 0.32)",
                  fontSize: 19,
                  color: "#BFDBFE",
                  lineHeight: 1.5,
                }}
              >
                新发生结算统一走这里，旧页签仅用于查阅存量老结算单。
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Phase 2: Signed settlement page + Two Hard Redlines (10.17s ~ 37.17s) */}
      {phase === "form" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch07_signed_settlement_form.png"
            fadeInFrames={10}
            camera={[
              { frame: 305, zoom: 1.0, focusX: 50, focusY: 46 },
              { frame: 365, zoom: 1.08, focusX: 46, focusY: 36 },
              { frame: 550, zoom: 1.24, focusX: 46, focusY: 31 },
              { frame: 1080, zoom: 1.24, focusX: 46, focusY: 31 },
            ]}
            spotlights={[
              {
                startFrame: 315,
                endFrame: 540,
                x: 18.2,
                y: 7.4,
                w: 11.2,
                h: 4.2,
                label: "唯一现行主入口",
                labelSide: "right",
                color: "#2563EB",
              },
              {
                startFrame: 315,
                endFrame: 540,
                x: 0.6,
                y: 61.2,
                w: 14.0,
                h: 3.9,
                color: "#2563EB",
              },
              {
                startFrame: 615,
                endFrame: 1115,
                x: 19.3,
                y: 25.8,
                w: 51.0,
                h: 8.2,
                label: "仅列出本项目已归档生效的表内 / 表外 / 对上合同",
                labelSide: "top",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 575, x: 30.0, y: 24.0 },
              { frame: 630, x: 32.0, y: 31.4 },
              { frame: 685, x: 57.5, y: 31.4 },
            ]}
          />

          {frame >= 335 && frame < 540 ? (
            <CalloutCard
              title="新旧分工"
              text="所有新发生的结算统一走「已签结算登记」；旧结算页签仅保留用于查阅以前的老结算审批单。"
              tone="blue"
              placement={{ bottom: 138, right: 208, maxWidth: 580 }}
              enterFrame={335}
            />
          ) : null}

          {frame >= 545 ? (
            <div
              style={{
                position: "absolute",
                left: 225,
                bottom: 156,
                width: 1470,
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 20,
                border: "1.5px solid rgba(239, 68, 68, 0.48)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.65)",
                padding: "20px 28px",
                zIndex: 45,
                opacity: interpolate(redlineCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(redlineCardEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
                <span
                  style={{
                    background: "#FEE2E2",
                    color: "#991B1B",
                    fontSize: 17,
                    fontWeight: 800,
                    padding: "4px 12px",
                    borderRadius: 999,
                  }}
                >
                  系统硬拦截
                </span>
                <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
                  结算工作台两条不可逾越的硬红线
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
                {REDLINES.map((r, idx) => {
                  const active =
                    frame >= r.activeFrom &&
                    (idx === REDLINES.length - 1 ? true : frame < REDLINES[idx + 1].activeFrom);
                  const reached = frame >= r.activeFrom;
                  return (
                    <div
                      key={r.idx}
                      style={{
                        padding: "14px 18px",
                        borderRadius: 14,
                        background: active
                          ? "rgba(239, 68, 68, 0.22)"
                          : reached
                          ? "rgba(255, 255, 255, 0.08)"
                          : "rgba(255, 255, 255, 0.04)",
                        border: active
                          ? `2px solid ${r.color}`
                          : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                        <span
                          style={{
                            background: r.color,
                            color: "#FFFFFF",
                            fontSize: 15,
                            fontWeight: 800,
                            padding: "2px 10px",
                            borderRadius: 999,
                          }}
                        >
                          {r.idx}
                        </span>
                        <span style={{ fontSize: 21, fontWeight: 800, color: "#FFFFFF" }}>
                          {r.title}
                        </span>
                      </div>
                      <div style={{ fontSize: 18, color: "#E2E8F0", lineHeight: 1.48 }}>
                        {r.desc}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Phase 3: Fixed total price & Uncapped contract use the exact same flow (37.17s ~ 48.50s) */}
      {phase === "same_way" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch07_signed_settlement_form.png"
            fadeInFrames={6}
            camera={[
              { frame: 1115, zoom: 1.06, focusX: 50, focusY: 36 },
              { frame: 1455, zoom: 1.02, focusX: 50, focusY: 38 },
            ]}
            spotlights={[
              {
                startFrame: 1120,
                endFrame: 1455,
                x: 45.0,
                y: 29.2,
                w: 25.2,
                h: 4.5,
                label: "固定总价与无固定总价同口径选取",
                labelSide: "top",
                color: "#059669",
              },
            ]}
          />

          <div
            style={{
              position: "absolute",
              left: 225,
              bottom: 152,
              width: 1470,
              background: "rgba(13, 25, 48, 0.96)",
              borderRadius: 22,
              border: "1.5px solid rgba(52, 211, 153, 0.45)",
              boxShadow: "0 26px 64px rgba(2, 6, 23, 0.66)",
              padding: "24px 30px",
              zIndex: 46,
              opacity: interpolate(compareEnter, [0, 1], [0, 1]),
              transform: `translateY(${interpolate(compareEnter, [0, 1], [18, 0])}px)`,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 18,
              }}
            >
              <div style={{ fontSize: 26, fontWeight: 800, color: "#FFFFFF" }}>
                两类计价合同 · 结算登记操作完全一致
              </div>
              <div
                style={{
                  padding: "6px 16px",
                  borderRadius: 999,
                  background: "rgba(16, 185, 129, 0.22)",
                  border: "1px solid rgba(52, 211, 153, 0.50)",
                  color: "#6EE7B7",
                  fontSize: 19,
                  fontWeight: 800,
                }}
              >
                按双方实际签认结算单如实填报
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: 20, alignItems: "center" }}>
              <div
                style={{
                  padding: "18px 22px",
                  borderRadius: 16,
                  background: "rgba(37, 99, 235, 0.18)",
                  border: "1.5px solid rgba(96, 165, 250, 0.42)",
                }}
              >
                <div style={{ fontSize: 22, fontWeight: 800, color: "#93C5FD", marginBottom: 6 }}>
                  固定总价合同
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, color: "#FFFFFF", marginBottom: 4 }}>
                  示例：宏达建材 · 钢筋水泥采购合同
                </div>
                <div style={{ fontSize: 18, color: "#CBD5E1", lineHeight: 1.48 }}>
                  选定已生效合同 → 填本期结算金额 → 传双签附件 → 主管复核入账
                </div>
              </div>

              <div
                style={{
                  padding: "10px 18px",
                  borderRadius: 999,
                  background: "#059669",
                  color: "#FFFFFF",
                  fontSize: 19,
                  fontWeight: 800,
                  whiteSpace: "nowrap",
                  boxShadow: "0 8px 20px rgba(5, 150, 105, 0.42)",
                }}
              >
                同一套登记流程
              </div>

              <div
                style={{
                  padding: "18px 22px",
                  borderRadius: 16,
                  background: "rgba(16, 185, 129, 0.16)",
                  border: "1.5px solid rgba(52, 211, 153, 0.42)",
                }}
              >
                <div style={{ fontSize: 22, fontWeight: 800, color: "#6EE7B7", marginBottom: 6 }}>
                  无固定总价合同（按实结算）
                </div>
                <div style={{ fontSize: 20, fontWeight: 700, color: "#FFFFFF", marginBottom: 4 }}>
                  示例：恒通机械 · 塔吊及施工电梯租赁协议
                </div>
                <div style={{ fontSize: 18, color: "#CBD5E1", lineHeight: 1.48 }}>
                  按实际签认台班结算单据实填报本期金额，流程与校验规则完全相同
                </div>
              </div>
            </div>
          </div>
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
