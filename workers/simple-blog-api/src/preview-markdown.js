// 预览快照的正文 Markdown 转换。
// 原实现 getPageMarkdown 优先用 notion-to-md 库，失败回退到 notion.ts 自带的
// blocksToMarkdown 自定义转换。Worker 纯 JS 无依赖、装不了 notion-to-md，
// 这里平移原自定义回退转换器（含富文本格式、颜色、callout、表格、分栏等），
// 输出与原回退路径一致，与 notion-to-md 主路径可能有格式细节差异。
// 子块读取走现有 notionFetch；与原 getChildrenBlocks 一样失败静默返回空数组，
// 差别是这里按 page_size=100 分页读全（原回退路径只读第一页）。

import { notionFetch, plainText } from './notion.js';
import { toProxiedImageUrl } from './blog.js';

// 与原 notion.ts 的 escapeHtml 一致（只转 &<>，引号由 escapeAttribute 处理；
// crypto-util 的 escapeHtml 还转引号，不能混用）
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

// 平移原 getRichTextMarkdown：换行、粗斜删下划线、行内代码、颜色/背景色、链接
export function richTextMarkdown(richText) {
  return (richText || []).map((text) => {
    let content = text.plain_text || '';
    if (content.includes('\n')) {
      content = content.replace(/\n/g, '  \n');
    }
    const linkUrl = text.href || text.text?.link?.url || null;

    if (!text.annotations) {
      return linkUrl ? `<a href="${linkUrl}" target="_blank" rel="noopener noreferrer">${content}</a>` : content;
    }

    const annotations = text.annotations;
    if (annotations.code) {
      content = `\`${content}\``;
    } else {
      if (annotations.bold) content = `**${content}**`;
      if (annotations.italic) content = `*${content}*`;
      if (annotations.strikethrough) content = `~~${content}~~`;
      if (annotations.underline) content = `<u>${content}</u>`;
    }

    if (annotations.color && annotations.color !== 'default') {
      const textColorMap = {
        red: '#e03e3e',
        orange: '#fd8200',
        yellow: '#dfab01',
        green: '#0e6e6e',
        blue: '#1e6b99',
        purple: '#6b46c1',
        brown: '#a97153',
        gray: '#6b7280',
      };
      const backgroundColorMap = {
        red_background: '#ffeaea',
        orange_background: '#ffefd5',
        yellow_background: '#fefce8',
        green_background: '#dcfce7',
        blue_background: '#dbeafe',
        purple_background: '#ede9fe',
        brown_background: '#fef3e2',
        gray_background: '#f5f5f5',
      };
      const styles = [];
      if (annotations.color.endsWith('_background')) {
        const backgroundColor = backgroundColorMap[annotations.color];
        if (backgroundColor) {
          styles.push(`background-color: ${backgroundColor}`);
          styles.push('padding: 2px 4px');
          styles.push('border-radius: 3px');
        }
      } else {
        const textColor = textColorMap[annotations.color];
        if (textColor) styles.push(`color: ${textColor}`);
      }
      if (styles.length > 0) {
        content = `<span style="${styles.join('; ')}">${content}</span>`;
      }
    }

    if (linkUrl) {
      return `<a href="${linkUrl}" target="_blank" rel="noopener noreferrer">${content}</a>`;
    }
    return content;
  }).join('');
}

function renderCalloutIcon(icon, blockId) {
  if (!icon) return '<span class="notion-callout-emoji">💡</span>';
  if (icon.emoji) return `<span class="notion-callout-emoji">${escapeHtml(icon.emoji)}</span>`;
  const imageUrl = icon.external?.url || icon.file?.url;
  if (imageUrl) {
    return `<span class="notion-callout-image"><img src="${escapeAttribute(toProxiedImageUrl(imageUrl, { blockId }))}" alt="" loading="lazy" /></span>`;
  }
  return '<span class="notion-callout-emoji">💡</span>';
}

function extractFileName(rawUrl) {
  if (!rawUrl) return '未命名文件';
  try {
    const withoutQuery = rawUrl.split('?')[0];
    const decoded = decodeURIComponent(withoutQuery);
    const segments = decoded.split('/');
    const lastSegment = segments.pop();
    if (lastSegment && lastSegment.trim().length > 0) return lastSegment;
  } catch {
    // 文件名解析失败走兜底名
  }
  return '未命名文件';
}

/** 子块分页读取；失败静默返回已读到的部分（原实现失败返回空数组） */
export async function getChildrenBlocks(env, blockId) {
  const blocks = [];
  const cursors = new Set();
  let cursor = '';
  try {
    do {
      const params = new URLSearchParams({ page_size: '100' });
      if (cursor) params.set('start_cursor', cursor);
      const data = await notionFetch(env, `/blocks/${blockId}/children?${params}`);
      blocks.push(...(data.results || []));
      cursor = data.has_more ? data.next_cursor || '' : '';
      if (cursor && cursors.has(cursor)) break;
      if (cursor) cursors.add(cursor);
    } while (cursor && blocks.length <= 5000);
  } catch (error) {
    console.warn(`[preview] 获取子块失败: ${blockId}`, error);
  }
  return blocks;
}

/** 页面正文 Markdown；任何失败返回空串（与原 getPageMarkdown 回退路径一致） */
export async function getPageMarkdown(env, pageId) {
  try {
    const blocks = await getChildrenBlocks(env, pageId);
    if (blocks.length === 0) return '';
    const markdown = await blocksToMarkdown(env, blocks);
    return markdown.trim() ? markdown : '';
  } catch (error) {
    console.error(`[preview] 自定义解析 Notion 内容失败: ${pageId}`, error);
    return '';
  }
}

// 平移原 blocksToMarkdown：最大嵌套深度 4，列表/折叠/分栏子块深度限制与原实现一致
export async function blocksToMarkdown(env, blocks, depth = 0) {
  const MAX_DEPTH = 4;
  if (depth > MAX_DEPTH) return '';
  let markdown = '';
  let currentListType = null;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const nextBlock = blocks[i + 1];

    switch (block.type) {
      case 'paragraph': {
        if (depth === 0) currentListType = null;
        const paragraphText = richTextMarkdown(block.paragraph?.rich_text || []);
        if (paragraphText.trim()) {
          markdown += depth > 0 ? `${paragraphText}\n` : `${paragraphText}\n\n`;
        } else {
          // 空段落修复：注入占位符，强制保留视觉高度
          markdown += '&nbsp;\n\n';
        }
        break;
      }

      case 'heading_1': {
        currentListType = null;
        const h1Text = richTextMarkdown(block.heading_1?.rich_text || []);
        if (h1Text.trim()) markdown += `# ${h1Text}\n\n`;
        break;
      }

      case 'heading_2': {
        currentListType = null;
        const h2Text = richTextMarkdown(block.heading_2?.rich_text || []);
        if (h2Text.trim()) markdown += `## ${h2Text}\n\n`;
        break;
      }

      case 'heading_3': {
        currentListType = null;
        const h3Text = richTextMarkdown(block.heading_3?.rich_text || []);
        if (h3Text.trim()) {
          if (block.heading_3?.is_toggleable && block.has_children && depth < 2) {
            markdown += `<details class="notion-toggle" data-depth="${depth}">`;
            markdown += `<summary>${h3Text}</summary>`;
            const children = await getChildrenBlocks(env, block.id);
            if (children.length > 0) {
              const childContent = await blocksToMarkdown(env, children, depth + 1);
              markdown += `<div class="notion-toggle-children">${childContent}</div>`;
            }
            markdown += '</details>\n\n';
          } else {
            markdown += `### ${h3Text}\n\n`;
          }
        }
        break;
      }

      case 'bulleted_list_item': {
        if (currentListType !== 'bulleted') currentListType = 'bulleted';
        const listText = richTextMarkdown(block.bulleted_list_item?.rich_text || []);
        markdown += listText.trim() ? `- ${listText}` : '-';
        if (block.has_children && depth < 2) {
          const children = await getChildrenBlocks(env, block.id);
          if (children.length > 0) {
            const childrenMarkdown = await blocksToMarkdown(env, children, depth + 1);
            const indentedLines = childrenMarkdown.split('\n').map((line) => (line.trim() === '' ? line : `  ${line}`));
            if (childrenMarkdown.trim()) markdown += `\n${indentedLines.join('\n')}`;
          }
        }
        if (nextBlock?.type !== 'bulleted_list_item') {
          markdown += '\n\n';
          currentListType = null;
        } else {
          markdown += '\n';
        }
        break;
      }

      case 'numbered_list_item': {
        if (currentListType !== 'numbered') currentListType = 'numbered';
        const numberedText = richTextMarkdown(block.numbered_list_item?.rich_text || []);
        markdown += numberedText.trim() ? `1. ${numberedText}` : '1.';
        if (block.has_children && depth < 2) {
          const children = await getChildrenBlocks(env, block.id);
          if (children.length > 0) {
            const childrenMarkdown = await blocksToMarkdown(env, children, depth + 1);
            const indentedLines = childrenMarkdown.split('\n').map((line) => (line.trim() === '' ? line : `   ${line}`));
            if (childrenMarkdown.trim()) markdown += `\n${indentedLines.join('\n')}`;
          }
        }
        if (nextBlock?.type !== 'numbered_list_item') {
          markdown += '\n\n';
          currentListType = null;
        } else {
          markdown += '\n';
        }
        break;
      }

      case 'code': {
        const codeText = plainText(block.code?.rich_text || []);
        const language = block.code?.language || '';
        if (codeText.trim()) markdown += `\`\`\`${language}\n${codeText}\n\`\`\`\n\n`;
        break;
      }

      case 'quote': {
        const quoteText = richTextMarkdown(block.quote?.rich_text || []);
        if (quoteText.trim()) markdown += `> ${quoteText}\n\n`;
        break;
      }

      case 'image': {
        const imageUrl = block.image?.external?.url || block.image?.file?.url;
        const imageCaption = plainText(block.image?.caption || []);
        if (imageUrl) {
          markdown += `![${imageCaption}](${toProxiedImageUrl(imageUrl, { blockId: block.id })})\n\n`;
        }
        break;
      }

      case 'video': {
        currentListType = null;
        const rawVideoUrl = block.video?.external?.url || block.video?.file?.url || '';
        const videoSource = rawVideoUrl;
        const videoProxySrc = toProxiedImageUrl(rawVideoUrl, { blockId: block.id });
        const videoCaption = plainText(block.video?.caption || []);
        if (videoSource) {
          let embedUrl = videoSource;
          let platformType = 'generic';
          let canEmbed = false;
          try {
            const url = new URL(videoSource);
            const hostname = url.hostname.toLowerCase();
            if (hostname.includes('youtube.com') || hostname.includes('youtu.be')) {
              platformType = 'youtube';
              if (hostname === 'www.youtube.com' && url.pathname === '/watch') {
                const videoId = url.searchParams.get('v');
                if (videoId) {
                  embedUrl = `https://www.youtube.com/embed/${videoId}`;
                  canEmbed = true;
                }
              } else if (hostname === 'youtu.be') {
                const videoId = url.pathname.slice(1);
                if (videoId) {
                  embedUrl = `https://www.youtube.com/embed/${videoId}`;
                  canEmbed = true;
                }
              }
            } else if (hostname.includes('vimeo.com')) {
              platformType = 'vimeo';
              const videoId = url.pathname.split('/').pop();
              if (videoId && /^\d+$/.test(videoId)) {
                embedUrl = `https://player.vimeo.com/video/${videoId}`;
                canEmbed = true;
              }
            } else if (hostname.includes('bilibili.com')) {
              platformType = 'bilibili';
              const bvMatch = url.pathname.match(/\/video\/(BV\w+)/);
              if (bvMatch) {
                embedUrl = `https://player.bilibili.com/player.html?bvid=${bvMatch[1]}`;
                canEmbed = true;
              }
            } else if (hostname.includes('v.qq.com')) {
              platformType = 'tencent';
              const vidMatch = url.pathname.match(/\/x\/page\/(\w+)\.html/) || url.pathname.match(/\/(\w+)\.html/);
              if (vidMatch) {
                embedUrl = `https://v.qq.com/txp/iframe/player.html?vid=${vidMatch[1]}`;
                canEmbed = true;
              }
            } else if (hostname.includes('youku.com')) {
              platformType = 'youku';
              const idMatch = url.pathname.match(/\/v_show\/id_(\w+)/);
              if (idMatch) {
                embedUrl = `https://player.youku.com/embed/${idMatch[1]}`;
                canEmbed = true;
              }
            } else if (hostname.includes('twitch.tv')) {
              platformType = 'twitch';
              const channelMatch = url.pathname.match(/\/(\w+)$/);
              if (channelMatch) {
                // 原实现此处引用 window.location.hostname，服务端执行必抛错被 catch，
                // Twitch 视频在原站实际走下面的链接卡片；这里保持同一行为。
                embedUrl = `https://player.twitch.tv/?channel=${channelMatch[1]}&parent=${window.location.hostname}`;
                canEmbed = true;
              }
            } else if (hostname.includes('dailymotion.com')) {
              platformType = 'dailymotion';
              const videoMatch = url.pathname.match(/\/video\/(\w+)/);
              if (videoMatch) {
                embedUrl = `https://www.dailymotion.com/embed/video/${videoMatch[1]}`;
                canEmbed = true;
              }
            } else if (videoSource.match(/\.(mp4|webm|ogg|mov|avi|mkv)(\?.*)?$/i)) {
              platformType = 'direct';
              canEmbed = true;
            }
          } catch {
            // 解析视频嵌入链接失败，走链接卡片
          }

          if (canEmbed) {
            if (platformType === 'direct') {
              markdown += `<div class="video-container">
                <video controls class="w-full rounded-xl" preload="metadata">
                  <source src="${escapeAttribute(videoProxySrc)}" />
                  您的浏览器不支持视频播放。
                </video>
                ${videoCaption ? `<p class="video-caption">${escapeAttribute(videoCaption)}</p>` : ''}
              </div>\n\n`;
            } else {
              const allowAttribute = platformType === 'youtube'
                ? 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                : 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture';
              markdown += `<div class="video-container ${platformType}-video">
                <iframe
                  src="${escapeAttribute(embedUrl)}"
                  title="${escapeAttribute(videoCaption || '视频')}"
                  frameborder="0"
                  allow="${allowAttribute}"
                  allowfullscreen
                  class="w-full aspect-video rounded-xl border border-gray-200"
                ></iframe>
                ${videoCaption ? `<p class="video-caption">${escapeAttribute(videoCaption)}</p>` : ''}
              </div>\n\n`;
            }
          } else {
            const platformEmoji = {
              youtube: '📺',
              vimeo: '🎬',
              bilibili: '📱',
              tencent: '🎞️',
              youku: '🎦',
              twitch: '🎮',
              dailymotion: '🎯',
              generic: '▶️',
            }[platformType] || '▶️';
            markdown += `<div class="video-link ${platformType}-link">
              <div class="video-preview">
                <div class="video-icon">${platformEmoji}</div>
                <div class="video-info">
                  <p class="video-title">${escapeAttribute(videoCaption || '视频内容')}</p>
                  <p class="video-url">${escapeAttribute(videoSource)}</p>
                </div>
                <a href="${escapeAttribute(videoSource)}" target="_blank" rel="noopener noreferrer" class="video-button">观看视频</a>
              </div>
            </div>\n\n`;
          }
        }
        break;
      }

      case 'audio': {
        currentListType = null;
        const rawAudioUrl = block.audio?.external?.url || block.audio?.file?.url || '';
        const audioSource = rawAudioUrl;
        const audioProxySrc = toProxiedImageUrl(rawAudioUrl, { blockId: block.id });
        const audioCaption = plainText(block.audio?.caption || []);
        if (audioSource) {
          let embedUrl = audioSource;
          let platformType = 'generic';
          let canEmbed = false;
          try {
            const url = new URL(audioSource);
            const hostname = url.hostname.toLowerCase();
            if (hostname.includes('spotify.com')) {
              platformType = 'spotify';
              const trackMatch = audioSource.match(/\/track\/([a-zA-Z0-9]+)/);
              const playlistMatch = audioSource.match(/\/playlist\/([a-zA-Z0-9]+)/);
              const albumMatch = audioSource.match(/\/album\/([a-zA-Z0-9]+)/);
              if (trackMatch) {
                embedUrl = `https://open.spotify.com/embed/track/${trackMatch[1]}`;
                canEmbed = true;
              } else if (playlistMatch) {
                embedUrl = `https://open.spotify.com/embed/playlist/${playlistMatch[1]}`;
                canEmbed = true;
              } else if (albumMatch) {
                embedUrl = `https://open.spotify.com/embed/album/${albumMatch[1]}`;
                canEmbed = true;
              }
            } else if (hostname.includes('soundcloud.com')) {
              platformType = 'soundcloud';
              canEmbed = false;
            } else if (hostname.includes('music.apple.com')) {
              platformType = 'apple';
              canEmbed = false;
            } else if (hostname.includes('music.163.com')) {
              platformType = 'netease';
              const songMatch = audioSource.match(/song\?id=(\d+)/);
              if (songMatch) {
                embedUrl = `https://music.163.com/outchain/player?type=2&id=${songMatch[1]}&auto=0&height=90`;
                canEmbed = true;
              }
            } else if (hostname.includes('y.qq.com')) {
              platformType = 'qq';
              canEmbed = false;
            } else if (audioSource.match(/\.(mp3|wav|ogg|m4a|aac|flac)(\?.*)?$/i)) {
              platformType = 'direct';
              canEmbed = true;
            }
          } catch {
            // 解析音频嵌入链接失败，走链接卡片
          }

          if (canEmbed) {
            if (platformType === 'direct') {
              markdown += `<div class="audio-container">
                <audio controls class="w-full rounded-lg" preload="metadata">
                  <source src="${escapeAttribute(audioProxySrc)}" />
                  您的浏览器不支持音频播放。
                </audio>
                ${audioCaption ? `<p class="audio-caption">${escapeAttribute(audioCaption)}</p>` : ''}
              </div>\n\n`;
            } else {
              const iframeHeight = platformType === 'spotify' ? '152' : '166';
              markdown += `<div class="audio-container ${platformType}-audio">
                <iframe
                  src="${escapeAttribute(embedUrl)}"
                  title="${escapeAttribute(audioCaption || '音频')}"
                  frameborder="0"
                  allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                  loading="lazy"
                  style="width: 100%; height: ${iframeHeight}px; border-radius: 12px;"
                ></iframe>
                ${audioCaption ? `<p class="audio-caption">${escapeAttribute(audioCaption)}</p>` : ''}
              </div>\n\n`;
            }
          } else {
            const platformEmoji = {
              spotify: '🎵',
              soundcloud: '🔊',
              apple: '🎶',
              netease: '🎼',
              qq: '🎤',
              generic: '🎧',
            }[platformType] || '🎧';
            markdown += `<div class="audio-link ${platformType}-link">
              <div class="audio-preview">
                <div class="audio-icon">${platformEmoji}</div>
                <div class="audio-info">
                  <p class="audio-title">${escapeAttribute(audioCaption || '音频内容')}</p>
                  <p class="audio-url">${escapeAttribute(audioSource)}</p>
                </div>
                <a href="${escapeAttribute(audioSource)}" target="_blank" rel="noopener noreferrer" class="audio-button">播放音频</a>
              </div>
            </div>\n\n`;
          }
        }
        break;
      }

      case 'file': {
        currentListType = null;
        const fileSource = block.file?.external?.url || block.file?.file?.url;
        const fileCaption = plainText(block.file?.caption || []);
        const fileName = block.file?.name || fileCaption || extractFileName(fileSource || '');
        if (fileSource) {
          markdown += `<div class="notion-embed" data-embed-type="file" data-url="${escapeAttribute(fileSource)}" data-caption="${escapeAttribute(fileCaption)}" data-name="${escapeAttribute(fileName)}"></div>\n\n`;
        }
        break;
      }

      case 'embed': {
        currentListType = null;
        const embedUrl = block.embed?.url;
        const embedCaption = plainText(block.embed?.caption || []);
        if (embedUrl) {
          if (embedUrl.includes('twitter.com') || embedUrl.includes('x.com')) {
            markdown += `<div class="embed-link twitter-embed">
              <div class="embed-preview">
                <div class="embed-icon">🐦</div>
                <div class="embed-info">
                  <p class="embed-title">${escapeAttribute(embedCaption || 'Twitter 内容')}</p>
                  <p class="embed-url">${escapeAttribute(embedUrl)}</p>
                </div>
                <a href="${escapeAttribute(embedUrl)}" target="_blank" rel="noopener noreferrer" class="embed-button">查看推文</a>
              </div>
            </div>\n\n`;
          } else {
            try {
              const url = new URL(embedUrl);
              const domain = url.hostname.replace(/^www\./, '');
              markdown += `<div class="embed-container">
                <iframe
                  src="${escapeAttribute(embedUrl)}"
                  title="${escapeAttribute(embedCaption || '嵌入内容')}"
                  frameborder="0"
                  class="w-full aspect-video rounded-xl border border-gray-200"
                  allowfullscreen
                ></iframe>
                <div class="embed-meta">
                  <span class="embed-domain">${escapeAttribute(domain)}</span>
                  ${embedCaption ? `<span class="embed-caption">${escapeAttribute(embedCaption)}</span>` : ''}
                </div>
              </div>\n\n`;
            } catch {
              markdown += `<div class="embed-link">
                <div class="embed-preview">
                  <div class="embed-icon">🔗</div>
                  <div class="embed-info">
                    <p class="embed-title">${escapeAttribute(embedCaption || '嵌入内容')}</p>
                    <p class="embed-url">${escapeAttribute(embedUrl)}</p>
                  </div>
                  <a href="${escapeAttribute(embedUrl)}" target="_blank" rel="noopener noreferrer" class="embed-button">查看内容</a>
                </div>
              </div>\n\n`;
            }
          }
        }
        break;
      }

      case 'bookmark': {
        currentListType = null;
        const bookmarkUrl = block.bookmark?.url;
        const bookmarkCaption = plainText(block.bookmark?.caption || []);
        if (bookmarkUrl) {
          markdown += `<div class="notion-embed" data-embed-type="bookmark" data-url="${escapeAttribute(bookmarkUrl)}" data-caption="${escapeAttribute(bookmarkCaption)}"></div>\n\n`;
        }
        break;
      }

      case 'equation': {
        currentListType = null;
        const expression = block.equation?.expression?.trim();
        if (expression) markdown += `\n$$${expression}$$\n\n`;
        break;
      }

      case 'divider':
        markdown += '---\n\n';
        break;

      case 'table': {
        currentListType = null;
        let rows = [];
        if (block.has_children && depth < 2) {
          rows = await getChildrenBlocks(env, block.id);
        }
        const hasColumnHeader = Boolean(block.table?.has_column_header);
        const hasRowHeader = Boolean(block.table?.has_row_header);
        let tableHtml = '<div class="notion-table-wrapper"><table class="notion-table">';
        const renderRow = (cells, cellTag, overrideRowHeader = false) => {
          let rowHtml = '<tr>';
          cells.forEach((cell, cellIndex) => {
            const isHeaderCell = overrideRowHeader && cellIndex === 0;
            const tag = isHeaderCell ? 'th' : cellTag;
            let cellContent = richTextMarkdown(cell) || '&nbsp;';
            cellContent = cellContent
              .replace(/`([^`]+)`/g, '<code class="bg-gray-100 text-gray-800 px-1.5 py-0.5 rounded text-sm font-mono">$1</code>')
              .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
              .replace(/\*([^*]+)\*/g, '<em>$1</em>')
              .replace(/~~([^~]+)~~/g, '<del>$1</del>')
              .replace(/<u>([^<]+)<\/u>/g, '<u>$1</u>');
            rowHtml += `<${tag}>${cellContent}</${tag}>`;
          });
          rowHtml += '</tr>';
          return rowHtml;
        };
        if (hasColumnHeader && rows.length > 0) {
          const headerRow = rows.shift();
          if (headerRow?.table_row?.cells) {
            tableHtml += `<thead>${renderRow(headerRow.table_row.cells, 'th')}</thead>`;
          }
        }
        if (rows.length > 0) {
          tableHtml += '<tbody>';
          rows.forEach((row) => {
            if (!row.table_row?.cells) return;
            tableHtml += renderRow(row.table_row.cells, 'td', hasRowHeader);
          });
          tableHtml += '</tbody>';
        }
        tableHtml += '</table></div>\n\n';
        markdown += tableHtml;
        break;
      }

      case 'callout': {
        currentListType = null;
        const calloutContent = richTextMarkdown(block.callout?.rich_text || []);
        const calloutColor = block.callout?.color || 'default';
        const iconHtml = renderCalloutIcon(block.callout?.icon, block.id);
        let finalContent = calloutContent;
        if (block.has_children) {
          try {
            const children = await getChildrenBlocks(env, block.id);
            if (children.length > 0) {
              const childrenMarkdown = await blocksToMarkdown(env, children, depth + 1);
              finalContent = `${calloutContent}\n\n${childrenMarkdown}`;
            }
          } catch (error) {
            console.error('[preview] callout 子块读取失败', error);
          }
        }
        const processedContent = finalContent.replace(/\n/g, '<br>');
        markdown += `<div class="notion-callout" data-color="${escapeAttribute(calloutColor)}">`;
        markdown += `<div class="notion-callout-icon">${iconHtml}</div>`;
        markdown += `<div class="notion-callout-body">${processedContent}</div>`;
        markdown += '</div>\n\n';
        break;
      }

      case 'toggle': {
        currentListType = null;
        const toggleText = richTextMarkdown(block.toggle?.rich_text || []);
        if (toggleText.trim()) {
          markdown += `<details class="notion-toggle" data-depth="${depth}">`;
          markdown += `<summary>${toggleText}</summary>`;
          if (block.has_children && depth < 2) {
            const children = await getChildrenBlocks(env, block.id);
            if (children.length > 0) {
              const childContent = await blocksToMarkdown(env, children, depth + 1);
              markdown += `<div class="notion-toggle-children">${childContent}</div>`;
            }
          }
          markdown += '</details>\n\n';
        }
        break;
      }

      case 'column_list': {
        currentListType = null;
        if (block.has_children && depth < 2) {
          const children = await getChildrenBlocks(env, block.id);
          const columns = [];
          for (const column of children) {
            if (column.type === 'column') {
              if (column.has_children) {
                const columnChildren = await getChildrenBlocks(env, column.id);
                columns.push(await blocksToMarkdown(env, columnChildren, depth + 1));
              } else {
                columns.push('');
              }
            }
          }
          markdown += `<div class="notion-columns-wrapper" data-columns='${JSON.stringify(columns).replace(/'/g, '&apos;')}'></div>\n\n`;
        }
        break;
      }

      case 'column': {
        currentListType = null;
        if (block.has_children && depth < 2) {
          const children = await getChildrenBlocks(env, block.id);
          const columnContent = await blocksToMarkdown(env, children, depth + 1);
          markdown += `<div class="notion-column">${columnContent}</div>\n\n`;
        }
        break;
      }

      default: {
        const blockContent = block[block.type];
        const defaultText = plainText(blockContent?.rich_text || []);
        if (defaultText.trim()) markdown += `${defaultText}\n\n`;
        break;
      }
    }
  }

  return markdown.trim();
}
