import { Button } from "./Button";

interface PaginationProps {
  page: number;
  pageCount: number;
  total: number;
  pageSize: number;
  onChange: (page: number) => void;
}

export function Pagination({ page, pageCount, total, pageSize, onChange }: PaginationProps) {
  if (total <= pageSize) {
    return null;
  }
  const start = page * pageSize + 1;
  const end = Math.min(start + pageSize - 1, total);
  return (
    <nav className="pagination" aria-label="Pagination">
      <span className="pagination-count">{`${start}–${end} of ${total}`}</span>
      <Button disabled={page === 0} onClick={() => onChange(page - 1)}>Previous</Button>
      <span className="pagination-page">{`Page ${page + 1} of ${pageCount}`}</span>
      <Button disabled={page >= pageCount - 1} onClick={() => onChange(page + 1)}>Next</Button>
    </nav>
  );
}
