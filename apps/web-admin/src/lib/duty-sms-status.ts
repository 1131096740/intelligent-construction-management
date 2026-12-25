import type { DutySmsStatus } from "../api/duty-sms.api";

export const APPROVAL_SUBMIT_SMS_DIGEST_HINT =
  "系统将在工作日 09:30 / 14:30 汇总短信提醒审批人；如紧急请点击【短信催办】";

export const DUTY_SMS_DIGEST_SCHEDULED_TEXT =
  "已加入工作日 09:30 / 14:30 定时汇总提醒，急件可点短信催办";

const BASE_STATUS_LABELS: Record<DutySmsStatus["status"], string> = {
  queued: "等待发送",
  scheduled: DUTY_SMS_DIGEST_SCHEDULED_TEXT,
  failed: "发送失败",
  unknown: "发送结果待确认",
  accepted: "短信已发出，待对方接收确认",
  cancelled: "已取消"
};

export function isDutySmsDigestScheduled(
  notice: Pick<DutySmsStatus, "status" | "deliveryMode">
): boolean {
  return notice.status === "scheduled" || (notice.status === "queued" && notice.deliveryMode === "digest");
}

export function isDutySmsAbnormal(
  notice: Pick<DutySmsStatus, "status" | "deliveryMode">
): boolean {
  if (isDutySmsDigestScheduled(notice)) return false;
  return notice.status === "failed" || notice.status === "unknown";
}

export function canRetryDutySms(
  notice: Pick<DutySmsStatus, "status" | "canRetry" | "deliveryMode">
): boolean {
  return Boolean(notice.canRetry) && notice.status === "failed" && !isDutySmsDigestScheduled(notice);
}

export function formatDutySmsNextDigestAt(nextDigestAt?: string | null): string | null {
  if (!nextDigestAt) return null;
  const parsed = new Date(nextDigestAt);
  if (Number.isNaN(parsed.getTime())) return null;
  // 统一按北京时间（UTC+8）展示工作日汇总槽位，避免不同浏览器/ICU 环境格式漂移。
  const bj = new Date(parsed.getTime() + 8 * 60 * 60 * 1000);
  const month = bj.getUTCMonth() + 1;
  const day = bj.getUTCDate();
  const hours = String(bj.getUTCHours()).padStart(2, "0");
  const minutes = String(bj.getUTCMinutes()).padStart(2, "0");
  return `${month}月${day}日 ${hours}:${minutes}`;
}

export function formatDutySmsStatusText(
  notice: Pick<DutySmsStatus, "status" | "deliveryMode" | "nextDigestAt">
): string {
  if (isDutySmsDigestScheduled(notice)) {
    const formattedNext = formatDutySmsNextDigestAt(notice.nextDigestAt);
    return formattedNext
      ? `${DUTY_SMS_DIGEST_SCHEDULED_TEXT}（下一次汇总：${formattedNext}）`
      : DUTY_SMS_DIGEST_SCHEDULED_TEXT;
  }
  return BASE_STATUS_LABELS[notice.status] ?? "等待发送";
}
