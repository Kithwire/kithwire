"use client";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="picker" data-kithwire-appearance="system">
      <div className="picker-card" role="alert">
        <h1>Something went wrong</h1>
        <p>{error.message || "An unexpected error occurred."}</p>
        <button type="button" className="picker-user" onClick={() => reset()}>
          Try again
        </button>
      </div>
    </div>
  );
}
