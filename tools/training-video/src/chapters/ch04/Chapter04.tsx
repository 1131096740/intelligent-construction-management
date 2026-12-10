import React from "react";
import { Audio, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "../../components/SceneChrome";
import { OpeningHeroCard } from "../../scenes/OpeningHeroCard";
import { Scene01 } from "./Scene01";
import { Scene02 } from "./Scene02";
import { Scene03 } from "./Scene03";
import timing from "./timing.json";

export const Chapter04: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames)
  const clickFrames = [
    // Scene 1: top-right shortcuts + sidebar/dropdown entrances + project & 3 tabs
    s01.startFrame + 445,
    s01.startFrame + 590,
    s01.startFrame + 730,
    s01.startFrame + 825,
    s01.startFrame + 965,
    s01.startFrame + 1152,
    s01.startFrame + 1212,
    s01.startFrame + 1268,
    // Scene 2: tab 1 + create outside record + tab 2
    s02.startFrame + 188,
    s02.startFrame + 256,
    s02.startFrame + 992,
    // Scene 3: tab 3 + register supplement
    s03.startFrame + 68,
    s03.startFrame + 1645,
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
          chapterNumber={4}
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1 */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01 />
      </Sequence>

      {/* Scene 2 */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02 />
      </Sequence>

      {/* Scene 3 */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03 />
      </Sequence>
    </StudioBackdrop>
  );
};
