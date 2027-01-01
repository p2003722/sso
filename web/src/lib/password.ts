/**
 * 密码策略校验与严格强度评估模块（与后端 ValidatePasswordStrength 规则 100% 同步）。
 */

export interface PasswordStrengthResult {
  level: 0 | 1 | 2 | 3 | 4;
  label: '' | '弱' | '一般' | '良好' | '强';
  barClass: string;
  textClass: string;
  hint: string;
  hasMinLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasDigit: boolean;
  hasSpecial: boolean;
  categories: number;
  meetsPolicy: boolean;
}

const SEQUENTIAL_PATTERNS = [
  '0123', '1234', '2345', '3456', '4567', '5678', '6789',
  '9876', '8765', '7654', '6543', '5432', '4321', '3210',
  'abcd', 'bcde', 'cdef', 'defg', 'efgh', 'fghi', 'ghij', 'hijk',
  'ijkl', 'jklm', 'klmn', 'lmno', 'mnop', 'nopq', 'opqr', 'pqrs',
  'qrst', 'rstu', 'stuv', 'tuvw', 'uvwx', 'vwxy', 'wxyz',
  'zyxw', 'yxwv', 'xwvu', 'dcba',
  'qwer', 'wert', 'erty', 'qwerty', 'asdf', 'sdfg', 'dfgh',
  'zxcv', 'xcvb', 'cvbn', 'password', 'admin',
].map((item) => item.toLowerCase());

/**
 * 校验密码是否满足服务端强制策略：
 * 长度 8-128 位，且至少包含大写字母、小写字母、数字、特殊字符中的 3 类。
 */
export function validatePasswordPolicy(password: string): string | null {
  const byteLen = new TextEncoder().encode(password).length;
  if (byteLen < 8) {
    return '密码长度不能少于 8 位';
  }
  if (byteLen > 128) {
    return '密码长度不能超过 128 字节';
  }

  const hasUpper = /\p{Lu}/u.test(password);
  const hasLower = /\p{Ll}/u.test(password);
  const hasDigit = /\p{Nd}/u.test(password);
  const hasSpecial = /[^\p{L}\p{Nd}]/u.test(password);
  const categories = [hasUpper, hasLower, hasDigit, hasSpecial].filter(Boolean).length;

  if (categories < 3) {
    return '需包含大小写字母、数字、特殊字符中的至少三种';
  }
  return null;
}

/**
 * 综合长度、字符种类、去重熵值以及连续/重复弱模式评估密码强度。
 * 杜绝诸如 "Aa111222" 这类仅卡在最低门槛的短且重复密码被误判为「强」。
 */
export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const byteLen = new TextEncoder().encode(password).length;
  const hasMinLength = byteLen >= 8;
  const hasUpper = /\p{Lu}/u.test(password);
  const hasLower = /\p{Ll}/u.test(password);
  const hasDigit = /\p{Nd}/u.test(password);
  const hasSpecial = /[^\p{L}\p{Nd}]/u.test(password);
  const categories = [hasUpper, hasLower, hasDigit, hasSpecial].filter(Boolean).length;
  const meetsPolicy = hasMinLength && byteLen <= 128 && categories >= 3;

  if (!password) {
    return {
      level: 0,
      label: '',
      barClass: '',
      textClass: '',
      hint: '',
      hasMinLength,
      hasUpper,
      hasLower,
      hasDigit,
      hasSpecial,
      categories,
      meetsPolicy,
    };
  }

  const uniqueChars = new Set(password).size;
  const hasTripleRepeat = /(.)\1{2,}/.test(password);
  const lower = password.toLowerCase();
  const hasSequential = SEQUENTIAL_PATTERNS.some((pattern) => lower.includes(pattern));

  let score = 0;
  if (password.length >= 16) score += 4;
  else if (password.length >= 12) score += 3;
  else if (password.length >= 10) score += 2;
  else if (password.length >= 8) score += 1;

  if (categories === 4) score += 3;
  else if (categories === 3) score += 2;
  else if (categories === 2) score += 1;

  if (uniqueChars <= 4) score -= 2;
  else if (password.length >= 8 && uniqueChars <= 6) score -= 1;

  if (hasTripleRepeat) score -= 1;
  if (hasSequential) score -= 1;

  let level: 1 | 2 | 3 | 4 = 1;
  if (!hasMinLength) {
    level = 1;
  } else if (categories < 3) {
    level = score >= 3 ? 2 : 1;
  } else if (
    score >= 6 &&
    password.length >= 12 &&
    uniqueChars >= 8 &&
    !hasTripleRepeat &&
    !hasSequential &&
    (categories === 4 || password.length >= 14)
  ) {
    level = 4;
  } else if (
    score >= 4 &&
    uniqueChars >= 6 &&
    !hasTripleRepeat &&
    (password.length >= 10 || (categories === 4 && uniqueChars >= 7))
  ) {
    level = 3;
  } else if (score >= 2) {
    level = 2;
  } else {
    level = 1;
  }

  let hint = '';
  if (!hasMinLength) {
    hint = '至少需要 8 个字符';
  } else if (categories < 3) {
    hint = '需包含大写、小写、数字、特殊字符中的至少 3 类';
  } else if (hasTripleRepeat || uniqueChars <= 4) {
    hint = '包含重复字符或字符种类单一，建议增加长度并混用不同字符';
  } else if (hasSequential) {
    hint = '包含常见连续字符或弱词片段，建议打乱或替换为随机字符';
  } else if (level === 2) {
    hint = '已满足最低要求，建议 12 位以上并加入特殊字符';
  } else if (level === 3) {
    hint = '强度良好，增至 12 位以上并混用 4 类字符可达到强';
  }

  const levelMeta: Record<1 | 2 | 3 | 4, { label: '弱' | '一般' | '良好' | '强'; barClass: string; textClass: string }> = {
    1: { label: '弱', barClass: 'bg-[var(--err)]', textClass: 'text-[var(--err)]' },
    2: { label: '一般', barClass: 'bg-[var(--warn)]', textClass: 'text-[var(--warn)]' },
    3: { label: '良好', barClass: 'bg-[var(--accent)]', textClass: 'text-[var(--accent)]' },
    4: { label: '强', barClass: 'bg-[var(--ok)]', textClass: 'text-[var(--ok)]' },
  };

  return {
    level,
    ...levelMeta[level],
    hint,
    hasMinLength,
    hasUpper,
    hasLower,
    hasDigit,
    hasSpecial,
    categories,
    meetsPolicy,
  };
}
