import React from "react";
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { FONT_FAMILY } from "../styles/tokens";

export const STAGE_W = 1580;
export const STAGE_H = 987.5; // exact 16:10 match to 2880x1800
export const STAGE_LEFT = (1920 - STAGE_W) / 2; // 170
export const STAGE_TOP = 18;

export interface CameraKeyframe {
  frame: number;
  zoom: number;
  focusX: number; // % of screenshot width (0..100)
  focusY: number; // % of screenshot height (0..100)
}

export interface SpotlightSpec {
  startFrame: number;
  endFrame: number;
  x: number; // %
  y: number; // %
  w: number; // %
  h: number; // %
  label?: string;
  labelSide?: "right" | "left" | "bottom" | "top";
  color?: string;
  dimOutside?: boolean;
}

export interface CursorWaypoint {
  frame: number;
  x: number; // %
  y: number; // %
  click?: boolean;
}

export interface MagnifierSpec {
  startFrame: number;
  endFrame: number;
  targetX: number; // % center on source screenshot
  targetY: number; // % center on source screenshot
  boxX: number; // px relative to stage
  boxY: number; // px relative to stage
  boxW: number;
  boxH: number;
  zoom?: number;
  title?: string;
}

function interpolateKeyframes(frame: number, keyframes: CameraKeyframe[]) {
  if (keyframes.length === 0) return { zoom: 1, focusX: 50, focusY: 50 };
  if (frame <= keyframes[0].frame) return keyframes[0];
  if (frame >= keyframes[keyframes.length - 1].frame) return keyframes[keyframes.length - 1];

  for (let i = 0; i < keyframes.length - 1; i += 1) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      const span = Math.max(1, b.frame - a.frame);
      const t = (frame - a.frame) / span;
      // Smooth cubic ease-in-out
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      return {
        zoom: a.zoom + (b.zoom - a.zoom) * eased,
        focusX: a.focusX + (b.focusX - a.focusX) * eased,
        focusY: a.focusY + (b.focusY - a.focusY) * eased,
      };
    }
  }
  return keyframes[keyframes.length - 1];
}

function interpolateCursor(frame: number, waypoints: CursorWaypoint[]) {
  if (waypoints.length === 0) return null;
  if (frame < waypoints[0].frame) return null;
  const last = waypoints[waypoints.length - 1];
  if (frame >= last.frame) return { x: last.x, y: last.y, clickAge: frame - last.frame, clicked: Boolean(last.click) };

  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      const span = Math.max(1, b.frame - a.frame);
      const t = (frame - a.frame) / span;
      const eased = 1 - Math.pow(1 - t, 3);
      return {
        x: a.x + (b.x - a.x) * eased,
        y: a.y + (b.y - a.y) * eased,
        clickAge: a.click ? frame - a.frame : 999,
        clicked: Boolean(a.click),
      };
    }
  }
  return null;
}

export const UiShowcaseStage: React.FC<{
  screenshotFile: string;
  camera?: CameraKeyframe[];
  spotlights?: SpotlightSpec[];
  cursor?: CursorWaypoint[];
  magnifiers?: MagnifierSpec[];
  fadeInFrames?: number;
}> = ({
  screenshotFile,
  camera = [{ frame: 0, zoom: 1, focusX: 50, focusY: 50 }],
  spotlights = [],
  cursor = [],
  magnifiers = [],
  fadeInFrames = 10,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const cam = interpolateKeyframes(frame, camera);
  // Clamp translation so zoomed image never pulls past frame edges
  const rawTx = (50 - cam.focusX) * 0.01 * STAGE_W * cam.zoom;
  const rawTy = (50 - cam.focusY) * 0.01 * STAGE_H * cam.zoom;
  const maxTx = Math.max(0, ((cam.zoom - 1) * STAGE_W) / 2);
  const maxTy = Math.max(0, ((cam.zoom - 1) * STAGE_H) / 2);
  const tx = Math.max(-maxTx, Math.min(maxTx, rawTx));
  const ty = Math.max(-maxTy, Math.min(maxTy, rawTy));

  const stageOpacity =
    fadeInFrames > 0 ? interpolate(frame, [0, fadeInFrames], [0, 1], { extrapolateRight: "clamp" }) : 1;

  const cursorState = interpolateCursor(frame, cursor);

  // Check if any click occurred recently (within 18 frames)
  let recentClickRipple: { x: number; y: number; age: number } | null = null;
  for (const wp of cursor) {
    if (wp.click && frame >= wp.frame && frame <= wp.frame + 20) {
      recentClickRipple = { x: wp.x, y: wp.y, age: frame - wp.frame };
    }
  }

  return (
    <div
      style={{
        position: "absolute",
        left: STAGE_LEFT,
        top: STAGE_TOP,
        width: STAGE_W,
        height: STAGE_H,
        borderRadius: 16,
        overflow: "hidden",
        backgroundColor: "#FFFFFF",
        boxShadow: "0 26px 70px rgba(2, 6, 23, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.14)",
        opacity: stageOpacity,
      }}
    >
      {/* Zoomed / Panned Coordinate Container */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          transform: `translate(${tx}px, ${ty}px) scale(${cam.zoom})`,
          transformOrigin: "50% 50%",
        }}
      >
        <Img
          src={staticFile(`captures/${screenshotFile}`)}
          style={{
            width: STAGE_W,
            height: STAGE_H,
            display: "block",
            objectFit: "fill",
          }}
        />

        {/* Spotlights */}
        {spotlights.map((sp, idx) => {
          if (frame < sp.startFrame || frame > sp.endFrame) return null;
          const enter = spring({
            frame: frame - sp.startFrame,
            fps,
            config: { damping: 16, stiffness: 180 },
          });
          const pulse = 1 + Math.sin(((frame - sp.startFrame) / fps) * 4.5) * 0.008;
          const boxColor = sp.color ?? "#EF4444";
          const px = (sp.x / 100) * STAGE_W;
          const py = (sp.y / 100) * STAGE_H;
          const pw = (sp.w / 100) * STAGE_W;
          const ph = (sp.h / 100) * STAGE_H;

          const labelPos = (() => {
            const side = sp.labelSide ?? "right";
            if (side === "right") return { left: px + pw + 14, top: py + Math.max(0, ph / 2 - 22) };
            if (side === "left") return { right: STAGE_W - px + 14, top: py + Math.max(0, ph / 2 - 22) };
            if (side === "bottom") return { left: px, top: py + ph + 12 };
            return { left: px, bottom: STAGE_H - py + 12 };
          })();

          return (
            <React.Fragment key={`${sp.startFrame}-${idx}`}>
              {sp.dimOutside ? (
                <div
                  style={{
                    position: "absolute",
                    left: px,
                    top: py,
                    width: pw,
                    height: ph,
                    borderRadius: 10,
                    boxShadow: "0 0 0 9999px rgba(7, 13, 25, 0.42)",
                    pointerEvents: "none",
                  }}
                />
              ) : null}

              <div
                style={{
                  position: "absolute",
                  left: px,
                  top: py,
                  width: pw,
                  height: ph,
                  borderRadius: 10,
                  border: `3.5px solid ${boxColor}`,
                  boxShadow: `0 0 0 3px rgba(255,255,255,0.85), 0 8px 24px ${boxColor}55`,
                  transform: `scale(${interpolate(enter, [0, 1], [1.08, 1]) * pulse})`,
                  opacity: interpolate(enter, [0, 1], [0, 1]),
                  pointerEvents: "none",
                }}
              />

              {sp.label ? (
                <div
                  style={{
                    position: "absolute",
                    ...labelPos,
                    background: boxColor,
                    color: "#FFFFFF",
                    fontFamily: FONT_FAMILY,
                    fontSize: 19 / Math.max(1, cam.zoom * 0.72),
                    fontWeight: 700,
                    padding: "6px 14px",
                    borderRadius: 8,
                    whiteSpace: "nowrap",
                    boxShadow: "0 10px 22px rgba(0,0,0,0.34)",
                    opacity: interpolate(enter, [0, 1], [0, 1]),
                    pointerEvents: "none",
                    zIndex: 25,
                  }}
                >
                  {sp.label}
                </div>
              ) : null}
            </React.Fragment>
          );
        })}

        {/* Click Ripple */}
        {recentClickRipple ? (
          <div
            style={{
              position: "absolute",
              left: (recentClickRipple.x / 100) * STAGE_W - 28,
              top: (recentClickRipple.y / 100) * STAGE_H - 28,
              width: 56,
              height: 56,
              borderRadius: "50%",
              border: "3px solid #EF4444",
              background: "rgba(239, 68, 68, 0.22)",
              transform: `scale(${interpolate(recentClickRipple.age, [0, 20], [0.25, 1.55])})`,
              opacity: interpolate(recentClickRipple.age, [0, 20], [0.95, 0]),
              pointerEvents: "none",
              zIndex: 28,
            }}
          />
        ) : null}

        {/* Simulated Crisp Pointer Cursor */}
        {cursorState ? (
          <div
            style={{
              position: "absolute",
              left: (cursorState.x / 100) * STAGE_W - 4,
              top: (cursorState.y / 100) * STAGE_H - 2,
              transform: `scale(${
                cursorState.clickAge < 8
                  ? interpolate(cursorState.clickAge, [0, 4, 8], [1, 0.84, 1])
                  : 1
              })`,
              transformOrigin: "4px 2px",
              filter: "drop-shadow(0 4px 8px rgba(0, 0, 0, 0.45))",
              pointerEvents: "none",
              zIndex: 30,
            }}
          >
            <svg width="34" height="38" viewBox="0 0 34 38" fill="none">
              <path
                d="M3 2L3 30L10.2 23.2L15.6 34.4L20.4 32.1L15.1 21.1L25.5 21.1L3 2Z"
                fill="#0F172A"
                stroke="#FFFFFF"
                strokeWidth="2.4"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        ) : null}
      </div>

      {/* High-DPI Floating Magnifier Loupes (drawn unscaled over the stage!) */}
      {magnifiers.map((mag, idx) => {
        if (frame < mag.startFrame || frame > mag.endFrame) return null;
        const enter = spring({
          frame: frame - mag.startFrame,
          fps,
          config: { damping: 16, stiffness: 150 },
        });
        const headerH = mag.title ? 40 : 0;
        const viewportH = mag.boxH - headerH;
        const magZoom = mag.zoom ?? 2.2;
        const innerW = STAGE_W * magZoom;
        const innerH = STAGE_H * magZoom;
        const offsetX = mag.boxW / 2 - (mag.targetX / 100) * innerW;
        const offsetY = viewportH / 2 - (mag.targetY / 100) * innerH;

        return (
          <div
            key={`${mag.startFrame}-${idx}`}
            style={{
              position: "absolute",
              left: mag.boxX,
              top: mag.boxY,
              width: mag.boxW,
              height: mag.boxH,
              borderRadius: 16,
              overflow: "hidden",
              border: "3px solid #EF4444",
              boxShadow: "0 24px 56px rgba(2, 6, 23, 0.58), 0 0 0 4px rgba(255, 255, 255, 0.92)",
              backgroundColor: "#FFFFFF",
              transform: `scale(${interpolate(enter, [0, 1], [0.88, 1])})`,
              opacity: interpolate(enter, [0, 1], [0, 1]),
              zIndex: 35,
              display: "flex",
              flexDirection: "column",
            }}
          >
            {mag.title ? (
              <div
                style={{
                  height: headerH,
                  flexShrink: 0,
                  background: "#DC2626",
                  color: "#FFFFFF",
                  fontFamily: FONT_FAMILY,
                  fontSize: 18,
                  fontWeight: 700,
                  padding: "0 16px",
                  display: "flex",
                  alignItems: "center",
                  letterSpacing: "0.02em",
                }}
              >
                {mag.title}
              </div>
            ) : null}
            <div style={{ position: "relative", flex: 1, overflow: "hidden", backgroundColor: "#FFFFFF" }}>
              <Img
                src={staticFile(`captures/${screenshotFile}`)}
                style={{
                  position: "absolute",
                  left: offsetX,
                  top: offsetY,
                  width: innerW,
                  height: innerH,
                  maxWidth: "none",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
