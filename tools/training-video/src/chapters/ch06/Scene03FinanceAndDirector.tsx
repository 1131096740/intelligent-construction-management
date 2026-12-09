import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { COLORS, FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.35,
    endSec: 6.0,
    line1: "进入第 2 步：专员点击「推送财务核对」",
    line2: "单据立刻流转到会计或财务主管手里",
  },
  {
    startSec: 6.1,
    endSec: 11.75,
    line1: "记住推送财务后不可主动撤回",
    line2: "填错了请财务或主管点「退回修改」重改即可",
  },
  {
    startSec: 12.05,
    endSec: 16.65,
    line1: "财务核对或补填历史期初后",
    line2: "确认期初金额并转交合同部主管",
  },
  {
    startSec: 17.05,
    endSec: 23.25,
    line1: "主管在「首页 → 待我处理」核验扫描件和期初数",
    line2: "点击「复核通过并归档」",
  },
  {
    startSec: 23.4,
    endSec: 26.55,
    line1: "合同立刻「已归档生效」，并打上「历史接管」标签",
  },
  {
    startSec: 26.75,
    endSec: 34.9,
    line1: "未填纸面编号时：对上自动生成 DS- 编号",
    line2: "表内和表外默认生成 HT- 编号",
  },
  {
    startSec: 35.05,
    endSec: 38.9,
    line1: "所以表外老合同建议在第 1 步直接手填纸面编号",
  },
  {
    startSec: 39.15,
    endSec: 45.85,
    line1: "对上接管归档后严格隔离：不计下游成本、不建下游档案",
    line2: "严禁对外发起付款",
  },
  {
    startSec: 46.05,
    endSec: 53.2,
    line1: "历史合同接管全流程就理顺了",
    line2: "下一章进入结算工作台，实操「已签结算登记」",
  },
];

export const Scene03FinanceAndDirector: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const isOutro = frame >= 1375; // 45.83s ~ 55.63s (9.8s recap & Chapter 7 teaser)
  const currentRole = isOutro ? "全员" : frame < 508 ? "财务核对" : "主管审";

  const outroEnter = spring({
    frame: Math.max(0, frame - 1375),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  const codeCardEnter = spring({
    frame: Math.max(0, frame - 805),
    fps,
    config: { damping: 16, stiffness: 135 },
  });

  const isolationEnter = spring({
    frame: Math.max(0, frame - 1175),
    fps,
    config: { damping: 16, stiffness: 135 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge
        roleBadge={currentRole}
        chapterTag={isOutro ? "第 6 章 · 要点回顾与预告" : "第 6 章 · 第 2 步核对与归档"}
      />

      {/* Phase 1: Real Step 2 Finance Confirmed & Director Archive Page (0s ~ 45.83s) */}
      {!isOutro ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch06_takeover_step2_finance_director.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 34 },
              { frame: 45, zoom: 1.02, focusX: 54, focusY: 26 },
              { frame: 185, zoom: 1.24, focusX: 74, focusY: 16 },
              { frame: 355, zoom: 1.12, focusX: 54, focusY: 28 },
              { frame: 510, zoom: 1.08, focusX: 55, focusY: 48 },
              { frame: 635, zoom: 1.24, focusX: 76, focusY: 16 },
              { frame: 800, zoom: 1.16, focusX: 42, focusY: 78 },
              { frame: 1170, zoom: 1.14, focusX: 55, focusY: 34 },
            ]}
            spotlights={[
              // 1a: Step 2 active pill (0s ~ 6.0s)
              {
                startFrame: 12,
                endFrame: 180,
                x: 35.6,
                y: 15.3,
                w: 14.5,
                h: 3.6,
                label: "第 2 步：财务核对期初与主管归档",
                labelSide: "right",
                color: COLORS.brandBlueLight,
              },
              // 1b: 退回修改 button (6.0s ~ 11.8s)
              {
                startFrame: 182,
                endFrame: 354,
                x: 81.9,
                y: 9.9,
                w: 6.1,
                h: 3.5,
                label: "有误由财务/主管点「退回修改」",
                labelSide: "left",
                color: COLORS.accentRed,
                dimOutside: true,
              },
              // 1c: Green Finance Confirmed Banner (11.8s ~ 16.9s)
              {
                startFrame: 356,
                endFrame: 507,
                x: 16.5,
                y: 22.3,
                w: 82.3,
                h: 6.2,
                label: "财务核对补填期初 → 转交合同部主管",
                labelSide: "top",
                color: COLORS.accentGreen,
                dimOutside: true,
              },
              // 1d-1: Pre-archive 3 green checklist items (16.9s ~ 21.1s)
              {
                startFrame: 508,
                endFrame: 634,
                x: 16.5,
                y: 46.5,
                w: 82.3,
                h: 17.8,
                label: "主管逐项核验信息、扫描件与期初金额",
                labelSide: "top",
                color: COLORS.brandBlue,
                dimOutside: true,
              },
              // 1d-2: 复核通过并归档 button (21.1s ~ 26.6s)
              {
                startFrame: 635,
                endFrame: 799,
                x: 88.6,
                y: 9.9,
                w: 9.0,
                h: 3.5,
                label: "点击「复核通过并归档」立即生效",
                labelSide: "left",
                color: COLORS.accentGreen,
                dimOutside: true,
              },
              // 1e: 原合同编号 auto assignment field (26.6s ~ 39.0s)
              {
                startFrame: 800,
                endFrame: 1169,
                x: 17.2,
                y: 79.1,
                w: 21.5,
                h: 6.9,
                label: "留空时按合同口径自动分配编号",
                labelSide: "top",
                color: COLORS.accentAmber,
                dimOutside: true,
              },
              // 1f: Blue Upward Isolation Banner (39.0s ~ 45.8s)
              {
                startFrame: 1170,
                endFrame: 1375,
                x: 16.5,
                y: 30.0,
                w: 82.3,
                h: 8.3,
                label: "对上历史接管硬性隔离红线",
                labelSide: "bottom",
                color: COLORS.accentRed,
                dimOutside: true,
              },
            ]}
            cursor={
              frame >= 188 && frame < 350
                ? [
                    { frame: 188, x: 75.0, y: 18.0 },
                    { frame: 220, x: 85.0, y: 11.6 },
                  ]
                : frame >= 635 && frame < 740
                ? [
                    { frame: 635, x: 85.0, y: 11.6 },
                    { frame: 655, x: 93.1, y: 11.6, click: true },
                  ]
                : []
            }
          />

          {/* Beat 1a: Push-to-Finance Callout */}
          {frame >= 18 && frame < 180 ? (
            <CalloutCard
              title="第 2 步接力"
              text="专员点「推送财务核对」后，单据进入「待财务核对」，交由会计或财务主管核验期初。"
              tone="blue"
              placement={{ bottom: 136, right: 210, maxWidth: 540 }}
              enterFrame={18}
            />
          ) : null}

          {/* Beat 1b: Cannot Withdraw Callout */}
          {frame >= 185 && frame < 354 ? (
            <CalloutCard
              title="推送后不可主动撤回"
              text="单据推送财务后不可主动撤回；如填错或期初不符，由财务或主管点「退回修改」退回经办人重改。"
              tone="red"
              placement={{ bottom: 136, right: 210, maxWidth: 560 }}
              enterFrame={185}
            />
          ) : null}

          {/* Beat 1d: Archived with 历史接管 source tag */}
          {frame >= 670 && frame < 799 ? (
            <CalloutCard
              title="归档生效 · 来源留痕"
              text="主管在「首页 → 待我处理」点击「复核通过并归档」，合同立刻生效并打上「历史接管」来源标签。"
              tone="green"
              placement={{ bottom: 136, right: 210, maxWidth: 560 }}
              enterFrame={670}
            />
          ) : null}

          {/* Beat 1e: Numbering Tip Card (upper-right, well above 原合同编号 at y: 79%) */}
          {frame >= 805 && frame < 1169 ? (
            <div
              style={{
                position: "absolute",
                top: 116,
                right: 210,
                width: 640,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 20,
                border: "1.5px solid rgba(245, 158, 11, 0.50)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
                padding: "22px 26px",
                zIndex: 46,
                opacity: interpolate(codeCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(codeCardEnter, [0, 1], [14, 0])}px)`,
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
                  编号提醒
                </span>
                <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
                  留空自动编号与表外手填建议
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 14 }}>
                <div
                  style={{
                    padding: "12px 16px",
                    borderRadius: 12,
                    background:
                      frame >= 880 && frame < 955
                        ? "rgba(124, 58, 237, 0.32)"
                        : "rgba(255, 255, 255, 0.06)",
                    border:
                      frame >= 880 && frame < 955
                        ? "1.5px solid #C4B5FD"
                        : "1px solid rgba(255, 255, 255, 0.14)",
                  }}
                >
                  <div style={{ fontSize: 17, color: "#DDD6FE", fontWeight: 700 }}>对上接管留空</div>
                  <div style={{ fontSize: 22, color: "#FFFFFF", fontWeight: 800, marginTop: 4 }}>
                    自动生成 DS- 编号
                  </div>
                </div>
                <div
                  style={{
                    padding: "12px 16px",
                    borderRadius: 12,
                    background:
                      frame >= 955 && frame < 1045
                        ? "rgba(37, 99, 235, 0.32)"
                        : "rgba(255, 255, 255, 0.06)",
                    border:
                      frame >= 955 && frame < 1045
                        ? "1.5px solid #60A5FA"
                        : "1px solid rgba(255, 255, 255, 0.14)",
                  }}
                >
                  <div style={{ fontSize: 17, color: "#93C5FD", fontWeight: 700 }}>表内 / 表外留空</div>
                  <div style={{ fontSize: 22, color: "#FFFFFF", fontWeight: 800, marginTop: 4 }}>
                    默认生成 HT- 编号
                  </div>
                </div>
              </div>

              <div
                style={{
                  padding: "12px 16px",
                  borderRadius: 12,
                  background:
                    frame >= 1045
                      ? "rgba(245, 158, 11, 0.28)"
                      : "rgba(245, 158, 11, 0.12)",
                  border: "1.5px solid #FBBF24",
                  fontSize: 20,
                  fontWeight: 700,
                  color: "#FEF3C7",
                  lineHeight: 1.45,
                }}
              >
                建议：表外老合同已有纸面编号的，第 1 步直接手填纸面编号，台账检索更清晰。
              </div>
            </div>
          ) : null}

          {/* Beat 1f: Upward Strict Isolation Three-Redline Bar */}
          {frame >= 1175 ? (
            <div
              style={{
                position: "absolute",
                left: 220,
                right: 220,
                bottom: 138,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 20,
                border: "2px solid rgba(239, 68, 68, 0.65)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.62)",
                padding: "20px 28px 22px",
                zIndex: 46,
                opacity: interpolate(isolationEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(isolationEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div style={{ fontSize: 23, fontWeight: 800, color: "#FCA5A5", marginBottom: 14 }}>
                对上合同（DS-）历史接管归档后三大严格隔离红线
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 18 }}>
                {[
                  {
                    text: "✕ 不计入项目下游成本",
                    sub: "单独落入对上合同台账小计",
                    active: frame >= 1250 && frame < 1295,
                  },
                  {
                    text: "✕ 不建下游合作单位档案",
                    sub: "施工企业与我方绝不混入下游库",
                    active: frame >= 1295 && frame < 1330,
                  },
                  {
                    text: "✕ 严禁对外发起付款",
                    sub: "系统底线拦截，杜绝误付",
                    active: frame >= 1330,
                  },
                ].map((item) => (
                  <div
                    key={item.text}
                    style={{
                      padding: "14px 18px",
                      borderRadius: 14,
                      background: item.active
                        ? "rgba(220, 38, 38, 0.34)"
                        : "rgba(239, 68, 68, 0.14)",
                      border: item.active
                        ? "2px solid #F87171"
                        : "1px solid rgba(248, 113, 113, 0.38)",
                    }}
                  >
                    <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF" }}>{item.text}</div>
                    <div style={{ fontSize: 17, color: "#FECACA", marginTop: 4 }}>{item.sub}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Phase 2: Chapter 6 Recap & Chapter 7 Teaser Card (45.83s ~ 55.63s) */}
      {isOutro ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 74,
          }}
        >
          <div
            style={{
              width: 1480,
              padding: "48px 62px",
              borderRadius: 26,
              background: "rgba(15, 29, 54, 0.95)",
              border: "1.5px solid rgba(96, 165, 250, 0.34)",
              boxShadow: "0 30px 76px rgba(2, 6, 23, 0.62)",
              transform: `scale(${interpolate(outroEnter, [0, 1], [0.94, 1])})`,
              opacity: interpolate(outroEnter, [0, 1], [0, 1]),
            }}
          >
            <div style={{ fontSize: 22, fontWeight: 700, color: "#6EE7B7", marginBottom: 10 }}>
              第 6 章要点回顾
            </div>
            <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF", marginBottom: 28 }}>
              历史合同接管（表内 / 表外 / 对上全打通）
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 22,
                marginBottom: 32,
              }}
            >
              {[
                {
                  title: "三类全打通 · 极简两步",
                  desc: "老项目带历史结收付款及已签老表内合同，统一「专员录入 → 财务核期初 → 主管归档」",
                  color: "#3B82F6",
                },
                {
                  title: "第 1 步细节与留空兜底",
                  desc: "支持无固定总价、必传 1～20 份扫描件；对上填「历史已收」；期初不准可留空交财务补填",
                  color: "#F59E0B",
                },
                {
                  title: "第 2 步核对与隔离红线",
                  desc: "推送财务后不可撤回（有误退回修改）；表外建议手填纸面编号；对上接管严禁对外付款",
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
                  <div style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF", marginBottom: 10 }}>
                    {box.title}
                  </div>
                  <div style={{ fontSize: 19, color: "#CBD5E1", lineHeight: 1.52 }}>{box.desc}</div>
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
                下一章预告：第 7 章 · 结算工作台：已签结算登记与归档生效
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, color: "#93C5FD" }}>
                认准唯一主入口 → 负数冲减与防重 → 结算台账
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
