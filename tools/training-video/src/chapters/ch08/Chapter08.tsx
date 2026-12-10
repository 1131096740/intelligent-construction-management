import React from "react";
import { Audio, Composition, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "../../components/SceneChrome";
import { OpeningHeroCard } from "../../scenes/OpeningHeroCard";
import { Scene01FullLedger } from "./Scene01FullLedger";
import { Scene02PaymentHandoff } from "./Scene02PaymentHandoff";
import { Scene03DirectorReviewAndArchive } from "./Scene03DirectorReviewAndArchive";
import { Scene04PitfallsAndFinale } from "./Scene04PitfallsAndFinale";
import timing from "./timing.json";

export const Chapter08: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03, s04] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames)
  const clickFrames = [
    // Scene 1: click stat card -> filter dropdown -> export button
    s01.startFrame + 1085,
    s01.startFrame + 1155,
    s01.startFrame + 1320,
    // Scene 2: select external contract in payment form
    s02.startFrame + 945,
    // Scene 3: click Download PDF -> click One-Click ZIP Archive
    s03.startFrame + 1445,
    s03.startFrame + 1545,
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
          chapterNumber={8}
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1: Full-Scope Contract Ledger */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01FullLedger />
      </Sequence>

      {/* Scene 2: Three-Lane Payment Handoff & Advance Caps */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02PaymentHandoff />
      </Sequence>

      {/* Scene 3: Director 4th-Node Payment Review & PDF/ZIP Download */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03DirectorReviewAndArchive />
      </Sequence>

      {/* Scene 4: High-Frequency Pitfalls, Mantras & Course Finale */}
      <Sequence from={s04.startFrame} durationInFrames={s04.durationInFrames}>
        <Audio src={staticFile(s04.audioFile)} volume={1.0} />
        <Scene04PitfallsAndFinale />
      </Sequence>
    </StudioBackdrop>
  );
};

export const Chapter08Root: React.FC = () => {
  return (
    <Composition
      id="Chapter08"
      component={Chapter08}
      durationInFrames={timing.totalFrames}
      fps={timing.fps}
      width={timing.width}
      height={timing.height}
    />
  );
};
