/** 页码表达式（与后端 organize-pdf 的规则一致）：“3,1,2,5-8”，支持倒序“8-1”与全角逗号；返回从 0 起的序号。 */
export function parsePageSpec(specification: string, pageCount: number): number[] {
  if (!specification.trim()) return Array.from({ length: pageCount }, (_, index) => index);
  const indexes: number[] = [];
  for (const part of specification.replace(/，/g, ",").split(",")) {
    const token = part.trim();
    if (!token) continue;
    const range = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      const step = end >= start ? 1 : -1;
      for (let value = start; step > 0 ? value <= end : value >= end; value += step) indexes.push(value - 1);
    } else if (/^\d+$/.test(token)) {
      indexes.push(Number(token) - 1);
    } else {
      throw new Error(`无法识别“${token}”，请使用如 3,1,2,5-8 的格式`);
    }
  }
  if (!indexes.length) throw new Error("页码范围不能为空");
  const invalid = indexes.find((index) => index < 0 || index >= pageCount);
  if (invalid !== undefined) throw new Error(`页码超出范围：${invalid + 1}（当前共 ${pageCount} 页）`);
  return indexes;
}
