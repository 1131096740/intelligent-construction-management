import React from "react";
import { AbsoluteFill } from "remotion";
import { CalloutCard, SubtitleBar, TopRoleBadge } from "../../components/SceneChrome";
import { UiShowcaseStage } from "../../components/UiShowcaseStage";
import { FONT_FAMILY, type SubtitleCue } from "../../styles/tokens";

const SUBTITLES: SubtitleCue[] = [
  {
    startSec: 0.2,
    endSec: 4.4,
    line1: "第 1 步存好后切到第 2 步，进入「生成和编辑正文」",
  },
  {
    startSec: 4.6,
    endSec: 8.5,
    line1: "挑一份主管发布的标准模板，点击「一键生成正文」",
  },
  {
    startSec: 8.6,
    endSec: 14.0,
    line1: "甲乙方、金额、付款约定和明细清单",
    line2: "都会自动套进合同条款里",
  },
  {
    startSec: 14.4,
    endSec: 22.4,
    line1: "核对无误后，先点「保存正文」",
    line2: "再点「生成并下载合同正文 PDF」，打印交乙方先盖章",
  },
  {
    startSec: 22.8,
    endSec: 29.0,
    line1: "特别提醒：中途返回第 1 步修改了金额或条款",
    line2: "回到第 2 步时系统会提示正文过期",
  },
  {
    startSec: 29.2,
    endSec: 35.8,
    line1: "务必点「重新生成」，或确认保留手改版并再次保存",
    line2: "避免合同正文与表单数据不一致",
  },
];

export const Scene02Step2BodyEditor: React.FC = () => {
  return (
    <AbsoluteFill style={{ fontFamily: FONT_FAMILY }}>
      <TopRoleBadge roleBadge="专员做" chapterTag="第 2 章 · 第 2 步在线生成正文" />

      <UiShowcaseStage
        screenshotFile="ch02_step2_body_editor.png"
        fadeInFrames={10}
        camera={[
          { frame: 0, zoom: 1.04, focusX: 50, focusY: 32 },
          { frame: 125, zoom: 1.04, focusX: 50, focusY: 32 },
          { frame: 155, zoom: 1.42, focusX: 34, focusY: 30 },
          { frame: 255, zoom: 1.42, focusX: 34, focusY: 30 },
          { frame: 300, zoom: 1.24, focusX: 52, focusY: 68 },
          { frame: 430, zoom: 1.24, focusX: 52, focusY: 68 },
          { frame: 475, zoom: 1.46, focusX: 38, focusY: 30 },
          { frame: 675, zoom: 1.46, focusX: 38, focusY: 30 },
          { frame: 720, zoom: 1.28, focusX: 36, focusY: 31 },
          { frame: 1094, zoom: 1.28, focusX: 36, focusY: 31 },
        ]}
        spotlights={[
          {
            startFrame: 12,
            endFrame: 132,
            x: 30.7,
            y: 17.7,
            w: 10.7,
            h: 3.8,
            label: "第 2 步 · 生成和编辑正文",
            labelSide: "right",
            color: "#2563EB",
          },
          {
            startFrame: 135,
            endFrame: 212,
            x: 16.4,
            y: 24.8,
            w: 13.5,
            h: 3.8,
            label: "选择主管发布的标准模板",
            labelSide: "right",
            color: "#2563EB",
            dimOutside: true,
          },
          {
            startFrame: 213,
            endFrame: 272,
            x: 16.4,
            y: 28.8,
            w: 8.2,
            h: 3.8,
            label: "点击「一键生成正文」",
            labelSide: "right",
            color: "#EF4444",
            dimOutside: true,
          },
          {
            startFrame: 275,
            endFrame: 432,
            x: 33.2,
            y: 58.6,
            w: 48.6,
            h: 39.2,
            label: "甲乙方、编号与条款自动带入",
            labelSide: "top",
            color: "#059669",
            dimOutside: true,
          },
          {
            startFrame: 478,
            endFrame: 540,
            x: 24.7,
            y: 28.8,
            w: 6.4,
            h: 3.8,
            label: "① 先点「保存正文」",
            labelSide: "bottom",
            color: "#2563EB",
            dimOutside: true,
          },
          {
            startFrame: 541,
            endFrame: 680,
            x: 37.6,
            y: 28.8,
            w: 13.3,
            h: 3.8,
            label: "② 下载正文 PDF 交乙方先盖章",
            labelSide: "bottom",
            color: "#EF4444",
            dimOutside: true,
          },
          {
            startFrame: 685,
            endFrame: 1094,
            x: 16.4,
            y: 28.8,
            w: 14.8,
            h: 7.0,
            label: "正文过期时点「重新生成」并再次保存",
            labelSide: "right",
            color: "#D97706",
            dimOutside: true,
          },
        ]}
        cursor={[
          { frame: 110, x: 34.0, y: 21.0 },
          { frame: 155, x: 23.0, y: 26.6, click: true },
          { frame: 222, x: 20.5, y: 30.7, click: true },
          { frame: 465, x: 27.8, y: 36.0 },
          { frame: 495, x: 27.8, y: 30.7, click: true },
          { frame: 560, x: 44.2, y: 30.7, click: true },
          { frame: 870, x: 20.5, y: 30.7 },
        ]}
      />

      {/* Stale body warning callout during 23s ~ 36.5s */}
      <CalloutCard
        title="回改第 1 步必看提醒"
        text="若中途返回第 1 步修改了金额或条款，系统将提示正文过期，务必点「重新生成正文」或确认保留手改版后再次「保存正文」。"
        tone="amber"
        placement={{ bottom: 138, right: 205, maxWidth: 580 }}
        enterFrame={690}
      />

      <SubtitleBar cues={SUBTITLES} />
    </AbsoluteFill>
  );
};
