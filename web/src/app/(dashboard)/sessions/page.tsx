'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import Badge from '@/components/ui/Badge';
import SessionsSkeleton from '@/components/skeleton/SessionsSkeleton';
import Toast from '@/components/ui/Toast';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Modal from '@/components/ui/Modal';
import Input from '@/components/ui/Input';
import Pagination from '@/components/ui/Pagination';
import {
  parseUA,
  formatTime,
  formatWebAuthnError,
  base64UrlToBuffer,
  bufferToBase64Url,
  devError,
  cn,
} from '@/lib/utils';
import { paginate, pageAfterDelete } from '@/lib/pagination';
import type { Passkey } from '@/types';
import { ModulesPortal, PageHeadPortal } from '@/components/layout/ModulesContext';
import { InfoModule, LinksModule, ActivityModule } from '@/components/layout/modules';

interface IPHistory {
  ip_address: string;
  location: string;
  created_at: string;
}

interface Session {
  id: string;
  ip_address: string;
  last_active_ip?: string;
  location?: string;
  last_active_location?: string;
  user_agent: string;
  last_active_at: string;
  created_at: string;
  is_current: boolean;
  ip_history?: IPHistory[];
}

function getDeviceIconName(os: string): string {
  const osLower = (os || '').toLowerCase();
  if (osLower.includes('mac') || osLower.includes('os x')) return 'lucide:laptop';
  if (osLower.includes('ios') || osLower.includes('iphone')) return 'lucide:smartphone';
  if (osLower.includes('ipad')) return 'lucide:tablet';
  if (osLower.includes('windows')) return 'lucide:monitor';
  if (osLower.includes('android')) return 'lucide:smartphone';
  if (osLower.includes('linux')) return 'lucide:terminal';
  return 'lucide:monitor-smartphone';
}

export default function SessionsPage() {
  const router = useRouter();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });
  const [revoking, setRevoking] = useState(false);
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(1);
  const pageSize = 5;

  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSubmitting, setPasswordSubmitting] = useState(false);
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [sudoAction, setSudoAction] = useState<{ type: 'single' | 'all'; sessionId?: string } | null>(null);

  const toggleExpand = (id: string) => {
    setExpandedSessions((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const fetchSessions = async () => {
    try {
      const res = await fetch('/api/user/sessions', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setSessions(data.sessions || []);
      } else if (res.status === 401) {
        router.replace('/login');
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  const fetchPasskeys = async () => {
    try {
      const res = await fetch('/api/user/passkeys', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) setPasskeys(data);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchSessions();
      void fetchPasskeys();
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  const performRevoke = async (sessionId: string, passwordVal: string, verifyTokenVal?: string) => {
    if (passwordVal || verifyTokenVal) setPasswordSubmitting(true);
    setPasswordError('');
    try {
      const res = await fetch(`/api/user/sessions/${sessionId}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password: passwordVal,
          verify_token: verifyTokenVal || '',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
        setToast({ message: '会话已注销', type: 'success' });
        setShowPasswordModal(false);
        setPassword('');
        setSudoAction(null);
        setPage((prev) => pageAfterDelete(sessions.length - 1, prev, pageSize));
      } else if (res.status === 403 && data.error === 'password_required') {
        setSudoAction({ type: 'single', sessionId });
        setShowPasswordModal(true);
      } else {
        if (passwordVal || verifyTokenVal) {
          setPasswordError(data.error || '安全验证失败，请重试');
        } else {
          setToast({ message: data.error || '操作失败', type: 'error' });
        }
      }
    } catch {
      if (passwordVal || verifyTokenVal) {
        setPasswordError('操作失败，请重试');
      } else {
        setToast({ message: '操作失败', type: 'error' });
      }
    } finally {
      setPasswordSubmitting(false);
    }
  };

  const handleRevoke = (sessionId: string) => {
    setConfirmModal({
      open: true,
      title: '注销会话',
      message: '确定要注销此会话吗？该设备将需要重新登录。',
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        performRevoke(sessionId, '');
      },
    });
  };

  const handlePasskeySecurityVerify = async (): Promise<string> => {
    try {
      const initRes = await fetch('/api/user/passkey/verify/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });
      if (!initRes.ok) {
        const errData = await initRes.json();
        throw new Error(errData.error || '获取验证参数失败');
      }
      const options = await initRes.json();

      options.publicKey.challenge = base64UrlToBuffer(options.publicKey.challenge);
      if (options.publicKey.allowCredentials) {
        for (const cred of options.publicKey.allowCredentials) {
          cred.id = base64UrlToBuffer(cred.id);
        }
      }

      const assertion = (await navigator.credentials.get({
        publicKey: options.publicKey,
      })) as PublicKeyCredential;

      if (!assertion) throw new Error('未获取到验证签名');

      const response = assertion.response as AuthenticatorAssertionResponse;
      const assertionResponse = {
        id: assertion.id,
        rawId: bufferToBase64Url(assertion.rawId),
        type: assertion.type,
        response: {
          clientDataJSON: bufferToBase64Url(response.clientDataJSON),
          authenticatorData: bufferToBase64Url(response.authenticatorData),
          signature: bufferToBase64Url(response.signature),
          userHandle: response.userHandle ? bufferToBase64Url(response.userHandle) : '',
        },
      };

      const confirmRes = await fetch('/api/user/passkey/verify/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(assertionResponse),
        credentials: 'include',
      });

      if (!confirmRes.ok) {
        const errData = await confirmRes.json();
        throw new Error(errData.error || '通行密钥签名验证失败');
      }

      const confirmData = await confirmRes.json();
      return confirmData.verify_token;
    } catch (err: unknown) {
      devError('通行密钥安全验证失败:', err);
      throw new Error(formatWebAuthnError(err));
    }
  };

  const handlePasskeyVerifyForRevoke = async () => {
    setPasswordError('');
    try {
      const token = await handlePasskeySecurityVerify();
      if (sudoAction?.type === 'single' && sudoAction.sessionId) {
        await performRevoke(sudoAction.sessionId, '', token);
      } else {
        await performRevokeAll('', token);
      }
    } catch (err: unknown) {
      setPasswordError(formatWebAuthnError(err));
    }
  };

  const performRevokeAll = async (passwordVal: string, verifyTokenVal?: string) => {
    if (passwordVal || verifyTokenVal) setPasswordSubmitting(true);
    else setRevoking(true);
    setPasswordError('');
    try {
      const res = await fetch('/api/user/sessions/revoke-others', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          password: passwordVal,
          verify_token: verifyTokenVal || '',
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setSessions((prev) => prev.filter((s) => s.is_current));
        setToast({ message: '已注销所有其他会话', type: 'success' });
        setShowPasswordModal(false);
        setPassword('');
        setSudoAction(null);
        setPage(1);
      } else if (res.status === 403 && data.error === 'password_required') {
        setSudoAction({ type: 'all' });
        setShowPasswordModal(true);
      } else {
        if (passwordVal || verifyTokenVal) {
          setPasswordError(data.error || '安全验证失败，请重试');
        } else {
          setToast({ message: data.error || '操作失败', type: 'error' });
        }
      }
    } catch {
      if (passwordVal || verifyTokenVal) {
        setPasswordError('操作失败，请重试');
      } else {
        setToast({ message: '操作失败', type: 'error' });
      }
    } finally {
      setRevoking(false);
      setPasswordSubmitting(false);
    }
  };

  const handleRevokeAll = () => {
    const otherSessions = sessions.filter((s) => !s.is_current);
    if (otherSessions.length === 0) {
      setToast({ message: '没有其他活跃会话', type: 'error' });
      return;
    }

    setConfirmModal({
      open: true,
      title: '注销所有其他会话',
      message: `确定要注销除当前设备外的所有 ${otherSessions.length} 个会话吗？这些设备将需要重新登录。`,
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        performRevokeAll('');
      },
    });
  };

  if (loading) {
    return <SessionsSkeleton />;
  }

  const otherSessionCount = sessions.filter((s) => !s.is_current).length;
  const paginatedSessions = paginate(sessions, page, pageSize);

  return (
    <div className="anim-page-in flex flex-col gap-5">
      <ModulesPortal>
        <InfoModule
          title="会话安全"
          items={[
            { icon: 'lucide:monitor-smartphone', hue: 'accent', text: <span>公共设备登录后<strong>务必登出</strong></span> },
            { icon: 'lucide:shield-check', hue: 'accent', text: <span>开启 2FA 可防密码泄露后会话被盗用</span> },
            { icon: 'lucide:map-pin', hue: 'warn', text: <span>不认识的设备或归属地立即下线</span> },
          ]}
        />
        <LinksModule
          title="相关操作"
          links={[
            { href: '/profile', icon: 'lucide:key-round', hue: 'accent', label: <span>管理<strong>通行密钥</strong>与 2FA</span> },
            { href: '/authorized-apps', icon: 'lucide:link', hue: 'accent', label: <span>管理<strong>应用授权</strong></span> },
            { href: '/logs', icon: 'lucide:scroll-text', hue: 'accent', label: <span>查看<strong>安全日志</strong></span> },
          ]}
        />
        <ActivityModule />
      </ModulesPortal>

      <PageHeadPortal>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[clamp(22px,2.2vw,28px)] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--ink-1)]">
                活动会话与设备
              </h1>
              <Badge variant="success">{sessions.length} 台设备活跃</Badge>
            </div>
            <p className="mt-1 text-[14px] text-[var(--ink-2)]">
              管理已登录您账号的多端设备并随时进行安全下线
            </p>
          </div>
          {otherSessionCount > 0 && (
            <Button variant="danger-outline" size="sm" onClick={handleRevokeAll} loading={revoking}>
              下线其他所有设备 ({otherSessionCount})
            </Button>
          )}
        </div>
      </PageHeadPortal>

      {sessions.length === 0 ? (
        <Card padding="lg" className="py-12 text-center text-[13.5px] text-[var(--ink-3)]">
          — 没有其他活跃的设备会话
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {paginatedSessions.map((session) => {
            const { browser, os } = parseUA(session.user_agent);
            const isExpanded = Boolean(expandedSessions[session.id]);

            return (
              <Card
                key={session.id}
                padding="md"
                className={cn(
                  session.is_current && 'border-[var(--accent-border)] bg-[var(--bg-surface)]',
                )}
              >
                <div className="flex flex-wrap items-center gap-4">
                  <div
                    className={cn(
                      'flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--rad-lg-inner)] border',
                      session.is_current
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-sunken)] text-[var(--ink-3)]',
                    )}
                  >
                    <Icon icon={getDeviceIconName(os)} width={22} height={22} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-[var(--ink-1)]">
                        {browser} on {os}
                      </span>
                      {session.is_current ? (
                        <Badge variant="success">当前设备</Badge>
                      ) : (
                        <Badge variant="default">其他会话</Badge>
                      )}
                    </div>

                    <div className="tnum mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-[var(--ink-3)]">
                      <span className="inline-flex items-center gap-1.5">
                        <Icon icon="lucide:globe" width={13} height={13} />
                        <span>
                          活跃 IP：
                          <strong className="font-mono font-medium text-[var(--ink-1)]">
                            {session.last_active_ip || session.ip_address}
                          </strong>
                          {session.last_active_location ? ` (${session.last_active_location})` : ''}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Icon icon="lucide:clock" width={13} height={13} />
                        <span>最后活跃：{formatTime(session.last_active_at)}</span>
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {session.ip_history && session.ip_history.length > 1 && (
                      <Button variant="secondary" size="sm" onClick={() => toggleExpand(session.id)}>
                        <Icon icon={isExpanded ? 'lucide:chevron-up' : 'lucide:chevron-down'} width={14} height={14} />
                        <span>{isExpanded ? '收起轨迹' : 'IP 轨迹'}</span>
                      </Button>
                    )}
                    {!session.is_current && (
                      <Button variant="danger-outline" size="sm" onClick={() => handleRevoke(session.id)}>
                        下线设备
                      </Button>
                    )}
                  </div>
                </div>

                {session.ip_history && session.ip_history.length > 1 && (
                  <div
                    className={cn(
                      'grid transition-[grid-template-rows] duration-200 ease-[var(--ease-out)]',
                      isExpanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
                    )}
                  >
                    <div className="overflow-hidden">
                      <div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
                        <div className="mb-3 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-2)]">
                          <Icon icon="lucide:route" width={14} height={14} className="text-[var(--accent)]" />
                          <span>会话网络漂移记录</span>
                        </div>
                        <div className="flex flex-col">
                          {session.ip_history.map((hist, index) => (
                            <div key={index} className="flex min-h-[36px] gap-3">
                              <div className="flex w-4 shrink-0 flex-col items-center">
                                <div
                                  className={cn(
                                    'h-1.5 w-0.5',
                                    index === 0 ? 'bg-transparent' : 'bg-[var(--border-hairline)]',
                                  )}
                                />
                                <div
                                  className={cn(
                                    'h-2 w-2 shrink-0 rounded-full',
                                    index === 0 ? 'bg-[var(--accent)]' : 'bg-[var(--ink-3)]',
                                  )}
                                />
                                <div
                                  className={cn(
                                    'w-0.5 flex-1',
                                    index === session.ip_history!.length - 1
                                      ? 'bg-transparent'
                                      : 'bg-[var(--border-hairline)]',
                                  )}
                                />
                              </div>
                              <div className="tnum flex flex-1 flex-wrap items-center gap-2 pb-2 text-[12px]">
                                <span className="font-mono font-semibold text-[var(--ink-1)]">
                                  {hist.ip_address}
                                </span>
                                <span className="text-[var(--ink-2)]">{hist.location || '未知归属地'}</span>
                                <span className="ml-auto font-mono text-[11px] text-[var(--ink-3)]">
                                  {formatTime(hist.created_at)}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {sessions.length > pageSize && (
        <Pagination
          page={page}
          total={sessions.length}
          pageSize={pageSize}
          onPageChange={setPage}
          unitLabel="个活跃会话"
          showPageNumbers={false}
        />
      )}

      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}

      <ConfirmDialog
        open={confirmModal.open}
        onClose={() => setConfirmModal((prev) => ({ ...prev, open: false }))}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
      />

      <Modal
        open={showPasswordModal}
        onClose={() => {
          if (!passwordSubmitting) {
            setShowPasswordModal(false);
            setPassword('');
            setPasswordError('');
            setSudoAction(null);
          }
        }}
        title="安全验证"
        preventCloseOnOverlayClick
      >
        <div className="flex flex-col gap-4">
          <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)]">
            {sudoAction?.type === 'single'
              ? '为保障账号安全，注销该设备会话前需要验证当前账户密码或通行密钥以确认身份。'
              : '为保障账号安全，注销其他设备会话前需要验证当前账户密码或通行密钥以确认身份。'}
          </p>

          {passwordError && (
            <div className="rounded-[var(--rad-md)] border border-[var(--err)]/25 bg-[var(--err-soft)] px-3.5 py-2 text-[13px] text-[var(--err)]">
              {passwordError}
            </div>
          )}

          {passkeys.length > 0 && (
            <Button
              type="button"
              variant="primary-outline"
              fullWidth
              onClick={handlePasskeyVerifyForRevoke}
              disabled={passwordSubmitting}
            >
              <Icon icon="lucide:key-round" width={15} height={15} />
              <span>使用通行密钥快速验证</span>
            </Button>
          )}

          <Input
            name="current-password"
            type="password"
            autoComplete="current-password"
            label="当前账户密码"
            placeholder="请输入当前账户密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={passwordSubmitting}
            autoFocus
          />

          <div className="mt-2 flex justify-end gap-2.5">
            <Button
              variant="secondary"
              onClick={() => {
                setShowPasswordModal(false);
                setPassword('');
                setPasswordError('');
                setSudoAction(null);
              }}
              disabled={passwordSubmitting}
            >
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (sudoAction?.type === 'single' && sudoAction.sessionId) {
                  performRevoke(sudoAction.sessionId, password);
                } else {
                  performRevokeAll(password);
                }
              }}
              loading={passwordSubmitting}
              disabled={!password}
            >
              验证并注销
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
