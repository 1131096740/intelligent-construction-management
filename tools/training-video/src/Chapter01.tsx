import React from "react";
import { Audio, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "./components/SceneChrome";
import timing from "./generated/ch01-timing.json";
import { OpeningHeroCard } from "./scenes/OpeningHeroCard";
import { Scene01Intro } from "./scenes/Scene01Intro";
import { Scene02MenuAndInbox } from "./scenes/Scene02MenuAndInbox";
import { Scene03FourContracts } from "./scenes/Scene03FourContracts";
import { Scene04ThreeEntrances } from "./scenes/Scene04ThreeEntrances";
import { Scene05UncappedAndParties } from "./scenes/Scene05UncappedAndParties";

export const Chapter01: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03, s04, s05] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames)
  const clickFrames = [
    // Scene 2: left sidebar walk + switch to home
    s02.startFrame + 108,
    s02.startFrame + 159,
    s02.startFrame + 198,
    s02.startFrame + 240,
    s02.startFrame + 555,
    // Scene 4: 3 top symmetrical buttons
    s04.startFrame + 195,
    s04.startFrame + 386,
    s04.startFrame + 705,
    // Scene 5: uncapped total price toggle
    s05.startFrame + 105,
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
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1 */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01Intro />
      </Sequence>

      {/* Scene 2 */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02MenuAndInbox />
      </Sequence>

      {/* Scene 3 */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03FourContracts />
      </Sequence>

      {/* Scene 4 */}
      <Sequence from={s04.startFrame} durationInFrames={s04.durationInFrames}>
        <Audio src={staticFile(s04.audioFile)} volume={1.0} />
        <Scene04ThreeEntrances />
      </Sequence>

      {/* Scene 5 */}
      <Sequence from={s05.startFrame} durationInFrames={s05.durationInFrames}>
        <Audio src={staticFile(s05.audioFile)} volume={1.0} />
        <Scene05UncappedAndParties />
      </Sequence>
    </StudioBackdrop>
  );
};
