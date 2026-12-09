import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.4,
    endSec: 6.75,
    line1: "付款审批全站采用 6 节点串行审批",
    line2: "合同部主管稳守第 4 节点把关",
  },
  {
    startSec: 6.85,
    endSec: 11.75,
    line1: "排在财务之后，副总经理与董事长/总经理之前",
    line2: "主管审核盯紧三件事",
  },
  {
    startSec: 11.95,
    endSec: 17.15,
    line1: "一查：依据是否为已生效合同与已确认结算",
    line2: "核验预付款有无超红线或上限",
  },
  {
    startSec: 17.35,
    endSec: 20.5,
    line1: "二查：收款单位和银行账号是否与合同一致",
  },
  {
    startSec: 20.6,
    endSec: 24.45,
    line1: "三查：表外单据是否走「施工企业付款需求审批单」",
  },
  {
    startSec: 24.65,
    endSec: 32.75,
    line1: "救急通道：合同未签完但现场急付，严禁造假合同",
    line2: "合同员到「财务岗 → 待补合同暂付款」提单",
  },
  {
    startSec: 32.9,
    endSec: 36.5,
    line1: "等表内合同生效后，由主管一键绑定核销转为预付款",
  },
  {
    startSec: 36.8,
    endSec: 43.7,
    line1: "切记：审批全通过仅进入「已批待付」≠ 已付款",
    line2: "出纳实际打款并上传凭证后才算完结",
  },
  {
    startSec: 43.95,
    endSec: 50.45,
    line1: "内审留档：打开表内生效合同详情页",
    line2: "点顶部「下载合同审批单 PDF」一键下载",
  },
  {
    startSec: 50.55,
    endSec: 54.75,
    line1: "或点「一键打包电子归档 (ZIP)」",
    line2: "整套正文、双签件与审批单一次打包带走",
  },
];

const SIX_NODES = [
  { num: 1, name: "物资 / 综合主管", status: "已通过", done: true },
  { num: 2, name: "项目经理", status: "已通过", done: true },
  { num: 3, name: "财务", status: "已通过", done: true },
  { num: 4, name: "合同部主管", status: "当前把关", current: true },
  { num: 5, name: "副总经理", status: "待审批" },
  { num: 6, name: "董事长 / 总经理或签", status: "终审" },
];

const THREE_CHECKS = [
  {
    idx: "一查",
    title: "查生效依据与预付红线",
    desc: "确认来自已生效合同与已确认结算，预付款未突破上限或 30% 红线",
    activeFrom: 358,
    activeEnd: 520,
  },
  {
    idx: "二查",
    title: "查收款账户一致",
    desc: "核对收款单位名称、开户行与银行账号是否与合同约定乙方一致",
    activeFrom: 520,
    activeEnd: 618,
  },
  {
    idx: "三查",
    title: "查表外单据路径",
    desc: "确认表外付款走「施工企业付款需求审批单」，未误走我方出纳出款",
    activeFrom: 618,
    activeEnd: 738,
  },
];

export const Scene03DirectorReviewAndArchive: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Phase 1: 0s ~ 43.8s (frames 0..1314) -> Payment 6-node approval review + 3 checks + temp advance + pending payment
  // Phase 2: 43.8s ~ 55.3s (frames 1314..1660) -> Effective contract detail header PDF & ZIP buttons
  const showZipStage = frame >= 1314;

  const panelEnter = spring({
    frame: Math.max(0, frame - 12),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const subCardMode: "none" | "checks" | "temp_advance" | "pending_pay" =
    frame < 350 ? "none" : frame < 738 ? "checks" : frame < 1104 ? "temp_advance" : "pending_pay";

  const subCardEnterFrame =
    subCardMode === "checks" ? 350 : subCardMode === "temp_advance" ? 738 : 1104;
  const subCardSpring = spring({
    frame: Math.max(0, frame - subCardEnterFrame),
    fps,
    config: { damping: 16, stiffness: 135 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="主管审" chapterTag="第 8 章 · 主管第 4 节点与归档下载" />

      {/* Phase 1: Real Director Payment Approval Screenshot + Right-Side 6-Node & Method Panels */}
      {!showZipStage ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch08_director_payment_review.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 50 },
              { frame: 120, zoom: 1.12, focusX: 44, focusY: 75 },
              { frame: 350, zoom: 1.12, focusX: 44, focusY: 75 },
              { frame: 1310, zoom: 1.12, focusX: 44, focusY: 75 },
            ]}
            spotlights={[
              {
                startFrame: 90,
                endFrame: 350,
                x: 17.8,
                y: 34.0,
                w: 17.5,
                h: 3.6,
                color: "#D97706",
              },
              {
                startFrame: 95,
                endFrame: 1314,
                x: 17.8,
                y: 79.8,
                w: 31.5,
                h: 15.6,
                label: "第 4 节点 · 合同部主管把关",
                labelSide: "right",
                color: "#EF4444",
                dimOutside: frame < 350,
              },
            ]}
          />

          {/* Right-hand Studio Container (sits cleanly over right whitespace x=52%~96%) */}
          <div
            style={{
              position: "absolute",
              right: 186,
              top: 100,
              width: 704,
              display: "flex",
              flexDirection: "column",
              gap: 18,
              zIndex: 44,
              opacity: interpolate(panelEnter, [0, 1], [0, 1]),
            }}
          >
            {/* Dynamic 6-Node Serial Approval Chain */}
            <div
              style={{
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 20,
                border: "1.5px solid rgba(245, 158, 11, 0.45)",
                boxShadow: "0 20px 54px rgba(2, 6, 23, 0.56)",
                padding: "20px 24px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>
                  付款 6 节点串行审批链
                </span>
                <span
                  style={{
                    background: "#FEF3C7",
                    color: "#92400E",
                    fontSize: 16,
                    fontWeight: 800,
                    padding: "3px 12px",
                    borderRadius: 999,
                  }}
                >
                  合同部主管稳居第 4 节点
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
                {SIX_NODES.map((node, idx) => {
                  const appear = spring({
                    frame: Math.max(0, frame - (18 + idx * 10)),
                    fps,
                    config: { damping: 16, stiffness: 150 },
                  });
                  const pulse =
                    node.current && frame >= 95
                      ? 1 + Math.sin(((frame - 95) / fps) * 4.5) * 0.025
                      : 1;
                  return (
                    <div
                      key={node.num}
                      style={{
                        padding: "11px 13px",
                        borderRadius: 12,
                        background: node.current
                          ? "rgba(239, 68, 68, 0.28)"
                          : node.done
                          ? "rgba(16, 185, 129, 0.16)"
                          : "rgba(255, 255, 255, 0.06)",
                        border: node.current
                          ? "2px solid #EF4444"
                          : node.done
                          ? "1px solid rgba(52, 211, 153, 0.42)"
                          : "1px solid rgba(148, 163, 184, 0.24)",
                        transform: `scale(${interpolate(appear, [0, 1], [0.9, 1]) * pulse})`,
                        opacity: interpolate(appear, [0, 1], [0, 1]),
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                        <span
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: "50%",
                            background: node.current ? "#EF4444" : node.done ? "#10B981" : "#475569",
                            color: "#FFFFFF",
                            fontSize: 14,
                            fontWeight: 800,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {node.num}
                        </span>
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 700,
                            color: node.current ? "#FCA5A5" : node.done ? "#6EE7B7" : "#94A3B8",
                          }}
                        >
                          {node.status}
                        </span>
                      </div>
                      <div style={{ fontSize: 18, fontWeight: 800, color: "#FFFFFF", lineHeight: 1.3 }}>
                        {node.name}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Dynamic Lower Card: Switches cleanly between 主管三查 / 救急暂付款 / 已批待付≠已付款 */}
            {subCardMode === "checks" ? (
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.95)",
                  borderRadius: 20,
                  border: "1.5px solid rgba(96, 165, 250, 0.42)",
                  boxShadow: "0 20px 54px rgba(2, 6, 23, 0.56)",
                  padding: "20px 24px",
                  opacity: interpolate(subCardSpring, [0, 1], [0, 1]),
                  transform: `translateY(${interpolate(subCardSpring, [0, 1], [14, 0])}px)`,
                }}
              >
                <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF", marginBottom: 14 }}>
                  合同部主管付款审核「三查心法」
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                  {THREE_CHECKS.map((chk) => {
                    const active = frame >= chk.activeFrom && frame < chk.activeEnd;
                    const reached = frame >= chk.activeFrom;
                    return (
                      <div
                        key={chk.idx}
                        style={{
                          padding: "13px 16px",
                          borderRadius: 12,
                          background: active
                            ? "rgba(37, 99, 235, 0.34)"
                            : reached
                            ? "rgba(255, 255, 255, 0.08)"
                            : "rgba(255, 255, 255, 0.03)",
                          border: active
                            ? "2px solid #60A5FA"
                            : "1px solid rgba(255, 255, 255, 0.12)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          <span
                            style={{
                              background: active ? "#EF4444" : "#2563EB",
                              color: "#FFFFFF",
                              padding: "2px 10px",
                              borderRadius: 999,
                              fontSize: 16,
                              fontWeight: 800,
                            }}
                          >
                            {chk.idx}
                          </span>
                          <span style={{ fontSize: 20, fontWeight: 800, color: "#FFFFFF" }}>
                            {chk.title}
                          </span>
                        </div>
                        <div style={{ fontSize: 17, color: "#E2E8F0", marginTop: 6, lineHeight: 1.42 }}>
                          {chk.desc}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {subCardMode === "temp_advance" ? (
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 20,
                  border: "2px solid #F59E0B",
                  boxShadow: "0 20px 54px rgba(2, 6, 23, 0.58)",
                  padding: "22px 26px",
                  opacity: interpolate(subCardSpring, [0, 1], [0, 1]),
                  transform: `translateY(${interpolate(subCardSpring, [0, 1], [14, 0])}px)`,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                  <span
                    style={{
                      background: "#FEF3C7",
                      color: "#92400E",
                      fontSize: 16,
                      fontWeight: 800,
                      padding: "4px 12px",
                      borderRadius: 999,
                    }}
                  >
                    急用救急通道
                  </span>
                  <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>
                    待补合同暂付款（严禁造假合同）
                  </span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div
                    style={{
                      padding: "13px 16px",
                      borderRadius: 12,
                      background: "rgba(255, 255, 255, 0.07)",
                      borderLeft: "4px solid #3B82F6",
                    }}
                  >
                    <div style={{ fontSize: 19, fontWeight: 800, color: "#93C5FD" }}>
                      第一步 · 合同员提单
                    </div>
                    <div style={{ fontSize: 18, color: "#E2E8F0", marginTop: 4 }}>
                      合同尚未签完但现场急付 → 进入「财务岗 → 待补合同暂付款」申请
                    </div>
                  </div>
                  <div
                    style={{
                      padding: "13px 16px",
                      borderRadius: 12,
                      background:
                        frame >= 985 ? "rgba(16, 185, 129, 0.24)" : "rgba(255, 255, 255, 0.07)",
                      borderLeft: "4px solid #10B981",
                      border: frame >= 985 ? "1.5px solid #34D399" : undefined,
                    }}
                  >
                    <div style={{ fontSize: 19, fontWeight: 800, color: "#6EE7B7" }}>
                      第二步 · 表内合同生效后一键绑定核销
                    </div>
                    <div style={{ fontSize: 18, color: "#FFFFFF", marginTop: 4 }}>
                      由合同部主管或财务主管绑定生效表内合同，自动平滑转为合同预付款
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {subCardMode === "pending_pay" ? (
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 20,
                  border: "2.5px solid #EF4444",
                  boxShadow: "0 20px 54px rgba(239, 68, 68, 0.34)",
                  padding: "24px 26px",
                  opacity: interpolate(subCardSpring, [0, 1], [0, 1]),
                  transform: `translateY(${interpolate(subCardSpring, [0, 1], [14, 0])}px)`,
                }}
              >
                <div style={{ fontSize: 25, fontWeight: 800, color: "#FCA5A5", marginBottom: 16 }}>
                  核心财务边界：审批通过 ≠ 已付款
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr auto 1fr",
                    alignItems: "center",
                    gap: 14,
                  }}
                >
                  <div
                    style={{
                      padding: "16px 18px",
                      borderRadius: 14,
                      background: "rgba(245, 158, 11, 0.20)",
                      border: "1.5px solid #FBBF24",
                      textAlign: "center",
                    }}
                  >
                    <div style={{ fontSize: 22, fontWeight: 800, color: "#FCD34D" }}>
                      已批待付
                    </div>
                    <div style={{ fontSize: 17, color: "#E2E8F0", marginTop: 6 }}>
                      6 节点审批全部通过
                    </div>
                  </div>
                  <div style={{ fontSize: 28, fontWeight: 800, color: "#93C5FD" }}>→</div>
                  <div
                    style={{
                      padding: "16px 18px",
                      borderRadius: 14,
                      background: "rgba(16, 185, 129, 0.22)",
                      border: "1.5px solid #34D399",
                      textAlign: "center",
                    }}
                  >
                    <div style={{ fontSize: 22, fontWeight: 800, color: "#6EE7B7" }}>
                      真正完结
                    </div>
                    <div style={{ fontSize: 17, color: "#E2E8F0", marginTop: 6 }}>
                      财务/出纳实付 + 上传凭证
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      {/* Phase 2: Real Effective Contract Header — PDF & One-Click ZIP Archive Download (43.8s ~ 55.3s) */}
      {showZipStage ? (
        <UiShowcaseStage
          screenshotFile="ch05_effective_contract_header_zip.png"
          fadeInFrames={10}
          camera={[
            { frame: 1314, zoom: 1.0, focusX: 54, focusY: 22 },
            { frame: 1365, zoom: 1.2, focusX: 64, focusY: 18 },
            { frame: 1525, zoom: 1.24, focusX: 68, focusY: 18 },
          ]}
          spotlights={[
            {
              startFrame: 1330,
              endFrame: 1515,
              x: 50.4,
              y: 10.2,
              w: 11.6,
              h: 4.3,
              label: "免密一键下载审批单 PDF",
              labelSide: "bottom",
              color: "#2563EB",
              dimOutside: true,
            },
            {
              startFrame: 1516,
              endFrame: 1660,
              x: 68.9,
              y: 10.2,
              w: 12.8,
              h: 4.3,
              label: "整套正文 / 双签件 / 审批单打包带走",
              labelSide: "bottom",
              color: "#059669",
              dimOutside: true,
            },
          ]}
          cursor={[
            { frame: 1370, x: 48.0, y: 18.0 },
            { frame: 1445, x: 56.2, y: 12.3, click: true },
            { frame: 1545, x: 75.3, y: 12.3, click: true },
          ]}
          magnifiers={[
            {
              startFrame: 1360,
              endFrame: 1660,
              targetX: 65.4,
              targetY: 12.3,
              boxX: 400,
              boxY: 420,
              boxW: 780,
              boxH: 205,
              zoom: 1.5,
              title: "高清放大 · 表内已生效合同顶部归档下载按钮",
            },
          ]}
        />
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
