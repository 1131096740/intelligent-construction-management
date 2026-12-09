import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.35,
    endSec: 5.9,
    line1: "示范案例：润泽机电 68 万元线下已签表外消防分包",
  },
  {
    startSec: 6.2,
    endSec: 10.5,
    line1: "切到页签 1，点右上角「补录已签表外合同」",
  },
  {
    startSec: 10.55,
    endSec: 17.15,
    line1: "选「专业分包合同」，填外部合同编号、相对方润泽机电与签订日期",
  },
  {
    startSec: 17.25,
    endSec: 21.1,
    line1: "「计价方式」统一四选一，按实结算选「无固定总价（按实结算）」",
  },
  {
    startSec: 21.1,
    endSec: 25.4,
    line1: "选书面依据、传已签扫描件 → 点「追加到台账」",
  },
  {
    startSec: 25.5,
    endSec: 31.3,
    line1: "提交瞬间自动建入「合作单位档案」",
    line2: "单据同步进入待确认状态",
  },
  {
    startSec: 31.4,
    endSec: 36.9,
    line1: "页签 2「对上合同补录」同理：点「登记已签线下合同」",
  },
  {
    startSec: 37.0,
    endSec: 43.1,
    line1: "选我方签约主体、写清权利义务摘要、传已签扫描件并提交",
  },
  {
    startSec: 43.3,
    endSec: 48.5,
    line1: "合同部主管点「确认」，输入登录密码完成冻结生效",
  },
  {
    startSec: 48.6,
    endSec: 53.3,
    line1: "铁律：表外与对上补录均为不可删除的追加式台账",
  },
  {
    startSec: 53.5,
    endSec: 60.4,
    line1: "表外补附件或调额：走列表「补充文件 / 追加更正 / 追加反向」",
  },
  {
    startSec: 60.5,
    endSec: 67.0,
    line1: "对上改总额：走「对上合同金额修订」，严格双人复核禁止自审",
  },
];

const OUTSIDE_STEPS = [
  {
    num: "一",
    title: "选合同类型与相对方",
    desc: "专业分包合同 · 润泽机电安装有限公司 · 填纸面编号与签订日期",
    activeFrom: 318,
    activeEnd: 515,
  },
  {
    num: "二",
    title: "选定计价方式",
    desc: "四选一：固定总价/固定单价/暂定总价/无固定总价（按实结算）",
    activeFrom: 515,
    activeEnd: 638,
  },
  {
    num: "三",
    title: "传书面依据并追加到台账",
    desc: "上传已签扫描件 → 点「追加到台账」进入待确认",
    activeFrom: 632,
    activeEnd: 785,
  },
];

const UPWARD_STEPS = [
  {
    num: "1",
    title: "点「登记已签线下合同」",
    desc: "切至页签 2「对上合同补录（施工企业 ↔ 我方）」",
    activeFrom: 942,
    activeEnd: 1108,
  },
  {
    num: "2",
    title: "选我方签约主体与写摘要",
    desc: "选我方参与公司、写清权利义务摘要",
    activeFrom: 1108,
    activeEnd: 1210,
  },
  {
    num: "3",
    title: "上传已签扫描件并提交",
    desc: "单据进入待确认，不计入下游成本、不建下游档案",
    activeFrom: 1210,
    activeEnd: 1298,
  },
];

export const Scene02: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const phase: "outside" | "auto_party" | "upward_and_freeze" | "append_only" =
    frame < 764
      ? "outside"
      : frame < 942
      ? "auto_party"
      : frame < 1458
      ? "upward_and_freeze"
      : "append_only";

  const stepCardEnter = spring({
    frame: Math.max(0, frame - 315),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const upwardCardEnter = spring({
    frame: Math.max(0, frame - 946),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  const freezeCardEnter = spring({
    frame: Math.max(0, frame - 1300),
    fps,
    config: { damping: 16, stiffness: 135 },
  });

  const compareCardEnter = spring({
    frame: Math.max(0, frame - 1815),
    fps,
    config: { damping: 16, stiffness: 130 },
  });

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="双人配合" chapterTag="第 4 章 · 表外与对上补录" />

      {/* 阶段 1：页签 1 润泽机电 68 万表外消防分包补录 (0s ~ 26.07s) */}
      {phase === "outside" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch04_signed_record_page_overview.png"
            fadeInFrames={10}
            camera={[
              { frame: 0, zoom: 1.18, focusX: 54, focusY: 80 },
              { frame: 175, zoom: 1.24, focusX: 54, focusY: 82 },
              { frame: 205, zoom: 1.28, focusX: 62, focusY: 54 },
              { frame: 315, zoom: 1.28, focusX: 62, focusY: 54 },
              { frame: 350, zoom: 1.16, focusX: 54, focusY: 74 },
              { frame: 764, zoom: 1.16, focusX: 54, focusY: 74 },
            ]}
            spotlights={[
              {
                startFrame: 12,
                endFrame: 185,
                x: 19.0,
                y: 86.2,
                w: 77.4,
                h: 5.5,
                label: "示范台账：BW-2026-002 · 润泽机电 ¥680,000.00",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 186,
                endFrame: 245,
                x: 17.2,
                y: 45.2,
                w: 17.8,
                h: 4.9,
                label: "页签 1：表外合同补录",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 246,
                endFrame: 345,
                x: 85.9,
                y: 53.3,
                w: 10.5,
                h: 4.0,
                label: "点击「补录已签表外合同」",
                labelSide: "left",
                color: "#EF4444",
                dimOutside: true,
              },
              {
                startFrame: 346,
                endFrame: 764,
                x: 19.0,
                y: 86.2,
                w: 77.4,
                h: 5.5,
                color: "#2563EB",
                dimOutside: false,
              },
            ]}
            cursor={[
              { frame: 188, x: 26.1, y: 47.6, click: true },
              { frame: 256, x: 91.2, y: 55.3, click: true },
            ]}
          />

          {/* 页签 1 填单步骤浮卡（放置在画面上半部，完全不挡底部润泽机电真表行与字幕） */}
          {frame >= 315 ? (
            <div
              style={{
                position: "absolute",
                top: 96,
                left: 380,
                width: 1160,
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 20,
                border: "1.5px solid rgba(96, 165, 250, 0.40)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.60)",
                padding: "22px 28px",
                zIndex: 45,
                opacity: interpolate(stepCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(stepCardEnter, [0, 1], [-14, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
                <span
                  style={{
                    background: "#DBEAFE",
                    color: "#1E40AF",
                    fontSize: 17,
                    fontWeight: 800,
                    padding: "3px 12px",
                    borderRadius: 999,
                  }}
                >
                  专员做
                </span>
                <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
                  页签 1 · 补录已签表外合同填报要点（润泽机电 68 万示范）
                </span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 14 }}>
                {OUTSIDE_STEPS.map((st) => {
                  const active = frame >= st.activeFrom && frame < st.activeEnd;
                  const passed = frame >= st.activeEnd;
                  return (
                    <div
                      key={st.num}
                      style={{
                        padding: "14px 16px",
                        borderRadius: 14,
                        background: active
                          ? "rgba(37, 99, 235, 0.34)"
                          : passed
                          ? "rgba(255, 255, 255, 0.08)"
                          : "rgba(255, 255, 255, 0.04)",
                        border: active
                          ? "2px solid #60A5FA"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                    >
                      <div style={{ fontSize: 20, fontWeight: 800, color: "#FFFFFF", marginBottom: 6 }}>
                        第{st.num}步：{st.title}
                      </div>
                      <div style={{ fontSize: 17, color: "#E2E8F0", lineHeight: 1.45 }}>
                        {st.desc}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 阶段 2：提交瞬间自动建入「合作单位档案」实景佐证 (25.5s ~ 31.4s) */}
      {phase === "auto_party" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_business_parties.png"
            fadeInFrames={8}
            camera={[
              { frame: 764, zoom: 1.24, focusX: 40, focusY: 38 },
              { frame: 942, zoom: 1.32, focusX: 38, focusY: 38 },
            ]}
            spotlights={[
              {
                startFrame: 770,
                endFrame: 942,
                x: 16.5,
                y: 36.2,
                w: 82.0,
                h: 4.3,
                label: "提交即自动建档 · 自动打上「专业分包单位」标签",
                labelSide: "bottom",
                color: "#059669",
                dimOutside: true,
              },
            ]}
            magnifiers={[
              {
                startFrame: 785,
                endFrame: 942,
                targetX: 29.8,
                targetY: 38.4,
                boxX: 740,
                boxY: 575,
                boxW: 760,
                boxH: 225,
                zoom: 1.55,
                title: "高清放大 · 润泽机电自动建档入库",
              },
            ]}
          />

          <CalloutCard
            title="自动建档规则"
            text="表外已签补录点「追加到台账」那一刻，相对方即自动写入合作单位档案，单据同时进入待确认状态。"
            tone="green"
            placement={{ bottom: 142, left: 205, maxWidth: 560 }}
            enterFrame={776}
          />
        </>
      ) : null}

      {/* 阶段 3：页签 2 对上合同补录 + 合同部主管输密码确认冻结 (31.4s ~ 48.6s) */}
      {phase === "upward_and_freeze" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch04_signed_record_page_overview.png"
            fadeInFrames={8}
            camera={[
              { frame: 942, zoom: 1.32, focusX: 46, focusY: 44 },
              { frame: 1298, zoom: 1.32, focusX: 46, focusY: 44 },
              { frame: 1458, zoom: 1.2, focusX: 50, focusY: 48 },
            ]}
            spotlights={[
              {
                startFrame: 946,
                endFrame: 1298,
                x: 35.1,
                y: 45.2,
                w: 16.8,
                h: 4.9,
                label: "页签 2：对上合同补录（施工企业 ↔ 我方）",
                labelSide: "top",
                color: "#7C3AED",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 948, x: 30.0, y: 47.6 },
              { frame: 964, x: 43.5, y: 47.6, click: true },
            ]}
          />

          {/* 页签 2 对上补录步骤浮卡 */}
          {frame >= 946 && frame < 1300 ? (
            <div
              style={{
                position: "absolute",
                left: 205,
                right: 205,
                bottom: 122,
                background: "rgba(13, 25, 48, 0.95)",
                borderRadius: 20,
                border: "1.5px solid rgba(167, 139, 250, 0.45)",
                boxShadow: "0 24px 60px rgba(2, 6, 23, 0.60)",
                padding: "22px 26px",
                zIndex: 46,
                opacity: interpolate(upwardCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(upwardCardEnter, [0, 1], [16, 0])}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
                <span
                  style={{
                    background: "#EDE9FE",
                    color: "#5B21B6",
                    fontSize: 17,
                    fontWeight: 800,
                    padding: "3px 12px",
                    borderRadius: 999,
                  }}
                >
                  页签 2 · 对上补录
                </span>
                <span style={{ fontSize: 24, fontWeight: 800, color: "#FFFFFF" }}>
                  对上合同线下已签补录步骤
                </span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 16 }}>
                {UPWARD_STEPS.map((st) => {
                  const active = frame >= st.activeFrom && frame < st.activeEnd;
                  return (
                    <div
                      key={st.num}
                      style={{
                        padding: "14px 18px",
                        borderRadius: 14,
                        background: active
                          ? "rgba(124, 58, 237, 0.34)"
                          : "rgba(255, 255, 255, 0.06)",
                        border: active
                          ? "2px solid #A78BFA"
                          : "1px solid rgba(255, 255, 255, 0.12)",
                      }}
                    >
                      <div style={{ fontSize: 20, fontWeight: 800, color: "#FFFFFF", marginBottom: 4 }}>
                        {st.num}. {st.title}
                      </div>
                      <div style={{ fontSize: 17, color: "#E2E8F0", lineHeight: 1.42 }}>
                        {st.desc}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* 主管输登录密码确认冻结浮卡 */}
          {frame >= 1300 ? (
            <div
              style={{
                position: "absolute",
                left: 260,
                right: 260,
                top: 250,
                background: "rgba(13, 25, 48, 0.96)",
                borderRadius: 24,
                border: "2px solid rgba(245, 158, 11, 0.65)",
                boxShadow: "0 28px 72px rgba(2, 6, 23, 0.72)",
                padding: "32px 40px",
                zIndex: 48,
                opacity: interpolate(freezeCardEnter, [0, 1], [0, 1]),
                transform: `scale(${interpolate(freezeCardEnter, [0, 1], [0.94, 1])})`,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 22 }}>
                <span
                  style={{
                    background: "#FEF3C7",
                    color: "#92400E",
                    fontSize: 19,
                    fontWeight: 800,
                    padding: "5px 14px",
                    borderRadius: 999,
                  }}
                >
                  主管审 · 确认冻结
                </span>
                <span style={{ fontSize: 30, fontWeight: 800, color: "#FFFFFF" }}>
                  合同部主管输登录密码确认冻结生效
                </span>
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 64px 1fr 64px 1fr",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                {[
                  {
                    tag: "合同员提交",
                    title: "单据进入「待确认」",
                    desc: "表外 / 对上扫描件与要素落库留痕",
                    color: "#3B82F6",
                  },
                  {
                    tag: "主管核对",
                    title: "点「确认」输登录密码",
                    desc: "二次身份核验，严防误操作",
                    color: "#F59E0B",
                  },
                  {
                    tag: "正式生效",
                    title: "确认并冻结台账",
                    desc: "附件与金额锁定，转入正式生效台账",
                    color: "#10B981",
                  },
                ].map((node, i) => (
                  <React.Fragment key={node.tag}>
                    <div
                      style={{
                        padding: "20px 22px",
                        borderRadius: 16,
                        background: "rgba(255, 255, 255, 0.07)",
                        borderTop: `4px solid ${node.color}`,
                      }}
                    >
                      <div style={{ fontSize: 17, fontWeight: 700, color: "#93C5FD", marginBottom: 6 }}>
                        {node.tag}
                      </div>
                      <div style={{ fontSize: 23, fontWeight: 800, color: "#FFFFFF", marginBottom: 6 }}>
                        {node.title}
                      </div>
                      <div style={{ fontSize: 17, color: "#CBD5E1", lineHeight: 1.45 }}>
                        {node.desc}
                      </div>
                    </div>
                    {i < 2 ? (
                      <div style={{ textAlign: "center", fontSize: 34, fontWeight: 800, color: "#FBBF24" }}>
                        →
                      </div>
                    ) : null}
                  </React.Fragment>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {/* 阶段 4：不可删除追加式台账 + 表外三项操作 + 对上金额修订双人复核禁自审 (48.6s ~ 67.7s) */}
      {phase === "append_only" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch04_signed_record_page_overview.png"
            fadeInFrames={6}
            camera={[
              { frame: 1458, zoom: 1.32, focusX: 74, focusY: 84 },
              { frame: 1810, zoom: 1.38, focusX: 78, focusY: 84 },
              { frame: 1860, zoom: 1.14, focusX: 52, focusY: 70 },
              { frame: 2031, zoom: 1.14, focusX: 52, focusY: 70 },
            ]}
            spotlights={[
              {
                startFrame: 1468,
                endFrame: 1815,
                x: 76.4,
                y: 78.6,
                w: 19.6,
                h: 18.6,
                label: "不可删除 · 追加式操作列",
                labelSide: "top",
                color: "#DC2626",
                dimOutside: true,
              },
            ]}
            magnifiers={[
              {
                startFrame: 1605,
                endFrame: 1815,
                targetX: 84.4,
                targetY: 88.8,
                boxX: 205,
                boxY: 365,
                boxW: 560,
                boxH: 235,
                zoom: 2.05,
                title: "高清放大 · 补充文件 / 追加更正 / 追加反向",
              },
            ]}
          />

          {frame >= 1468 && frame < 1815 ? (
            <CalloutCard
              title="不可删除 · 追加式台账"
              text="表外与对上已签补录生效后绝不直接删除：表外后续通过「补充文件」「追加更正」或「追加反向」完整留痕。"
              tone="red"
              placement={{ top: 105, left: 205, maxWidth: 640 }}
              enterFrame={1468}
            />
          ) : null}

          {/* 双栏收尾对比卡：表外三操作 与 对上金额修订禁自审 */}
          {frame >= 1815 ? (
            <div
              style={{
                position: "absolute",
                top: 130,
                left: 240,
                right: 240,
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 24,
                zIndex: 48,
                opacity: interpolate(compareCardEnter, [0, 1], [0, 1]),
                transform: `translateY(${interpolate(compareCardEnter, [0, 1], [18, 0])}px)`,
              }}
            >
              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 20,
                  padding: "26px 30px",
                  borderTop: "5px solid #2563EB",
                  borderRight: "1.5px solid rgba(96, 165, 250, 0.35)",
                  borderBottom: "1.5px solid rgba(96, 165, 250, 0.35)",
                  borderLeft: "1.5px solid rgba(96, 165, 250, 0.35)",
                  boxShadow: "0 24px 60px rgba(2, 6, 23, 0.65)",
                }}
              >
                <div style={{ fontSize: 18, fontWeight: 800, color: "#93C5FD", marginBottom: 8 }}>
                  页签 1 · 表外合同补录后续调整
                </div>
                <div style={{ fontSize: 28, fontWeight: 800, color: "#FFFFFF", marginBottom: 14 }}>
                  补充文件 / 追加更正 / 追加反向
                </div>
                <div style={{ fontSize: 20, color: "#E2E8F0", lineHeight: 1.55 }}>
                  台账永久保留、不可删除；补传附件或修正金额全部以追加记录方式可追溯留痕。
                </div>
              </div>

              <div
                style={{
                  background: "rgba(13, 25, 48, 0.96)",
                  borderRadius: 20,
                  padding: "26px 30px",
                  borderTop: "5px solid #DC2626",
                  borderRight: "1.5px solid rgba(248, 113, 113, 0.55)",
                  borderBottom: "1.5px solid rgba(248, 113, 113, 0.55)",
                  borderLeft: "1.5px solid rgba(248, 113, 113, 0.55)",
                  boxShadow: "0 24px 60px rgba(220, 38, 38, 0.42)",
                }}
              >
                <div style={{ fontSize: 18, fontWeight: 800, color: "#FCA5A5", marginBottom: 8 }}>
                  页签 2 · 对上合同调整总额红线
                </div>
                <div style={{ fontSize: 28, fontWeight: 800, color: "#FFFFFF", marginBottom: 14 }}>
                  走「对上合同金额修订」· 严禁自审
                </div>
                <div style={{ fontSize: 20, color: "#E2E8F0", lineHeight: 1.55 }}>
                  调整对上合同总额须由经办人发起、另一位复核人审批，系统强制双人复核，禁止自己审自己。
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
