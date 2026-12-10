import React from "react";
import { Audio, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "../../components/SceneChrome";
import { OpeningHeroCard } from "../../scenes/OpeningHeroCard";
import { Scene01CreateDraft } from "./Scene01CreateDraft";
import { Scene02SealBranchComparison } from "./Scene02SealBranchComparison";
import { Scene03ArchiveAndIsolation } from "./Scene03ArchiveAndIsolation";
import timing from "./timing.json";

export const Chapter03: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames matching simulated cursor clicks)
  const clickFrames = [
    // Scene 1: top create button, BW/DS toggle, uncapped toggle
    s01.startFrame + 205,
    s01.startFrame + 275,
    s01.startFrame + 335,
    s01.startFrame + 1155,
    // Scene 3: select scan file, check director self-confirm, click upload & confirm
    s03.startFrame + 275,
    s03.startFrame + 790,
    s03.startFrame + 1040,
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
          chapterNumber={3}
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1 */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01CreateDraft />
      </Sequence>

      {/* Scene 2 */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02SealBranchComparison />
      </Sequence>

      {/* Scene 3 */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03ArchiveAndIsolation />
      </Sequence>
    </StudioBackdrop>
  );
};
