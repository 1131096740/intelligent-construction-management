import React from "react";
import { Composition, registerRoot } from "remotion";
import { Chapter07 } from "./Chapter07";
import timing from "./timing.json";

const Chapter07Root: React.FC = () => {
  return React.createElement(Composition, {
    id: "Chapter07",
    component: Chapter07,
    durationInFrames: timing.totalFrames,
    fps: timing.fps,
    width: timing.width,
    height: timing.height,
  });
};

registerRoot(Chapter07Root);
