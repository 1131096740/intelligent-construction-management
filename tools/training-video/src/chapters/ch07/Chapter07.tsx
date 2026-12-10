import React from "react";
import { Audio, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "../../components/SceneChrome";
import { OpeningHeroCard } from "../../scenes/OpeningHeroCard";
import { Scene01EntryAndRedline } from "./Scene01EntryAndRedline";
import { Scene02FillAndSubmit } from "./Scene02FillAndSubmit";
import { Scene03ReviewAndLedger } from "./Scene03ReviewAndLedger";
import timing from "./timing.json";

export const Chapter07: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames)
  const clickFrames = [
    // Scene 1: click left sidebar 结算工作台
    s01.startFrame + 260,
    // Scene 2: select contract, fill number, fill amount, upload PDF, submit to director
    s02.startFrame + 215,
    s02.startFrame + 670,
    s02.startFrame + 740,
    s02.startFrame + 1025,
    s02.startFrame + 1295,
    // Scene 3: director click 复核, export current filtered ledger
    s03.startFrame + 185,
    s03.startFrame + 1335,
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
          chapterNumber={7}
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1 */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01EntryAndRedline />
      </Sequence>

      {/* Scene 2 */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02FillAndSubmit />
      </Sequence>

      {/* Scene 3 */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03ReviewAndLedger />
      </Sequence>
    </StudioBackdrop>
  );
};
