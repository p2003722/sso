'use client';

import { useMemo, useSyncExternalStore } from 'react';
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

const subscribeNoop = () => () => {};
const getClientMounted = () => true;
const getServerMounted = () => false;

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
  addClassRule('th_open', 'md-th');
  addClassRule('td_open', 'md-td');
  addClassRule('hr', 'md-hr');
  addClassRule('strong_open', 'md-strong');
  addClassRule('code_inline', 'md-code-inline');

  // 表格外层自动包裹横滑容器，避免窄屏溢出
  const defaultTableOpen =
    md.renderer.rules.table_open ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrJoin('class', 'md-table');
    return `<div class="overflow-x-auto max-w-full">${defaultTableOpen(tokens, idx, options, env, self)}`;
  };
  const defaultTableClose =
    md.renderer.rules.table_close ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${defaultTableClose(tokens, idx, options, env, self)}</div>`;

  // 外链统一在新标签页打开并附带安全属性
  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrJoin('class', 'md-a');
    const href = String(tokens[idx].attrGet('href') ?? '');
    if (/^https?:\/\//i.test(href)) {
      tokens[idx].attrSet('target', '_blank');
      tokens[idx].attrSet('rel', 'noopener noreferrer');
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const escaped = md.utils.escapeHtml(token.content);
    return `<pre class="md-pre overflow-x-auto"><code>${escaped}</code></pre>`;
  };
  md.renderer.rules.code_block = (tokens, idx) => {
    const token = tokens[idx];
    const escaped = md.utils.escapeHtml(token.content);
    return `<pre class="md-pre overflow-x-auto"><code>${escaped}</code></pre>`;
  };

  return md;
}

const md = createConfiguredMd();

/**
 * Markdown 渲染组件：markdown-it 解析 + DOMPurify 消毒，防 XSS。
 * 使用 useSyncExternalStore 仅在客户端挂载后渲染富文本 HTML，避免水合差异与 effect 同步 setState。
 */
export default function Markdown({ content }: { content: string }) {
  const mounted = useSyncExternalStore(subscribeNoop, getClientMounted, getServerMounted);

  const html = useMemo(() => {
    if (!mounted || !content) return '';
    return DOMPurify.sanitize(md.render(content), {
      ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
    });
  }, [mounted, content]);

  if (!content) return null;
  if (!html) {
    return (
      <div className="md-body whitespace-pre-wrap break-words text-[13.5px] leading-relaxed">
        {content}
      </div>
    );
  }
  return <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
