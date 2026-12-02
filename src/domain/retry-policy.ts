const MAX_RETRY_MS = 15 * 60 * 1000;

export function retryDelayMs(attempt: number, random: () => number = Math.random) {
  const ceiling = Math.min(MAX_RETRY_MS, 5_000 * 2 ** Math.max(0, Math.min(8, attempt - 1)));
  return Math.round(ceiling * (0.5 + Math.max(0, Math.min(1, random())) * 0.5));
}

export function needsOperatorAction(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/rate.?limit|too many requests|HTTP 429|retry-after/i.test(message)) return false;
  return /ENOENT|not installed|install and authenticate|not authenticated|not logged in|authentication required|authentication.*expired|AUTH_EXPIRED|run `?twg login|please run \/login|claude auth login|no active session|login required|HTTP 401|HTTP 403|unauthori[sz]ed|\bforbidden\b|permission denied|missing remote base|project routing changed|no such image|image .*not known|invalid (?:tenant|project|tracker|bootstrap|configuration)|unsupported .*protocol|CLI lacks|lacks the required|lacks --|does not support|sandbox could not start|empty ident name|unable to auto-detect email address/i.test(
    message,
  );
}

export function retryAfterMs(error: unknown, now = Date.now()) {
  const candidate = error as { retryAfterMs?: unknown; message?: unknown };
  if (typeof candidate?.retryAfterMs === "number" && Number.isFinite(candidate.retryAfterMs))
    return Math.max(1_000, Math.min(MAX_RETRY_MS, candidate.retryAfterMs));
  const message = String(candidate?.message ?? "");
  const value = message.match(/retry-after\s*[:=]\s*([^\r\n]+)/i)?.[1]?.trim();
  if (value && /^\d+(?:\.\d+)?$/.test(value))
    return Math.max(1_000, Math.min(MAX_RETRY_MS, Number(value) * 1_000));
  const timestamp = value ? Date.parse(value) : NaN;
  if (Number.isFinite(timestamp)) return Math.max(1_000, Math.min(MAX_RETRY_MS, timestamp - now));
  return null;
}
