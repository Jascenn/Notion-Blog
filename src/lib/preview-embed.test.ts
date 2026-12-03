/*
 * [INPUT]: 依赖嵌入凭据签发、验证与路径授权函数。
 * [OUTPUT]: 验证过期、篡改、错误源和跨文章访问被拒绝。
 * [POS]: 内嵌预览认证的纯逻辑回归，不访问网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewEmbedToken, verifyPreviewEmbedToken, embedAllowsPath } from './preview-embed';

const TEST_SECRET = 'preview-embed-test-key';
const TEST_TIME = 1796292000000;
const ORIGIN = 'http://127.0.0.1:8787';

test('嵌入凭据只允许当前文章的四条只读路由', async () => {
  const { token, claim } = await createPreviewEmbedToken('article-a', ORIGIN, TEST_SECRET, TEST_TIME);
  assert.deepEqual(await verifyPreviewEmbedToken(token, TEST_SECRET, TEST_TIME), claim);
  for (const pathname of ['/preview/compare/article-a', '/api/preview/compare/article-a', '/preview/original/article-a', '/preview/optimized/en/article-a']) {
    assert.equal(embedAllowsPath(pathname, claim), true);
  }
  for (const pathname of ['/api/preview/posts', '/api/preview/embed/article-a', '/preview/compare/article-b', '/api/preview/compare/article-b', '/preview/original/article-a/extra']) {
    assert.equal(embedAllowsPath(pathname, claim), false);
  }
});

test('篡改、错误密钥与过期凭据不能通过', async () => {
  const { token, claim } = await createPreviewEmbedToken('article-a', ORIGIN, TEST_SECRET, TEST_TIME);
  const [payload, signature] = token.split('.');
  assert.equal(await verifyPreviewEmbedToken(`${payload}.${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`, TEST_SECRET, TEST_TIME), null);
  assert.equal(await verifyPreviewEmbedToken(token, 'different-test-key', TEST_TIME), null);
  assert.equal(await verifyPreviewEmbedToken(token, TEST_SECRET, claim.expiresAt * 1000), null);
  assert.equal(await verifyPreviewEmbedToken('invalid', TEST_SECRET, TEST_TIME), null);
});

test('签发端拒绝未知父源、非法 slug 和未配置的密钥', async () => {
  await assert.rejects(createPreviewEmbedToken('article-a', 'https://example.com', TEST_SECRET, TEST_TIME));
  await assert.rejects(createPreviewEmbedToken('../article-a', ORIGIN, TEST_SECRET, TEST_TIME));
  await assert.rejects(createPreviewEmbedToken('article-a', ORIGIN, '', TEST_TIME));
});
