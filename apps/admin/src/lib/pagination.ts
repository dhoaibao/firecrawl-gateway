export interface PageBounds {
  page: number;
  pageCount: number;
  start: number;
  end: number;
}

/** Clamps the page so that deleting or regrouping rows never leaves an empty table. */
export function paginate(total: number, page: number, pageSize: number): PageBounds {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const clamped = Math.min(Math.max(page, 1), pageCount);
  const start = (clamped - 1) * pageSize;
  return { page: clamped, pageCount, start, end: Math.min(start + pageSize, total) };
}
