export interface EmailMaskParts {
  prefix: string;
  suffix: string;
}

export interface PhoneMaskParts {
  prefix: string;
  suffix: string;
  missing_len: number;
}

/**
 * 当后端未附带结构化 email_mask 时，从脱敏邮箱文案（如 ad***@sso.local）兜底拆出前后缀。
 */
export function deriveEmailMaskFallback(maskedEmail?: string | null): EmailMaskParts {
  const raw = (maskedEmail || '').trim();
  const atIdx = raw.indexOf('@');
  if (atIdx <= 0) {
    return { prefix: '', suffix: '' };
  }
  const local = raw.slice(0, atIdx);
  const suffix = raw.slice(atIdx);
  const starIdx = local.indexOf('*');
  const prefix = starIdx >= 0 ? local.slice(0, starIdx) : local.slice(0, 2);
  return { prefix, suffix };
}

/**
 * 当后端未附带结构化 phone_mask 时，从脱敏手机号文案（如 181****0149）兜底拆出前后缀与位数。
 */
export function derivePhoneMaskFallback(maskedPhone?: string | null): PhoneMaskParts {
  const raw = (maskedPhone || '').trim();
  const firstStar = raw.indexOf('*');
  const lastStar = raw.lastIndexOf('*');
  if (firstStar < 0 || lastStar < firstStar) {
    return { prefix: '', suffix: '', missing_len: 4 };
  }
  return {
    prefix: raw.slice(0, firstStar),
    suffix: raw.slice(lastStar + 1),
    missing_len: Math.max(1, lastStar - firstStar + 1),
  };
}

/**
 * 规范化邮箱中间段输入：
 * - 去除所有空白；
 * - 若粘贴内容为完整邮箱且匹配已锁定前缀与域名后缀，自动截取中间缺失段；
 * - 否则剥离 @ 及其后续域名，防止用户在锁定域名后缀时重复输入 @domain。
 */
export function normalizeEmailCompletionInput(rawInput: string, mask: EmailMaskParts): string {
  const compact = rawInput.replace(/\s+/g, '');
  if (!compact) return '';

  const lowerCompact = compact.toLowerCase();
  const lowerPrefix = mask.prefix.toLowerCase();
  const lowerSuffix = mask.suffix.toLowerCase();

  if (
    lowerSuffix &&
    lowerCompact.endsWith(lowerSuffix) &&
    lowerCompact.startsWith(lowerPrefix) &&
    compact.length >= mask.prefix.length + mask.suffix.length
  ) {
    return compact.slice(mask.prefix.length, compact.length - mask.suffix.length);
  }

  const atIdx = compact.indexOf('@');
  if (atIdx >= 0) {
    const localPart = compact.slice(0, atIdx);
    if (lowerPrefix && localPart.toLowerCase().startsWith(lowerPrefix) && localPart.length > mask.prefix.length) {
      return localPart.slice(mask.prefix.length);
    }
    return localPart;
  }

  return compact;
}

/**
 * 若用户在第一步已输入完整邮箱且匹配当前锁定前后缀，自动提取中间段用于预填。
 */
export function extractInitialEmailCompletion(
  initialFullInput: string | undefined,
  mask: EmailMaskParts,
): string {
  const raw = (initialFullInput || '').trim();
  if (!raw || !raw.includes('@') || !mask.suffix) return '';
  const lowerRaw = raw.toLowerCase();
  const lowerPrefix = mask.prefix.toLowerCase();
  const lowerSuffix = mask.suffix.toLowerCase();
  if (
    lowerRaw.startsWith(lowerPrefix) &&
    lowerRaw.endsWith(lowerSuffix) &&
    raw.length >= mask.prefix.length + mask.suffix.length
  ) {
    return raw.slice(mask.prefix.length, raw.length - mask.suffix.length);
  }
  return '';
}

/**
 * 解析粘贴到手机号补全格中的内容：支持粘贴完整手机号（含空格/连字符）或恰好缺失位数的纯数字片段。
 */
export function normalizePhonePasteDigits(
  pasted: string,
  mask: PhoneMaskParts,
): string[] | null {
  const missingLen = Math.max(1, mask.missing_len || 4);
  const compact = pasted.replace(/[\s-]/g, '');
  if (!compact) return null;

  if (
    mask.prefix &&
    mask.suffix &&
    compact.startsWith(mask.prefix) &&
    compact.endsWith(mask.suffix) &&
    compact.length === mask.prefix.length + missingLen + mask.suffix.length
  ) {
    const middle = compact.slice(mask.prefix.length, compact.length - mask.suffix.length);
    if (/^\d+$/.test(middle)) {
      return middle.split('');
    }
  }

  const digitsOnly = compact.replace(/\D/g, '');
  if (digitsOnly.length === missingLen) {
    return digitsOnly.split('');
  }
  return null;
}

/**
 * 若用户在第一步已输入完整手机号且匹配锁定前后缀，自动预填中间补全数字格。
 */
export function extractInitialPhoneDigits(
  initialFullInput: string | undefined,
  mask: PhoneMaskParts,
): string[] {
  const missingLen = Math.max(1, mask.missing_len || 4);
  const empty = Array.from({ length: missingLen }, () => '');
  const raw = (initialFullInput || '').trim().replace(/[\s-]/g, '');
  if (!raw) return empty;
  if (
    raw.startsWith(mask.prefix) &&
    raw.endsWith(mask.suffix) &&
    raw.length === mask.prefix.length + missingLen + mask.suffix.length
  ) {
    const middle = raw.slice(mask.prefix.length, raw.length - mask.suffix.length);
    if (/^\d+$/.test(middle)) {
      return middle.split('');
    }
  }
  return empty;
}

/**
 * 将手机号前缀拆为可选国际区号标签与本地号段显示字符（例如 "+86181" -> { dialCode: "+86", local: "181" }）。
 */
export function splitPhonePrefixDisplay(prefix: string): { dialCode: string; local: string } {
  if (prefix.startsWith('+86') && prefix.length > 3) {
    return { dialCode: '+86', local: prefix.slice(3) };
  }
  return { dialCode: '', local: prefix };
}

/**
 * 统一邮箱隐私脱敏展示（如 ab***@example.com）。
 */
export function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return email;
  const [name, domain] = parts;
  if (name.length <= 2) {
    return `${name.slice(0, 1)}***@${domain}`;
  }
  return `${name.slice(0, 2)}***@${domain}`;
}

/**
 * 统一手机号隐私脱敏展示（如 138****8000）。
 */
export function maskPhone(phone: string): string {
  if (phone.length < 7) return phone;
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}
