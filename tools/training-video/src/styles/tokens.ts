export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;

export const FONT_FAMILY =
  "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif";

export const COLORS = {
  studioBgTop: "#091324",
  studioBgBottom: "#12233F",
  panelBg: "rgba(13, 25, 45, 0.90)",
  panelBorder: "rgba(148, 163, 184, 0.24)",
  brandBlue: "#0052D9",
  brandBlueLight: "#3B82F6",
  brandBlueSoft: "#EFF6FF",
  accentRed: "#EF4444",
  accentRedDark: "#DC2626",
  accentAmber: "#F59E0B",
  accentGreen: "#10B981",
  accentPurple: "#7C3AED",
  textPrimary: "#F8FAFC",
  textSecondary: "#CBD5E1",
  textMuted: "#94A3B8",
  subtitleBg: "rgba(7, 13, 24, 0.90)",
  subtitleBorder: "rgba(148, 163, 184, 0.28)",
} as const;

export type RoleBadgeType = "全员" | "双人配合" | "专员做" | "主管审" | string;

export function getRoleBadgeStyle(badge: RoleBadgeType): {
  bg: string;
  text: string;
  border: string;
  dot: string;
} {
  switch (badge) {
    case "专员做":
      return {
        bg: "rgba(219, 234, 254, 0.96)",
        text: "#1E40AF",
        border: "rgba(59, 130, 246, 0.45)",
        dot: "#2563EB",
      };
    case "主管审":
      return {
        bg: "rgba(254, 243, 199, 0.96)",
        text: "#92400E",
        border: "rgba(245, 158, 11, 0.50)",
        dot: "#D97706",
      };
    case "双人配合":
      return {
        bg: "rgba(237, 233, 254, 0.96)",
        text: "#5B21B6",
        border: "rgba(139, 92, 246, 0.45)",
        dot: "#7C3AED",
      };
    case "综合部用印":
      return {
        bg: "rgba(252, 231, 243, 0.96)",
        text: "#9D174D",
        border: "rgba(236, 72, 153, 0.45)",
        dot: "#DB2777",
      };
    case "财务核对":
      return {
        bg: "rgba(209, 250, 229, 0.96)",
        text: "#065F46",
        border: "rgba(16, 185, 129, 0.45)",
        dot: "#059669",
      };
    default:
      return {
        bg: "rgba(224, 242, 254, 0.96)",
        text: "#075985",
        border: "rgba(14, 165, 233, 0.45)",
        dot: "#0284C7",
      };
  }
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  line1: string;
  line2?: string;
}

export function getActiveSubtitle(cues: SubtitleCue[], timeSec: number): SubtitleCue | null {
  for (const cue of cues) {
    if (timeSec >= cue.startSec && timeSec <= cue.endSec) {
      return cue;
    }
  }
  return null;
}
