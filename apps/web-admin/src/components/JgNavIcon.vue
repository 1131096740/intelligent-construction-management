<script setup lang="ts">
import { computed } from "vue";

export type JgNavIconName =
  | "home"
  | "search"
  | "approval"
  | "archive"
  | "project"
  | "contract"
  | "settlement"
  | "template"
  | "procurement"
  | "expense"
  | "payment"
  | "fund"
  | "flow"
  | "transfer"
  | "correction"
  | "ledger"
  | "audit"
  | "company"
  | "users"
  | "settings"
  | "menu"
  | "fold"
  | "unfold"
  | "chevron-right"
  | "notification"
  | "help-circle"
  | "download"
  | "copy"
  | "check";

interface SvgPrimitive {
  tag: string;
  d?: string;
  cx?: string | number;
  cy?: string | number;
  r?: string | number;
  x?: string | number;
  y?: string | number;
  width?: string | number;
  height?: string | number;
  rx?: string | number;
  ry?: string | number;
  x1?: string | number;
  y1?: string | number;
  x2?: string | number;
  y2?: string | number;
  points?: string;
  stroke?: string;
  strokeLinecap?: "square" | "round" | "butt";
  strokeWidth?: number;
  fill?: string;
}

/* Offline SVG geometry extracted from installed tdesign-icons-vue-next@0.4.4 (zero CDN dependency). */
const iconGeometry: Record<JgNavIconName, readonly SvgPrimitive[]> = {
  "home": [{"tag": "path", "d": "M9 14H15V21H9V14Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M3 10L12 2.5L21 10V21H3V10Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "search": [{"tag": "path", "d": "M15.8027 15.8037L21.106 21.107", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M15.8033 15.8033C12.8744 18.7322 8.12563 18.7322 5.1967 15.8033C2.26777 12.8744 2.26777 8.12563 5.1967 5.1967C8.12563 2.26777 12.8744 2.26777 15.8033 5.1967C18.7322 8.12563 18.7322 12.8744 15.8033 15.8033Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "approval": [{"tag": "path", "d": "M8 6V4H4V22H10M8 6H16M8 6V2H16V6M16 6V4H20V13", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M13.7578 19.4144L16.5862 22.2428L22.2431 16.5859", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "archive": [{"tag": "path", "d": "M22 10V20L2 20L2 7.5H9L11 10H22Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M22 6L13 6L11 3.5L2 3.5", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "project": [{"tag": "path", "d": "M7.00391 7V7.00391H7M7.00391 12V12.0039H7M7.00391 17V17.0039H7M21 16V21H17V16H21Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M11 21H3V3H11V11M11 21V11M11 21H21V11H11", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "contract": [{"tag": "path", "d": "M14 2V8H20M14 2H15L20 7V8M14 2H4V22H20V8", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M8.6 11H8V11.6M11.3999 11H11.9999V11.6M8 14.4004V15.0004H8.6M12 15H16V19H12V15Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "settlement": [{"tag": "path", "d": "M20 8V2H4V8M20 8H4M20 8V22H4V8", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M8 13H10M14 13H16M14 17H16M8 17H10", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "template": [{"tag": "path", "d": "M21 9V21H10M21 9H3M21 9V3H3V9M21 9H10M3 9V21H10M3 9H10M10 21V9", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "procurement": [{"tag": "path", "d": "M1 2H4L7 13L6 17H21M7 21C7 21.5523 6.55228 22 6 22C5.44772 22 5 21.5523 5 21C5 20.4477 5.44772 20 6 20C6.55228 20 7 20.4477 7 21ZM21 21C21 21.5523 20.5523 22 20 22C19.4477 22 19 21.5523 19 21C19 20.4477 19.4477 20 20 20C20.5523 20 21 20.4477 21 21ZM6.99947 13H18.9995L21.9995 4H4.54492L6.99947 13Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "expense": [{"tag": "path", "d": "M5 3H19M5 3V20L7.5 18L9.75 20L12 18L14.25 20L16.5 18L19 20V3M5 3H3M19 3H21", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M9 8H15M10 12H14", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "payment": [{"tag": "path", "d": "M22 4L2 4M22 4V20H2L2 4M22 4V10H2L2 4", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M9 15L6 15", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "fund": [{"tag": "path", "d": "M19 3H5.00002C3.89546 3 3.00003 3.89542 3.00002 4.99998C3.00001 6.10456 3.89544 7 5.00002 7H18M3 7V6M3 7H19C20.1045 7 21 7.89543 21 9V19C21 20.1046 20.1045 21 19 21H3V7ZM16 14H17", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "flow": [{"tag": "path", "d": "M21 21H3V3", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M20.5 8L15.5 13L11.5 9L6.5 14", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "transfer": [{"tag": "path", "d": "M21 14.5H4L9 19.5M3 9.5L20 9.5L15 4.5", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "correction": [{"tag": "path", "d": "M5.75 7H14C17.3137 7 20 9.68629 20 13C20 16.3137 17.3137 19 14 19L6.5 19M8 10.5L4.5 7L8 3.5", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "ledger": [{"tag": "path", "d": "M3 21H9M3 21H21M3 21V7M9 21H15M9 21V14M15 21H21M15 21V14M21 21V7M21 7H15M21 7V3H3V7M21 7H3M15 7H9M15 7V14M9 7H3M9 7V14M3 14H9M9 14H15M15 14H21", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "audit": [{"tag": "path", "d": "M3 4.65V12C3 19.35 12 22.5 12 22.5C12 22.5 21 19.35 21 12V4.65L12 1.5L3 4.65Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M8.17285 11.1716L11.0013 14L16.6581 8.34314", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "company": [{"tag": "path", "d": "M13 16H17V21H13z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M2.5 8H3.99991M3.99991 8H8.99991M3.99991 8V21H8.99991M3.99991 8C3.83324 6.66667 3.99981 4 6.49991 4M8.99991 8H10.5M8.99991 8V21M8.99991 8C9.16657 6.66667 9 4 6.49991 4M8.99991 21H21V11H9L8.99991 21ZM6.49991 4V2.5", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "users": [{"tag": "path", "d": "M16 8C16 10.2091 14.2091 12 12 12C9.79086 12 8 10.2091 8 8C8 5.79086 9.79086 4 12 4C14.2091 4 16 5.79086 16 8Z"}, {"tag": "path", "d": "M5 19C5 16.7909 6.79086 15 9 15H15C17.2091 15 19 16.7909 19 19V21H5V19Z"}, {"tag": "path", "d": "M16 8C16 10.2091 14.2091 12 12 12C9.79086 12 8 10.2091 8 8C8 5.79086 9.79086 4 12 4C14.2091 4 16 5.79086 16 8Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M5 19C5 16.7909 6.79086 15 9 15H15C17.2091 15 19 16.7909 19 19V21H5V19Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M7 4C4.79086 4 3 5.79086 3 8C3 10.2091 4.79086 12 7 12C3.68629 12 1 14.6863 1 18V21M23 21V18C23 14.6863 20.3137 12 17 12C19.2091 12 21 10.2091 21 8C21 5.79086 19.2091 4 17 4", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "settings": [{"tag": "path", "d": "M12.0001 2L20.6604 7V17L12.0001 22L3.33984 17V7L12.0001 2Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M16 12C16 14.2091 14.2091 16 12 16C9.79086 16 8 14.2091 8 12C8 9.79086 9.79086 8 12 8C14.2091 8 16 9.79086 16 12Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "menu": [{"tag": "path", "d": "M3 5H21M3 12H21M3 19H21", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "fold": [{"tag": "path", "d": "M21 19L3 19M21 12L10 12M21 5H3", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M4.75 12L3 13.5625L3 10.4375L4.75 12Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "unfold": [{"tag": "path", "d": "M21 19L3 19M21 5H3M21 12L12 12", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M5.79297 12.75L7.35547 11H4.23047L5.79297 12.75Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "chevron-right": [{"tag": "path", "d": "M9.5 17.5L15 12L9.5 6.5", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "notification": [{"tag": "path", "d": "M5 8V13L3 16V19H21V16L19 13V8C19 4.13401 15.866 1 12 1C8.13401 1 5 4.13401 5 8Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M8.5 19H15.5C15.5 20.933 13.933 22.5 12 22.5C10.067 22.5 8.5 20.933 8.5 19Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "help-circle": [{"tag": "circle", "cx": 12, "cy": 12, "r": 10, "stroke": "currentColor", "strokeWidth": 2}, {"tag": "path", "d": "M9.2 9.2C9.5 7.9 10.6 7 12 7C13.7 7 15 8.2 15 9.8C15 11.2 14 12 12.8 12.5C12.2 12.8 12 13.2 12 13.8V14.3", "stroke": "currentColor", "strokeLinecap": "round", "strokeWidth": 2}, {"tag": "circle", "cx": 12, "cy": 17.5, "r": 1, "fill": "currentColor"}],
  "download": [{"tag": "path", "d": "M16.5 10.5L12 15L7.5 10.5M12 13.75V4", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M20.5 15V20H3.5V15", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "copy": [{"tag": "path", "d": "M10 10H21V21H10V10Z", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}, {"tag": "path", "d": "M14 6.5V3L3 3L3 14H6.5", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}],
  "check": [{"tag": "path", "d": "M19.5708 7.37842L10.3785 16.5708L5.42871 11.6211", "stroke": "currentColor", "strokeLinecap": "square", "strokeWidth": 2}]
};

const props = withDefaults(defineProps<{ name: JgNavIconName; size?: number }>(), { size: 16 });
const primitives = computed(() => iconGeometry[props.name] ?? iconGeometry.ledger);
</script>

<template>
  <svg
    class="jg-nav-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <component
      :is="item.tag"
      v-for="(item, index) in primitives"
      :key="index"
      :d="item.d"
      :cx="item.cx"
      :cy="item.cy"
      :r="item.r"
      :x="item.x"
      :y="item.y"
      :width="item.width"
      :height="item.height"
      :rx="item.rx"
      :ry="item.ry"
      :x1="item.x1"
      :y1="item.y1"
      :x2="item.x2"
      :y2="item.y2"
      :points="item.points"
      :stroke="item.stroke"
      :stroke-linecap="item.strokeLinecap"
      :stroke-width="item.strokeWidth"
      :fill="item.fill ?? 'none'"
    />
  </svg>
</template>

<style scoped>
.jg-nav-icon {
  flex: 0 0 auto;
  display: inline-block;
}
</style>
