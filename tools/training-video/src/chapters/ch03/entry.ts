import React from "react";
import { Composition, registerRoot } from "remotion";
import { Chapter03 } from "./Chapter03";
import timing from "./timing.json";

const Chapter03Root: React.FC = () =>
  React.createElement(Composition, {
    id: "Chapter03",
    component: Chapter03,
    durationInFrames: timing.totalFrames,
    fps: timing.fps,
    width: timing.width,
    height: timing.height,
  });

registerRoot(Chapter03Root);
