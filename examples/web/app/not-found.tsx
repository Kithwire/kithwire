import Link from "next/link";

export default function NotFound() {
  return (
    <div className="picker" data-kithwire-appearance="system">
      <div className="picker-card">
        <h1>Page not found</h1>
        <p>The page you requested does not exist.</p>
        <Link href="/" className="picker-user">
          Back to home
        </Link>
      </div>
    </div>
  );
}
