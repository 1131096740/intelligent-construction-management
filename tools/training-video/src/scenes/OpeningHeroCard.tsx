import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { COLORS, FONT_FAMILY } from "../styles/tokens";

export const OpeningHeroCard: React.FC<{
  courseTitle: string;
  chapterNumber?: number;
  chapterTitle: string;
  projectName: string;
  projectCode: string;
}> = ({ courseTitle, chapterNumber = 1, chapterTitle, projectName, projectCode }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const enter = spring({ frame, fps, config: { damping: 18, stiffness: 120 } });
  const exitOpacity = interpolate(
    frame,
    [Math.max(0, durationInFrames - 12), durationInFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  return (
    <AbsoluteFill
      style={{
        fontFamily: FONT_FAMILY,
        justifyContent: "center",
        alignItems: "center",
        opacity: exitOpacity,
      }}
    >
      <div
        style={{
          width: 1460,
          padding: "64px 76px",
          borderRadius: 28,
          background:
            "linear-gradient(145deg, rgba(16, 33, 62, 0.94) 0%, rgba(10, 22, 43, 0.96) 100%)",
          border: "1.5px solid rgba(96, 165, 250, 0.28)",
          boxShadow: "0 36px 90px rgba(2, 6, 23, 0.65)",
          transform: `translateY(${interpolate(enter, [0, 1], [24, 0])}px) scale(${interpolate(
            enter,
            [0, 1],
            [0.96, 1]
          )})`,
          opacity: interpolate(enter, [0, 1], [0, 1]),
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 28 }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 12,
              background: COLORS.brandBlue,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 24,
              fontWeight: 800,
              color: "#FFFFFF",
              boxShadow: "0 8px 20px rgba(0, 82, 217, 0.45)",
            }}
          >
            建
          </div>
          <div
            style={{
              padding: "8px 20px",
              borderRadius: 999,
              background: "rgba(59, 130, 246, 0.16)",
              border: "1px solid rgba(96, 165, 250, 0.36)",
              color: "#93C5FD",
              fontSize: 22,
              fontWeight: 700,
            }}
          >
            {courseTitle}
          </div>
        </div>

        <div
          style={{
            fontSize: 66,
            fontWeight: 800,
            lineHeight: 1.24,
            color: "#FFFFFF",
            letterSpacing: "0.01em",
            marginBottom: 28,
          }}
        >
          第 {chapterNumber} 章 · {chapterTitle}
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 16,
            alignItems: "center",
          }}
        >
          <div
            style={{
              padding: "12px 24px",
              borderRadius: 14,
              background: "rgba(255, 255, 255, 0.08)",
              border: "1px solid rgba(255, 255, 255, 0.15)",
              color: "#E2E8F0",
              fontSize: 24,
              fontWeight: 600,
            }}
          >
            示范项目：{projectName}（{projectCode}）
          </div>
          <div
            style={{
              padding: "12px 24px",
              borderRadius: 14,
              background: "rgba(16, 185, 129, 0.14)",
              border: "1px solid rgba(52, 211, 153, 0.35)",
              color: "#6EE7B7",
              fontSize: 22,
              fontWeight: 700,
            }}
          >
            专员做 / 主管审 实操带教
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};
