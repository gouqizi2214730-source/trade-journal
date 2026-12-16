/**
 * 复盘本（FupanBook）独立品牌标识（三根 K 线，随 currentColor 适配深浅主题）。
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 40 36"
      role="img"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <title>复盘本</title>
      <path d="M8 6v10M8 22v8M20 4v6M20 20v12M32 10v8M32 24v6" />
      <rect x="5" y="16" width="6" height="6" rx="1" fill="currentColor" />
      <rect x="17" y="10" width="6" height="10" rx="1" fill="currentColor" />
      <rect x="29" y="18" width="6" height="6" rx="1" fill="currentColor" />
    </svg>
  );
}
