// WebCrypto 工具：与原 Node crypto 实现输出一致（HMAC-SHA256）。

const encoder = new TextEncoder();

async function hmacKey(secret) {
  const keyBytes = typeof secret === 'string' ? encoder.encode(secret) : secret;
  return crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function hmacSha256(secret, message) {
  const key = await hmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return new Uint8Array(signature);
}

export function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function hmacHex(secret, message) {
  return bytesToHex(await hmacSha256(secret, message));
}

/** 等长字符串的恒定时间比较（长度不同直接返回 false，与原 timingSafeEqual 用法一致） */
export function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * 订阅确认 / 退订 token，与原 src/lib/newsletter.tsx 完全兼容：
 * HMAC-SHA256(secret, email) 的 hex 前 32 位，secret 取
 * NEWSLETTER_TOKEN_SECRET，缺省回退 CRON_SECRET。已发出的确认与退订链接继续有效。
 */
export async function signSubscriberToken(env, email) {
  const secret = env.NEWSLETTER_TOKEN_SECRET || env.CRON_SECRET;
  if (!secret) throw new Error('NEWSLETTER_TOKEN_SECRET 或 CRON_SECRET 未配置，无法签发订阅确认链接');
  return (await hmacHex(secret, email)).slice(0, 32);
}

export async function verifySubscriberToken(env, email, token) {
  // 原实现 secret 缺失时 sign 抛错（退订页会 500）；这里改为校验失败返回 false，更稳妥。
  if (!env.NEWSLETTER_TOKEN_SECRET && !env.CRON_SECRET) return false;
  if (typeof token !== 'string') return false;
  const expected = await signSubscriberToken(env, email);
  return timingSafeEqualString(token, expected);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
