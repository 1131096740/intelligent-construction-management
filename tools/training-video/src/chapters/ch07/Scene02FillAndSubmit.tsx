import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.4,
    endSec: 5.1,
    line1: "实操演示：登记一笔宏达建材四十二万的本期结算",
  },
  {
    startSec: 5.4,
    endSec: 9.2,
    line1: "选好项目和表内宏达建材合同，这里先避个坑",
  },
  {
    startSec: 9.3,
    endSec: 16.7,
    line1: "表内通用合同和表外通用直接付款合同，千万别在这里录结算",
  },
  {
    startSec: 17.0,
    endSec: 21.6,
    line1: "它们直接走付款流程，误录结算后面付款会被拦截",
  },
  {
    startSec: 21.7,
    endSec: 25.5,
    line1: "接着写好「手填结算编号」和「本期金额」四十二万",
  },
  {
    startSec: 25.6,
    endSec: 32.8,
    line1: "往期多结也支持填负数冲减，系统硬校验累计不小于零",
  },
  {
    startSec: 33.1,
    endSec: 37.3,
    line1: "上传双方签字盖章的结算单 PDF 或清晰照片",
  },
  {
    startSec: 37.4,
    endSec: 40.3,
    line1: "核对好右侧的「已确认累计」和「预计累计」",
  },
  {
    startSec: 40.4,
    endSec: 44.5,
    line1: "可以先「存草稿」，确认无误再点「提交主管复核」",
  },
  {
    startSec: 44.8,
    endSec: 53.6,
    line1: "切记：一旦提交就不能主动撤回",
    line2: "填错须请主管先点「驳回」，再点「继续填写」重新修改",
  },
];

const REJECT_FLOW = [
  { num: "1", title: "提交后进入「待复核」", desc: "系统锁定单据，专员不可主动撤回", color: "#D97706" },
  { num: "2", title: "请主管点「驳回」", desc: "填写驳回原因退回当前结算单", color: "#EF4444" },
  { num: "3", title: "点「继续填写」重提", desc: "修正金额或附件后再提交主管复核", color: "#10B981" },
];

export const Scene02FillAndSubmit: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const rejectCardEnter = spring({
    frame: Math.max(0, frame - 1350),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 7 章 · 已签结算填报" />

      <UiShowcaseStage
        screenshotFile="ch07_signed_settlement_form.png"
        camera={[
          { frame: 0, zoom: 1.0, focusX: 50, focusY: 46 },
          { frame: 140, zoom: 1.24, focusX: 46, focusY: 32 },
          { frame: 640, zoom: 1.24, focusX: 46, focusY: 32 },
          { frame: 675, zoom: 1.32, focusX: 66, focusY: 32 },
          { frame: 745, zoom: 1.38, focusX: 36, focusY: 40 },
          { frame: 980, zoom: 1.38, focusX: 36, focusY: 40 },
          { frame: 1020, zoom: 1.34, focusX: 36, focusY: 56 },
          { frame: 1120, zoom: 1.32, focusX: 50, focusY: 46 },
          { frame: 1215, zoom: 1.34, focusX: 36, focusY: 63 },
          { frame: 1345, zoom: 1.16, focusX: 52, focusY: 76 },
          { frame: 1623, zoom: 1.16, focusX: 52, focusY: 76 },
        ]}
        spotlights={[
          // Select project & contract
          {
            startFrame: 155,
            endFrame: 205,
            x: 19.6,
            y: 29.3,
            w: 25.0,
            h: 4.2,
            label: "选所属项目",
            labelSide: "top",
            color: "#2563EB",
          },
          {
            startFrame: 206,
            endFrame: 274,
            x: 45.0,
            y: 29.3,
            w: 25.2,
            h: 4.2,
            label: "表内 · 宏达建材采购合同",
            labelSide: "top",
            color: "#2563EB",
            dimOutside: true,
          },
          // Avoid pitfall: do not register settlement for generic direct-payment contracts
          {
            startFrame: 275,
            endFrame: 648,
            x: 45.0,
            y: 29.3,
            w: 25.2,
            h: 4.2,
            label: "避坑：勿给表内/表外通用直接付款合同录结算",
            labelSide: "top",
            color: "#EF4444",
            dimOutside: true,
          },
          // Settlement number
          {
            startFrame: 650,
            endFrame: 735,
            x: 70.4,
            y: 29.3,
            w: 25.1,
            h: 4.2,
            label: "手填结算编号（如 JS-2026-001）",
            labelSide: "top",
            color: "#2563EB",
            dimOutside: true,
          },
          // Current period amount + negative offset allowed
          {
            startFrame: 736,
            endFrame: 985,
            x: 19.6,
            y: 37.8,
            w: 25.0,
            h: 4.3,
            label: "本期金额 420000（支持负数冲减）",
            labelSide: "top",
            color: "#059669",
            dimOutside: true,
          },
          // Upload signed PDF / photos
          {
            startFrame: 990,
            endFrame: 1118,
            x: 19.4,
            y: 55.2,
            w: 11.2,
            h: 7.8,
            label: "上传双方签字盖章 PDF 或清晰照片",
            labelSide: "right",
            color: "#2563EB",
            dimOutside: true,
          },
          // Right-hand confirmed / expected cumulative readout
          {
            startFrame: 1119,
            endFrame: 1214,
            x: 49.8,
            y: 43.2,
            w: 21.0,
            h: 5.0,
            label: "核对右侧「已确认累计」与「预计累计」",
            labelSide: "top",
            color: "#059669",
            dimOutside: true,
          },
          // Save draft
          {
            startFrame: 1215,
            endFrame: 1274,
            x: 19.6,
            y: 65.7,
            w: 5.8,
            h: 4.0,
            label: "可先暂存草稿",
            labelSide: "top",
            color: "#2563EB",
          },
          // Submit to director review
          {
            startFrame: 1275,
            endFrame: 1344,
            x: 25.8,
            y: 65.7,
            w: 8.9,
            h: 4.0,
            label: "确认无误，提交主管复核",
            labelSide: "right",
            color: "#059669",
            dimOutside: true,
          },
          // Submitted -> pending review row (cannot self-withdraw)
          {
            startFrame: 1345,
            endFrame: 1623,
            x: 19.4,
            y: 80.2,
            w: 76.2,
            h: 4.8,
            label: "进入「待复核」：提交后不可主动撤回",
            labelSide: "top",
            color: "#D97706",
            dimOutside: true,
          },
        ]}
        cursor={[
          { frame: 155, x: 32.0, y: 31.4 },
          { frame: 215, x: 57.5, y: 31.4, click: true },
          { frame: 635, x: 57.5, y: 31.4 },
          { frame: 670, x: 82.0, y: 31.4, click: true },
          { frame: 715, x: 82.0, y: 31.4 },
          { frame: 740, x: 31.5, y: 40.0, click: true },
          { frame: 965, x: 31.5, y: 40.0 },
          { frame: 1025, x: 24.5, y: 61.0, click: true },
          { frame: 1105, x: 24.5, y: 61.0 },
          { frame: 1135, x: 58.0, y: 45.8 },
          { frame: 1205, x: 58.0, y: 45.8 },
          { frame: 1235, x: 22.5, y: 67.7 },
          { frame: 1295, x: 30.2, y: 67.7, click: true },
          { frame: 1335, x: 30.2, y: 67.7 },
          { frame: 1380, x: 42.0, y: 82.6 },
        ]}
        magnifiers={[
          {
            startFrame: 775,
            endFrame: 985,
            targetX: 28.0,
            targetY: 38.8,
            boxX: 985,
            boxY: 148,
            boxW: 555,
            boxH: 235,
            zoom: 1.72,
            title: "高清放大 · 最多四位小数，可填负数",
          },
          {
            startFrame: 1125,
            endFrame: 1214,
            targetX: 59.0,
            targetY: 45.7,
            boxX: 940,
            boxY: 515,
            boxW: 595,
            boxH: 215,
            zoom: 1.82,
            title: "高清放大 · 右侧实时核对累计结算额",
          },
        ]}
      />

      {/* Pitfall warning card during 9.3s ~ 21.6s */}
      {frame >= 285 && frame < 648 ? (
        <CalloutCard
          title="高频避坑"
          text="表内通用合同与表外通用直接付款合同千万别在此录结算！它们直接走付款流程，误录结算后付款环节会被系统拦截。"
          tone="red"
          placement={{ bottom: 138, right: 208, maxWidth: 620 }}
          enterFrame={285}
        />
      ) : null}

      {/* Negative offset rule tip during 25.6s ~ 32.8s */}
      {frame >= 775 && frame < 985 ? (
        <CalloutCard
          title="负数冲减兜底规则"
          text="本期示范填报 420,000 元；往期多结可填负数冲减，系统硬校验「冲减后累计结算金额不小于零」。"
          tone="green"
          placement={{ bottom: 146, right: 208, maxWidth: 590 }}
          enterFrame={775}
        />
      ) : null}

      {/* Cannot self-withdraw + return-to-edit workflow card during 44.8s ~ 54.1s */}
      {frame >= 1350 ? (
        <div
          style={{
            position: "absolute",
            left: 225,
            top: 120,
            width: 1470,
            background: "rgba(13, 25, 48, 0.95)",
            borderRadius: 20,
            border: "1.5px solid rgba(245, 158, 11, 0.50)",
            boxShadow: "0 24px 60px rgba(2, 6, 23, 0.64)",
            padding: "22px 28px",
            zIndex: 46,
            opacity: interpolate(rejectCardEnter, [0, 1], [0, 1]),
            transform: `translateY(${interpolate(rejectCardEnter, [0, 1], [-14, 0])}px)`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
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
              填错怎么改
            </span>
            <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
              提交主管复核后不可主动撤回，按三步闭环重改
            </span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 18 }}>
            {REJECT_FLOW.map((item) => (
              <div
                key={item.num}
                style={{
                  padding: "16px 18px",
                  borderRadius: 14,
                  background: "rgba(255, 255, 255, 0.06)",
                  borderTop: `4px solid ${item.color}`,
                  borderRight: "1px solid rgba(255, 255, 255, 0.12)",
                  borderBottom: "1px solid rgba(255, 255, 255, 0.12)",
                  borderLeft: "1px solid rgba(255, 255, 255, 0.12)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: "50%",
                      background: item.color,
                      color: "#FFFFFF",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 16,
                      fontWeight: 800,
                      flexShrink: 0,
                    }}
                  >
                    {item.num}
                  </span>
                  <span style={{ fontSize: 21, fontWeight: 800, color: "#FFFFFF" }}>
                    {item.title}
                  </span>
                </div>
                <div style={{ fontSize: 18, color: "#CBD5E1", lineHeight: 1.48 }}>{item.desc}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
