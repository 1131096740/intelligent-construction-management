import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 7.4,
    line1: "拿到双签纸面原件后，回到详情页归档卡片，填写「实际签订日期」",
  },
  {
    startSec: 7.5,
    endSec: 13.8,
    line1: "重新上传独立的双方签章扫描件",
    line2: "严禁直接复用之前送审的草稿文件",
  },
  {
    startSec: 14.2,
    endSec: 18.6,
    line1: "合同员操作：点「提交双签原件等待主管确认」",
  },
  {
    startSec: 18.7,
    endSec: 22.5,
    line1: "再由合同部主管核对后，输入登录密码确认生效",
  },
  {
    startSec: 22.9,
    endSec: 30.8,
    line1: "合同部主管亲自传件时，可走高效通道",
    line2: "勾选「上传后同时确认归档生效」",
  },
  {
    startSec: 30.9,
    endSec: 36.4,
    line1: "输入登录密码与说明，点「上传并立即归档生效」一步到位",
  },
  {
    startSec: 36.6,
    endSec: 39.9,
    line1: "系统将在审计日志中自动记录「主管自录自认」",
  },
  {
    startSec: 40.3,
    endSec: 45.9,
    line1: "牢记对上合同铁律：生效后仅记在对上单独小计里",
  },
  {
    startSec: 46.1,
    endSec: 50.0,
    line1: "绝不计入下游成本，绝不建进下游合作单位档案",
  },
  {
    startSec: 50.2,
    endSec: 54.2,
    line1: "付款工作台彻底锁死，严禁发起任何对外付款",
  },
  {
    startSec: 54.4,
    endSec: 63.8,
    line1: "表外与对上新签审批和归档已讲透",
    line2: "下一章来看全新独立的「已签合同补录」专页与业主主合同台账",
  },
];

const RED_LINE_PILLS = [
  {
    startFrame: 1375,
    badge: "铁律一",
    title: "绝不计入下游成本",
    desc: "仅记入对上合同单独小计，不并入下游分包总额",
    color: "#7C3AED",
  },
  {
    startFrame: 1435,
    badge: "铁律二",
    title: "绝不建进合作单位档案",
    desc: "内部主体往来不自动建档，保持下游供应商库纯净",
    color: "#D97706",
  },
  {
    startFrame: 1500,
    badge: "铁律三",
    title: "付款工作台彻底锁死",
    desc: "系统硬拦截，严禁针对对上合同发起任何对外付款",
    color: "#DC2626",
  },
];

export const Scene03ArchiveAndIsolation: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "archive" | "isolation" | "outro" =
    frame < 1205 ? "archive" : frame < 1625 ? "isolation" : "outro";

  const outroEnter = spring({
    frame: Math.max(0, frame - 1625),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 3 章 · 归档生效与对上隔离" />

      {/* Phase 1: Dual-Signed Scan Upload & Director Password Self-Confirm (0.0s ~ 40.2s) */}
      {phase === "archive" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch03_upward_detail_and_self_confirm.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.04, focusX: 54, focusY: 42 },
              { frame: 115, zoom: 1.24, focusX: 44, focusY: 36 },
              { frame: 228, zoom: 1.2, focusX: 54, focusY: 42 },
              { frame: 426, zoom: 1.1, focusX: 54, focusY: 46 },
              { frame: 690, zoom: 1.24, focusX: 46, focusY: 54 },
              { frame: 1205, zoom: 1.24, focusX: 46, focusY: 54 },
            ]}
            spotlights={[
              {
                startFrame: 105,
                endFrame: 225,
                x: 19.5,
                y: 28.2,
                w: 37.2,
                h: 8.0,
                label: "填写实际签订日期",
                labelSide: "right",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 226,
                endFrame: 425,
                x: 19.5,
                y: 38.0,
                w: 76.2,
                h: 7.8,
                label: "独立上传双方签章扫描件 · 严禁复用草稿",
                labelSide: "top",
                color: "#DC2626",
                dimOutside: true,
              },
              {
                startFrame: 426,
                endFrame: 685,
                x: 18.0,
                y: 20.0,
                w: 79.2,
                h: 47.6,
                label: "双人路径：专员提交等待确认 → 主管输密码确认生效",
                labelSide: "top",
                color: "#2563EB",
              },
              {
                startFrame: 715,
                endFrame: 925,
                x: 19.4,
                y: 47.0,
                w: 28.5,
                h: 4.0,
                label: "主管亲自传件时勾选一步自认",
                labelSide: "top",
                color: "#7C3AED",
                dimOutside: true,
              },
              {
                startFrame: 926,
                endFrame: 1020,
                x: 19.4,
                y: 51.4,
                w: 76.4,
                h: 7.8,
                label: "输入当前登录密码与自录自认说明",
                labelSide: "top",
                color: "#D97706",
                dimOutside: true,
              },
              {
                startFrame: 1021,
                endFrame: 1205,
                x: 19.4,
                y: 61.3,
                w: 12.0,
                h: 4.8,
                label: "一步生效 · 审计记入「主管自录自认」",
                labelSide: "right",
                color: "#059669",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 135, x: 26.5, y: 33.4 },
              { frame: 275, x: 92.2, y: 43.3, click: true },
              { frame: 790, x: 20.4, y: 49.0, click: true },
              { frame: 945, x: 30.0, y: 56.8 },
              { frame: 1040, x: 25.4, y: 63.8, click: true },
            ]}
            magnifiers={[
              {
                startFrame: 790,
                endFrame: 1202,
                targetX: 31.8,
                targetY: 56.8,
                boxX: 870,
                boxY: 96,
                boxW: 650,
                boxH: 360,
                zoom: 1.38,
                title: "高清放大 · 主管密码一步自认通道",
              },
            ]}
          />

          {frame >= 245 && frame < 420 ? (
            <CalloutCard
              title="归档防重红线"
              text="双方签章扫描件须重新扫描并独立上传，严禁直接复用送审阶段的未签草稿文档。"
              tone="red"
              placement={{ bottom: 132, right: 205, maxWidth: 500 }}
              enterFrame={245}
            />
          ) : null}

          {frame >= 435 && frame < 680 ? (
            <CalloutCard
              title="合同员双人复核路径"
              text="合同员上传后点「提交双签原件等待主管确认」，再由合同部主管核对扫描件并输入登录密码「确认归档生效」。"
              tone="blue"
              placement={{ bottom: 132, right: 205, maxWidth: 540 }}
              enterFrame={435}
            />
          ) : null}

          {frame >= 1090 && frame < 1205 ? (
            <CalloutCard
              title="审计全程留痕"
              text="主管亲自传件并输密码一步生效后，系统自动写入「主管自录自认」审计记录，权责清晰可溯。"
              tone="green"
              placement={{ bottom: 132, right: 205, maxWidth: 500 }}
              enterFrame={1090}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 2: Upward Contract Isolation Iron Rules + Real Ledger Proof (40.2s ~ 54.2s) */}
      {phase === "isolation" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch08_full_contract_ledger.png"
            fadeInFrames={10}
            camera={[
              { frame: 1205, zoom: 1.08, focusX: 60, focusY: 32 },
              { frame: 1380, zoom: 1.14, focusX: 64, focusY: 30 },
              { frame: 1625, zoom: 1.14, focusX: 64, focusY: 30 },
            ]}
            spotlights={[
              {
                startFrame: 1215,
                endFrame: 1625,
                x: 58.1,
                y: 21.5,
                w: 20.1,
                h: 18.0,
                label: "对上合同单独小计 · 绝不并入下游总额",
                labelSide: "bottom",
                color: "#7C3AED",
                dimOutside: true,
              },
            ]}
          />

          {/* Three Red-Line Isolation Shields over lower portion of stage (safely above SubtitleBar) */}
          <div
            style={{
              position: "absolute",
              left: 205,
              right: 205,
              bottom: 132,
              display: "grid",
              gridTemplateColumns: "repeat(3, 1fr)",
              gap: 20,
              zIndex: 52,
            }}
          >
            {RED_LINE_PILLS.map((item) => {
              if (frame < item.startFrame) return null;
              const enter = spring({
                frame: frame - item.startFrame,
                fps,
                config: { damping: 15, stiffness: 150 },
              });
              return (
                <div
                  key={item.badge}
                  style={{
                    background: "rgba(15, 23, 42, 0.94)",
                    borderRadius: 16,
                    borderTop: `5px solid ${item.color}`,
                    borderRight: "1px solid rgba(255, 255, 255, 0.16)",
                    borderBottom: "1px solid rgba(255, 255, 255, 0.16)",
                    borderLeft: "1px solid rgba(255, 255, 255, 0.16)",
                    padding: "18px 22px",
                    boxShadow: "0 20px 48px rgba(2, 6, 23, 0.56)",
                    transform: `translateY(${interpolate(enter, [0, 1], [18, 0])}px)`,
                    opacity: interpolate(enter, [0, 1], [0, 1]),
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                    <span
                      style={{
                        background: item.color,
                        color: "#FFFFFF",
                        fontSize: 15,
                        fontWeight: 800,
                        padding: "3px 10px",
                        borderRadius: 999,
                      }}
                    >
                      {item.badge}
                    </span>
                    <span style={{ fontSize: 22, fontWeight: 800, color: "#FFFFFF" }}>
                      {item.title}
                    </span>
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 500, color: "#CBD5E1", lineHeight: 1.45 }}>
                    {item.desc}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : null}

      {/* Phase 3: Chapter 3 Recap & Chapter 4 Preview Card (54.2s ~ 66.5s) */}
      {phase === "outro" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 70,
          }}
        >
          <div
            style={{
              width: 1460,
              padding: "50px 64px",
              borderRadius: 26,
              background: "rgba(15, 29, 54, 0.94)",
              border: "1.5px solid rgba(96, 165, 250, 0.34)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.62)",
              transform: `scale(${interpolate(outroEnter, [0, 1], [0.94, 1])})`,
              opacity: interpolate(outroEnter, [0, 1], [0, 1]),
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 700, color: "#6EE7B7", marginBottom: 10 }}>
              第 3 章要点回顾
            </div>
            <div style={{ fontSize: 46, fontWeight: 800, color: "#FFFFFF", marginBottom: 30 }}>
              表外（BW-）与对上（DS-）新签用印前审批
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 22, marginBottom: 34 }}>
              {[
                {
                  title: "自动锁甲方与草稿送审",
                  desc: "选项目自动锁甲方；支持无固定总价；停用表外预付款；审批中可撤回修改",
                  color: "#3B82F6",
                },
                {
                  title: "严分用印核心分叉",
                  desc: "表外 4 步免我方用印直达待传双签件；对上 5 步须综合部输密码确认用章",
                  color: "#DB2777",
                },
                {
                  title: "双签归档与对上隔离",
                  desc: "双签件独立上传禁复用草稿；主管可密码一步自认；对上不入成本、不入档案、禁对外付款",
                  color: "#EF4444",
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
                下一章预告：第 4 章 · 已签合同补录与业主主合同台账
              </div>
              <div style={{ fontSize: 21, fontWeight: 700, color: "#93C5FD" }}>
                独立三页签专页 → 补录冻结 → 业主主合同调额
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
