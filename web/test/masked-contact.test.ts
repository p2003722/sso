import { describe, it, expect } from 'vitest';
import {
  deriveEmailMaskFallback,
  derivePhoneMaskFallback,
  normalizeEmailCompletionInput,
  extractInitialEmailCompletion,
  normalizePhonePasteDigits,
  extractInitialPhoneDigits,
  splitPhonePrefixDisplay,
} from '../src/lib/masked-contact';

describe('masked-contact 邮箱脱敏与补全解析', () => {
  it('能从脱敏文案兜底解析前后缀', () => {
    expect(deriveEmailMaskFallback('ad***@sso.local')).toEqual({
      prefix: 'ad',
      suffix: '@sso.local',
    });
    expect(deriveEmailMaskFallback('p2***@outlook.com')).toEqual({
      prefix: 'p2',
      suffix: '@outlook.com',
    });
  });

  it('支持直接输入中间段、粘贴完整邮箱自动剥离前后缀并拦截 @domain', () => {
    const mask = { prefix: 'ad', suffix: '@sso.local' };
    expect(normalizeEmailCompletionInput('min', mask)).toBe('min');
    expect(normalizeEmailCompletionInput('admin@sso.local', mask)).toBe('min');
    expect(normalizeEmailCompletionInput('ADMIN@SSO.LOCAL', mask)).toBe('MIN');
    expect(normalizeEmailCompletionInput('min@gmail.com', mask)).toBe('min');
    expect(normalizeEmailCompletionInput('  m i n  ', mask)).toBe('min');
  });

  it('第一步已输入完整邮箱时自动预填中间段', () => {
    const mask = { prefix: 'p2', suffix: '@outlook.com' };
    expect(extractInitialEmailCompletion('p2003722@outlook.com', mask)).toBe('003722');
    expect(extractInitialEmailCompletion('p2003722', mask)).toBe('');
    expect(extractInitialEmailCompletion('other@gmail.com', mask)).toBe('');
  });
});

describe('masked-contact 手机号分格补全解析', () => {
  it('能从脱敏手机号兜底解析前缀、尾号与缺失位数', () => {
    expect(derivePhoneMaskFallback('181****0149')).toEqual({
      prefix: '181',
      suffix: '0149',
      missing_len: 4,
    });
    expect(derivePhoneMaskFallback('+86181****0149')).toEqual({
      prefix: '+86181',
      suffix: '0149',
      missing_len: 4,
    });
  });

  it('支持粘贴完整手机号或 4 位数字片段自动拆格', () => {
    const mask = { prefix: '181', suffix: '0149', missing_len: 4 };
    expect(normalizePhonePasteDigits('18179870149', mask)).toEqual(['7', '9', '8', '7']);
    expect(normalizePhonePasteDigits('181-7987-0149', mask)).toEqual(['7', '9', '8', '7']);
    expect(normalizePhonePasteDigits('7987', mask)).toEqual(['7', '9', '8', '7']);
    expect(normalizePhonePasteDigits('12', mask)).toBeNull();
  });

  it('第一步已输入完整手机号时预填中间 4 位并正确拆分区号显示', () => {
    const mask = { prefix: '+86181', suffix: '0149', missing_len: 4 };
    expect(extractInitialPhoneDigits('+86 181 7987 0149', mask)).toEqual(['7', '9', '8', '7']);
    expect(extractInitialPhoneDigits('alice', mask)).toEqual(['', '', '', '']);
    expect(splitPhonePrefixDisplay('+86181')).toEqual({ dialCode: '+86', local: '181' });
    expect(splitPhonePrefixDisplay('181')).toEqual({ dialCode: '', local: '181' });
  });
});
