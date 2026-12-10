import React from "react";
import { Audio, Composition, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "../../components/SceneChrome";
import { OpeningHeroCard } from "../../scenes/OpeningHeroCard";
import { Scene01ChangeChannels } from "./Scene01ChangeChannels";
import { Scene02TaxAndCompletion } from "./Scene02TaxAndCompletion";
import { Scene03TemplateAndOutro } from "./Scene03TemplateAndOutro";
import timing from "./timing.json";

export const Chapter05: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames)
  const clickFrames = [
    // Scene 1: click on change buttons in 合同变更与完工区
    s01.startFrame + 320,
    // Scene 2: click on 税务资料 button
    s02.startFrame + 145,
    // Scene 3: click on 合同模板库 left menu + template studio banner
    s03.startFrame + 48,
    s03.startFrame + 440,
  ];

  return (
    <StudioBackdrop>
      {/* Gentle corporate ambient BGM (~8.5% volume beneath voiceover, smooth fade-in/out) */}
      <Audio
        src={staticFile("audio/bgm.mp3")}
        loop
        volume={(f) => {
          const fadeIn = interpolate(f, [0, fps * 1.5], [0, 0.085], { extrapolateRight: "clamp" });
          const fadeOut = interpolate(
            f,
            [Math.max(0, durationInFrames - fps * 2), durationInFrames],
            [0.085, 0],
            { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
          );
          return Math.min(fadeIn, fadeOut);
        }}
      />

      {/* Synchronized UI Click Micro-SFX */}
      {clickFrames.map((f) => (
        <Sequence key={f} from={f} durationInFrames={10}>
          <Audio src={staticFile("audio/click.wav")} volume={0.32} />
        </Sequence>
      ))}

      {/* Opening Hero Card */}
      <Sequence from={0} durationInFrames={timing.openingFrames}>
        <OpeningHeroCard
          courseTitle={timing.courseTitle}
          chapterNumber={5}
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1: 已生效合同双通道变更 */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01ChangeChannels />
      </Sequence>

      {/* Scene 2: 税务资料修订与表内通用合同履约三职责确认 */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02TaxAndCompletion />
      </Sequence>

      {/* Scene 3: 合同模板库与第 5 章收官 */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03TemplateAndOutro />
      </Sequence>
    </StudioBackdrop>
  );
};

export const Chapter05Root: React.FC = () => {
  return (
    <Composition
      id="Chapter05"
      component={Chapter05}
      durationInFrames={timing.totalFrames}
      fps={timing.fps}
      width={timing.width}
      height={timing.height}
    />
  );
};
