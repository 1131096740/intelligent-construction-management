import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 5.45,
    line1: "最后看页签 3：业主主合同登记与补充协议",
  },
  {
    startSec: 5.55,
    endSec: 12.25,
    line1: "点「登记业主主合同」，乙方施工企业「华筑建工」自动带出并锁定",
  },
  {
    startSec: 12.35,
    endSec: 15.8,
    line1: "甲方填写业主单位「星海高新开发建设有限公司」",
  },
  {
    startSec: 15.95,
    endSec: 20.15,
    line1: "合同编号按纸面手填：YZ-2026-001",
  },
  {
    startSec: 20.4,
    endSec: 25.5,
    line1: "计价方式统一四选一：固定总价直接填 1,850 万元",
  },
  {
    startSec: 25.6,
    endSec: 32.0,
    line1: "按实结算选「无固定总价（按实结算）」",
    line2: "也可选填「预估参考总额」",
  },
  {
    startSec: 32.1,
    endSec: 35.5,
    line1: "方便系统实时测算下游超额预警线",
  },
  {
    startSec: 35.65,
    endSec: 39.6,
    line1: "传完已签扫描件 → 合同员点「保存提交待确认」",
  },
  {
    startSec: 39.65,
    endSec: 43.55,
    line1: "主管审核前若填错，合同员可自行「撤回」修改",
  },
  {
    startSec: 43.75,
    endSec: 48.05,
    line1: "合同部主管可操作：确认生效、退回或受控作废",
  },
  {
    startSec: 48.1,
    endSec: 54.85,
    line1: "主管亲自录入可勾选「一步自确认生效」",
    line2: "输入登录密码立等生效",
  },
  {
    startSec: 55.0,
    endSec: 60.35,
    line1: "总包发生增减项 → 在已生效的这条记录上点「登记补充协议」",
  },
  {
    startSec: 60.4,
    endSec: 65.45,
    line1: "示范：加签 120 万元增项补充协议（YZ-2026-001-B1）",
  },
  {
    startSec: 65.65,
    endSec: 72.1,
    line1: "有效总包额立刻刷新到 1,970 万元",
    line2: "下游超额预警基准同步更新",
  },
  {
    startSec: 72.2,
    endSec: 80.7,
    line1: "已签补录与业主主合同台账就讲到这里",
    line2: "下一章进入：合同变更、已签补充协议、税务维护与模板库",
  },
];

export const Scene03: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const isOutro = frame >= 2166;

  const amountCardEnter = spring({
    frame: Math.max(0, frame - 612),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const workflowCardEnter = spring({
    frame: Math.max(0, frame - 1068),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const mathBadgeEnter = spring({
    frame: Math.max(0, frame - 1968),
    fps,
    config: { damping: 15, stiffness: 140 },
  });

  const outroEnter = spring({
    frame: Math.max(0, frame - 2166),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 4 章 · 业主主合同与收官" />

      {/* 阶段 1～4：页签 3 业主主合同实景演示 (0s ~ 69.17s) */}
      {!isOutro ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch04_owner_contract_and_supplement.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.18, focusX: 56, focusY: 48 },
              { frame: 160, zoom: 1.24, focusX: 58, focusY: 48 },
              { frame: 195, zoom: 1.38, focusX: 38, focusY: 66 },
              { frame: 368, zoom: 1.38, focusX: 38, focusY: 66 },
              { frame: 405, zoom: 1.38, focusX: 40, focusY: 75 },
              { frame: 608, zoom: 1.38, focusX: 40, focusY: 75 },
              { frame: 645, zoom: 1.14, focusX: 56, focusY: 72 },
              { frame: 1646, zoom: 1.14, focusX: 56, focusY: 72 },
              { frame: 1686, zoom: 1.34, focusX: 50, focusY: 86 },
              { frame: 1961, zoom: 1.36, focusX: 52, focusY: 86 },
              { frame: 2001, zoom: 1.4, focusX: 70, focusY: 78 },
              { frame: 2166, zoom: 1.4, focusX: 70, focusY: 78 },
            ]}
            spotlights={[
              // 0 ~ 166: 页签 3
              {
                startFrame: 12,
                endFrame: 166,
                x: 52.0,
                y: 45.2,
                w: 23.0,
                h: 4.9,
                label: "页签 3：业主主合同登记与补充协议",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
              // 167 ~ 368: 乙方施工企业自动带出锁定
              {
                startFrame: 167,
                endFrame: 368,
                x: 19.0,
                y: 60.4,
                w: 23.8,
                h: 7.2,
                label: "乙方施工企业自动带出并锁定",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 225,
                endFrame: 368,
                x: 57.2,
                y: 73.2,
                w: 11.8,
                h: 5.0,
                color: "#2563EB",
                dimOutside: false,
              },
              // 369 ~ 478: 甲方业主单位
              {
                startFrame: 369,
                endFrame: 478,
                x: 44.0,
                y: 73.2,
                w: 12.8,
                h: 5.0,
                label: "甲方填业主单位",
                labelSide: "top",
                color: "#7C3AED",
                dimOutside: true,
              },
              // 479 ~ 610: 纸面合同编号 YZ-2026-001
              {
                startFrame: 479,
                endFrame: 610,
                x: 19.2,
                y: 73.2,
                w: 10.6,
                h: 4.8,
                label: "纸面编号手填：YZ-2026-001",
                labelSide: "top",
                color: "#EF4444",
                dimOutside: true,
              },
              // 612 ~ 1066: 当前有效总额列（配合上方计价方式卡）
              {
                startFrame: 612,
                endFrame: 1066,
                x: 69.8,
                y: 73.2,
                w: 11.8,
                h: 8.8,
                label: "下游超额预警基准额",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: false,
              },
              // 1068 ~ 1647: 状态「已生效」
              {
                startFrame: 1068,
                endFrame: 1647,
                x: 90.0,
                y: 73.2,
                w: 5.8,
                h: 4.8,
                label: "复核确认即生效",
                labelSide: "top",
                color: "#059669",
                dimOutside: false,
              },
              // 1648 ~ 1966: 下方 120 万增项补充协议卡片
              {
                startFrame: 1648,
                endFrame: 1966,
                x: 19.0,
                y: 84.0,
                w: 78.5,
                h: 12.2,
                label: "YZ-2026-001-B1 · 增项 120 万元补充协议",
                labelSide: "top",
                color: "#D97706",
                dimOutside: true,
              },
              // 1967 ~ 2166: 有效总包额实时刷新至 19,700,000.00 元
              {
                startFrame: 1967,
                endFrame: 2166,
                x: 69.8,
                y: 73.2,
                w: 11.8,
                h: 8.8,
                label: "实时刷新至 1,970 万元",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 40, x: 48.0, y: 47.6 },
              { frame: 68, x: 63.5, y: 47.6, click: true },
              { frame: 490, x: 24.5, y: 75.5 },
              { frame: 610, x: 24.5, y: 75.5 },
              { frame: 625, x: 95.0, y: 92.0 },
              { frame: 1640, x: 95.0, y: 92.0 },
              { frame: 1680, x: 96.8, y: 75.5, click: true },
            ]}
            magnifiers={[
              {
                startFrame: 1976,
                endFrame: 2166,
                targetX: 74.2,
                targetY: 77.6,
                boxX: 215,
                boxY: 360,
                boxW: 455,
                boxH: 250,
                zoom: 2.15,
                title: "高清放大 · 有效总包额含增项实时刷新",
              },
            ]}
          />

          {/* 阶段 1d：手填纸面编号提醒 */}
          {frame >= 480 && frame < 610 ? (
            <CalloutCard
              title="编号规则"
              text="业主主合同编号（如 YZ-2026-001）按实际纸面总包合同手工填写，不自动占用表内 HT- 序号。"
              tone="red"
              placement={{ bottom: 140, right: 205, maxWidth: 540 }}
              enterFrame={480}
            />
          ) : null}

          {/* 阶段 2：计价方式四选一双卡说明（上半区不遮挡表格） */}
          {frame >= 612 && frame < 1068 ? (
            <div
              style={{
                position: "absolute",
                top: 96,
                left: 260,
                right: 260,
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 22,
                zIndex: 46,
                opacity: interpolate(amountCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(amountCardEnter, [0, 1], [-14, 0])}px)`,
              }}
            >
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 18,
                  padding: "20px 24px",
                  border:
                    frame < 768
                      ? "2px solid #60A5FA"
                      : "1px solid rgba(148, 163, 184, 0.28)",
                  boxShadow:
                    frame < 768
                      ? "0 20px 48px rgba(37, 99, 235, 0.45)"
                      : "0 16px 36px rgba(2, 6, 23, 0.50)",
                }}
              >
                <div style={{ fontSize: 17, fontWeight: 800, color: "#93C5FD", marginBottom: 6 }}>
                  计价方式四选一 · 固定总价 / 单价 / 暂定总价
                </div>
                <div style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF", marginBottom: 8 }}>
                  直接填入总包合同金额（如 1,850 万元）
                </div>
                <div style={{ fontSize: 18, color: "#CBD5E1", lineHeight: 1.48 }}>
                  生效后直接作为项目有效总包额与下游超额风控基线。
                </div>
              </div>

              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 18,
                  padding: "20px 24px",
                  border:
                    frame >= 768
                      ? "2px solid #34D399"
                      : "1px solid rgba(148, 163, 184, 0.28)",
                  boxShadow:
                    frame >= 768
                      ? "0 20px 48px rgba(16, 185, 129, 0.42)"
                      : "0 16px 36px rgba(2, 6, 23, 0.50)",
                }}
              >
                <div style={{ fontSize: 17, fontWeight: 800, color: "#6EE7B7", marginBottom: 6 }}>
                  计价方式四选一 · 无固定总价（按实结算）
                </div>
                <div style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF", marginBottom: 8 }}>
                  可选填「预估参考总额」
                </div>
                <div style={{ fontSize: 18, color: "#CBD5E1", lineHeight: 1.48 }}>
                  系统据此测算下游累计超额预警线，无固定总价同样不失控。
                </div>
              </div>
            </div>
          ) : null}

          {/* 阶段 3：双人分工流转卡（专员提交撤回 / 主管确认退回作废与一步自认） */}
          {frame >= 1068 && frame < 1648 ? (
            <div
              style={{
                position: "absolute",
                top: 96,
                left: 240,
                right: 240,
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 24,
                zIndex: 46,
                opacity: interpolate(workflowCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(workflowCardEnter, [0, 1], [-14, 0])}px)`,
              }}
            >
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 18,
                  padding: "22px 26px",
                  borderTop: "4px solid #3B82F6",
                  borderRight:
                    frame < 1311
                      ? "2px solid #60A5FA"
                      : "1px solid rgba(148, 163, 184, 0.25)",
                  borderBottom:
                    frame < 1311
                      ? "2px solid #60A5FA"
                      : "1px solid rgba(148, 163, 184, 0.25)",
                  borderLeft:
                    frame < 1311
                      ? "2px solid #60A5FA"
                      : "1px solid rgba(148, 163, 184, 0.25)",
                  boxShadow:
                    frame < 1311
                      ? "0 20px 48px rgba(37, 99, 235, 0.45)"
                      : "0 14px 32px rgba(2, 6, 23, 0.50)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <span
                    style={{
                      background: "#DBEAFE",
                      color: "#1E40AF",
                      fontSize: 16,
                      fontWeight: 800,
                      padding: "3px 10px",
                      borderRadius: 999,
                    }}
                  >
                    专员做
                  </span>
                  <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>
                    提交待确认与审核前撤回
                  </span>
                </div>
                <div style={{ fontSize: 19, color: "#E2E8F0", lineHeight: 1.55 }}>
                  1. 上传已签扫描件 → 点「保存提交待确认」
                  <br />
                  2. 主管复核前发现填错 → 专员可自行点「撤回」修改
                </div>
              </div>

              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 18,
                  padding: "22px 26px",
                  borderTop: "4px solid #F59E0B",
                  borderRight:
                    frame >= 1311
                      ? "2px solid #FBBF24"
                      : "1px solid rgba(148, 163, 184, 0.25)",
                  borderBottom:
                    frame >= 1311
                      ? "2px solid #FBBF24"
                      : "1px solid rgba(148, 163, 184, 0.25)",
                  borderLeft:
                    frame >= 1311
                      ? "2px solid #FBBF24"
                      : "1px solid rgba(148, 163, 184, 0.25)",
                  boxShadow:
                    frame >= 1311
                      ? "0 20px 48px rgba(245, 158, 11, 0.42)"
                      : "0 14px 32px rgba(2, 6, 23, 0.50)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                  <span
                    style={{
                      background: "#FEF3C7",
                      color: "#92400E",
                      fontSize: 16,
                      fontWeight: 800,
                      padding: "3px 10px",
                      borderRadius: 999,
                    }}
                  >
                    主管审
                  </span>
                  <span style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>
                    常规复核与一步自确认生效
                  </span>
                </div>
                <div style={{ fontSize: 19, color: "#E2E8F0", lineHeight: 1.55 }}>
                  1. 复核专员单据：确认生效 / 退回 / 受控作废
                  <br />
                  2. 主管亲自录入：勾选「一步自确认生效」+ 输密码立等生效
                </div>
              </div>
            </div>
          ) : null}

          {/* 阶段 4b：有效总包额实时刷新算式徽章 */}
          {frame >= 1968 ? (
            <div
              style={{
                position: "absolute",
                top: 96,
                left: 205,
                width: 720,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 18,
                border: "2px solid #10B981",
                boxShadow: "0 22px 54px rgba(5, 150, 105, 0.45)",
                padding: "20px 26px",
                zIndex: 48,
                opacity: interpolate(mathBadgeEnter, [0, 1], [0, 1]),
                transform: `scale(${interpolate(mathBadgeEnter, [0, 1], [0.94, 1])})`,
              }}
            >
              <div style={{ fontSize: 17, fontWeight: 800, color: "#6EE7B7", marginBottom: 8 }}>
                补充协议生效 · 预警基准实时联动
              </div>
              <div style={{ fontSize: 27, fontWeight: 800, color: "#FFFFFF", marginBottom: 6 }}>
                1,850 万 ＋ 120 万增项 ＝ 1,970 万元
              </div>
              <div style={{ fontSize: 18, color: "#E2E8F0" }}>
                有效总包额与下游累计超额风控基线自动同步刷新，全程留痕可查。
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 阶段 5：第 4 章要点回顾与第 5 章预告收官卡 (69.17s ~ 80.80s) */}
      {isOutro ? (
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
              第 4 章要点回顾
            </div>
            <div style={{ fontSize: 46, fontWeight: 800, color: "#FFFFFF", marginBottom: 30 }}>
              已签合同补录与业主主合同台账
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 22,
                marginBottom: 34,
              }}
            >
              {[
                {
                  title: "守住专页前提与隔离",
                  desc: "仅限线下已签且无历史结收付款；表外、对上、业主主合同三页签物理分区，绝不混录",
                  color: "#3B82F6",
                },
                {
                  title: "追加留痕与密码冻结",
                  desc: "表外提交即自动建合作单位；主管输密码冻结且不可删除，表外走更正反向，对上调额禁自审",
                  color: "#F59E0B",
                },
                {
                  title: "把牢总包预警基准线",
                  desc: "自动锁定乙方施工企业、纸面手填编号、支持暂估与一步自认；补签协议实时刷新有效总额",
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
                下一章预告：第 5 章 · 合同变更、已签补充协议、税务完工与模板库
              </div>
              <div style={{ fontSize: 21, fontWeight: 700, color: "#93C5FD" }}>
                正式变更 · 补签直录 · 税务与模板
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
