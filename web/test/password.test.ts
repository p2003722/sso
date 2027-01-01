import { describe, expect, it } from 'vitest';
import { evaluatePasswordStrength, validatePasswordPolicy } from '../src/lib/password';

describe('validatePasswordPolicy', () => {
  it('拒绝少于 8 位或超过 128 位的密码', () => {
    expect(validatePasswordPolicy('Aa1!56')).toBe('密码长度不能少于 8 位');
    expect(validatePasswordPolicy('Aa1!'.repeat(33))).toBe('密码长度不能超过 128 字节');
  });

  it('拒绝仅包含 2 类字符的密码', () => {
    expect(validatePasswordPolicy('aa111222')).toBe('需包含大小写字母、数字、特殊字符中的至少三种');
    expect(validatePasswordPolicy('abcdEFGH')).toBe('需包含大小写字母、数字、特殊字符中的至少三种');
  });

  it('允许至少 8 位且包含 3 类字符的密码通过', () => {
    expect(validatePasswordPolicy('Abc9xY2m')).toBeNull();
    expect(validatePasswordPolicy('abc123!@')).toBeNull();
    expect(validatePasswordPolicy('K9#mP2$vL8qR')).toBeNull();
  });
});

describe('evaluatePasswordStrength', () => {
  it('空密码返回 0 级', () => {
    expect(evaluatePasswordStrength('').level).toBe(0);
  });

  it('短且包含重复字符的 Aa111222 判定为弱而非强', () => {
    const res = evaluatePasswordStrength('Aa111222');
    expect(res.meetsPolicy).toBe(true);
    expect(res.level).toBe(1);
    expect(res.label).toBe('弱');
    expect(res.hint).toContain('重复');
  });

  it('包含连续数字的 Aa123456 判定为一般', () => {
    const res = evaluatePasswordStrength('Aa123456');
    expect(res.level).toBe(2);
    expect(res.label).toBe('一般');
  });

  it('8 位 3 类无弱模式的 Abc9xY2m 判定为一般', () => {
    const res = evaluatePasswordStrength('Abc9xY2m');
    expect(res.level).toBe(2);
    expect(res.label).toBe('一般');
  });

  it('10 位 4 类的 Abc9xY2m!p 判定为良好', () => {
    const res = evaluatePasswordStrength('Abc9xY2m!p');
    expect(res.level).toBe(3);
    expect(res.label).toBe('良好');
  });

  it('12 位 4 类高熵密码与 16 位 3 类长密码判定为强', () => {
    const res1 = evaluatePasswordStrength('K9#mP2$vL8qR');
    expect(res1.level).toBe(4);
    expect(res1.label).toBe('强');

    const res2 = evaluatePasswordStrength('MySecurePass2026');
    expect(res2.level).toBe(4);
    expect(res2.label).toBe('强');
  });
});
