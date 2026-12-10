import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 7.1,
    line1: "乙方盖章扫描发回后，进入第 3 步「回传盖章件并审批」",
  },
  {
    startSec: 7.3,
    endSec: 11.0,
    line1: "先点击「上传乙方盖章扫描件」将文件挂到系统里",
  },
  {
    startSec: 11.4,
    endSec: 19.1,
    line1: "若是无固定总价合同，上方会自动亮起敞口送审提示",
    line2: "提醒后续审批人重点核对单价",
  },
  {
    startSec: 19.5,
    endSec: 23.1,
    line1: "确认「审批前核对」三条全部变为绿色「✓ 已就绪」",
  },
  {
    startSec: 23.2,
    endSec: 29.4,
    line1: "点击右上角「发起合同审批」",
    line2: "系统立即冻结合同内容并锁定正式编号",
  },
  {
    startSec: 29.9,
    endSec: 37.1,
    line1: "送审后发现填错别慌：审批未完成前",
    line2: "申请人随时可在详情页点「撤回」退回修改",
  },
  {
    startSec: 37.5,
    endSec: 43.0,
    line1: "确定不签的纯草稿直接「删草稿」",
    line2: "被退回后不再签约的走「放弃申请」即可",
  },
];

const RESCUE_PATHS = [
  {
    badge: "审批中填错",
    action: "详情页点「撤回」",
    desc: "审批未走完前，申请人随时撤回退回草稿修改重提",
    color: "#3B82F6",
    activeFrom: 960,
    activeEnd: 1125,
  },
  {
    badge: "未送审不签",
    action: "直接「删草稿」",
    desc: "从未发起审批的纯草稿，可在「我的草稿」直接删除",
    color: "#F59E0B",
    activeFrom: 1125,
    activeEnd: 1210,
  },
  {
    badge: "退回后不签",
    action: "走「放弃申请」",
    desc: "审批退回后确定不再签约，走放弃申请归档至已结束",
    color: "#EF4444",
    activeFrom: 1210,
    activeEnd: 1311,
  },
];

export const Scene03Step3SubmitApproval: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const showRescueOverlay = frame >= 895;
  const rescueEnter = spring({
    frame: Math.max(0, frame - 895),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 2 章 · 第 3 步上传盖章件并送审" />

      <UiShowcaseStage
        screenshotFile="ch02_step3_submit_approval.png"
        fadeInFrames={10}
        camera={[
          { frame: 0, zoom: 1.04, focusX: 50, focusY: 36 },
          { frame: 205, zoom: 1.04, focusX: 50, focusY: 36 },
          { frame: 235, zoom: 1.28, focusX: 46, focusY: 74 },
          { frame: 335, zoom: 1.28, focusX: 46, focusY: 74 },
          { frame: 370, zoom: 1.22, focusX: 54, focusY: 30 },
          { frame: 575, zoom: 1.22, focusX: 54, focusY: 30 },
          { frame: 605, zoom: 1.22, focusX: 52, focusY: 48 },
          { frame: 695, zoom: 1.22, focusX: 52, focusY: 48 },
          { frame: 725, zoom: 1.44, focusX: 80, focusY: 16 },
          { frame: 880, zoom: 1.44, focusX: 80, focusY: 16 },
          { frame: 920, zoom: 1.02, focusX: 50, focusY: 46 },
        ]}
        spotlights={[
          {
            startFrame: 15,
            endFrame: 210,
            x: 41.5,
            y: 16.5,
            w: 11.8,
            h: 3.8,
            label: "第 3 步 · 回传盖章件并审批",
            labelSide: "right",
            color: "#2563EB",
          },
          {
            startFrame: 218,
            endFrame: 342,
            x: 16.5,
            y: 61.5,
            w: 82.0,
            h: 23.0,
            label: "送审必传：乙方盖章扫描件",
            labelSide: "top",
            color: "#2563EB",
            dimOutside: true,
          },
          {
            startFrame: 345,
            endFrame: 575,
            x: 16.5,
            y: 23.8,
            w: 82.2,
            h: 9.4,
            label: "无固定总价敞口提示 · 提醒审批人盯紧单价",
            labelSide: "bottom",
            color: "#D97706",
            dimOutside: true,
          },
          {
            startFrame: 580,
            endFrame: 700,
            x: 17.2,
            y: 41.2,
            w: 80.6,
            h: 17.6,
            label: "三条全部绿色「✓ 已就绪」才能送审",
            labelSide: "top",
            color: "#059669",
            dimOutside: true,
          },
          {
            startFrame: 702,
            endFrame: 890,
            x: 89.2,
            y: 9.9,
            w: 8.6,
            h: 3.9,
            label: "点此发起审批 · 立即冻结内容与正式编号",
            labelSide: "left",
            color: "#EF4444",
            dimOutside: true,
          },
        ]}
        cursor={[
          { frame: 205, x: 32.0, y: 65.0 },
          { frame: 245, x: 23.0, y: 72.0, click: true },
          { frame: 690, x: 82.0, y: 22.0 },
          { frame: 730, x: 93.5, y: 11.8, click: true },
        ]}
      />

      {/* Rescue paths panel for withdraw / delete draft / abandon (29.8s ~ 43.7s) */}
      {showRescueOverlay ? (
        <div
          style={{
            position: "absolute",
            left: 220,
            right: 220,
            bottom: 146,
            background: "rgba(13, 25, 48, 0.96)",
            borderRadius: 22,
            border: "1.5px solid rgba(96, 165, 250, 0.42)",
            boxShadow: "0 28px 72px rgba(2, 6, 23, 0.72)",
            padding: "26px 32px",
            zIndex: 48,
            opacity: interpolate(rescueEnter, [0, 1], [0, 1]),
            transform: `translateY(${interpolate(rescueEnter, [0, 1], [22, 0])}px)`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
            <div style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF" }}>
              送审前后填错或不签？三条合规补救通道
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: "#93C5FD" }}>
              留痕可追溯 · 不留废单
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 20 }}>
            {RESCUE_PATHS.map((item) => {
              const active = frame >= item.activeFrom && frame < item.activeEnd;
              return (
                <div
                  key={item.action}
                  style={{
                    padding: "20px 22px",
                    borderRadius: 16,
                    background: active ? "rgba(255, 255, 255, 0.12)" : "rgba(255, 255, 255, 0.05)",
                    borderTop: `4px solid ${item.color}`,
                    borderRight: active ? `1.5px solid ${item.color}` : "1px solid rgba(255,255,255,0.12)",
                    borderBottom: active ? `1.5px solid ${item.color}` : "1px solid rgba(255,255,255,0.12)",
                    borderLeft: active ? `1.5px solid ${item.color}` : "1px solid rgba(255,255,255,0.12)",
                    transform: active ? "scale(1.02)" : "scale(1)",
                  }}
                >
                  <div
                    style={{
                      display: "inline-block",
                      fontSize: 16,
                      fontWeight: 800,
                      color: "#FFFFFF",
                      background: item.color,
                      padding: "3px 12px",
                      borderRadius: 999,
                      marginBottom: 10,
                    }}
                  >
                    {item.badge}
                  </div>
                  <div style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF", marginBottom: 8 }}>
                    {item.action}
                  </div>
                  <div style={{ fontSize: 18, color: "#E2E8F0", lineHeight: 1.5 }}>{item.desc}</div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
