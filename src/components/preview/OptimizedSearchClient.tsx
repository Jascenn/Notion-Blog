/**
 * [INPUT]: 接收本地化文章，从网址读取搜索词与标签。
 * [OUTPUT]: 展示可切换语言、可分享的文章筛选结果。
 * [POS]: 公开搜索页与优化版预览共用此组件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { selectedTagKeys, tagKey } from '@/lib/blog-tags';
import type { NotionPost } from '@/lib/notion';
import type { OptimizedLocale } from '@/lib/optimized-i18n';
import { optimizedRoots } from '@/lib/optimized-i18n';
import styles from '@/app/preview/optimized/optimized.module.css';

function formatDate(date: string, locale: OptimizedLocale) {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Shanghai',
  }).format(new Date(date));
}

export default function OptimizedSearchClient({ posts, locale = 'zh', routeRoot }: { posts: NotionPost[]; locale?: OptimizedLocale; routeRoot?: string }) {
  const en = locale === 'en';
  const root = routeRoot ?? optimizedRoots[locale];
  const searchParams = useSearchParams();
  const queryParam = searchParams.get('q') || '';
  const [query, setQuery] = useState(queryParam);
  const selectedTags = useMemo(() => selectedTagKeys(searchParams), [searchParams]);

  useEffect(() => {
    setQuery(queryParam);
  }, [queryParam]);

  const allTags = useMemo(
    () => Array.from(new Set(posts.flatMap((post) => post.tags.map((tag) => tag.name)))).sort(),
    [posts],
  );

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return posts.filter((post) => {
      const matchesQuery = !needle
        || post.title.toLowerCase().includes(needle)
        || post.excerpt.toLowerCase().includes(needle)
        || post.content.toLowerCase().includes(needle)
        || post.tags.some((tag) => tag.name.toLowerCase().includes(needle));
      const matchesTags = selectedTags.length === 0
        || post.tags.some((tag) => selectedTags.includes(tagKey(tag.name)));
      return matchesQuery && matchesTags;
    });
  }, [posts, query, selectedTags]);

  function updateFilters(nextQuery: string, keys: string[]) {
    const url = new URL(window.location.href);
    if (nextQuery) url.searchParams.set('q', nextQuery);
    else url.searchParams.delete('q');
    url.searchParams.delete('tags');
    url.searchParams.delete('tag');
    for (const key of keys) url.searchParams.append('tag', key);
    setQuery(nextQuery);
    window.history.replaceState(null, '', url);
  }

  function toggleTag(key: string) {
    const current = selectedTagKeys(new URLSearchParams(window.location.search));
    const keys = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
    updateFilters(query, keys);
  }

  return (
    <div className={styles.siteRoot}>
      <div className={styles.page}>
        <header className={styles.pageHeader}>
          <div>
            <span className={styles.kicker}>{en ? 'SEARCH' : '搜索'}</span>
            <h1>{en ? <>Find the note{' '}<br />you are looking for.</> : <>从所有记录里，<br />找到那一篇。</>}</h1>
          </div>
          <p className={styles.pageIntro}>{en ? 'Search by topic, title, or keyword. You can also combine tags to narrow the results.' : '输入主题、标题或关键词，也可以直接组合标签筛选。'}</p>
        </header>

        <section className={styles.searchPanel} aria-label={en ? 'Search and filter' : '搜索与筛选'}>
          <div className={styles.searchInputWrap}>
            <input
              className={styles.searchInput}
              type="search"
              value={query}
              onChange={(event) => updateFilters(event.target.value, selectedTags)}
              placeholder={en ? 'Search articles, topics, or tags' : '搜索文章、主题或标签'}
              aria-label={en ? 'Search articles' : '搜索文章'}
            />
            <span className={styles.searchGlyph}>↘</span>
          </div>

          <div className={styles.tagFilters}>
            {allTags.map((tag) => {
              const key = tagKey(tag);
              const active = selectedTags.includes(key);
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleTag(key)}
                  className={`${styles.tagButton} ${active ? styles.tagActive : ''}`}
                >
                  {tag}
                </button>
              );
            })}
          </div>
        </section>

        <div className={styles.resultBar}>
          <span>{results.length} / {posts.length} {en ? 'articles' : '篇文章'}</span>
          {(query || selectedTags.length > 0) && (
            <button type="button" onClick={() => updateFilters('', [])} className={styles.clearButton}>{en ? 'Clear filters' : '清除筛选'}</button>
          )}
        </div>

        {results.length > 0 ? (
          <section className={styles.archiveList} aria-label={en ? 'Search results' : '搜索结果'}>
            {results.map((post, index) => (
              <Link key={post.id} href={`${root}/${post.slug}`} className={styles.archiveRow}>
                <span className={styles.archiveNumber}>{String(index + 1).padStart(2, '0')}</span>
                <time dateTime={post.publishedAt}>{formatDate(post.publishedAt, locale)}</time>
                <div className={styles.archiveCopy}>
                  <h2>{post.title}</h2>
                  {post.excerpt && <p>{post.excerpt}</p>}
                </div>
                <div className={styles.archiveTags}>
                  {post.tags.slice(0, 2).map((tag) => <span key={tag.name}>{tag.name}</span>)}
                </div>
              </Link>
            ))}
          </section>
        ) : (
          <div className={styles.emptyState}>
            <p>{en ? 'No matching notes. Try a different keyword.' : '没有找到对应记录，换一个关键词试试。'}</p>
          </div>
        )}
      </div>
    </div>
  );
}
