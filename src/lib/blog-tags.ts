/**
 * [INPUT]: 读取 Notion 标签名称和搜索网址参数。
 * [OUTPUT]: 提供稳定标签键、双语名称与兼容旧链接的解析函数。
 * [POS]: 搜索页和文章标签链接共用同一份标签映射。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const tags = [
  { key: 'notes', zh: '📝 随笔', en: '📝 Notes' },
  { key: 'tech', zh: '🛠️ 技术', en: '🛠️ Tech' },
  { key: 'sharing', zh: '🔗 分享', en: '🔗 Sharing' },
  { key: 'featured', zh: '❗ 重要', en: '❗ Featured' },
  { key: 'personal', zh: '👤 个人', en: '👤 Personal' },
  { key: 'start', zh: '🚀 开始', en: '🚀 Start' },
  { key: 'building-products', zh: '📚 做产品这件事', en: '📚 Building Products' },
];

function findTag(value: string) {
  return tags.find((tag) => tag.key === value || tag.zh === value || tag.en === value);
}

export function tagKey(value: string): string {
  return findTag(value)?.key ?? value;
}

export function tagLabel(value: string, locale: 'zh' | 'en'): string {
  return findTag(value)?.[locale] ?? value;
}

export function tagSearchHref(root: string, name: string): string {
  const params = new URLSearchParams({ tag: tagKey(name) });
  return `${root}/search?${params}`;
}

export function selectedTagKeys(params: Pick<URLSearchParams, 'getAll'>): string[] {
  // 旧链接在 tags 中用逗号分隔。新链接重复使用 tag，可保留名称内的逗号。
  const legacy = params.getAll('tags').flatMap((value) => value.split(','));
  const values = [...params.getAll('tag'), ...legacy].map((value) => value.trim()).filter(Boolean);
  return [...new Set(values.map(tagKey))];
}
