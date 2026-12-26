// The app's mark: a closed notebook with its elastic band.
export function NotebookIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 28"
      width="22"
      height="26"
      className={className}
    >
      <path
        d="M2 1h16a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4H2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path d="M17 1v26" stroke="var(--ribbon)" strokeWidth="2.4" />
    </svg>
  );
}
