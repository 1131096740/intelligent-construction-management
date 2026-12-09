import React from "react";
import { Composition } from "remotion";
import { Chapter01 } from "./Chapter01";
import { Chapter02 } from "./chapters/ch02/Chapter02";
import { Chapter03 } from "./chapters/ch03/Chapter03";
import { Chapter04 } from "./chapters/ch04/Chapter04";
import { Chapter05 } from "./chapters/ch05/Chapter05";
import { Chapter06 } from "./chapters/ch06/Chapter06";
import { Chapter07 } from "./chapters/ch07/Chapter07";
import { Chapter08 } from "./chapters/ch08/Chapter08";
import t01 from "./generated/ch01-timing.json";
import t02 from "./chapters/ch02/timing.json";
import t03 from "./chapters/ch03/timing.json";
import t04 from "./chapters/ch04/timing.json";
import t05 from "./chapters/ch05/timing.json";
import t06 from "./chapters/ch06/timing.json";
import t07 from "./chapters/ch07/timing.json";
import t08 from "./chapters/ch08/timing.json";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Chapter01"
        component={Chapter01}
        durationInFrames={t01.totalFrames}
        fps={t01.fps}
        width={t01.width}
        height={t01.height}
      />
      <Composition
        id="Chapter02"
        component={Chapter02}
        durationInFrames={t02.totalFrames}
        fps={t02.fps}
        width={t02.width}
        height={t02.height}
      />
      <Composition
        id="Chapter03"
        component={Chapter03}
        durationInFrames={t03.totalFrames}
        fps={t03.fps}
        width={t03.width}
        height={t03.height}
      />
      <Composition
        id="Chapter04"
        component={Chapter04}
        durationInFrames={t04.totalFrames}
        fps={t04.fps}
        width={t04.width}
        height={t04.height}
      />
      <Composition
        id="Chapter05"
        component={Chapter05}
        durationInFrames={t05.totalFrames}
        fps={t05.fps}
        width={t05.width}
        height={t05.height}
      />
      <Composition
        id="Chapter06"
        component={Chapter06}
        durationInFrames={t06.totalFrames}
        fps={t06.fps}
        width={t06.width}
        height={t06.height}
      />
      <Composition
        id="Chapter07"
        component={Chapter07}
        durationInFrames={t07.totalFrames}
        fps={t07.fps}
        width={t07.width}
        height={t07.height}
      />
      <Composition
        id="Chapter08"
        component={Chapter08}
        durationInFrames={t08.totalFrames}
        fps={t08.fps}
        width={t08.width}
        height={t08.height}
      />
    </>
  );
};
