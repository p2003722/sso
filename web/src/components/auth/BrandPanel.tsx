import { Icon } from '@iconify/react';

const FEATURES = [
  { icon: 'lucide:shield-check', label: '标准 OIDC / OAuth 2.0 统一身份认证' },
  { icon: 'lucide:key-round', label: 'Passkey 通行密钥与 TOTP 双重校验' },
  { icon: 'lucide:monitor', label: '全设备活跃会话审计与一键下线' },
];

/**
 * 登录/认证右侧品牌锚面板：恒定深空中性实底，零动画零装饰光斑。
 */
export default function BrandPanel() {
  return (
    <aside
      aria-label="服务安全说明"
      className="hidden flex-col items-center justify-center border-l border-[var(--brand-panel-border)] bg-[var(--brand-panel-bg)] px-12 py-12 lg:flex"
    >
      <div className="w-full max-w-[360px]">
        <div className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-[var(--rad-sm)] border border-[var(--brand-panel-border)]">
          <img
            src={process.env.NEXT_PUBLIC_LOGO_URL || '/logo.svg'}
            alt="Logo"
            className="h-full w-full object-cover"
          />
        </div>

        <h2 className="mt-6 text-[24px] font-semibold leading-[1.25] tracking-[-0.01em] text-[var(--brand-panel-text)]">
          账号中心
        </h2>

        <p className="mt-2 text-[14.5px] leading-relaxed text-[var(--brand-panel-text-soft)]">
          一个可验证的身份中枢，连接全部私有服务与协作工具。
        </p>

        <div className="my-7 h-px w-full bg-[var(--brand-panel-border)]" />

        <div className="flex flex-col gap-3.5">
          {FEATURES.map((feat) => (
            <div key={feat.label} className="flex items-center gap-3">
              <Icon
                icon={feat.icon}
                width={16}
                height={16}
                className="shrink-0 text-[var(--brand-panel-accent)]"
              />
              <span className="text-[13.5px] text-[var(--brand-panel-text-soft)]">
                {feat.label}
              </span>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
