import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import {
  COLORS,
  FONT_FAMILY,
  getActiveSubtitle,
  getRoleBadgeStyle,
  type RoleBadgeType,
  type SubtitleCue,
} from "../styles/tokens";

export const StudioBackdrop: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <AbsoluteFill
      style={{
        fontFamily: FONT_FAMILY,
        background: `radial-gradient(circle at 22% 16%, #18325C 0%, ${COLORS.studioBgBottom} 42%, ${COLORS.studioBgTop} 100%)`,
        color: COLORS.textPrimary,
        overflow: "hidden",
      }}
    >
      {/* Subtle architectural engineering blueprint grid */}
      <svg
        width="1920"
        height="1080"
        viewBox="0 0 1920 1080"
        style={{ position: "absolute", inset: 0, pointerEvents: "none", opacity: 0.14 }}
      >
        <defs>
          <pattern id="jgzg-grid" width="80" height="80" patternUnits="userSpaceOnUse">
            <path d="M 80 0 L 0 0 0 80" fill="none" stroke="#60A5FA" strokeWidth="0.7" />
          </pattern>
        </defs>
        <rect width="1920" height="1080" fill="url(#jgzg-grid)" />
      </svg>
      {children}
    </AbsoluteFill>
  );
};

export const TopRoleBadge: React.FC<{ roleBadge: RoleBadgeType; chapterTag?: string }> = ({
  roleBadge,
  chapterTag,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 18, stiffness: 140 } });
  const style = getRoleBadgeStyle(roleBadge);

  return (
    <>
      {chapterTag ? (
        <div
          style={{
            position: "absolute",
            top: 22,
            left: 26,
            padding: "8px 16px",
            borderRadius: 999,
            background: "rgba(15, 23, 42, 0.72)",
            border: "1px solid rgba(148, 163, 184, 0.24)",
            color: "#E2E8F0",
            fontSize: 18,
            fontWeight: 600,
            letterSpacing: "0.02em",
            backdropFilter: "blur(8px)",
            zIndex: 40,
            opacity: interpolate(enter, [0, 1], [0, 1]),
          }}
        >
          {chapterTag}
        </div>
      ) : null}

      <div
        style={{
          position: "absolute",
          top: 22,
          right: 26,
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "9px 20px",
          borderRadius: 999,
          background: style.bg,
          border: `1.5px solid ${style.border}`,
          color: style.text,
          fontSize: 22,
          fontWeight: 700,
          boxShadow: "0 10px 26px rgba(0, 0, 0, 0.28)",
          transform: `translateY(${interpolate(enter, [0, 1], [-10, 0])}px)`,
          opacity: interpolate(enter, [0, 1], [0, 1]),
          zIndex: 40,
        }}
      >
        <span
          style={{
            width: 10,
            height: 10,
            borderRadius: "50%",
            backgroundColor: style.dot,
            display: "inline-block",
          }}
        />
        <span>{roleBadge}</span>
      </div>
    </>
  );
};

export const SubtitleBar: React.FC<{ cues: SubtitleCue[] }> = ({ cues }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const timeSec = frame / fps;
  const active = getActiveSubtitle(cues, timeSec);

  if (!active) return null;

  const localSec = timeSec - active.startSec;
  const fade = interpolate(localSec, [0, 0.14], [0, 1], { extrapolateRight: "clamp" });

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 24,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        zIndex: 60,
        opacity: fade,
      }}
    >
      <div
        style={{
          maxWidth: 1420,
          padding: active.line2 ? "12px 34px" : "12px 32px",
          borderRadius: 14,
          background: COLORS.subtitleBg,
          border: `1.5px solid ${COLORS.subtitleBorder}`,
          boxShadow: "0 14px 36px rgba(0, 0, 0, 0.45)",
          textAlign: "center",
          lineHeight: 1.38,
        }}
      >
        <div
          style={{
            color: "#FFFFFF",
            fontSize: 30,
            fontWeight: 700,
            letterSpacing: "0.02em",
            textShadow: "0 2px 6px rgba(0,0,0,0.45)",
          }}
        >
          {active.line1}
        </div>
        {active.line2 ? (
          <div
            style={{
              color: "#E2E8F0",
              fontSize: 27,
              fontWeight: 600,
              marginTop: 2,
            }}
          >
            {active.line2}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export interface CalloutPlacement {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  maxWidth?: number;
}

export const CalloutCard: React.FC<{
  title?: string;
  text: string;
  tone?: "blue" | "amber" | "red" | "green";
  placement?: CalloutPlacement;
  enterFrame?: number;
}> = ({
  title = "操作要点",
  text,
  tone = "blue",
  placement = { bottom: 118, right: 44, maxWidth: 480 },
  enterFrame = 8,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = spring({
    frame: Math.max(0, frame - enterFrame),
    fps,
    config: { damping: 16, stiffness: 120 },
  });

  if (frame < enterFrame) return null;

  const palette = {
    blue: { accent: "#2563EB", badgeBg: "#DBEAFE", badgeText: "#1E40AF" },
    amber: { accent: "#D97706", badgeBg: "#FEF3C7", badgeText: "#92400E" },
    red: { accent: "#DC2626", badgeBg: "#FEE2E2", badgeText: "#991B1B" },
    green: { accent: "#059669", badgeBg: "#D1FAE5", badgeText: "#065F46" },
  }[tone];

  return (
    <div
      style={{
        position: "absolute",
        top: placement.top,
        bottom: placement.bottom,
        left: placement.left,
        right: placement.right,
        maxWidth: placement.maxWidth ?? 480,
        background: "rgba(255, 255, 255, 0.96)",
        borderRadius: 14,
        borderLeft: `6px solid ${palette.accent}`,
        boxShadow: "0 18px 44px rgba(2, 8, 23, 0.42)",
        padding: "16px 20px",
        color: "#0F172A",
        zIndex: 50,
        opacity: interpolate(progress, [0, 1], [0, 1]),
        transform: `translateY(${interpolate(progress, [0, 1], [14, 0])}px)`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <span
          style={{
            background: palette.badgeBg,
            color: palette.badgeText,
            fontSize: 16,
            fontWeight: 800,
            padding: "3px 10px",
            borderRadius: 999,
          }}
        >
          {title}
        </span>
      </div>
      <div style={{ fontSize: 21, fontWeight: 600, lineHeight: 1.48, color: "#1E293B" }}>
        {text}
      </div>
    </div>
  );
};
