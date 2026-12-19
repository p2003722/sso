'use client';

import { useMemo } from 'react';
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

function createConfiguredMd() {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true,
    typographer: false,
  });

  const addClassRule = (tokenName: string, cls: string | ((tag: string) => string)) => {
    const defaultRender =
      md.renderer.rules[tokenName] ||
      ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

    md.renderer.rules[tokenName] = (tokens, idx, options, env, self) => {
      const targetClass = typeof cls === 'function' ? cls(tokens[idx].tag) : cls;
      if (targetClass) {
        tokens[idx].attrJoin('class', targetClass);
      }
      return defaultRender(tokens, idx, options, env, self);
    };
  };

  addClassRule('heading_open', (tag) => `md-${tag}`);
  addClassRule('paragraph_open', 'md-p');
  addClassRule('bullet_list_open', 'md-ul');
  addClassRule('ordered_list_open', 'md-ol');
  addClassRule('list_item_open', 'md-li');
  addClassRule('blockquote_open', 'md-blockquote');
  addClassRule('table_open', 'md-table');
  addClassRule('th_open', 'md-th');
  addClassRule('td_open', 'md-td');
  addClassRule('hr', 'md-hr');
  addClassRule('link_open', 'md-a');
  addClassRule('strong_open', 'md-strong');
  addClassRule('code_inline', 'md-code-inline');

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const escaped = md.utils.escapeHtml(token.content);
    return `<pre class="md-pre"><code>${escaped}</code></pre>`;
  };
  md.renderer.rules.code_block = (tokens, idx) => {
    const token = tokens[idx];
    const escaped = md.utils.escapeHtml(token.content);
    return `<pre class="md-pre"><code>${escaped}</code></pre>`;
  };

  return md;
}

const md = createConfiguredMd();

/**
 * Markdown 渲染组件：markdown-it 解析 + DOMPurify 消毒，防 XSS。
 * 所有内部标签均注入精确类名（.md-*），零裸标签后代选择器。
 */
export default function Markdown({ content }: { content: string }) {
  const html = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return DOMPurify.sanitize(md.render(content || ''), {
      ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
    });
  }, [content]);

  if (!content) return null;
  return <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
