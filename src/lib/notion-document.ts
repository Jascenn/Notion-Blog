/*
 * [INPUT]: 依赖 notion.ts 的受限只读请求，不经过 Markdown 转换。
 * [OUTPUT]: 导出 Notion 原生块、富文本、属性类型与页面读取函数。
 * [POS]: 受保护校对页的数据层；保留空段落、嵌套与原始样式。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fetchNotionPreviewJson } from './notion';

type JsonObject = Record<string, unknown>;
export interface NotionSpan {
  text: string;
  href?: string;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  code: boolean;
}
export interface NotionSourceBlock {
  id: string;
  type: string;
  text: NotionSpan[];
  caption: NotionSpan[];
  children: NotionSourceBlock[];
  color: string;
  url: string;
  language: string;
  checked: boolean;
  icon: string;
  cells: NotionSpan[][];
  columnHeader: boolean;
  rowHeader: boolean;
  toggleable: boolean;
}
export interface NotionProperty {
  name: string;
  type: string;
  text: string;
  tags: { name: string; color: string }[];
  checked?: boolean;
  href?: string;
}
export interface NotionDocument {
  id: string;
  title: string;
  icon: string;
  cover: string;
  properties: NotionProperty[];
  blocks: NotionSourceBlock[];
}

function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function string(value: unknown): string { return typeof value === 'string' ? value : ''; }
function mediaUrl(value: unknown): string {
  const data = object(value);
  return string(object(data.external).url) || string(object(data.file).url) || string(data.url);
}
function icon(value: unknown): string {
  const data = object(value);
  return string(data.emoji) || mediaUrl(data);
}

export function notionSpans(value: unknown): NotionSpan[] {
  return array(value).map(item => {
    const data = object(item);
    const annotation = object(data.annotations);
    const text = object(data.text);
    const mention = object(data.mention);
    return {
      text: string(data.plain_text) || string(text.content) || string(object(data.equation).expression) || string(object(mention.page).id),
      href: string(data.href) || string(object(text.link).url) || undefined,
      color: string(annotation.color) || 'default',
      bold: annotation.bold === true,
      italic: annotation.italic === true,
      underline: annotation.underline === true,
      strikethrough: annotation.strikethrough === true,
      code: annotation.code === true,
    };
  });
}

function plain(value: unknown): string { return notionSpans(value).map(span => span.text).join(''); }

export function notionProperties(value: unknown): NotionProperty[] {
  return Object.entries(object(value)).flatMap(([name, item]) => {
    const property = object(item);
    const type = string(property.type);
    if (type === 'title') return [];
    const raw = property[type];
    const data = object(raw);
    let text = '';
    let href: string | undefined;
    let checked: boolean | undefined;
    let tags: NotionProperty['tags'] = [];
    if (type === 'rich_text') text = plain(raw);
    else if (type === 'select' || type === 'status' || type === 'multi_select') {
      tags = (type === 'multi_select' ? array(raw) : raw ? [raw] : []).map(tag => ({ name: string(object(tag).name), color: string(object(tag).color) || 'default' }));
    } else if (type === 'checkbox') checked = raw === true;
    else if (type === 'date') text = [string(data.start), string(data.end)].filter(Boolean).join(' → ');
    else if (type === 'people') text = array(raw).map(person => string(object(person).name)).filter(Boolean).join(', ');
    else if (type === 'files') text = array(raw).map(file => string(object(file).name)).filter(Boolean).join(', ');
    else if (type === 'relation') text = array(raw).map(page => string(object(page).id)).join(', ');
    else if (type === 'formula') {
      const formulaValue = data[string(data.type)];
      text = typeof formulaValue === 'boolean' ? String(formulaValue) : typeof formulaValue === 'number' ? String(formulaValue) : string(formulaValue) || string(object(formulaValue).start);
    } else if (typeof raw === 'number') text = String(raw);
    else if (typeof raw === 'string') text = raw;
    else if (type === 'unique_id') text = `${string(data.prefix)}${data.number ?? ''}`;
    else if (type === 'rollup') text = typeof data.number === 'number' ? String(data.number) : string(object(data.date).start);
    else text = string(data.name);
    if (type === 'url') href = text || undefined;
    if (type === 'email') href = text ? `mailto:${text}` : undefined;
    return [{ name, type, text, href, tags, checked }];
  }).sort((first, second) => first.name.localeCompare(second.name, 'en'));
}

export function notionBlock(value: unknown, children: NotionSourceBlock[] = []): NotionSourceBlock {
  const block = object(value);
  const type = string(block.type);
  const data = object(block[type]);
  const expression = string(data.expression);
  return {
    id: string(block.id), type,
    text: notionSpans(data.rich_text ?? (expression ? [{ plain_text: expression }] : undefined)),
    caption: notionSpans(data.caption), children,
    color: string(data.color) || 'default',
    url: mediaUrl(data), language: string(data.language), checked: data.checked === true,
    icon: icon(data.icon),
    cells: array(data.cells).map(notionSpans),
    columnHeader: data.has_column_header === true, rowHeader: data.has_row_header === true,
    toggleable: data.is_toggleable === true,
  };
}

export async function getNotionDocument(pageId: string): Promise<NotionDocument> {
  let count = 0;
  async function children(parentId: string, ancestors: string[] = []): Promise<NotionSourceBlock[]> {
    if (ancestors.includes(parentId) || ancestors.length > 16) throw new Error('Notion block nesting exceeds preview limits');
    const values: unknown[] = [];
    const cursors = new Set<string>();
    let cursor = '';
    do {
      const params = new URLSearchParams({ page_size: '100' });
      if (cursor) params.set('start_cursor', cursor);
      const response = await fetchNotionPreviewJson(`/blocks/${parentId}/children?${params}`);
      const batch = array(response.results);
      count += batch.length;
      if (count > 5000) throw new Error('Notion page exceeds preview block limit');
      values.push(...batch);
      cursor = response.has_more ? string(response.next_cursor) : '';
      if (response.has_more && !cursor) throw new Error('Notion pagination is incomplete');
      if (cursor && cursors.has(cursor)) throw new Error('Notion pagination cursor repeated');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const result: NotionSourceBlock[] = [];
    for (let offset = 0; offset < values.length; offset += 3) {
      const batch = await Promise.all(values.slice(offset, offset + 3).map(async value => {
        const raw = object(value);
        const syncedId = string(object(object(raw.synced_block).synced_from).block_id);
        const nested = raw.has_children || syncedId
          ? await children(syncedId || string(raw.id), [...ancestors, parentId]) : [];
        return notionBlock(raw, nested);
      }));
      result.push(...batch);
    }
    return result;
  }
  const [page, blocks] = await Promise.all([fetchNotionPreviewJson(`/pages/${pageId}`), children(pageId)]);
  const titleProperty = Object.values(object(page.properties)).find(value => object(value).type === 'title');
  return {
    id: pageId, title: plain(object(titleProperty).title), icon: icon(page.icon), cover: mediaUrl(page.cover),
    properties: notionProperties(page.properties), blocks,
  };
}
