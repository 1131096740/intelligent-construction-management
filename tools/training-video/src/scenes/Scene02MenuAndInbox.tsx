import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../components/SceneChrome";
import { UiShowcaseStage } from "../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  { startSec: 0.3, endSec: 3.5, line1: "先看左侧「合同岗」菜单，一共五个入口" },
  {
    startSec: 3.6,
    endSec: 10.3,
    line1: "依次是合同工作台、已签合同补录、历史合同接管、",
    line2: "结算工作台和合同模板库",
  },
  { startSec: 10.4, endSec: 12.4, line1: "日常业务全在这里办" },
  { startSec: 12.5, endSec: 15.6, line1: "合同部主管每天盯紧三个待办入口" },
  { startSec: 15.7, endSec: 18.5, line1: "常规审批在「审批中心 → 待我审批」" },
  {
    startSec: 18.6,
    endSec: 24.4,
    line1: "「首页 → 待我处理」还会汇总归档确认与历史接管复核",
  },
  {
    startSec: 24.6,
    endSec: 30.8,
    line1: "收到已签结算、补录或补充协议短信提醒时",
    line2: "直接点进对应专页复核，绝对不漏单",
  },
];

const FIVE_MENUS = [
  { idx: "1", name: "合同工作台", desc: "办理中单据总控与三大入口", activeFrom: 105 },
  { idx: "2", name: "已签合同补录", desc: "线下已签无历史结付专页", activeFrom: 158 },
  { idx: "3", name: "历史合同接管", desc: "老项目带历史结付统一入口", activeFrom: 196 },
  { idx: "4", name: "结算工作台", desc: "直达已签结算登记主入口", activeFrom: 238 },
  { idx: "5", name: "合同模板库", desc: "主管维护标准正文与版式", activeFrom: 274 },
];

const DIRECTOR_TODOS = [
  {
    num: "一",
    title: "工作入口 → 审批中心 → 待我审批",
    desc: "新签合同、合同变更、付款第 4 节点、通用履约确认",
    activeFrom: 465,
  },
  {
    num: "二",
    title: "工作入口 → 首页 → 待我处理",
    desc: "含上述审批，并汇总双签归档确认与历史接管复核",
    activeFrom: 560,
  },
  {
    num: "三",
    title: "收到短信提醒直达对应专页",
    desc: "已签结算待复核 / 已签补录待确认 / 已签补充协议复核",
    activeFrom: 740,
  },
];

export const Scene02MenuAndInbox: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "sidebar" | "inbox" | "home" =
    frame < 375 ? "sidebar" : frame < 555 ? "inbox" : "home";

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 1 章 · 菜单地图" />

      {/* Phase 1: Left sidebar 5 contract menus (0s ~ 12.5s) */}
      {phase === "sidebar" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_sidebar_and_workbench.png"
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 32, zoom: 1.54, focusX: 14, focusY: 56 },
              { frame: 350, zoom: 1.54, focusX: 14, focusY: 56 },
            ]}
            spotlights={[
              {
                startFrame: 18,
                endFrame: 105,
                x: 0.5,
                y: 44.5,
                w: 14.3,
                h: 25.0,
                label: "合同岗 5 项入口",
                labelSide: "right",
                dimOutside: true,
              },
              {
                startFrame: 106,
                endFrame: 158,
                x: 0.6,
                y: 48.3,
                w: 14.0,
                h: 3.9,
              },
              {
                startFrame: 159,
                endFrame: 196,
                x: 0.6,
                y: 52.5,
                w: 14.0,
                h: 3.9,
              },
              {
                startFrame: 197,
                endFrame: 238,
                x: 0.6,
                y: 56.6,
                w: 14.0,
                h: 3.9,
              },
              {
                startFrame: 239,
                endFrame: 274,
                x: 0.6,
                y: 60.8,
                w: 14.0,
                h: 3.9,
              },
              {
                startFrame: 275,
                endFrame: 375,
                x: 0.6,
                y: 65.0,
                w: 14.0,
                h: 3.9,
              },
            ]}
            cursor={[
              { frame: 75, x: 11.0, y: 47.0 },
              { frame: 108, x: 7.2, y: 50.2, click: true },
              { frame: 159, x: 7.2, y: 54.4, click: true },
              { frame: 198, x: 7.2, y: 58.6, click: true },
              { frame: 240, x: 7.2, y: 62.7, click: true },
              { frame: 276, x: 7.2, y: 66.9 },
            ]}
          />

          {/* Floating Right-Hand 5-Item Checklist */}
          <div
            style={{
              position: "absolute",
              right: 210,
              top: 120,
              width: 560,
              background: "rgba(13, 25, 48, 0.94)",
              borderRadius: 20,
              border: "1.5px solid rgba(96, 165, 250, 0.34)",
              boxShadow: "0 24px 60px rgba(2, 6, 23, 0.55)",
              padding: "24px 28px",
              zIndex: 42,
            }}
          >
            <div style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF", marginBottom: 16 }}>
              左侧「合同岗」五项核心菜单
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {FIVE_MENUS.map((m, idx) => {
                const active =
                  frame >= m.activeFrom &&
                  (idx === FIVE_MENUS.length - 1 ? frame < 375 : frame < FIVE_MENUS[idx + 1].activeFrom);
                const passed = frame >= m.activeFrom;
                return (
                  <div
                    key={m.idx}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 14,
                      padding: "12px 16px",
                      borderRadius: 12,
                      background: active
                        ? "rgba(37, 99, 235, 0.34)"
                        : passed
                        ? "rgba(255, 255, 255, 0.08)"
                        : "rgba(255, 255, 255, 0.03)",
                      border: active
                        ? "1.5px solid #60A5FA"
                        : "1px solid rgba(255, 255, 255, 0.10)",
                    }}
                  >
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: "50%",
                        background: active ? "#EF4444" : passed ? "#2563EB" : "#334155",
                        color: "#FFFFFF",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 18,
                        fontWeight: 800,
                        flexShrink: 0,
                      }}
                    >
                      {m.idx}
                    </div>
                    <div>
                      <div style={{ fontSize: 22, fontWeight: 700, color: "#FFFFFF" }}>{m.name}</div>
                      <div style={{ fontSize: 17, color: "#CBD5E1", marginTop: 2 }}>{m.desc}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      ) : null}

      {/* Phase 2: Director Inbox — 审批中心 待我审批 (12.5s ~ 18.5s) */}
      {phase === "inbox" ? (
        <UiShowcaseStage
          screenshotFile="ch01_director_daily_inbox.png"
          fadeInFrames={10}
          camera={[
            { frame: 375, zoom: 1.0, focusX: 50, focusY: 50 },
            { frame: 415, zoom: 1.08, focusX: 40, focusY: 26 },
          ]}
          spotlights={[
            {
              startFrame: 465,
              endFrame: 555,
              x: 0.6,
              y: 19.2,
              w: 14.0,
              h: 3.9,
              label: "审批中心",
              labelSide: "top",
            },
            {
              startFrame: 472,
              endFrame: 555,
              x: 16.5,
              y: 13.5,
              w: 82.0,
              h: 22.0,
              label: "待我审批队列",
              labelSide: "top",
            },
          ]}
          cursor={[
            { frame: 445, x: 10.0, y: 24.0 },
            { frame: 472, x: 6.5, y: 21.1 },
            { frame: 525, x: 6.5, y: 12.8 },
          ]}
        />
      ) : null}

      {/* Phase 3: Director Home Todo — 首页 待我处理 + 短信专页 (18.5s ~ 31.13s) */}
      {phase === "home" ? (
        <UiShowcaseStage
          screenshotFile="ch01_director_home_todo.png"
          fadeInFrames={10}
          camera={[
            { frame: 555, zoom: 1.02, focusX: 46, focusY: 36 },
            { frame: 590, zoom: 1.08, focusX: 36, focusY: 34 },
            { frame: 745, zoom: 1.02, focusX: 48, focusY: 36 },
          ]}
          spotlights={[
            {
              startFrame: 560,
              endFrame: 735,
              x: 0.6,
              y: 11.0,
              w: 14.0,
              h: 3.9,
              label: "首页",
              labelSide: "top",
            },
            {
              startFrame: 568,
              endFrame: 735,
              x: 16.5,
              y: 28.5,
              w: 82.5,
              h: 19.5,
              label: "汇总：历史接管复核 + 双签归档确认",
              labelSide: "top",
            },
          ]}
          cursor={[
            { frame: 555, x: 6.5, y: 12.8, click: true },
            { frame: 635, x: 95.2, y: 34.0 },
          ]}
        />
      ) : null}

      {/* Director 3-Entry Card (visible from 12.5s onward!) */}
      {frame >= 375 ? (
        <div
          style={{
            position: "absolute",
            right: 205,
            bottom: 120,
            width: 630,
            background: "rgba(13, 25, 48, 0.95)",
            borderRadius: 20,
            border: "1.5px solid rgba(245, 158, 11, 0.42)",
            boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
            padding: "22px 26px",
            zIndex: 45,
            opacity: interpolate(
              spring({ frame: frame - 375, fps, config: { damping: 16, stiffness: 130 } }),
              [0, 1],
              [0, 1]
            ),
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
            <span
              style={{
                background: "#FEF3C7",
                color: "#92400E",
                fontSize: 17,
                fontWeight: 800,
                padding: "3px 12px",
                borderRadius: 999,
              }}
            >
              主管审
            </span>
            <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>
              合同部主管每日三类待办入口
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {DIRECTOR_TODOS.map((item, idx) => {
              const active =
                frame >= item.activeFrom &&
                (idx === DIRECTOR_TODOS.length - 1 ? true : frame < DIRECTOR_TODOS[idx + 1].activeFrom);
              const reached = frame >= item.activeFrom;
              return (
                <div
                  key={item.num}
                  style={{
                    padding: "11px 15px",
                    borderRadius: 12,
                    background: active
                      ? "rgba(245, 158, 11, 0.22)"
                      : reached
                      ? "rgba(255, 255, 255, 0.08)"
                      : "rgba(255, 255, 255, 0.03)",
                    border: active
                      ? "1.5px solid #FBBF24"
                      : "1px solid rgba(255, 255, 255, 0.12)",
                  }}
                >
                  <div style={{ fontSize: 20, fontWeight: 700, color: "#FFFFFF" }}>
                    待办{item.num}：{item.title}
                  </div>
                  <div style={{ fontSize: 17, color: "#E2E8F0", marginTop: 3 }}>{item.desc}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {frame >= 740 ? (
        <CalloutCard
          title="不漏单提醒"
          text="已签结算、已签补录、已签补充协议需从短信提醒直达对应专页复核，不在首页或审批中心队列。"
          tone="amber"
          placement={{ bottom: 120, left: 205, maxWidth: 620 }}
          enterFrame={740}
        />
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
