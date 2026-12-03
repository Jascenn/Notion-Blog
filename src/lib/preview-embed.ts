/*
 * [INPUT]: 依赖 PREVIEW_SECRET、Web Crypto 与允许嵌入的工作台源。
 * [OUTPUT]: 提供单篇只读凭据签发、验证和路径权限判定。
 * [POS]: 博客预览嵌入边界；工作台不接收长期密钥或正文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const SITE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' blob: data: https: *.notion.so *.amazonaws.com; font-src 'self' data: https:; connect-src 'self' https:; frame-src 'self' https:;";
export const WORKBENCH_ORIGINS = ['http://127.0.0.1:8787', 'http://localhost:8787'];
const EMBED_TTL_SECONDS = 2 * 60 * 60;

export interface PreviewEmbedClaim {
  slug: string;
  parentOrigin: string;
  expiresAt: number;
}

function base64url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string): ArrayBuffer {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function key(secret: string) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(`preview-embed:v1:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createPreviewEmbedToken(slug: string, parentOrigin: string, secret: string, now = Date.now()) {
  if (!secret || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(slug) || !WORKBENCH_ORIGINS.includes(parentOrigin)) {
    throw new Error('Invalid preview embed request');
  }
  const claim: PreviewEmbedClaim = { slug, parentOrigin, expiresAt: Math.floor(now / 1000) + EMBED_TTL_SECONDS };
  const payload = base64url(new TextEncoder().encode(JSON.stringify(claim)));
  const signature = await crypto.subtle.sign('HMAC', await key(secret), new TextEncoder().encode(payload));
  return { token: `${payload}.${base64url(new Uint8Array(signature))}`, claim };
}

export async function verifyPreviewEmbedToken(token: string, secret: string, now = Date.now()): Promise<PreviewEmbedClaim | null> {
  try {
    if (!secret || token.length > 2048) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payload, signature] = parts;
    if (!await crypto.subtle.verify('HMAC', await key(secret), decode(signature), new TextEncoder().encode(payload))) return null;
    const claim = JSON.parse(new TextDecoder().decode(decode(payload))) as PreviewEmbedClaim;
    if (typeof claim.slug !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(claim.slug) || !WORKBENCH_ORIGINS.includes(claim.parentOrigin)) return null;
    const current = Math.floor(now / 1000);
    if (!Number.isInteger(claim.expiresAt) || claim.expiresAt <= current || claim.expiresAt > current + EMBED_TTL_SECONDS) return null;
    return claim;
  } catch { return null; }
}

export function embedAllowsPath(pathname: string, claim: PreviewEmbedClaim): boolean {
  const slug = claim.slug;
  return [
    `/preview/compare/${slug}`, `/api/preview/compare/${slug}`,
    `/preview/original/${slug}`, `/preview/optimized/en/${slug}`,
  ].includes(pathname);
}
