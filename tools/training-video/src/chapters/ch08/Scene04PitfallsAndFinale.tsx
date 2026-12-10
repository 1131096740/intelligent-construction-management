import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { COLORS, FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 2.85,
    line1: "最后把四大高频踩坑收个口",
  },
  {
    startSec: 2.95,
    endSec: 7.55,
    line1: "避坑一：别把业主主合同录成对上合同",
    line2: "认准签字双方，严禁混用口径",
  },
  {
    startSec: 7.65,
    endSec: 13.45,
    line1: "避坑二：合同未归档生效建不了结算",
    line2: "归档别拿草稿或乙方单方盖章件充数",
  },
  {
    startSec: 13.7,
    endSec: 19.05,
    line1: "避坑三：无固定总价别填零元",
    line2: "需要预付先写清「预付款固定上限」",
  },
  {
    startSec: 19.15,
    endSec: 26.25,
    line1: "避坑四：老合同带历史结算或收付款",
    line2: "一律走「历史合同接管」让财务核对期初",
  },
  {
    startSec: 26.45,
    endSec: 31.65,
    line1: "实战口诀一：未签送审、已签补录、带历史走接管",
  },
  {
    startSec: 31.75,
    endSec: 34.15,
    line1: "实战口诀二：先归档生效、再结算入账、后申请付款",
  },
  {
    startSec: 34.3,
    endSec: 38.65,
    line1: "实战口诀三：表外拦出纳、对上禁付款、业主主合同做基准",
  },
  {
    startSec: 38.9,
    endSec: 48.0,
    line1: "完整「高频避坑与补救速查表」及「一页岗位速查卡」",
    line2: "都在配套 PDF 实战手册最后两页，随时打印贴工位查阅",
  },
  {
    startSec: 48.1,
    endSec: 54.05,
    line1: "《建工智管 · 合同部实战操作课》圆满结课",
    line2: "祝大家工作顺利，咱们下期见！",
  },
];

const PITFALLS = [
  {
    num: "避坑一",
    title: "严禁把业主主合同录成对上合同",
    wrong: "误录进对上页签导致口径错乱",
    right: "认准双方：业主 ↔ 施工企业走「业主主合同」；施工企业 ↔ 我方走「对上合同」",
    color: "#DC2626",
    activeStart: 88,
    activeEnd: 228,
  },
  {
    num: "避坑二",
    title: "未归档生效建不了结算，拒收单方件",
    wrong: "未生效先找结算、或复用草稿/乙方单方盖章件",
    right: "用印后扫描双方盖章纸面原件上传，经主管确认归档生效后再录已签结算",
    color: "#D97706",
    activeStart: 228,
    activeEnd: 408,
  },
  {
    num: "避坑三",
    title: "无固定总价绝不填零元，预付先设上限",
    wrong: "敞口合同硬填 ¥0.00 或未设上限直接提预付",
    right: "计价方式选「无固定总价（按实结算）」，合同约定预付时务必填写「预付款固定上限」",
    color: "#2563EB",
    activeStart: 408,
    activeEnd: 573,
  },
  {
    num: "避坑四",
    title: "老合同带历史结付一律走历史接管",
    wrong: "把有历史已结/已付的老合同塞进「已签合同补录」",
    right: "统一走「历史合同接管」入口，经财务核对期初基数再由主管复核归档",
    color: "#7C3AED",
    activeStart: 573,
    activeEnd: 792,
  },
];

const MANTRAS = [
  {
    tag: "口诀一 · 三大入口",
    line: "未签送审 · 已签补录 · 带历史走接管",
    sub: "未签先审点新建送审，已签无历史结付点已签补录，带历史结付或老表内走历史接管",
    color: "#3B82F6",
    activeStart: 792,
    activeEnd: 950,
  },
  {
    tag: "口诀二 · 生效闭环",
    line: "先归档生效 · 再结算入账 · 后申请付款",
    sub: "用印归档生效是结算与付款的硬前提，审批通过仅「已批待付」，实付传凭证才完结",
    color: "#10B981",
    activeStart: 950,
    activeEnd: 1026,
  },
  {
    tag: "口诀三 · 资金边界",
    line: "表外拦出纳 · 对上禁付款 · 业主主合同做基准",
    sub: "四类合同台账物理隔离、付款各走专道，严防错付我方出纳与统计口径混加",
    color: "#F59E0B",
    activeStart: 1026,
    activeEnd: 1165,
  },
];

const COMPLETED_CHAPTERS = [
  "第 1 章 · 菜单与四类全景",
  "第 2 章 · 表内新签与归档",
  "第 3 章 · 表外新签免用印",
  "第 4 章 · 已签补录与主合同",
  "第 5 章 · 变更补充与模板库",
  "第 6 章 · 历史合同接管",
  "第 7 章 · 已签结算登记",
  "第 8 章 · 台账付款与避坑",
];

export const Scene04PitfallsAndFinale: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "pitfalls" | "mantras" | "finale" =
    frame < 792 ? "pitfalls" : frame < 1440 ? "mantras" : "finale";

  const manualEnter = spring({
    frame: Math.max(0, frame - 1165),
    fps,
    config: { damping: 16, stiffness: 135 },
  });

  const finaleEnter = spring({
    frame: Math.max(0, frame - 1440),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="全员" chapterTag="第 8 章 · 高频避坑与结课收官" />

      {/* Phase 1: Four High-Frequency Pitfall Cards (0s ~ 26.4s) */}
      {phase === "pitfalls" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "64px 96px 156px",
          }}
        >
          <div style={{ textAlign: "center", marginBottom: 24 }}>
            <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              合同部四大高频踩坑速记
            </div>
            <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 6 }}>
              守住四条操作底线 · 避免返工与系统拦截
            </div>
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: 1680,
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 24,
            }}
          >
            {PITFALLS.map((p, idx) => {
              const enter = spring({
                frame: Math.max(0, frame - (10 + idx * 7)),
                fps,
                config: { damping: 16, stiffness: 140 },
              });
              const isFocused = frame >= p.activeStart && frame < p.activeEnd;
              const isDimmed = frame >= 88 && !isFocused;

              return (
                <div
                  key={p.num}
                  style={{
                    background: "rgba(255, 255, 255, 0.97)",
                    borderRadius: 20,
                    overflow: "hidden",
                    border: isFocused ? `3.5px solid ${p.color}` : "1.5px solid rgba(255,255,255,0.22)",
                    boxShadow: isFocused
                      ? `0 24px 60px ${p.color}66, 0 0 0 4px rgba(255,255,255,0.32)`
                      : "0 14px 36px rgba(2, 6, 23, 0.38)",
                    transform: `scale(${
                      interpolate(enter, [0, 1], [0.94, 1]) * (isFocused ? 1.022 : isDimmed ? 0.985 : 1)
                    })`,
                    opacity: interpolate(enter, [0, 1], [0, 1]) * (isDimmed ? 0.56 : 1),
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <div
                    style={{
                      background: p.color,
                      padding: "14px 24px",
                      display: "flex",
                      alignItems: "center",
                      gap: 14,
                    }}
                  >
                    <span
                      style={{
                        background: "rgba(255,255,255,0.24)",
                        color: "#FFFFFF",
                        padding: "3px 14px",
                        borderRadius: 999,
                        fontSize: 18,
                        fontWeight: 800,
                      }}
                    >
                      {p.num}
                    </span>
                    <span style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>
                      {p.title}
                    </span>
                  </div>
                  <div style={{ padding: "20px 26px 24px", color: "#0F172A", display: "flex", flexDirection: "column", gap: 14 }}>
                    <div
                      style={{
                        padding: "12px 16px",
                        borderRadius: 12,
                        background: "#FEF2F2",
                        borderLeft: "4px solid #EF4444",
                        fontSize: 19,
                        fontWeight: 700,
                        color: "#991B1B",
                      }}
                    >
                      ✕ 常见误区：{p.wrong}
                    </div>
                    <div
                      style={{
                        padding: "12px 16px",
                        borderRadius: 12,
                        background: "#ECFDF5",
                        borderLeft: "4px solid #10B981",
                        fontSize: 20,
                        fontWeight: 700,
                        color: "#065F46",
                        lineHeight: 1.45,
                      }}
                    >
                      ✓ 正确做法：{p.right}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Phase 2: Three Practical Mantras + Companion PDF Manual Guide (26.4s ~ 48.0s) */}
      {phase === "mantras" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "62px 110px 148px",
          }}
        >
          <div style={{ textAlign: "center", marginBottom: 24 }}>
            <div style={{ fontSize: 44, fontWeight: 800, color: "#FFFFFF", letterSpacing: "0.02em" }}>
              合同部全流程三句实战口诀
            </div>
            <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 600, marginTop: 6 }}>
              日常上岗随口记牢 · 闭环零遗漏
            </div>
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: 1580,
              display: "flex",
              flexDirection: "column",
              gap: 18,
              marginBottom: 24,
            }}
          >
            {MANTRAS.map((m, idx) => {
              const enter = spring({
                frame: Math.max(0, frame - (794 + idx * 14)),
                fps,
                config: { damping: 16, stiffness: 135 },
              });
              const active = frame >= m.activeStart && frame < m.activeEnd;
              const allSteady = frame >= 1165;
              return (
                <div
                  key={m.tag}
                  style={{
                    padding: "20px 30px",
                    borderRadius: 18,
                    background: active
                      ? "rgba(255, 255, 255, 0.98)"
                      : "rgba(15, 29, 54, 0.92)",
                    borderLeft: `8px solid ${m.color}`,
                    borderTop: active ? `2px solid ${m.color}` : "1px solid rgba(148,163,184,0.24)",
                    borderRight: active ? `2px solid ${m.color}` : "1px solid rgba(148,163,184,0.24)",
                    borderBottom: active ? `2px solid ${m.color}` : "1px solid rgba(148,163,184,0.24)",
                    boxShadow: active
                      ? `0 22px 54px ${m.color}55`
                      : "0 14px 36px rgba(2, 6, 23, 0.42)",
                    transform: `translateY(${interpolate(enter, [0, 1], [16, 0])}px) scale(${
                      active ? 1.018 : 1
                    })`,
                    opacity: interpolate(enter, [0, 1], [0, 1]) * (allSteady || active ? 1 : 0.8),
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 28,
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: "inline-block",
                        background: active ? m.color : "rgba(255,255,255,0.10)",
                        color: "#FFFFFF",
                        padding: "4px 14px",
                        borderRadius: 999,
                        fontSize: 17,
                        fontWeight: 800,
                        marginBottom: 8,
                      }}
                    >
                      {m.tag}
                    </div>
                    <div
                      style={{
                        fontSize: 33,
                        fontWeight: 800,
                        color: active ? "#0F172A" : "#FFFFFF",
                        letterSpacing: "0.02em",
                      }}
                    >
                      {m.line}
                    </div>
                    <div
                      style={{
                        fontSize: 19,
                        fontWeight: 600,
                        color: active ? "#334155" : "#CBD5E1",
                        marginTop: 6,
                      }}
                    >
                      {m.sub}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Companion PDF Manual Card (appears at 38.8s) */}
          {frame >= 1165 ? (
            <div
              style={{
                width: "100%",
                maxWidth: 1580,
                padding: "22px 32px",
                borderRadius: 20,
                background: "linear-gradient(135deg, rgba(0, 82, 217, 0.34) 0%, rgba(16, 185, 129, 0.24) 100%)",
                border: "2px solid rgba(96, 165, 250, 0.60)",
                boxShadow: "0 20px 52px rgba(2, 6, 23, 0.55)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 24,
                opacity: interpolate(manualEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(manualEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
                  <span
                    style={{
                      background: "#10B981",
                      color: "#FFFFFF",
                      padding: "4px 14px",
                      borderRadius: 999,
                      fontSize: 17,
                      fontWeight: 800,
                    }}
                  >
                    配套 PDF 实战手册
                  </span>
                  <span style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>
                    《建工智管 · 合同部实战操作指南》最后两页
                  </span>
                </div>
                <div style={{ fontSize: 20, color: "#E2E8F0", fontWeight: 600 }}>
                  收录完整「高频避坑与补救速查表」及「一页岗位速查卡」，建议打印张贴工位随时翻查
                </div>
              </div>
              <div
                style={{
                  padding: "12px 24px",
                  borderRadius: 14,
                  background: "rgba(255,255,255,0.14)",
                  border: "1px solid rgba(255,255,255,0.28)",
                  color: "#FFFFFF",
                  fontSize: 20,
                  fontWeight: 800,
                  whiteSpace: "nowrap",
                }}
              >
                打印贴工位 · 即查即用
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 3: Full-Course Graduation Finale Card (48.0s ~ 56.6s) */}
      {phase === "finale" ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingBottom: 82,
          }}
        >
          <div
            style={{
              width: 1520,
              padding: "52px 66px",
              borderRadius: 28,
              background:
                "linear-gradient(145deg, rgba(16, 33, 62, 0.96) 0%, rgba(10, 22, 43, 0.98) 100%)",
              border: "2px solid rgba(96, 165, 250, 0.42)",
              boxShadow: "0 36px 96px rgba(2, 6, 23, 0.72)",
              transform: `scale(${interpolate(finaleEnter, [0, 1], [0.94, 1])})`,
              opacity: interpolate(finaleEnter, [0, 1], [0, 1]),
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: COLORS.brandBlue,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 26,
                    fontWeight: 800,
                    color: "#FFFFFF",
                    boxShadow: "0 8px 22px rgba(0, 82, 217, 0.50)",
                  }}
                >
                  建
                </div>
                <span
                  style={{
                    padding: "8px 20px",
                    borderRadius: 999,
                    background: "rgba(16, 185, 129, 0.18)",
                    border: "1px solid rgba(52, 211, 153, 0.48)",
                    color: "#6EE7B7",
                    fontSize: 22,
                    fontWeight: 800,
                  }}
                >
                  全套八章 · 圆满结课
                </span>
              </div>
              <div style={{ fontSize: 21, color: "#93C5FD", fontWeight: 700 }}>
                星海科创园综合楼施工项目（JGXM-2026-01）
              </div>
            </div>

            <div
              style={{
                fontSize: 54,
                fontWeight: 800,
                color: "#FFFFFF",
                letterSpacing: "0.02em",
                marginBottom: 14,
              }}
            >
              建工智管 · 合同部实战操作指南
            </div>
            <div style={{ fontSize: 23, color: "#CBD5E1", fontWeight: 600, marginBottom: 30 }}>
              专员做 / 主管审全流程闭环 · 从立项签约到全口径台账与资金风控一次掌握
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, 1fr)",
                gap: 14,
                marginBottom: 32,
              }}
            >
              {COMPLETED_CHAPTERS.map((ch, idx) => {
                const pillEnter = spring({
                  frame: Math.max(0, frame - (1446 + idx * 4)),
                  fps,
                  config: { damping: 16, stiffness: 150 },
                });
                return (
                  <div
                    key={ch}
                    style={{
                      padding: "13px 16px",
                      borderRadius: 12,
                      background:
                        idx === 7
                          ? "rgba(16, 185, 129, 0.24)"
                          : "rgba(255, 255, 255, 0.07)",
                      border:
                        idx === 7
                          ? "1.5px solid #34D399"
                          : "1px solid rgba(255, 255, 255, 0.14)",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      opacity: interpolate(pillEnter, [0, 1], [0, 1]),
                      transform: `translateY(${interpolate(pillEnter, [0, 1], [10, 0])}px)`,
                    }}
                  >
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: "50%",
                        background: "#10B981",
                        color: "#FFFFFF",
                        fontSize: 15,
                        fontWeight: 900,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        flexShrink: 0,
                      }}
                    >
                      ✓
                    </span>
                    <span style={{ fontSize: 18, fontWeight: 700, color: "#FFFFFF" }}>{ch}</span>
                  </div>
                );
              })}
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "18px 28px",
                borderRadius: 14,
                background: "rgba(0, 82, 217, 0.28)",
                border: "1px solid rgba(96, 165, 250, 0.45)",
              }}
            >
              <div style={{ fontSize: 25, fontWeight: 800, color: "#FFFFFF" }}>
                祝大家工作顺顺利利，咱们下期见！
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, color: "#93C5FD" }}>
                配套 PDF 手册 · 随时打印查阅
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
