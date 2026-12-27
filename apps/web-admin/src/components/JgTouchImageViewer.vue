<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { acquireBodyScrollLock } from "../lib/body-scroll-lock";

export interface JgTouchImageViewerItem {
  url: string;
  title?: string;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.2;
const ZOOM_STEP = 0.25;
const SWIPE_THRESHOLD_PX = 56;
const DOUBLE_TAP_WINDOW_MS = 300;
const DOUBLE_TAP_MAX_DIST_PX = 36;
const TAP_MOVE_TOLERANCE_PX = 8;

const props = withDefaults(
  defineProps<{
    visible: boolean;
    images: ReadonlyArray<string | JgTouchImageViewerItem>;
    titles?: ReadonlyArray<string>;
    index?: number;
    zIndex?: number;
    closeOnEscKeydown?: boolean;
    closeOnOverlayClick?: boolean;
  }>(),
  {
    titles: () => [],
    index: 0,
    zIndex: 2550,
    closeOnEscKeydown: true,
    closeOnOverlayClick: true
  }
);

const emit = defineEmits<{
  "update:visible": [value: boolean];
  "update:index": [value: number];
  close: [];
}>();

const viewerRef = ref<HTMLElement | null>(null);
const stageRef = ref<HTMLElement | null>(null);
const imageRef = ref<HTMLImageElement | null>(null);

const scale = ref(MIN_SCALE);
const translateX = ref(0);
const translateY = ref(0);
const rotation = ref(0);
const swipeOffsetX = ref(0);
const isGestureActive = ref(false);

type GestureMode = "idle" | "pinch" | "pan" | "swipe";

let gestureMode: GestureMode = "idle";
let pinchStartDist = 0;
let pinchStartScale = MIN_SCALE;
let pinchStartMidX = 0;
let pinchStartMidY = 0;
let pinchStartTranslateX = 0;
let pinchStartTranslateY = 0;
let touchStartX = 0;
let touchStartY = 0;
let touchLastX = 0;
let touchLastY = 0;
let touchStartTranslateX = 0;
let touchStartTranslateY = 0;
let touchMoved = false;
let lastTapTime = 0;
let lastTapX = 0;
let lastTapY = 0;
let lastTouchEndTime = 0;

let isMouseDragging = false;
let mouseStartX = 0;
let mouseStartY = 0;
let mouseStartTranslateX = 0;
let mouseStartTranslateY = 0;
let mouseDragged = false;
let suppressNextBackdropClick = false;

let listeningKeydown = false;
let listeningResize = false;
let releaseScrollLock: (() => void) | null = null;
let returnFocusTarget: HTMLElement | null = null;

interface TouchPointLike {
  clientX: number;
  clientY: number;
}

function readTouchPoints(list: TouchList | ReadonlyArray<TouchPointLike> | null | undefined): TouchPointLike[] {
  if (!list || typeof list.length !== "number") return [];
  const points: TouchPointLike[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const pt = list[i];
    if (pt && typeof pt.clientX === "number" && typeof pt.clientY === "number") {
      points.push({ clientX: pt.clientX, clientY: pt.clientY });
    }
  }
  return points;
}

const normalizedItems = computed<JgTouchImageViewerItem[]>(() =>
  props.images
    .map((item, idx) => {
      if (typeof item === "string") {
        return {
          url: item,
          title: props.titles[idx]?.trim() || ""
        };
      }
      return {
        url: item.url,
        title: item.title?.trim() || props.titles[idx]?.trim() || ""
      };
    })
    .filter((item) => Boolean(item.url))
);

const totalCount = computed(() => normalizedItems.value.length);

const clampedIndex = computed(() => {
  if (totalCount.value === 0) return 0;
  const raw = Number.isFinite(props.index) ? Math.trunc(props.index) : 0;
  return Math.max(0, Math.min(totalCount.value - 1, raw));
});

const currentItem = computed(() => normalizedItems.value[clampedIndex.value] ?? null);
const currentTitle = computed(() => currentItem.value?.title ?? "");
const counterText = computed(() =>
  totalCount.value > 0 ? `${clampedIndex.value + 1} / ${totalCount.value}` : ""
);
const canPrev = computed(() => clampedIndex.value > 0);
const canNext = computed(() => clampedIndex.value < totalCount.value - 1);
const isOpen = computed(() => props.visible && totalCount.value > 0);

const viewerRootStyle = computed(() =>
  props.zIndex !== 2550 ? { zIndex: props.zIndex } : undefined
);

const imageTransformStyle = computed(() => {
  const tx = scale.value > MIN_SCALE ? translateX.value : swipeOffsetX.value;
  const ty = scale.value > MIN_SCALE ? translateY.value : 0;
  return {
    transform: `translate3d(${tx}px, ${ty}px, 0) scale(${scale.value}) rotate(${rotation.value}deg)`
  };
});

function roundToTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampScale(next: number): number {
  return roundToTwo(Math.max(MIN_SCALE, Math.min(MAX_SCALE, next)));
}

function getPanBounds(nextScale: number): { maxX: number; maxY: number } {
  if (nextScale <= MIN_SCALE) return { maxX: 0, maxY: 0 };
  const stage = stageRef.value;
  const img = imageRef.value;
  const fallbackW = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 390;
  const fallbackH = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 640;
  const stageW = stage && stage.clientWidth > 0 ? stage.clientWidth : fallbackW;
  const stageH = stage && stage.clientHeight > 0 ? stage.clientHeight : fallbackH;

  const rawImgW = img && img.offsetWidth > 0 ? img.offsetWidth : 0;
  const rawImgH = img && img.offsetHeight > 0 ? img.offsetHeight : 0;

  if (rawImgW > 0 && rawImgH > 0) {
    const quarterTurns = Math.abs(Math.round(rotation.value / 90)) % 2;
    const effectiveW = quarterTurns === 1 ? rawImgH : rawImgW;
    const effectiveH = quarterTurns === 1 ? rawImgW : rawImgH;
    return {
      maxX: Math.max(0, roundToTwo((effectiveW * nextScale - stageW) / 2)),
      maxY: Math.max(0, roundToTwo((effectiveH * nextScale - stageH) / 2))
    };
  }

  return {
    maxX: roundToTwo(((nextScale - 1) * stageW) / 2),
    maxY: roundToTwo(((nextScale - 1) * stageH) / 2)
  };
}

function clampTranslate(x: number, y: number, nextScale: number): { x: number; y: number } {
  if (nextScale <= MIN_SCALE) return { x: 0, y: 0 };
  const { maxX, maxY } = getPanBounds(nextScale);
  return {
    x: Math.max(-maxX, Math.min(maxX, roundToTwo(x))),
    y: Math.max(-maxY, Math.min(maxY, roundToTwo(y)))
  };
}

function resetTransform() {
  scale.value = MIN_SCALE;
  translateX.value = 0;
  translateY.value = 0;
  rotation.value = 0;
  swipeOffsetX.value = 0;
  isGestureActive.value = false;
  gestureMode = "idle";
  lastTapTime = 0;
  lastTapX = 0;
  lastTapY = 0;
}

function setScale(next: number) {
  const clamped = clampScale(next);
  scale.value = clamped;
  const clampedPos = clampTranslate(translateX.value, translateY.value, clamped);
  translateX.value = clampedPos.x;
  translateY.value = clampedPos.y;
  swipeOffsetX.value = 0;
}

function zoomIn() {
  setScale(scale.value + ZOOM_STEP);
}

function zoomOut() {
  setScale(scale.value - ZOOM_STEP);
}

function rotateLeft() {
  rotation.value -= 90;
  const clampedPos = clampTranslate(translateX.value, translateY.value, scale.value);
  translateX.value = clampedPos.x;
  translateY.value = clampedPos.y;
}

function rotateRight() {
  rotation.value += 90;
  const clampedPos = clampTranslate(translateX.value, translateY.value, scale.value);
  translateX.value = clampedPos.x;
  translateY.value = clampedPos.y;
}

function toggleDoubleTapZoom() {
  if (scale.value > MIN_SCALE) {
    scale.value = MIN_SCALE;
    translateX.value = 0;
    translateY.value = 0;
    swipeOffsetX.value = 0;
  } else {
    scale.value = DOUBLE_TAP_SCALE;
    translateX.value = 0;
    translateY.value = 0;
    swipeOffsetX.value = 0;
  }
}

function goToIndex(nextIndex: number) {
  if (totalCount.value === 0) return;
  const bounded = Math.max(0, Math.min(totalCount.value - 1, nextIndex));
  if (bounded === clampedIndex.value) return;
  resetTransform();
  emit("update:index", bounded);
}

function prev() {
  if (!canPrev.value) return;
  goToIndex(clampedIndex.value - 1);
}

function next() {
  if (!canNext.value) return;
  goToIndex(clampedIndex.value + 1);
}

function closeViewer() {
  if (!props.visible) return;
  emit("update:visible", false);
  emit("close");
}

function handleTouchStart(event: TouchEvent) {
  const touches = readTouchPoints(event.touches);
  if (touches.length >= 2) {
    const t0 = touches[0]!;
    const t1 = touches[1]!;
    gestureMode = "pinch";
    isGestureActive.value = true;
    swipeOffsetX.value = 0;
    pinchStartDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    pinchStartScale = scale.value;
    pinchStartMidX = (t0.clientX + t1.clientX) / 2;
    pinchStartMidY = (t0.clientY + t1.clientY) / 2;
    pinchStartTranslateX = translateX.value;
    pinchStartTranslateY = translateY.value;
    lastTapTime = 0;
    touchMoved = true;
    return;
  }

  if (touches.length === 1) {
    const t0 = touches[0]!;
    touchStartX = t0.clientX;
    touchStartY = t0.clientY;
    touchLastX = t0.clientX;
    touchLastY = t0.clientY;
    touchStartTranslateX = translateX.value;
    touchStartTranslateY = translateY.value;
    touchMoved = false;
    gestureMode = scale.value > MIN_SCALE ? "pan" : "swipe";
    isGestureActive.value = true;
  }
}

function handleTouchMove(event: TouchEvent) {
  const touches = readTouchPoints(event.touches);
  if (gestureMode === "pinch" && touches.length >= 2) {
    event.preventDefault?.();
    const t0 = touches[0]!;
    const t1 = touches[1]!;
    const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    if (pinchStartDist > 0 && dist > 0) {
      const nextScale = clampScale(pinchStartScale * (dist / pinchStartDist));
      const midX = (t0.clientX + t1.clientX) / 2;
      const midY = (t0.clientY + t1.clientY) / 2;
      const clampedPos = clampTranslate(
        pinchStartTranslateX + (midX - pinchStartMidX),
        pinchStartTranslateY + (midY - pinchStartMidY),
        nextScale
      );
      scale.value = nextScale;
      translateX.value = clampedPos.x;
      translateY.value = clampedPos.y;
    }
    return;
  }

  if (gestureMode === "pan" && touches.length === 1) {
    event.preventDefault?.();
    const t0 = touches[0]!;
    const dx = t0.clientX - touchStartX;
    const dy = t0.clientY - touchStartY;
    touchLastX = t0.clientX;
    touchLastY = t0.clientY;
    if (Math.hypot(dx, dy) > TAP_MOVE_TOLERANCE_PX) {
      touchMoved = true;
    }
    const clampedPos = clampTranslate(
      touchStartTranslateX + dx,
      touchStartTranslateY + dy,
      scale.value
    );
    translateX.value = clampedPos.x;
    translateY.value = clampedPos.y;
    return;
  }

  if (gestureMode === "swipe" && touches.length === 1) {
    const t0 = touches[0]!;
    const dx = t0.clientX - touchStartX;
    const dy = t0.clientY - touchStartY;
    touchLastX = t0.clientX;
    touchLastY = t0.clientY;
    if (Math.hypot(dx, dy) > TAP_MOVE_TOLERANCE_PX) {
      touchMoved = true;
    }
    if (Math.abs(dx) >= Math.abs(dy)) {
      event.preventDefault?.();
      const atEdge =
        (dx > 0 && !canPrev.value) ||
        (dx < 0 && !canNext.value);
      swipeOffsetX.value = atEdge ? Math.round(dx * 0.25) : Math.round(dx);
    }
  }
}

function handleTouchEnd(event: TouchEvent) {
  const remaining = readTouchPoints(event.touches);
  const changed = readTouchPoints(event.changedTouches);
  lastTouchEndTime = Date.now();

  if (gestureMode === "pinch" && remaining.length === 1) {
    const t0 = remaining[0]!;
    touchStartX = t0.clientX;
    touchStartY = t0.clientY;
    touchLastX = t0.clientX;
    touchLastY = t0.clientY;
    touchStartTranslateX = translateX.value;
    touchStartTranslateY = translateY.value;
    touchMoved = true;
    gestureMode = scale.value > MIN_SCALE ? "pan" : "idle";
    isGestureActive.value = gestureMode === "pan";
    return;
  }

  if (remaining.length > 0) return;

  const endPt = changed[0] ?? { clientX: touchLastX, clientY: touchLastY };
  const finishedMode = gestureMode;
  const cancelled = event.type === "touchcancel";
  gestureMode = "idle";
  isGestureActive.value = false;

  if (finishedMode === "swipe" && !cancelled) {
    const dx = endPt.clientX - touchStartX;
    const dy = endPt.clientY - touchStartY;
    swipeOffsetX.value = 0;
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
      lastTapTime = 0;
      if (dx < 0) {
        next();
      } else {
        prev();
      }
      return;
    }
  } else {
    swipeOffsetX.value = 0;
  }

  if (!cancelled && !touchMoved && finishedMode !== "pinch") {
    const now = Date.now();
    if (
      lastTapTime > 0 &&
      now - lastTapTime <= DOUBLE_TAP_WINDOW_MS &&
      Math.hypot(endPt.clientX - lastTapX, endPt.clientY - lastTapY) <= DOUBLE_TAP_MAX_DIST_PX
    ) {
      toggleDoubleTapZoom();
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      lastTapX = endPt.clientX;
      lastTapY = endPt.clientY;
    }
  }
}

function handleDoubleClick() {
  if (Date.now() - lastTouchEndTime < 450) return;
  toggleDoubleTapZoom();
}

function handleWheel(event: WheelEvent) {
  event.preventDefault?.();
  if (event.deltaY < 0) {
    zoomIn();
  } else if (event.deltaY > 0) {
    zoomOut();
  }
}

function handleWindowMouseMove(event: MouseEvent) {
  if (!isMouseDragging) return;
  const dx = event.clientX - mouseStartX;
  const dy = event.clientY - mouseStartY;
  if (Math.hypot(dx, dy) > 4) {
    mouseDragged = true;
  }
  const clampedPos = clampTranslate(
    mouseStartTranslateX + dx,
    mouseStartTranslateY + dy,
    scale.value
  );
  translateX.value = clampedPos.x;
  translateY.value = clampedPos.y;
}

function detachMouseListeners() {
  if (typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
  window.removeEventListener("mousemove", handleWindowMouseMove);
  window.removeEventListener("mouseup", handleWindowMouseUp);
}

function handleWindowMouseUp() {
  if (!isMouseDragging) return;
  isMouseDragging = false;
  isGestureActive.value = false;
  if (mouseDragged) {
    suppressNextBackdropClick = true;
  }
  mouseDragged = false;
  detachMouseListeners();
}

function handleMouseDown(event: MouseEvent) {
  if (event.button !== 0 || scale.value <= MIN_SCALE) return;
  event.preventDefault?.();
  isMouseDragging = true;
  mouseDragged = false;
  isGestureActive.value = true;
  mouseStartX = event.clientX;
  mouseStartY = event.clientY;
  mouseStartTranslateX = translateX.value;
  mouseStartTranslateY = translateY.value;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);
  }
}

function handleStageClick(event: MouseEvent) {
  if (suppressNextBackdropClick) {
    suppressNextBackdropClick = false;
    return;
  }
  if (!props.closeOnOverlayClick) return;
  if (event.target === event.currentTarget) {
    closeViewer();
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (!isOpen.value) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape" && props.closeOnEscKeydown) {
    event.preventDefault?.();
    event.stopPropagation?.();
    closeViewer();
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault?.();
    event.stopPropagation?.();
    prev();
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault?.();
    event.stopPropagation?.();
    next();
  }
}

function attachKeydownListener() {
  if (listeningKeydown) return;
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("keydown", handleKeydown, true);
    listeningKeydown = true;
  }
}

function detachKeydownListener() {
  if (!listeningKeydown) return;
  if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
    document.removeEventListener("keydown", handleKeydown, true);
  }
  listeningKeydown = false;
}

function stopNavEventPropagation(event: Event) {
  event.stopPropagation?.();
}

function handleViewportResize() {
  if (!isOpen.value || scale.value <= MIN_SCALE) return;
  const clampedPos = clampTranslate(translateX.value, translateY.value, scale.value);
  translateX.value = clampedPos.x;
  translateY.value = clampedPos.y;
}

function attachResizeListeners() {
  if (listeningResize) return;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", handleViewportResize);
    window.addEventListener("orientationchange", handleViewportResize);
    listeningResize = true;
  }
}

function detachResizeListeners() {
  if (!listeningResize) return;
  if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("resize", handleViewportResize);
    window.removeEventListener("orientationchange", handleViewportResize);
  }
  listeningResize = false;
}

function lockBodyScroll() {
  if (releaseScrollLock) return;
  releaseScrollLock = acquireBodyScrollLock();
}

function unlockBodyScroll() {
  if (!releaseScrollLock) return;
  const release = releaseScrollLock;
  releaseScrollLock = null;
  release();
}

watch(
  isOpen,
  async (open) => {
    if (open) {
      resetTransform();
      if (
        typeof document !== "undefined" &&
        typeof HTMLElement !== "undefined" &&
        document.activeElement instanceof HTMLElement
      ) {
        returnFocusTarget = document.activeElement;
      }
      lockBodyScroll();
      attachKeydownListener();
      attachResizeListeners();
      await nextTick();
      viewerRef.value?.focus?.({ preventScroll: true });
    } else {
      detachMouseListeners();
      isMouseDragging = false;
      detachKeydownListener();
      detachResizeListeners();
      unlockBodyScroll();
      resetTransform();
      const target = returnFocusTarget;
      returnFocusTarget = null;
      if (target?.isConnected && typeof target.focus === "function") {
        await nextTick();
        target.focus({ preventScroll: true });
      }
    }
  },
  { immediate: true }
);

watch(clampedIndex, () => {
  resetTransform();
});

if (getCurrentInstance()) {
  onBeforeUnmount(() => {
    detachMouseListeners();
    detachKeydownListener();
    detachResizeListeners();
    unlockBodyScroll();
    returnFocusTarget = null;
  });
}

defineExpose({
  scale,
  translateX,
  translateY,
  rotation,
  clampedIndex,
  zoomIn,
  zoomOut,
  resetTransform,
  rotateLeft,
  rotateRight,
  toggleDoubleTapZoom,
  prev,
  next,
  closeViewer,
  handleTouchStart,
  handleTouchMove,
  handleTouchEnd,
  handleWheel,
  handleKeydown
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="isOpen && currentItem"
      ref="viewerRef"
      class="jg-touch-image-viewer"
      :style="viewerRootStyle"
      role="dialog"
      aria-modal="true"
      :aria-label="currentTitle || '图片全屏查看'"
      tabindex="-1"
    >
      <header class="jg-touch-image-viewer__bar jg-touch-image-viewer__bar--top">
        <div class="jg-touch-image-viewer__meta">
          <span
            class="jg-touch-image-viewer__counter"
            data-jg-viewer-counter
          >
            {{ counterText }}
          </span>
          <span
            v-if="currentTitle"
            class="jg-touch-image-viewer__title"
            :title="currentTitle"
          >
            {{ currentTitle }}
          </span>
        </div>
        <t-button
          size="small"
          variant="outline"
          theme="default"
          aria-label="关闭查看大图"
          @click="closeViewer"
        >
          关闭
        </t-button>
      </header>

      <div class="jg-touch-image-viewer__viewport">
        <div
          ref="stageRef"
          class="jg-touch-image-viewer__stage"
          :class="{
            'jg-touch-image-viewer__stage--zoomed': scale > MIN_SCALE,
            'jg-touch-image-viewer__stage--dragging': isGestureActive
          }"
          @click="handleStageClick"
          @dblclick="handleDoubleClick"
          @wheel="handleWheel"
          @mousedown="handleMouseDown"
          @touchstart="handleTouchStart"
          @touchmove="handleTouchMove"
          @touchend="handleTouchEnd"
          @touchcancel="handleTouchEnd"
        >
          <img
            ref="imageRef"
            class="jg-touch-image-viewer__img"
            :class="{ 'jg-touch-image-viewer__img--dragging': isGestureActive }"
            :src="currentItem.url"
            :alt="currentTitle || `第 ${clampedIndex + 1} 张图片`"
            :style="imageTransformStyle"
            draggable="false"
          >
        </div>

        <t-button
          v-if="totalCount > 1"
          class="jg-touch-image-viewer__nav jg-touch-image-viewer__nav--prev"
          size="medium"
          variant="outline"
          theme="default"
          :disabled="!canPrev"
          aria-label="上一张"
          @touchstart.stop="stopNavEventPropagation"
          @touchmove.stop="stopNavEventPropagation"
          @touchend.stop="stopNavEventPropagation"
          @touchcancel.stop="stopNavEventPropagation"
          @mousedown.stop="stopNavEventPropagation"
          @dblclick.stop="stopNavEventPropagation"
          @click.stop="prev"
        >
          上一张
        </t-button>

        <t-button
          v-if="totalCount > 1"
          class="jg-touch-image-viewer__nav jg-touch-image-viewer__nav--next"
          size="medium"
          variant="outline"
          theme="default"
          :disabled="!canNext"
          aria-label="下一张"
          @touchstart.stop="stopNavEventPropagation"
          @touchmove.stop="stopNavEventPropagation"
          @touchend.stop="stopNavEventPropagation"
          @touchcancel.stop="stopNavEventPropagation"
          @mousedown.stop="stopNavEventPropagation"
          @dblclick.stop="stopNavEventPropagation"
          @click.stop="next"
        >
          下一张
        </t-button>
      </div>

      <footer class="jg-touch-image-viewer__bar jg-touch-image-viewer__bar--bottom">
        <div class="jg-touch-image-viewer__controls">
          <t-button
            size="small"
            variant="outline"
            theme="default"
            :disabled="scale <= MIN_SCALE"
            aria-label="缩小"
            @click="zoomOut"
          >
            缩小
          </t-button>
          <span
            class="jg-touch-image-viewer__scale"
            role="status"
            aria-label="当前缩放比例"
          >
            {{ Math.round(scale * 100) }}%
          </span>
          <t-button
            size="small"
            variant="outline"
            theme="default"
            :disabled="scale >= MAX_SCALE"
            aria-label="放大"
            @click="zoomIn"
          >
            放大
          </t-button>
          <t-button
            size="small"
            variant="outline"
            theme="default"
            aria-label="1:1 还原"
            @click="resetTransform"
          >
            1:1
          </t-button>
          <t-button
            size="small"
            variant="outline"
            theme="default"
            aria-label="向左旋转"
            @click="rotateLeft"
          >
            左旋
          </t-button>
          <t-button
            size="small"
            variant="outline"
            theme="default"
            aria-label="向右旋转"
            @click="rotateRight"
          >
            右旋
          </t-button>
        </div>
      </footer>
    </div>
  </Teleport>
</template>

<style scoped>
.jg-touch-image-viewer {
  position: fixed;
  inset: 0;
  z-index: var(--jg-z-image-viewer, 2550);
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  background: var(--jg-viewer-backdrop-bg);
  background: color-mix(in srgb, var(--jg-color-text-primary) 92%, transparent);
  color: var(--jg-color-text-inverse);
  outline: none;
  overscroll-behavior: contain;
}

.jg-touch-image-viewer__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  min-width: 0;
  background: var(--jg-viewer-bar-bg);
  background: color-mix(in srgb, var(--jg-color-text-primary) 72%, transparent);
}

.jg-touch-image-viewer__bar--top {
  padding:
    max(var(--jg-space-sm), env(safe-area-inset-top))
    max(var(--jg-space-md), env(safe-area-inset-right))
    var(--jg-space-sm)
    max(var(--jg-space-md), env(safe-area-inset-left));
}

.jg-touch-image-viewer__bar--bottom {
  justify-content: center;
  padding:
    var(--jg-space-sm)
    max(var(--jg-space-md), env(safe-area-inset-right))
    max(var(--jg-space-sm), env(safe-area-inset-bottom))
    max(var(--jg-space-md), env(safe-area-inset-left));
}

.jg-touch-image-viewer__meta {
  display: flex;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
  flex: 1 1 0%;
}

.jg-touch-image-viewer__counter,
.jg-touch-image-viewer__scale {
  flex: 0 0 auto;
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-medium);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.jg-touch-image-viewer__scale {
  min-width: 44px;
  text-align: center;
}

.jg-touch-image-viewer__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--jg-font-size-compact);
  color: var(--jg-viewer-title-color);
  color: color-mix(in srgb, var(--jg-color-text-inverse) 86%, transparent);
}

.jg-touch-image-viewer__viewport {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
}

.jg-touch-image-viewer__stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}

.jg-touch-image-viewer__stage--zoomed {
  cursor: grab;
}

.jg-touch-image-viewer__stage--zoomed.jg-touch-image-viewer__stage--dragging {
  cursor: grabbing;
}

.jg-touch-image-viewer__img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  transform-origin: center center;
  will-change: transform;
  transition: transform var(--jg-duration-fast) var(--jg-ease-standard);
  user-select: none;
  -webkit-user-drag: none;
}

.jg-touch-image-viewer__img--dragging {
  transition: none;
}

.jg-touch-image-viewer__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
}

.jg-touch-image-viewer__nav--prev {
  left: max(var(--jg-space-md), env(safe-area-inset-left));
}

.jg-touch-image-viewer__nav--next {
  right: max(var(--jg-space-md), env(safe-area-inset-right));
}

.jg-touch-image-viewer__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--jg-space-xs);
}

.jg-touch-image-viewer :deep(.t-button) {
  color: var(--jg-color-text-inverse);
  background: var(--jg-viewer-btn-bg);
  background: color-mix(in srgb, var(--jg-color-bg-surface) 14%, transparent);
  border-color: var(--jg-viewer-btn-border);
  border-color: color-mix(in srgb, var(--jg-color-bg-surface) 30%, transparent);
}

.jg-touch-image-viewer :deep(.t-button:hover:not(:disabled)),
.jg-touch-image-viewer :deep(.t-button:focus-visible:not(:disabled)) {
  color: var(--jg-color-text-inverse);
  background: var(--jg-viewer-btn-hover-bg);
  background: color-mix(in srgb, var(--jg-color-bg-surface) 24%, transparent);
  border-color: var(--jg-viewer-btn-hover-border);
  border-color: color-mix(in srgb, var(--jg-color-bg-surface) 48%, transparent);
}

.jg-touch-image-viewer :deep(.t-button:disabled) {
  color: var(--jg-viewer-btn-disabled-color);
  color: color-mix(in srgb, var(--jg-color-text-inverse) 42%, transparent);
  background: var(--jg-viewer-btn-disabled-bg);
  background: color-mix(in srgb, var(--jg-color-bg-surface) 8%, transparent);
  border-color: var(--jg-viewer-btn-disabled-border);
  border-color: color-mix(in srgb, var(--jg-color-bg-surface) 16%, transparent);
}

@media (max-width: 767px) {
  .jg-touch-image-viewer {
    top: var(--jg-visible-top, 0px);
    height: var(--jg-visible-height, 100dvh);
    bottom: auto;
  }

  .jg-touch-image-viewer__nav {
    display: none;
  }

  .jg-touch-image-viewer__bar :deep(.t-button) {
    min-height: 44px;
  }
}
</style>
