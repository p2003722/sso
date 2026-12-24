import { Icon } from '@iconify/react';
import { BrandMark } from '@/components/ui/BrandMark';

const STAGE_CARDS = [
  {
    title: 'OIDC',
    desc: 'PKCE 与公钥轮换',
    icon: 'lucide:shield-check',
    color: '#48f08b',
    tilt: '-3deg',
    dur: '5.1s',
  },
  {
    title: 'Passkey',
    desc: 'WebAuthn 硬件签名',
    icon: 'lucide:key-round',
    color: '#5e9bff',
    tilt: '2deg',
    dur: '5.6s',
  },
  {
    title: 'Audit',
    desc: '全设备会话强退',
    icon: 'lucide:monitor',
    color: '#fcc934',
    tilt: '-2deg',
    dur: '4.9s',
  },
] as const;

/**
 * 认证页暗夜舞台品牌面板：
 * 深蓝径向暗夜渐变 + 点阵叠层 + 居中眉标 + 3 张静态倾斜悬浮玻璃卡。
 */
export default function BrandPanel() {
  return (
    <aside
      aria-label="服务安全说明"
      style={{ background: 'var(--labs-stage)' }}
      className="relative hidden flex-col justify-between overflow-hidden border-l border-[var(--brand-panel-border)] p-10 text-[var(--brand-panel-text)] lg:flex"
    >
      <div
        className="labs-stage-dots pointer-events-none absolute inset-0 opacity-60"
        aria-hidden="true"
      />

      <div className="relative z-10 flex items-center gap-2.5">
        <BrandMark size={28} inverted />
        <span className="text-[15px] font-semibold tracking-tight text-white">SSO 账号中心</span>
      </div>

      <div className="relative z-10 mx-auto w-full max-w-[440px] text-center">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/18 bg-white/8 px-3 py-1 font-mono-cn text-[11px] uppercase tracking-[0.08em] text-[#48f08b]">
          <Icon icon="lucide:shield-check" width={12} height={12} />
          <span>SSO · IDENTITY HUB</span>
        </span>

        <h2 className="mt-4 text-[clamp(1.9rem,2.8vw,2.45rem)] font-semibold leading-[1.24] tracking-[-0.01em] text-white">
          一个可验证的身份中枢，连接全部私有服务
        </h2>

        <p className="mx-auto mt-4 max-w-[38ch] text-[14px] leading-[1.7] text-white/70">
          以标准 OIDC / OAuth 2.0、Passkey 通行密钥与全链路会话审计，为多端应用与智能体提供统一信任根。
        </p>

        {/* 3 张静态倾斜悬浮玻璃卡 */}
        <div className="mt-10 grid grid-cols-3 gap-3 text-left">
          {STAGE_CARDS.map((card) => (
            <div
              key={card.title}
              className="labs-float-bob rounded-2xl border border-white/14 bg-[#101622]/85 p-3.5 shadow-lg backdrop-blur-md"
              style={{ '--bob-dur': card.dur } as React.CSSProperties}
            >
              <div style={{ transform: `rotate(${card.tilt})` }}>
                <div className="flex items-center justify-between gap-1">
                  <span
                    className="font-mono-cn text-xs font-semibold"
                    style={{ color: card.color }}
                  >
                    {card.title}
                  </span>
                  <Icon icon={card.icon} width={13} height={13} style={{ color: card.color }} />
                </div>
                <div className="mt-1.5 text-[11px] leading-snug text-white/65">{card.desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="relative z-10 flex items-center justify-center gap-6 font-mono-cn text-[11px] text-white/55">
        <span>OIDC + PKCE</span>
        <span>Passkey + TOTP</span>
        <span>RFC 8628 设备流</span>
      </div>
    </aside>
  );
}
