/**
 * 全站统一的前端内存切片分页工具。
 *
 * 背景（见 agent.md §2）：Modal 内子列表全量拉取后在客户端切片分页，
 * 高频删除操作（注销会话、撤销授权、解绑 Passkey）后页码必须智能回退，
 * 否则删除当前页最后一条数据时会呈现空白页。
 */

/** 对数组做第 page 页（1-based）的切片，越界参数自动钳制。 */
export function paginate<T>(items: T[], page: number, pageSize: number): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const size = Math.max(1, pageSize);
  const safePage = clampPage(page, items.length, size);
  return items.slice((safePage - 1) * size, safePage * size);
}

/** 计算总页数（至少 1 页）。 */
export function totalPages(count: number, pageSize: number): number {
  return Math.max(1, Math.ceil(count / Math.max(1, pageSize)));
}

/** 把页码钳制到 [1, totalPages] 区间。 */
export function clampPage(page: number, count: number, pageSize: number): number {
  const max = totalPages(count, pageSize);
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), max);
}

/**
 * 删除一条数据后计算应停留的页码。
 *
 * @param remainingCount 删除后剩余的条目数
 * @param currentPage    删除前所在页码（1-based）
 * @param pageSize       每页条数
 * @returns 新的页码：若当前页已空且不在第一页则回退一页，否则保持不变
 */
export function pageAfterDelete(remainingCount: number, currentPage: number, pageSize: number): number {
  return clampPage(currentPage, remainingCount, pageSize);
}
