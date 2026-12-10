import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.3,
    endSec: 5.3,
    line1: "挂靠项目常见双主线：表外（BW-）新签与对上（DS-）新签",
  },
  {
    startSec: 5.8,
    endSec: 11.6,
    line1: "工作台顶部点「新建合同（送审）」",
    line2: "按需选择表外合同或对上合同",
  },
  {
    startSec: 11.7,
    endSec: 18.3,
    line1: "保存草稿即自动分配 BW-（表外）或 DS-（对上）编号",
  },
  {
    startSec: 18.8,
    endSec: 24.8,
    line1: "以启明劳务分包、华筑建工项目管理服务协议为例",
  },
  {
    startSec: 25.0,
    endSec: 31.5,
    line1: "选定项目后，甲方（施工企业华筑建工）自动锁定只读",
    line2: "彻底防止选错签约甲方",
  },
  {
    startSec: 31.8,
    endSec: 37.2,
    line1: "表外乙方选下游合作单位，对上乙方选我方参与公司",
  },
  {
    startSec: 37.4,
    endSec: 42.5,
    line1: "「计价方式」统一四选一，按实结算选「无固定总价（按实结算）」",
  },
  {
    startSec: 42.6,
    endSec: 48.0,
    line1: "注意：系统已停用新增施工企业合同预付款申请",
  },
  {
    startSec: 48.2,
    endSec: 53.0,
    line1: "表外合同后续主要按「已确认结算」或「通用直付」走付款需求",
  },
  {
    startSec: 53.3,
    endSec: 58.8,
    line1: "底部上传未签合同草稿文档，点「保存并提交审批」",
  },
  {
    startSec: 58.9,
    endSec: 62.2,
    line1: "审批过程中若发现填错，可随时点「撤回修改」",
  },
];

export const Scene01CreateDraft: React.FC = () => {
  const frame = useCurrentFrame();

  const phase: "workbench" | "create_form" | "prepay_notice" | "draft_submit" =
    frame < 260
      ? "workbench"
      : frame < 1275
      ? "create_form"
      : frame < 1595
      ? "prepay_notice"
      : "draft_submit";

  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 3 章 · 表外与对上新签起草" />

      {/* Phase 1: Contract Workbench Entry Button (0.0s ~ 8.7s) */}
      {phase === "workbench" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch01_sidebar_and_workbench.png"
            fadeInFrames={12}
            camera={[
              { frame: 0, zoom: 1.0, focusX: 50, focusY: 42 },
              { frame: 150, zoom: 1.06, focusX: 60, focusY: 30 },
              { frame: 205, zoom: 1.28, focusX: 74, focusY: 16 },
            ]}
            spotlights={[
              {
                startFrame: 175,
                endFrame: 260,
                x: 77.2,
                y: 8.1,
                w: 8.6,
                h: 3.6,
                label: "点此选择表外（BW-）或对上（DS-）新签",
                labelSide: "left",
                color: "#2563EB",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 150, x: 58.0, y: 26.0 },
              { frame: 205, x: 81.5, y: 9.8, click: true },
            ]}
          />
          {frame >= 18 && frame < 170 ? (
            <CalloutCard
              title="挂靠项目双主线"
              text="表外（BW-）为施工企业签下游单位；对上（DS-）为施工企业签我方公司，两者共用新签送审页。"
              tone="blue"
              placement={{ bottom: 132, left: 205, maxWidth: 540 }}
              enterFrame={18}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 2: External / Upward Unified Create Form (8.7s ~ 41.2s) */}
      {phase === "create_form" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch03_external_upward_create.png"
            fadeInFrames={10}
            camera={[
              { frame: 260, zoom: 1.04, focusX: 52, focusY: 36 },
              { frame: 335, zoom: 1.16, focusX: 44, focusY: 35 },
              { frame: 555, zoom: 1.16, focusX: 54, focusY: 35 },
              { frame: 745, zoom: 1.24, focusX: 46, focusY: 42 },
              { frame: 950, zoom: 1.24, focusX: 66, focusY: 42 },
              { frame: 1118, zoom: 1.26, focusX: 42, focusY: 62 },
              { frame: 1275, zoom: 1.26, focusX: 42, focusY: 62 },
            ]}
            spotlights={[
              {
                startFrame: 270,
                endFrame: 554,
                x: 17.9,
                y: 29.5,
                w: 33.6,
                h: 7.4,
                label: "按分类切换 · 存草稿自动分配 BW- / DS- 编号",
                labelSide: "bottom",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 565,
                endFrame: 744,
                x: 57.6,
                y: 29.5,
                w: 39.8,
                h: 7.4,
                label: "选定项目（JGXM-2026-01）",
                labelSide: "bottom",
                color: "#059669",
              },
              {
                startFrame: 745,
                endFrame: 949,
                x: 17.9,
                y: 39.0,
                w: 39.7,
                h: 7.7,
                label: "甲方施工企业自动锁定只读 · 绝不填错",
                labelSide: "bottom",
                color: "#DC2626",
                dimOutside: true,
              },
              {
                startFrame: 950,
                endFrame: 1117,
                x: 57.6,
                y: 39.0,
                w: 39.8,
                h: 7.7,
                label: "表外选下游单位 · 对上选我方参与公司",
                labelSide: "bottom",
                color: "#7C3AED",
                dimOutside: true,
              },
              {
                startFrame: 1118,
                endFrame: 1275,
                x: 17.8,
                y: 59.0,
                w: 53.2,
                h: 7.8,
                label: "计价方式四选一 · 选第 4 项免填固定总额",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
            ]}
            cursor={[
              { frame: 275, x: 26.0, y: 34.7, click: true },
              { frame: 335, x: 42.5, y: 34.7, click: true },
              { frame: 595, x: 72.0, y: 34.7 },
              { frame: 770, x: 30.0, y: 44.3 },
              { frame: 985, x: 74.0, y: 44.3 },
              { frame: 1155, x: 30.5, y: 64.4, click: true },
            ]}
            magnifiers={[
              {
                startFrame: 765,
                endFrame: 948,
                targetX: 29.8,
                targetY: 42.8,
                boxX: 860,
                boxY: 505,
                boxW: 640,
                boxH: 235,
                zoom: 1.48,
                title: "高清放大 · 甲方按项目自动锁定只读",
              },
            ]}
          />

          {frame >= 355 && frame < 552 ? (
            <CalloutCard
              title="编号自动分配"
              text="保存草稿即自动生成 BW-（表外）或 DS-（对上）审批编号，无需手工编排。"
              tone="green"
              placement={{ bottom: 132, right: 205, maxWidth: 480 }}
              enterFrame={355}
            />
          ) : null}
        </>
      ) : null}

      {/* Phase 3: Pre-payment Disabled Notice & Settled Payment Handoff (42.5s ~ 53.2s) */}
      {phase === "prepay_notice" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch08_payment_handoff_and_caps.png"
            fadeInFrames={10}
            camera={[
              { frame: 1275, zoom: 1.05, focusX: 54, focusY: 50 },
              { frame: 1450, zoom: 1.1, focusX: 54, focusY: 58 },
            ]}
            spotlights={[
              {
                startFrame: 1285,
                endFrame: 1445,
                x: 19.6,
                y: 39.5,
                w: 75.8,
                h: 9.4,
                label: "表外走施工企业付款需求单 · 停用预付款申请",
                labelSide: "top",
                color: "#D97706",
                dimOutside: true,
              },
              {
                startFrame: 1446,
                endFrame: 1595,
                x: 19.6,
                y: 80.6,
                w: 75.8,
                h: 8.8,
                label: "按已确认结算或通用直付走付款需求",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
            ]}
          />
          <CalloutCard
            title="最新付款口径提醒"
            text="系统已停用施工企业合同预付款申请，表外合同统一按「已确认结算」或「通用直付」走付款需求。"
            tone="amber"
            placement={{ top: 100, right: 205, maxWidth: 530 }}
            enterFrame={1288}
          />
        </>
      ) : null}

      {/* Phase 4: Draft Attachment Upload & Submit / Withdraw (53.2s ~ 62.9s) */}
      {phase === "draft_submit" ? (
        <>
          <UiShowcaseStage
            screenshotFile="ch03_outside_detail.png"
            fadeInFrames={10}
            camera={[
              { frame: 1595, zoom: 1.1, focusX: 52, focusY: 64 },
              { frame: 1790, zoom: 1.15, focusX: 52, focusY: 72 },
            ]}
            spotlights={[
              {
                startFrame: 1605,
                endFrame: 1765,
                x: 17.5,
                y: 57.5,
                w: 80.0,
                h: 7.6,
                label: "送审前须上传未签合同草稿文档",
                labelSide: "top",
                color: "#2563EB",
                dimOutside: true,
              },
              {
                startFrame: 1766,
                endFrame: 1887,
                x: 17.5,
                y: 74.8,
                w: 80.0,
                h: 8.6,
                label: "保存并提交审批 · 审批中填错可点「撤回修改」",
                labelSide: "top",
                color: "#059669",
                dimOutside: true,
              },
            ]}
          />
          {frame >= 1766 ? (
            <CalloutCard
              title="撤回修改容错"
              text="提交后进入六节点审批链；审批办结前若发现填错，经办人可随时点「撤回修改」退回重改。"
              tone="green"
              placement={{ top: 100, right: 205, maxWidth: 520 }}
              enterFrame={1766}
            />
          ) : null}
        </>
      ) : null}

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
