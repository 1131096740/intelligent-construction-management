import React from "react";
import { Composition, registerRoot } from "remotion";
import { Chapter04 } from "./Chapter04";
import timing from "./timing.json";

const Chapter04Root: React.FC = () =>
  React.createElement(Composition, {
    id: "Chapter04",
    component: Chapter04,
    durationInFrames: timing.totalFrames,
    fps: timing.fps,
    width: timing.width,
    height: timing.height,
  });

registerRoot(Chapter04Root);
