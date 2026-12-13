export const EMPLOYEE_APPLICATION_STORAGE_KEY = "jiangkong-employee-application";

function resolveSessionStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function saveApplicationSessionToken(
  token: string,
  storage?: Storage | null
): void {
  const target = resolveSessionStorage(storage);
  if (!target) return;
  try {
    target.setItem(EMPLOYEE_APPLICATION_STORAGE_KEY, token);
  } catch {
    // Storage may be blocked in private browsing.
  }
}

export function clearApplicationSession(storage?: Storage | null): void {
  const target = resolveSessionStorage(storage);
  if (!target) return;
  try {
    target.removeItem(EMPLOYEE_APPLICATION_STORAGE_KEY);
  } catch {
    // Cleanup is best effort.
  }
}

export function getApplicationSessionToken(storage?: Storage | null): string {
  const target = resolveSessionStorage(storage);
  if (!target) return "";
  try {
    return target.getItem(EMPLOYEE_APPLICATION_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}
