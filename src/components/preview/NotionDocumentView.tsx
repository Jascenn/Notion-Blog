/*
 * [INPUT]: 依赖 notion-document 的原生块与属性快照。
 * [OUTPUT]: 导出只读 Notion 版式，属性表默认折叠且可展开。
 * [POS]: 校对页左栏；保留空行、嵌套、富文本和属性表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CSSProperties, ReactNode } from 'react';
import type { NotionDocument, NotionProperty, NotionSourceBlock, NotionSpan } from '@/lib/notion-document';
import styles from './notion-document.module.css';

const COLORS: Record<string, string> = {
  gray: 'var(--n-gray)', brown: 'var(--n-brown)', orange: 'var(--n-orange)',
  yellow: 'var(--n-yellow)', green: 'var(--n-green)', blue: 'var(--n-blue)',
  purple: 'var(--n-purple)', pink: 'var(--n-pink)', red: 'var(--n-red)',
};

function paint(color: string): CSSProperties {
  if (color.endsWith('_background')) {
    const base = color.replace('_background', '');
    return COLORS[base] ? { backgroundColor: `color-mix(in srgb, ${COLORS[base]} 16%, transparent)` } : {};
  }
  return COLORS[color] ? { color: COLORS[color] } : {};
}

function safeLink(value?: string): string | undefined {
  return value && /^(https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i.test(value.trim()) ? value.trim() : undefined;
}

function RichText({ spans }: { spans: NotionSpan[] }) {
  return <>{spans.map((span, index) => {
    const style: CSSProperties = {
      ...paint(span.color),
      fontWeight: span.bold ? 600 : undefined,
      fontStyle: span.italic ? 'italic' : undefined,
      textDecoration: [span.underline ? 'underline' : '', span.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ') || undefined,
    };
    const text = span.code ? <code>{span.text}</code> : span.text;
    const href = safeLink(span.href);
    return href
      ? <a key={index} href={href} style={style} target="_blank" rel="noopener noreferrer">{text}</a>
      : <span key={index} style={style}>{text}</span>;
  })}</>;
}

function Icon({ value }: { value: string }) {
  if (!value) return null;
  return /^https?:\/\//.test(value)
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={value} alt="" className={styles.iconImage} /> : <span>{value}</span>;
}

function dateText(value: string): string {
  return value.replace(/\d{4}-\d{2}-\d{2}/g, date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }));
}

function PropertyValue({ property }: { property: NotionProperty }) {
  if (property.checked !== undefined) return <input type="checkbox" checked={property.checked} readOnly disabled aria-label={property.name} />;
  if (property.tags.length) return <>{property.tags.map((tag, index) => <span key={index} className={styles.tag} style={paint(`${tag.color.replace('_background', '')}_background`)}>{tag.name}</span>)}</>;
  if (!property.text) return <span className={styles.empty}>Empty</span>;
  const href = safeLink(property.href);
  if (href) return <a href={href} target="_blank" rel="noopener noreferrer">{property.text.replace(/^https?:\/\//, '')}</a>;
  return <span>{property.type === 'date' ? dateText(property.text) : property.text}</span>;
}

function Blocks({ blocks }: { blocks: NotionSourceBlock[] }) {
  const nodes: ReactNode[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.type === 'bulleted_list_item' || block.type === 'numbered_list_item') {
      const items: NotionSourceBlock[] = [block];
      while (blocks[index + 1]?.type === block.type) items.push(blocks[++index]);
      const List = block.type === 'bulleted_list_item' ? 'ul' : 'ol';
      nodes.push(<List key={block.id}>{items.map(item => <li key={item.id} data-notion-block={item.id} style={paint(item.color)}><RichText spans={item.text} /><Blocks blocks={item.children} /></li>)}</List>);
    } else nodes.push(<Block key={block.id} block={block} />);
  }
  return <>{nodes}</>;
}

function Block({ block }: { block: NotionSourceBlock }) {
  const text = <RichText spans={block.text} />;
  const children = <Blocks blocks={block.children} />;
  const attributes = { 'data-notion-block': block.id, style: paint(block.color) };
  const caption = block.caption.length ? <figcaption><RichText spans={block.caption} /></figcaption> : null;
  if (block.type === 'paragraph') return <div {...attributes} className={styles.paragraph}>{text}{children}</div>;
  if (block.type.startsWith('heading_')) {
    const Heading = block.type === 'heading_1' ? 'h2' : block.type === 'heading_2' ? 'h3' : 'h4';
    return block.toggleable
      ? <details {...attributes} className={styles.toggle}><summary><Heading>{text}</Heading></summary>{children}</details>
      : <Heading {...attributes}>{text}{children}</Heading>;
  }
  if (block.type === 'divider') return <hr {...attributes} />;
  if (block.type === 'quote') return <blockquote {...attributes}>{text}{children}</blockquote>;
  if (block.type === 'callout') return <aside {...attributes} className={styles.callout}><span className={styles.calloutIcon}><Icon value={block.icon || '💡'} /></span><div>{text}{children}</div></aside>;
  if (block.type === 'toggle') return <details {...attributes} className={styles.toggle}><summary>{text}</summary><div className={styles.indent}>{children}</div></details>;
  if (block.type === 'to_do') return <div {...attributes} className={styles.todo}><input type="checkbox" checked={block.checked} readOnly disabled aria-label="Notion 待办" /><div style={{ textDecoration: block.checked ? 'line-through' : undefined }}>{text}{children}</div></div>;
  if (block.type === 'code') return <figure {...attributes}><pre className={styles.code}><span className={styles.language}>{block.language}</span><code>{block.text.map(span => span.text).join('')}</code></pre>{caption}</figure>;
  if (block.type === 'image') return <figure {...attributes}>
    {safeLink(block.url)
      // eslint-disable-next-line @next/next/no-img-element
      ? <img src={block.url} alt={block.caption.map(span => span.text).join('')} loading="lazy" /> : <span className={styles.empty}>图片暂不可用</span>}{caption}
  </figure>;
  if (block.type === 'column_list') return <div {...attributes} className={styles.columns}>{children}</div>;
  if (block.type === 'column') return <div {...attributes} className={styles.column}>{children}</div>;
  if (block.type === 'table') return <div {...attributes} className={styles.tableWrap}><table><tbody>{block.children.map((row, rowIndex) => <tr key={row.id}>{row.cells.map((cell, columnIndex) => {
    const Cell = (block.columnHeader && rowIndex === 0) || (block.rowHeader && columnIndex === 0) ? 'th' : 'td';
    return <Cell key={columnIndex}><RichText spans={cell} /></Cell>;
  })}</tr>)}</tbody></table></div>;
  if (block.type === 'synced_block' || block.type === 'template') return <div {...attributes}>{text}{children}</div>;
  if (block.type === 'equation') return <div {...attributes} className={styles.equation}>{text}</div>;
  if (block.type === 'table_of_contents') return <div {...attributes} className={styles.empty}>目录</div>;
  if (block.type === 'video' && /\.(mp4|webm)(\?|$)/i.test(block.url) && safeLink(block.url)) return <figure {...attributes}><video src={block.url} controls preload="none" />{caption}</figure>;
  if (block.type === 'audio' && safeLink(block.url)) return <figure {...attributes}><audio src={block.url} controls preload="none" />{caption}</figure>;
  if (safeLink(block.url)) return <figure {...attributes} className={styles.bookmark}><a href={block.url} target="_blank" rel="noopener noreferrer">{block.text.map(span => span.text).join('') || block.url}</a>{caption}{children}</figure>;
  return <div {...attributes} className={styles.unsupported}>{text} <small>暂不支持的内容块：{block.type}</small>{children}</div>;
}

export default function NotionDocumentView({ document }: { document: NotionDocument }) {
  return <article className={styles.page} data-notion-document={document.id}>
    {safeLink(document.cover)
      // eslint-disable-next-line @next/next/no-img-element
      ? <img className={styles.cover} src={document.cover} alt="页面封面" /> : null}
    <div className={styles.content}>
      {document.icon ? <div className={styles.pageIcon}><Icon value={document.icon} /></div> : null}
      <h1>{document.title}</h1>
      {document.properties.length ? <details className={styles.properties} data-notion-properties><summary>页面属性 · {document.properties.length} 项</summary><dl>{document.properties.map(property => <div key={property.name} className={styles.property}>
        <dt><span aria-hidden="true" className={styles.propertyIcon}>{property.type === 'checkbox' ? '☑' : property.type === 'date' ? '▦' : property.type === 'url' ? '↗' : '≡'}</span>{property.name}</dt>
        <dd><PropertyValue property={property} /></dd>
      </div>)}</dl></details> : null}
      <div className={styles.blocks} data-notion-blocks><Blocks blocks={document.blocks} /></div>
    </div>
  </article>;
}
