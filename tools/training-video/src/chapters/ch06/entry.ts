import React from "react";
import { Composition, registerRoot } from "remotion";
import { Chapter06 } from "./Chapter06";
import timing from "./timing.json";

const Chapter06Root: React.FC = () =>
  React.createElement(Composition, {
    id: "Chapter06",
    component: Chapter06,
    durationInFrames: timing.totalFrames,
    fps: timing.fps,
    width: timing.width,
    height: timing.height,
  });

registerRoot(Chapter06Root);
