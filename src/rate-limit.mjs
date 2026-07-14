// In-memory abuse controls: per-IP token bucket (10 runs/hour) plus a
// per-instance global cap (300 runs/day). Good enough for a demo Lambda.

const BUCKET_CAPACITY = 10;
const REFILL_WINDOW_MS = 60 * 60 * 1000; // full bucket refills over one hour
const DAILY_CAP = 300;

const buckets = new Map(); // ip -> { tokens, last }
let dayKey = '';
let dayCount = 0;

export function allowRun(ip) {
  const now = Date.now();

  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== dayKey) {
    dayKey = today;
    dayCount = 0;
  }
  if (dayCount >= DAILY_CAP) {
    return { ok: false, message: 'Demo capacity reached for today. Try again tomorrow.' };
  }

  prune(now);

  let bucket = buckets.get(ip);
  if (!bucket) {
    bucket = { tokens: BUCKET_CAPACITY, last: now };
    buckets.set(ip, bucket);
  }
  bucket.tokens = Math.min(BUCKET_CAPACITY, bucket.tokens + ((now - bucket.last) * BUCKET_CAPACITY) / REFILL_WINDOW_MS);
  bucket.last = now;

  if (bucket.tokens < 1) {
    return { ok: false, message: 'Demo limit reached: try again in an hour.' };
  }
  bucket.tokens -= 1;
  dayCount += 1;
  return { ok: true };
}

function prune(now) {
  for (const [ip, bucket] of buckets) {
    if (now - bucket.last > REFILL_WINDOW_MS) buckets.delete(ip);
  }
}
