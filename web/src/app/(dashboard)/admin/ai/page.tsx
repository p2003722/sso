'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import Badge from '@/components/ui/Badge';
import Input from '@/components/ui/Input';
import Switch from '@/components/ui/Switch';
import Modal from '@/components/ui/Modal';
import Collapsible from '@/components/ui/Collapsible';
import Spinner from '@/components/ui/Spinner';
import Toast from '@/components/ui/Toast';
import Select from '@/components/ui/Select';
import SegmentedControl from '@/components/ui/SegmentedControl';
import Skeleton from '@/components/ui/Skeleton';
import Markdown from '@/components/ui/Markdown';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import MobileBackButton from '@/components/layout/MobileBackButton';
import { InfoModule, LinksModule } from '@/components/layout/modules';
import { peekPrefetched } from '@/lib/prefetch-pool';

interface Finding {
  rule: string;
  severity: 'high' | 'medium' | 'low';
  title: string;
  description: string;
  suggestions: string[];
  evidence?: Record<string, unknown>;
}

interface OpsReport {
  generated_at: string;
  window_hours: number;
  health_score: number;
  stats: {
    total_users: number;
    active_users: number;
    locked_users: number;
    active_sessions: number;
    portal_sessions?: number;
    app_sessions?: number;
    total_audit_logs: number;
    login_count: number;
    denied_delegations: number;
  };
  findings: Finding[];
}

interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  toolTrace?: string[];
}

interface SuggestedAction {
  action: 'disable_user' | 'enable_user' | 'revoke_user_sessions';
  user_id: string;
  username: string;
  label: string;
  client_id?: string;
}

const severityMeta: Record<
  string,
  { label: string; badgeVariant: 'error' | 'warning' | 'primary'; borderClass: string }
> = {
  high: { label: '高危', badgeVariant: 'error', borderClass: 'border-l-[var(--err)]' },
  medium: { label: '中危', badgeVariant: 'warning', borderClass: 'border-l-[var(--warn)]' },
  low: { label: '提示', badgeVariant: 'primary', borderClass: 'border-l-[var(--accent)]' },
};

function scoreColorClass(score: number) {
  if (score >= 85) return 'text-[var(--ok)]';
  if (score >= 60) return 'text-[var(--warn)]';
  return 'text-[var(--err)]';
}

/**
 * 思考过程折叠块：展示思考模型的 reasoning 增量内容，默认收起，可展开查看。
 */
function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-2.5 overflow-hidden rounded-[var(--rad-sm)] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-1.5 border-0 bg-transparent px-3 py-1.5 text-left text-[12px] font-semibold text-[var(--ink-2)] transition-colors hover:bg-[var(--bg-hover)]"
      >
        <Icon
          icon="lucide:chevron-right"
          width={13}
          height={13}
          className={open ? 'rotate-90 transition-transform duration-200' : 'transition-transform duration-200'}
        />
        <Icon icon="lucide:brain" width={13} height={13} className="text-[var(--accent)]" />
        <span>思考过程</span>
        <span className="tnum ml-auto font-normal text-[var(--ink-3)]">{text.length} 字</span>
      </button>
      <Collapsible open={open}>
        <div className="max-h-[260px] overflow-y-auto whitespace-pre-wrap px-3 pb-2.5 text-[12px] leading-relaxed text-[var(--ink-2)]">
          {text}
        </div>
      </Collapsible>
    </div>
  );
}

export default function AdminAIPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'report' | 'assistant' | 'config'>('report');

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // ---- 巡检报告 ----
  const [initialReport] = useState<{ report?: OpsReport; markdown?: string } | null>(() =>
    peekPrefetched<{ report?: OpsReport; markdown?: string }>('/api/admin/ai/report?window=24'),
  );
  const [initialSysCfg] = useState<Record<string, string> | null>(() =>
    peekPrefetched<Record<string, string>>('/api/admin/system-settings'),
  );
  const [report, setReport] = useState<OpsReport | null>(() => initialReport?.report ?? null);
  const [markdown, setMarkdown] = useState(() => initialReport?.markdown || '');
  const [reportLoading, setReportLoading] = useState(false);
  const [windowHours, setWindowHours] = useState(24);

  const fetchReport = useCallback(async (hours: number) => {
    setReportLoading(true);
    try {
      const res = await fetch(`/api/admin/ai/report?window=${hours}`, { credentials: 'include' });
      if (res.status === 401) {
        router.replace('/login?redirect=%2Fadmin%2Fai');
        return;
      }
      if (res.status === 403) {
        setToast({ message: '无权限访问 AI 安全运维', type: 'error' });
        router.replace('/home');
        return;
      }
      if (!res.ok) throw new Error('加载失败');
      const data = await res.json();
      setReport(data.report);
      setMarkdown(data.markdown || '');
    } catch {
      setToast({ message: '巡检报告加载失败', type: 'error' });
    } finally {
      setReportLoading(false);
    }
  }, [router]);

  // ---- AI 助手 ----
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [chatting, setChatting] = useState(false);
  const [llmReady, setLlmReady] = useState<boolean | null>(() =>
    initialSysCfg ? initialSysCfg.llm_enabled === 'true' && Boolean(initialSysCfg.llm_model) : null,
  );
  const [pendingAction, setPendingAction] = useState<SuggestedAction | null>(null);
  const [executingAction, setExecutingAction] = useState(false);
  const chatAbortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const endEl = chatEndRef.current;
    if (!endEl) return;
    // 仅在滚轮接近底部（< 80px）时自动跟滚，避免流式输出劫持向上阅读
    const scrollParent = endEl.parentElement;
    if (scrollParent) {
      const distanceToBottom =
        scrollParent.scrollHeight - scrollParent.scrollTop - scrollParent.clientHeight;
      if (distanceToBottom > 120) return;
    }
    endEl.scrollIntoView({ behavior: 'smooth' });
  }, [messages, chatting]);

  // ---- LLM 配置 ----
  const [cfg, setCfg] = useState(() => ({
    llm_enabled: initialSysCfg?.llm_enabled === 'true',
    llm_base_url: initialSysCfg?.llm_base_url || '',
    llm_model: initialSysCfg?.llm_model || '',
    llm_api_key_masked: initialSysCfg?.llm_api_key || '',
  }));
  const [llmApiKeyInput, setLlmApiKeyInput] = useState('');
  const [savingCfg, setSavingCfg] = useState(false);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/system-settings', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setCfg({
          llm_enabled: data.llm_enabled === 'true',
          llm_base_url: data.llm_base_url || '',
          llm_model: data.llm_model || '',
          llm_api_key_masked: data.llm_api_key || '',
        });
        setLlmReady(data.llm_enabled === 'true' && !!(data.llm_model));
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchReport(24);
      void fetchConfig();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchReport, fetchConfig]);

  const saveConfig = async () => {
    setSavingCfg(true);
    try {
      const body: Record<string, string> = {
        llm_enabled: cfg.llm_enabled ? 'true' : 'false',
        llm_base_url: cfg.llm_base_url.trim(),
        llm_model: cfg.llm_model.trim(),
      };
      // 独立输入 state：留空不修改原 Key；输入 clear 显式清除
      const keyTrimmed = llmApiKeyInput.trim();
      if (keyTrimmed && !keyTrimmed.includes('*')) {
        body.llm_api_key = keyTrimmed;
      }
      const res = await fetch('/api/admin/system-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setToast({ message: 'AI 配置已保存', type: 'success' });
      setLlmApiKeyInput('');
      setLlmReady(cfg.llm_enabled && !!cfg.llm_model.trim());
      void fetchConfig();
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : '保存失败', type: 'error' });
    } finally {
      setSavingCfg(false);
    }
  };

  const stopGeneration = () => {
    chatAbortRef.current?.abort();
  };

  const sendMessage = async () => {
    const text = input.trim();
    if (!text || chatting) return;
    setInput('');
    const history = messages.map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setChatting(true);

    const controller = new AbortController();
    chatAbortRef.current = controller;

    // 占位助手消息，流式增量逐步填充
    let accContent = '';
    let accReasoning = '';
    let toolTrace: string[] = [];
    let receivedDone = false;
    setMessages((prev) => [...prev, { role: 'assistant', content: '', reasoning: '' }]);
    const patchLast = (patch: Partial<ChatMsg>) =>
      setMessages((prev) => {
        const next = [...prev];
        next[next.length - 1] = { ...next[next.length - 1], ...patch };
        return next;
      });

    const handleFrame = (rawFrame: string) => {
      const dataLines = rawFrame
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim());
      if (dataLines.length === 0) return;
      const payload = dataLines.join('');
      let evt: { type: string; delta?: string; name?: string; error?: string; reply?: string; reasoning?: string; tool_trace?: string[]; action?: SuggestedAction | null };
      try {
        evt = JSON.parse(payload);
      } catch {
        return;
      }
      switch (evt.type) {
        case 'content':
          accContent += evt.delta || '';
          patchLast({ content: accContent });
          break;
        case 'reasoning':
          accReasoning += evt.delta || '';
          patchLast({ reasoning: accReasoning });
          break;
        case 'tool_start':
          toolTrace = [...toolTrace, evt.name || ''];
          patchLast({ toolTrace });
          break;
        case 'error':
          throw new Error(evt.error || 'AI 服务异常');
        case 'done':
          receivedDone = true;
          accContent = evt.reply ?? accContent;
          accReasoning = evt.reasoning ?? accReasoning;
          toolTrace = evt.tool_trace ?? toolTrace;
          patchLast({ content: accContent, reasoning: accReasoning, toolTrace });
          if (evt.action) setPendingAction(evt.action);
          break;
      }
    };

    try {
      const res = await fetch('/api/admin/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ message: text, history }),
        signal: controller.signal,
      });
      if (res.status === 401) {
        router.replace('/login?redirect=%2Fadmin%2Fai');
        return;
      }
      if (!res.ok || !res.body) {
        let errMsg = `AI 服务异常（HTTP ${res.status}）`;
        try {
          const data = await res.json();
          errMsg = data.error || errMsg;
        } catch { /* 非 JSON 响应 */ }
        throw new Error(errMsg);
      }

      // 逐帧消费 SSE（兼容 \r\n\r\n 与 \n\n）
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true }).replaceAll('\r\n', '\n');
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          handleFrame(raw);
        }
      }
      buf += decoder.decode().replaceAll('\r\n', '\n');
      if (buf.trim()) {
        handleFrame(buf);
      }
      if (!receivedDone && !controller.signal.aborted) {
        patchLast({
          content: accContent
            ? `${accContent}\n\n[提示] 连接提前结束，回复可能不完整。`
            : '[异常] 连接中断，未收到完整回复，请重试。',
        });
      }
    } catch (err) {
      if (controller.signal.aborted) {
        patchLast({
          content: accContent ? `${accContent}\n\n[已停止生成]` : '[已停止生成]',
        });
      } else {
        const msg = err instanceof Error ? err.message : '请求失败';
        patchLast({ content: accContent ? `${accContent}\n\n[异常] ${msg}` : `[异常] ${msg}` });
      }
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
      }
      setChatting(false);
    }
  };

  const handleCopyMarkdown = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(markdown);
        setToast({ message: 'Markdown 报告已复制', type: 'success' });
        return;
      }
    } catch {
      // 继续尝试传统降级复制
    }
    try {
      const textarea = document.createElement('textarea');
      textarea.value = markdown;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (ok) {
        setToast({ message: 'Markdown 报告已复制', type: 'success' });
        return;
      }
    } catch {
      // 忽略异常
    }
    setToast({ message: '复制失败，请手动复制', type: 'error' });
  };

  const executeAction = async () => {
    if (!pendingAction || executingAction) return;
    setExecutingAction(true);
    try {
      const res = await fetch('/api/admin/ai/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(pendingAction),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '执行失败');
      setToast({ message: data.message || '操作完成', type: 'success' });
      setPendingAction(null);
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : '执行失败', type: 'error' });
    } finally {
      setExecutingAction(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <ModulesPortal>
        <InfoModule
          title="AI 运维说明"
          items={[
            { icon: 'lucide:shield-check', hue: 'accent', text: <span>巡检为<strong>只读分析</strong>，不会自动处置任何账号</span> },
            { icon: 'lucide:bot', hue: 'accent', text: <span>助手的写操作必须经<strong>人工确认</strong>后执行</span> },
            { icon: 'lucide:key-round', hue: 'accent', text: <span>LLM API Key 以 <strong>AES-256-GCM 加密</strong>存储</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/admin/logs', icon: 'lucide:scroll-text', hue: 'accent', label: <span>查看<strong>审计日志</strong></span> },
            { href: '/admin/users', icon: 'lucide:users', hue: 'accent', label: <span>管理<strong>用户账号</strong></span> },
          ]}
        />
      </ModulesPortal>

      <PageHeadPortal>
        <div className="pb-1">
          <div className="flex items-center gap-2">
            <MobileBackButton href="/admin" />
            <h1 className="truncate text-[clamp(24px,2.6vw,30px)] font-normal leading-[1.25] tracking-normal text-[var(--ink-1)]">
              AI 安全运维
            </h1>
          </div>
          <p className="mt-1 hidden text-[14px] text-[var(--ink-2)] md:block">
            自动化安全巡检、异常检测与对话式运维助手
          </p>
        </div>
      </PageHeadPortal>

      <div>
        <SegmentedControl
          size="md"
          value={activeTab}
          onChange={(v) => setActiveTab(v)}
          options={[
            { key: 'report', label: '巡检报告', icon: <Icon icon="lucide:activity" width={14} height={14} /> },
            { key: 'assistant', label: 'AI 助手', icon: <Icon icon="lucide:bot" width={14} height={14} /> },
            { key: 'config', label: 'LLM 配置', icon: <Icon icon="lucide:settings" width={14} height={14} /> },
          ]}
        />
      </div>

      {/* ===== 巡检报告 ===== */}
      {activeTab === 'report' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select
              className="w-[164px]"
              value={String(windowHours)}
              onChange={(v) => {
                const hours = Number(v);
                setWindowHours(hours);
                fetchReport(hours);
              }}
              options={[
                { value: '6', label: '最近 6 小时' },
                { value: '24', label: '最近 24 小时' },
                { value: '72', label: '最近 3 天' },
                { value: '168', label: '最近 7 天' },
              ]}
            />
            <Button
              type="button"
              variant="secondary"
              onClick={() => fetchReport(windowHours)}
              loading={reportLoading}
              disabled={reportLoading}
            >
              {reportLoading ? '分析中…' : '重新巡检'}
            </Button>
          </div>

          {reportLoading && !report && (
            <Card className="flex flex-col gap-4" aria-busy="true">
              <div className="flex items-center gap-6">
                <Skeleton variant="circular" width="76px" height="76px" />
                <div className="grid flex-1 grid-cols-2 gap-4 @lg:grid-cols-3">
                  <Skeleton variant="rectangular" height="44px" borderRadius="10px" />
                  <Skeleton variant="rectangular" height="44px" borderRadius="10px" />
                  <Skeleton variant="rectangular" height="44px" borderRadius="10px" />
                </div>
              </div>
              <Skeleton variant="rectangular" height="80px" borderRadius="12px" />
            </Card>
          )}

          {report && (
            <>
              <div className="tnum text-[12px] text-[var(--ink-3)]">
                回溯时间窗：最近 {report.window_hours} 小时 · 生成于{' '}
                {new Date(report.generated_at).toLocaleString('zh-CN', { hour12: false })}
              </div>
              <Card className="flex flex-wrap items-center gap-6">
                <div className="min-w-[84px] text-center">
                  <div className={`tnum text-[44px] font-bold leading-none tracking-[-0.03em] ${scoreColorClass(report.health_score)}`}>
                    {report.health_score}
                  </div>
                  <div className="mt-1.5 text-[12px] text-[var(--ink-3)]">健康评分</div>
                </div>
                <div className="grid min-w-[260px] flex-1 grid-cols-2 gap-4 @lg:grid-cols-3 @4xl:grid-cols-6">
                  {[
                    { label: '用户总数', value: report.stats.total_users },
                    { label: '锁定账号', value: report.stats.locked_users },
                    {
                      label: '活动会话',
                      value: report.stats.active_sessions,
                      sub:
                        typeof report.stats.portal_sessions === 'number' &&
                        typeof report.stats.app_sessions === 'number'
                          ? `门户 ${report.stats.portal_sessions} · 应用 ${report.stats.app_sessions}`
                          : undefined,
                    },
                    { label: '登录事件', value: report.stats.login_count },
                    { label: '审计事件', value: report.stats.total_audit_logs },
                    { label: '拒绝委托', value: report.stats.denied_delegations },
                  ].map((s) => (
                    <div key={s.label} className="text-center">
                      <div className="tnum text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-1)]">
                        {s.value}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--ink-3)]">{s.label}</div>
                      {'sub' in s && s.sub && (
                        <div className="tnum mt-0.5 text-[10.5px] text-[var(--ink-3)]">{s.sub}</div>
                      )}
                    </div>
                  ))}
                </div>
              </Card>

              {report.findings.length === 0 ? (
                <Card padding="lg" className="py-10 text-center">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
                    <Icon icon="lucide:shield-check" width={26} height={26} />
                  </div>
                  <h3 className="text-[16px] font-semibold text-[var(--ink-1)]">未发现异常</h3>
                  <p className="mt-1 text-[13.5px] text-[var(--ink-3)]">当前窗口内系统状态良好</p>
                </Card>
              ) : (
                <div className="flex flex-col gap-3">
                  {report.findings.map((f, i) => {
                    const meta = severityMeta[f.severity] || severityMeta.low;
                    return (
                      <Card key={i} padding="sm" className={`border-l-[3px] px-5 py-4 ${meta.borderClass}`}>
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                          <Badge variant={meta.badgeVariant}>{meta.label}</Badge>
                          <strong className="text-[14px] font-semibold text-[var(--ink-1)]">{f.title}</strong>
                        </div>
                        <p className="mb-2.5 text-[13.5px] leading-relaxed text-[var(--ink-2)]">{f.description}</p>
                        {f.suggestions?.length > 0 && (
                          <ul className="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-[var(--ink-2)]">
                            {f.suggestions.map((s, j) => (
                              <li key={j}>{s}</li>
                            ))}
                          </ul>
                        )}
                      </Card>
                    );
                  })}
                </div>
              )}

              {markdown && (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    icon={<Icon icon="lucide:copy" width={14} height={14} />}
                    onClick={() => void handleCopyMarkdown()}
                  >
                    复制 Markdown 报告
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ===== AI 助手 ===== */}
      {activeTab === 'assistant' && (
        <div className="flex flex-col gap-4">
          {llmReady === false && (
            <Card padding="lg" className="py-8 text-center">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--warn-soft)] text-[var(--warn)]">
                <Icon icon="lucide:plug-zap" width={24} height={24} />
              </div>
              <h3 className="text-[16px] font-semibold text-[var(--ink-1)]">AI 助手未启用</h3>
              <p className="mb-4 mt-1 text-[13.5px] text-[var(--ink-3)]">
                请先在「LLM 配置」标签页填写模型服务信息并启用
              </p>
              <Button type="button" size="sm" onClick={() => setActiveTab('config')}>
                前往配置
              </Button>
            </Card>
          )}

          <Card padding="none" className="flex h-[520px] flex-col overflow-hidden">
            <div className="flex-1 overflow-y-auto p-5">
              {messages.length === 0 && (
                <div className="mt-16 text-center text-[var(--ink-3)]">
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--ink-3)]">
                    <Icon icon="lucide:bot" width={24} height={24} />
                  </div>
                  <p className="text-[13.5px]">向 AI 运维助手提问，例如：</p>
                  <div className="mt-3.5 flex flex-col items-center gap-2">
                    {[
                      '帮我做一次 24 小时安全巡检',
                      '查一下平台当前的门户会话和应用独立会话统计',
                      '最近有哪些账号被锁定了？',
                      '查一下用户 admin 的最近登录记录',
                      '有哪些 Agent 委托被拒绝了？',
                    ].map((q) => (
                      <button
                        type="button"
                        key={q}
                        onClick={() => setInput(q)}
                        className="cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-4 py-1.5 text-[13px] text-[var(--ink-2)] transition-colors hover:border-[var(--accent-border)] hover:text-[var(--accent)]"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((m, i) => (
                <div
                  key={i}
                  className={`mb-3 flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {m.role === 'user' ? (
                    <div className="max-w-[80%] min-w-0 break-words whitespace-pre-wrap rounded-[var(--rad-md)] bg-[var(--accent)] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--accent-ink)]">
                      {m.content}
                    </div>
                  ) : (
                    <div className="max-w-[85%] min-w-0 overflow-hidden break-words rounded-[var(--rad-md)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-4 py-3">
                      {m.reasoning && <ThinkingBlock text={m.reasoning} />}
                      {m.toolTrace && m.toolTrace.length > 0 && (
                        <div className="mb-2 flex flex-wrap items-center gap-1 break-all text-[11.5px] text-[var(--ink-3)]">
                          <Icon icon="lucide:wrench" width={11} height={11} className="shrink-0" />
                          <span>调用了工具：{m.toolTrace.join(' → ')}</span>
                        </div>
                      )}
                      {m.content ? (
                        <Markdown content={m.content} />
                      ) : (
                        !m.reasoning && chatting && i === messages.length - 1 ? (
                          <span className="text-[13px] text-[var(--ink-3)]">正在响应…</span>
                        ) : null
                      )}
                    </div>
                  )}
                </div>
              ))}

              {chatting && (
                <div className="flex items-center gap-2 text-[13px] text-[var(--ink-3)]">
                  <Spinner size="sm" />
                  <span>助手思考中…</span>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className="flex items-center gap-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
              <Input
                wrapperClassName="flex-1"
                aria-label="向 AI 运维助手提问"
                enterKeyHint="send"
                placeholder={llmReady === false ? 'AI 助手未启用…' : '输入问题，Enter 发送…'}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
                disabled={chatting || llmReady === false}
              />
              {chatting ? (
                <Button
                  type="button"
                  variant="danger-outline"
                  shape="rounded"
                  className="h-11 shrink-0 rounded-[8px] px-3.5"
                  onClick={stopGeneration}
                  aria-label="停止生成"
                >
                  <Icon icon="lucide:square" width={14} height={14} />
                  <span>停止</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  shape="rounded"
                  className="h-11 shrink-0 rounded-[8px] px-3.5"
                  onClick={sendMessage}
                  disabled={!input.trim() || llmReady === false}
                  aria-label="发送消息"
                >
                  <Icon icon="lucide:send" width={15} height={15} />
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* ===== LLM 配置 ===== */}
      {activeTab === 'config' && (
        <div className="max-w-[560px]">
          <Card>
            <div className="mb-5 flex items-center justify-between gap-4">
              <div>
                <div className="text-[15px] font-semibold text-[var(--ink-1)]">启用 AI 运维助手</div>
                <p className="mt-1 text-[12px] text-[var(--ink-3)]">
                  关闭后助手对话不可用，巡检报告不受影响（巡检为本地规则引擎）
                </p>
              </div>
              <Switch
                checked={cfg.llm_enabled}
                onChange={(v) => setCfg((p) => ({ ...p, llm_enabled: v }))}
                ariaLabel="启用 AI 运维助手"
              />
            </div>

            <div className="flex flex-col gap-4">
              <Input
                label="API Base URL（OpenAI 兼容端点）"
                value={cfg.llm_base_url}
                onChange={(e) => setCfg((p) => ({ ...p, llm_base_url: e.target.value }))}
                placeholder="https://api.openai.com/v1"
              />
              <Input
                label="模型名称"
                value={cfg.llm_model}
                onChange={(e) => setCfg((p) => ({ ...p, llm_model: e.target.value }))}
                placeholder="gpt-4o-mini / deepseek-chat / qwen-max …"
              />
              <div className="flex flex-col gap-1.5">
                <Input
                  label="API Key"
                  type="password"
                  value={llmApiKeyInput}
                  onChange={(e) => setLlmApiKeyInput(e.target.value)}
                  placeholder={
                    cfg.llm_api_key_masked
                      ? '留空表示不修改；输入 clear 表示清除'
                      : 'sk-…（加密存储，保存后显示掩码）'
                  }
                  autoComplete="new-password"
                />
                <p className="text-[12px] text-[var(--ink-3)]">
                  当前已保存：
                  <span className="font-mono text-[var(--ink-2)]">
                    {cfg.llm_api_key_masked || '（未配置）'}
                  </span>
                </p>
              </div>
            </div>

            <div className="mt-6 flex justify-end">
              <Button type="button" onClick={saveConfig} loading={savingCfg} disabled={savingCfg}>
                {savingCfg ? '保存中…' : '保存配置'}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* 写操作二段确认 */}
      <Modal
        open={!!pendingAction}
        onClose={() => setPendingAction(null)}
        title="确认执行操作"
        size="sm"
        preventCloseOnOverlayClick
      >
        {pendingAction && (
          <div className="flex flex-col gap-4">
            <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
              AI 助手建议执行以下操作，请确认：
            </p>
            <div className="rounded-[var(--rad-sm)] border border-[var(--border-hairline)] bg-[var(--bg-sunken)] px-4 py-3 text-[13.5px]">
              <strong className="font-semibold text-[var(--ink-1)]">{pendingAction.label}</strong>
              {pendingAction.username && (
                <span className="ml-1.5 text-[var(--ink-3)]">（用户 @{pendingAction.username}）</span>
              )}
              {pendingAction.client_id && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--ink-2)]">
                  <Badge variant="primary" dot={false}>应用精准强退</Badge>
                  <span>
                    仅强退应用 <code className="font-mono text-[var(--ink-1)]">{pendingAction.client_id}</code> 的独立会话（不影响网页门户及其他应用）
                  </span>
                </div>
              )}
            </div>
            <div className="flex items-center justify-end gap-2.5">
              <Button type="button" variant="secondary" disabled={executingAction} onClick={() => setPendingAction(null)}>
                取消
              </Button>
              <Button type="button" variant="danger-outline" loading={executingAction} disabled={executingAction} onClick={() => void executeAction()}>
                确认执行
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  );
}
