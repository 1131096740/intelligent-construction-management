import React from "react";
import { Composition } from "remotion";
import { Chapter01 } from "./Chapter01";
import timing from "./generated/ch01-timing.json";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="Chapter01"
      component={Chapter01}
      durationInFrames={timing.totalFrames}
      fps={timing.fps}
      width={timing.width}
      height={timing.height}
    />
  );
};
