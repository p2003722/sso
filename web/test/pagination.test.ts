import { describe, it, expect } from 'vitest';
import { paginate, totalPages, clampPage, pageAfterDelete } from '../src/lib/pagination';

const items = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('paginate', () => {
  it('正常切片第一页', () => {
    expect(paginate(items(10), 1, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it('正常切片中间页', () => {
    expect(paginate(items(12), 2, 5)).toEqual([6, 7, 8, 9, 10]);
  });

  it('末页不足 pageSize 时返回剩余项', () => {
    expect(paginate(items(12), 3, 5)).toEqual([11, 12]);
  });

  it('空数组返回空', () => {
    expect(paginate([], 1, 5)).toEqual([]);
  });

  it('页码越界钳制到最后一页而非返回空白', () => {
    expect(paginate(items(7), 99, 5)).toEqual([6, 7]);
  });

  it('页码小于 1 钳制到第一页', () => {
    expect(paginate(items(7), 0, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(paginate(items(7), -3, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it('非法 pageSize 按 1 处理不崩溃', () => {
    expect(paginate(items(3), 1, 0)).toEqual([1]);
  });
});

describe('totalPages', () => {
  it('整除', () => {
    expect(totalPages(10, 5)).toBe(2);
  });
  it('有余数进一', () => {
    expect(totalPages(11, 5)).toBe(3);
  });
  it('空数据至少 1 页', () => {
    expect(totalPages(0, 5)).toBe(1);
  });
});

describe('clampPage', () => {
  it('钳制上界', () => {
    expect(clampPage(9, 11, 5)).toBe(3);
  });
  it('钳制下界', () => {
    expect(clampPage(0, 11, 5)).toBe(1);
  });
  it('NaN 回到第一页', () => {
    expect(clampPage(NaN, 11, 5)).toBe(1);
  });
});

describe('pageAfterDelete（agent.md §2 边界保护）', () => {
  it('删除当前页最后一条时回退一页（原 bug 场景）', () => {
    // 11 条数据、每页 5 条 → 第 3 页只有 1 条；删掉后剩 10 条，应回到第 2 页
    expect(pageAfterDelete(10, 3, 5)).toBe(2);
  });

  it('删除后当前页仍有数据时页码不变', () => {
    expect(pageAfterDelete(9, 2, 5)).toBe(2);
  });

  it('第一页删空后停留在第一页', () => {
    expect(pageAfterDelete(0, 1, 5)).toBe(1);
  });

  it('连续删除多条最终收敛到第一页', () => {
    let page = 3;
    let count = 11;
    while (count > 0) {
      count -= 1;
      page = pageAfterDelete(count, page, 5);
    }
    expect(page).toBe(1);
  });
});
