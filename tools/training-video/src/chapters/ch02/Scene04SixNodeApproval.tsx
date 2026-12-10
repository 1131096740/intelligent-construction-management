import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.4,
    endSec: 7.2,
    line1: "送审后进入六节点并行审批，不用干等前序卡住",
    line2: "各职能主管可以同时审单",
  },
  {
    startSec: 7.6,
    endSec: 17.1,
    line1: "首节点按合同类型自动分流：采购与租赁派物资主管",
    line2: "劳务与专业分包派项目总工，通用合同派综合部主管",
  },
  {
    startSec: 17.4,
    endSec: 22.6,
    line1: "合同部主管、项目经理、财务主管、副总经理并行把关",
  },
  {
    startSec: 22.7,
    endSec: 26.3,
    line1: "最后由董事长或总经理二选一或签终审",
  },
  {
    startSec: 26.7,
    endSec: 33.9,
    line1: "合同部主管审核时，重点核对主体名称、金额、",
    line2: "条款与乙方盖章扫描件是否完全一致",
  },
  {
    startSec: 34.1,
    endSec: 41.0,
    line1: "项目缺业主总包主合同或下游累计超额时",
    line2: "终审人必须勾选风险确认才能放行",
  },
  {
    startSec: 41.1,
    endSec: 46.5,
    line1: "被退回的单子自动落进「退回待修改」页签",
    line2: "专员改完后重新送审即可",
  },
];

const FIRST_NODE_BRANCHES = [
  {
    type: "采购 / 租赁合同",
    role: "物资主管",
    color: "#2563EB",
    softBg: "#DBEAFE",
    textCol: "#1E40AF",
    activeFrom: 300,
    activeEnd: 372,
  },
  {
    type: "劳务 / 专业分包",
    role: "所属项目总工",
    color: "#7C3AED",
    softBg: "#EDE9FE",
    textCol: "#5B21B6",
    activeFrom: 372,
    activeEnd: 448,
  },
  {
    type: "通用合同",
    role: "综合部主管",
    color: "#059669",
    softBg: "#D1FAE5",
    textCol: "#065F46",
    activeFrom: 448,
    activeEnd: 522,
  },
];

const PARALLEL_NODES = [
  { num: "节点 2", role: "合同部主管", note: "核对主体、条款与扫描件一致性", highlight: true },
  { num: "节点 3", role: "项目经理", note: "核对现场需求、工期与履约范围", highlight: false },
  { num: "节点 4", role: "财务主管", note: "核对付款条件、税率与资金口径", highlight: false },
  { num: "节点 5", role: "副总经理", note: "统筹业务合理性与管理把关", highlight: false },
];

export const Scene04SixNodeApproval: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "diagram" | "detail" | "returned" =
    frame < 792 ? "diagram" : frame < 1232 ? "detail" : "returned";

  const diagramOpacity = interpolate(frame, [772, 796], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const col1Focused = frame >= 230 && frame < 522;
  const col2Focused = frame >= 522 && frame < 680;
  const col3Focused = frame >= 680 && frame < 792;

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="主管审" chapterTag="第 2 章 · 六节点并行审批" />

      {/* Phase 1: Animated Vector 6-Node Parallel Approval Architecture (0s ~ 26.3s) */}
      {frame < 800 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "76px 78px 150px",
            opacity: diagramOpacity,
          }}
        >
          {/* Diagram Header */}
          <div style={{ textAlign: "center", marginBottom: 24 }}>
            <div style={{ fontSize: 42, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              表内新签 · 六节点并行审批架构
            </div>
            <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 8 }}>
              首节点按类型自动分流 · 中段职能主管并行审单 · 终审二选一或签
            </div>
          </div>

          {/* 3-Column Vector Flow */}
          <div
            style={{
              width: "100%",
              maxWidth: 1740,
              display: "grid",
              gridTemplateColumns: "1.06fr 68px 1.24fr 68px 1.0fr",
              alignItems: "center",
            }}
          >
            {/* Column 1: Node 1 Type Routing */}
            <div
              style={{
                background: "rgba(255, 255, 255, 0.97)",
                borderRadius: 22,
                overflow: "hidden",
                border: col1Focused ? "3.5px solid #2563EB" : "1.5px solid rgba(255,255,255,0.22)",
                boxShadow: col1Focused
                  ? "0 24px 60px rgba(37, 99, 235, 0.45), 0 0 0 4px rgba(255,255,255,0.35)"
                  : "0 16px 40px rgba(2, 6, 23, 0.42)",
                opacity: frame >= 220 && !col1Focused ? 0.68 : 1,
                transform: `scale(${col1Focused ? 1.02 : 1})`,
              }}
            >
              <div
                style={{
                  background: "#2563EB",
                  padding: "16px 24px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>节点 1 · 首节点分流</span>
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
                  自动派发
                </span>
              </div>
              <div style={{ padding: "22px 22px 24px", display: "flex", flexDirection: "column", gap: 14 }}>
                {FIRST_NODE_BRANCHES.map((b, i) => {
                  const enter = spring({
                    frame: Math.max(0, frame - (12 + i * 8)),
                    fps,
                    config: { damping: 16, stiffness: 140 },
                  });
                  const branchActive = frame >= b.activeFrom && frame < b.activeEnd;
                  return (
                    <div
                      key={b.type}
                      style={{
                        padding: "16px 18px",
                        borderRadius: 14,
                        background: branchActive ? b.softBg : "#F8FAFC",
                        border: branchActive ? `2.5px solid ${b.color}` : "1.5px solid #E2E8F0",
                        transform: `translateY(${interpolate(enter, [0, 1], [14, 0])}px) scale(${
                          branchActive ? 1.03 : 1
                        })`,
                        opacity: interpolate(enter, [0, 1], [0, 1]),
                      }}
                    >
                      <div style={{ fontSize: 18, fontWeight: 700, color: "#475569", marginBottom: 6 }}>
                        {b.type}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span style={{ fontSize: 20, fontWeight: 700, color: b.color }}>自动派给 →</span>
                        <span
                          style={{
                            fontSize: 23,
                            fontWeight: 800,
                            color: branchActive ? b.textCol : "#0F172A",
                          }}
                        >
                          {b.role}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Arrow 1 */}
            <div style={{ display: "flex", justifyContent: "center", alignItems: "center" }}>
              <svg width="56" height="44" viewBox="0 0 56 44" fill="none">
                <path
                  d="M4 22H46M46 22L32 9M46 22L32 35"
                  stroke={col2Focused ? "#FBBF24" : "#60A5FA"}
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            {/* Column 2: Nodes 2~5 Parallel */}
            <div
              style={{
                background: "rgba(255, 255, 255, 0.97)",
                borderRadius: 22,
                overflow: "hidden",
                border: col2Focused ? "3.5px solid #D97706" : "1.5px solid rgba(255,255,255,0.22)",
                boxShadow: col2Focused
                  ? "0 24px 60px rgba(217, 119, 6, 0.45), 0 0 0 4px rgba(255,255,255,0.35)"
                  : "0 16px 40px rgba(2, 6, 23, 0.42)",
                opacity: frame >= 220 && !col2Focused ? 0.68 : 1,
                transform: `scale(${col2Focused ? 1.02 : 1})`,
              }}
            >
              <div
                style={{
                  background: "#D97706",
                  padding: "16px 24px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>节点 2～5 · 并行把关</span>
                <span
                  style={{
                    background: "rgba(255,255,255,0.24)",
                    color: "#FFFFFF",
                    fontSize: 16,
                    fontWeight: 700,
                    padding: "4px 12px",
                    borderRadius: 999,
                  }}
                >
                  同时审单
                </span>
              </div>
              <div style={{ padding: "20px 22px 22px", display: "flex", flexDirection: "column", gap: 11 }}>
                {PARALLEL_NODES.map((n, i) => {
                  const enter = spring({
                    frame: Math.max(0, frame - (20 + i * 7)),
                    fps,
                    config: { damping: 16, stiffness: 140 },
                  });
                  return (
                    <div
                      key={n.num}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 14,
                        padding: "12px 16px",
                        borderRadius: 12,
                        background: n.highlight ? "#FEF3C7" : "#F8FAFC",
                        border: n.highlight ? "2px solid #F59E0B" : "1.5px solid #E2E8F0",
                        transform: `translateY(${interpolate(enter, [0, 1], [12, 0])}px)`,
                        opacity: interpolate(enter, [0, 1], [0, 1]),
                      }}
                    >
                      <span
                        style={{
                          background: n.highlight ? "#D97706" : "#334155",
                          color: "#FFFFFF",
                          fontSize: 16,
                          fontWeight: 800,
                          padding: "4px 10px",
                          borderRadius: 8,
                          flexShrink: 0,
                        }}
                      >
                        {n.num}
                      </span>
                      <div>
                        <div style={{ fontSize: 22, fontWeight: 800, color: "#0F172A" }}>{n.role}</div>
                        <div style={{ fontSize: 16, fontWeight: 600, color: "#475569", marginTop: 2 }}>
                          {n.note}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div
                  style={{
                    marginTop: 4,
                    padding: "9px 14px",
                    borderRadius: 10,
                    background: "#D1FAE5",
                    color: "#065F46",
                    fontSize: 18,
                    fontWeight: 800,
                    textAlign: "center",
                  }}
                >
                  各职能主管并行审批 · 不必干等前序卡壳
                </div>
              </div>
            </div>

            {/* Arrow 2 */}
            <div style={{ display: "flex", justifyContent: "center", alignItems: "center" }}>
              <svg width="56" height="44" viewBox="0 0 56 44" fill="none">
                <path
                  d="M4 22H46M46 22L32 9M46 22L32 35"
                  stroke={col3Focused ? "#F87171" : "#60A5FA"}
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>

            {/* Column 3: Node 6 Final OR-Sign */}
            <div
              style={{
                background: "rgba(255, 255, 255, 0.97)",
                borderRadius: 22,
                overflow: "hidden",
                border: col3Focused ? "3.5px solid #DC2626" : "1.5px solid rgba(255,255,255,0.22)",
                boxShadow: col3Focused
                  ? "0 24px 60px rgba(220, 38, 38, 0.48), 0 0 0 4px rgba(255,255,255,0.35)"
                  : "0 16px 40px rgba(2, 6, 23, 0.42)",
                opacity: frame >= 220 && !col3Focused ? 0.68 : 1,
                transform: `scale(${col3Focused ? 1.03 : 1})`,
              }}
            >
              <div
                style={{
                  background: "#DC2626",
                  padding: "16px 24px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>节点 6 · 终审或签</span>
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
                  二选一
                </span>
              </div>
              <div style={{ padding: "24px 22px", display: "flex", flexDirection: "column", gap: 16 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    background: "#FEF2F2",
                    border: "2px solid #FCA5A5",
                    borderRadius: 16,
                    padding: "20px 18px",
                  }}
                >
                  <div style={{ textAlign: "center", flex: 1 }}>
                    <div style={{ fontSize: 27, fontWeight: 800, color: "#991B1B" }}>董事长</div>
                  </div>
                  <div
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: "50%",
                      background: "#DC2626",
                      color: "#FFFFFF",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 20,
                      fontWeight: 800,
                      flexShrink: 0,
                    }}
                  >
                    或
                  </div>
                  <div style={{ textAlign: "center", flex: 1 }}>
                    <div style={{ fontSize: 27, fontWeight: 800, color: "#991B1B" }}>总经理</div>
                  </div>
                </div>

                <div
                  style={{
                    padding: "14px 16px",
                    borderRadius: 12,
                    background: "#F1F5F9",
                    color: "#1E293B",
                    fontSize: 19,
                    fontWeight: 700,
                    textAlign: "center",
                  }}
                >
                  任一人批准即终审通过，进入「待盖章」
                </div>

                <div
                  style={{
                    padding: "13px 16px",
                    borderRadius: 12,
                    background: "#FEF3C7",
                    border: "1.5px solid #F59E0B",
                    color: "#92400E",
                    fontSize: 17,
                    fontWeight: 700,
                    lineHeight: 1.48,
                  }}
                >
                  风险拦截：缺业主主合同或下游超额时，终审人须勾选风险确认方可放行
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Phase 2: Real Approval Detail UI as Director 陈明远 (26.3s ~ 40.7s) */}
      {phase === "detail" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch02_approval_chain_detail.png"
            fadeInFrames={10}
            camera={[
              { frame: 790, zoom: 1.04, focusX: 50, focusY: 42 },
              { frame: 880, zoom: 1.15, focusX: 58, focusY: 64 },
              { frame: 1020, zoom: 1.15, focusX: 58, focusY: 64 },
              { frame: 1060, zoom: 1.08, focusX: 52, focusY: 50 },
            ]}
            spotlights={[
              {
                startFrame: 796,
                endFrame: 882,
                x: 16.5,
                y: 5.5,
                w: 31.0,
                h: 5.4,
                label: "合同部主管审单视角（陈明远）",
                labelSide: "right",
                color: "#D97706",
              },
              {
                startFrame: 883,
                endFrame: 1022,
                x: 17.2,
                y: 49.4,
                w: 79.4,
                h: 30.2,
                label: "重点核对：甲乙方主体、金额、预付上限与扫描件一致",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
            ]}
          />

          {frame >= 1023 ? (
            <CalloutCard
              title="终审红线 · 风险确认机制"
              text="若项目尚未录入「业主主合同」或下游累计签约总额超额，系统会弹出预警，终审人必须主动勾选风险确认才可放行。"
              tone="red"
              placement={{ bottom: 138, right: 205, maxWidth: 600 }}
              enterFrame={1023}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 3: Rejected drafts land in 退回待修改 tab (41.1s ~ 47.2s) */}
      {phase === "returned" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_sidebar_and_workbench.png"
            fadeInFrames={8}
            camera={[
              { frame: 1232, zoom: 1.24, focusX: 40, focusY: 42 },
              { frame: 1330, zoom: 1.38, focusX: 38, focusY: 42 },
            ]}
            spotlights={[
              {
                startFrame: 1237,
                endFrame: 1415,
                x: 35.5,
                y: 39.2,
                w: 9.0,
                h: 3.9,
                label: "退回单据自动落入「退回待修改」",
                labelSide: "right",
                color: "#EF4444",
                dimOutside: true,
              },
            ]}
          />
          <CalloutCard
            title="退回闭环处理"
            text="审批任一节点退回后，单据自动归入工作台「退回待修改」页签，合同员按退回意见修订并保存正文后重新送审即可。"
            tone="amber"
            placement={{ bottom: 138, right: 205, maxWidth: 590 }}
            enterFrame={1242}
          />
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
