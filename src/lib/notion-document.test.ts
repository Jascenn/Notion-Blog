/*
 * [INPUT]: 依赖原生块归一化与 Node 测试替身。
 * [OUTPUT]: 验证空行、格式、属性零值、分页和嵌套不丢失。
 * [POS]: Notion 仿真数据契约回归测试，不访问网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { getNotionDocument, notionBlock, notionProperties, notionSpans } from './notion-document';

test('原生块保留空段落、富文本样式与嵌套', () => {
  const empty = notionBlock({ id: 'empty', type: 'paragraph', paragraph: { rich_text: [] } });
  const spans = notionSpans([{ plain_text: '保留\n换行', href: 'https://lingyi.me', annotations: { bold: true, code: true, color: 'yellow_background' } }]);
  const parent = notionBlock({ id: 'quote', type: 'quote', quote: { rich_text: [] } }, [empty]);
  assert.equal(empty.type, 'paragraph');
  assert.deepEqual(empty.text, []);
  assert.equal(parent.children[0], empty);
  assert.equal(spans[0].text, '保留\n换行');
  assert.equal(spans[0].color, 'yellow_background');
  assert.equal(spans[0].code, true);
  assert.equal(spans[0].bold, true);
});

test('属性保留空值、false、数字零与标签颜色，排除重复标题', () => {
  const properties = notionProperties({
    Title: { type: 'title', title: [] },
    Score: { type: 'number', number: 0 },
    Published: { type: 'checkbox', checkbox: false },
    Empty: { type: 'rich_text', rich_text: [] },
    Tags: { type: 'multi_select', multi_select: [{ name: '技术', color: 'blue' }] },
  });
  assert.equal(properties.length, 4);
  assert.equal(properties.find(item => item.name === 'Score')?.text, '0');
  assert.equal(properties.find(item => item.name === 'Published')?.checked, false);
  assert.equal(properties.find(item => item.name === 'Empty')?.text, '');
  assert.deepEqual(properties.find(item => item.name === 'Tags')?.tags, [{ name: '技术', color: 'blue' }]);
});

test('页面读取完整分页与子块，强制绕过缓存', async () => {
  const requests: string[] = [];
  const original = mock.method(globalThis, 'fetch', async (input: string | URL | Request, options?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    assert.equal(options?.cache, 'no-store');
    if (url.includes('/pages/')) return Response.json({ properties: { Title: { type: 'title', title: [{ plain_text: '原页' }] } } });
    if (url.includes('/blocks/bb/')) return Response.json({ results: [{ id: 'cc', type: 'paragraph', paragraph: { rich_text: [] } }], has_more: false });
    if (url.includes('start_cursor=')) return Response.json({ results: [{ id: 'dd', type: 'divider', divider: {} }], has_more: false });
    return Response.json({ results: [{ id: 'bb', type: 'toggle', has_children: true, toggle: { rich_text: [] } }], has_more: true, next_cursor: 'cursor-next' });
  });
  try {
    const document = await getNotionDocument('aa');
    assert.equal(document.title, '原页');
    assert.equal(document.blocks.length, 2);
    assert.equal(document.blocks[0].children[0].id, 'cc');
    assert.equal(document.blocks[1].type, 'divider');
    assert.equal(requests.length, 4);
  } finally { original.mock.restore(); }
});

test('读取失败明确报错，不把丢失正文伪装为空页面', async () => {
  const original = mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Not found' }, { status: 404 }));
  try { await assert.rejects(getNotionDocument('aa'), /404/); }
  finally { original.mock.restore(); }
});
