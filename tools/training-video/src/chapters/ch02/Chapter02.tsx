import React from "react";
import { Audio, Composition, Sequence, interpolate, staticFile, useVideoConfig } from "remotion";
import { StudioBackdrop } from "../../components/SceneChrome";
import { OpeningHeroCard } from "../../scenes/OpeningHeroCard";
import { Scene01Step1CoreInfo } from "./Scene01Step1CoreInfo";
import { Scene02Step2BodyEditor } from "./Scene02Step2BodyEditor";
import { Scene03Step3SubmitApproval } from "./Scene03Step3SubmitApproval";
import { Scene04SixNodeApproval } from "./Scene04SixNodeApproval";
import { Scene05SealArchiveAndOutro } from "./Scene05SealArchiveAndOutro";
import timing from "./timing.json";

export const Chapter02: React.FC = () => {
  const { durationInFrames, fps } = useVideoConfig();

  const [s01, s02, s03, s04, s05] = timing.scenes;

  // Synchronized subtle UI micro-click SFX frames (global frames matching cursor click: true)
  const clickFrames = [
    // Scene 1: top entry button, fixed toggle, uncapped toggle, advance cap input
    s01.startFrame + 240,
    s01.startFrame + 1030,
    s01.startFrame + 1390,
    s01.startFrame + 1620,
    // Scene 2: template selector, generate body, save body, download PDF
    s02.startFrame + 155,
    s02.startFrame + 222,
    s02.startFrame + 495,
    s02.startFrame + 560,
    // Scene 3: upload Party B scan, submit contract approval
    s03.startFrame + 245,
    s03.startFrame + 730,
    // Scene 5: download to verify, confirm archive & effective
    s05.startFrame + 840,
    s05.startFrame + 960,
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
          chapterNumber={2}
          chapterTitle={timing.title}
          projectName={timing.demoProject.name}
          projectCode={timing.demoProject.code}
        />
      </Sequence>

      {/* Scene 1 */}
      <Sequence from={s01.startFrame} durationInFrames={s01.durationInFrames}>
        <Audio src={staticFile(s01.audioFile)} volume={1.0} />
        <Scene01Step1CoreInfo />
      </Sequence>

      {/* Scene 2 */}
      <Sequence from={s02.startFrame} durationInFrames={s02.durationInFrames}>
        <Audio src={staticFile(s02.audioFile)} volume={1.0} />
        <Scene02Step2BodyEditor />
      </Sequence>

      {/* Scene 3 */}
      <Sequence from={s03.startFrame} durationInFrames={s03.durationInFrames}>
        <Audio src={staticFile(s03.audioFile)} volume={1.0} />
        <Scene03Step3SubmitApproval />
      </Sequence>

      {/* Scene 4 */}
      <Sequence from={s04.startFrame} durationInFrames={s04.durationInFrames}>
        <Audio src={staticFile(s04.audioFile)} volume={1.0} />
        <Scene04SixNodeApproval />
      </Sequence>

      {/* Scene 5 */}
      <Sequence from={s05.startFrame} durationInFrames={s05.durationInFrames}>
        <Audio src={staticFile(s05.audioFile)} volume={1.0} />
        <Scene05SealArchiveAndOutro />
      </Sequence>
    </StudioBackdrop>
  );
};

export const Chapter02Root: React.FC = () => {
  return (
    <Composition
      id="Chapter02"
      component={Chapter02}
      durationInFrames={timing.totalFrames}
      fps={timing.fps}
      width={timing.width}
      height={timing.height}
    />
  );
};
