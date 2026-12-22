// Where a deployment's credentials and backups could plausibly land inside a
// checkout, and the tracked files of the same shapes that must stay visible.
// docs/operations.md writes backups outside the checkout; these paths are the
// second line: neither `git add -A` nor a `docker build` context (both
// Dockerfile stages `COPY . .`) may pick one up.
export const PRIVATE_PATHS = [
  "backup/deploy.env",
  "backup/kithwire.dump",
  "backup/rustfs-data.tgz",
  "backups/2026-12-04/kithwire.dump",
  "backups/2026-12-04/rustfs-data.tar.gz",
  "deploy/backup/deploy.env",
  "deploy/backups/kithwire.sql.gz",
  "kithwire.dump",
  "kithwire.sql.gz",
  "rustfs-data.tgz",
  "deploy/kithwire.dump",
  ".env",
  ".env.local",
  ".env.production",
  "deploy/.env",
  "deploy/.env.production",
  "deploy/.env.bak",
  "deploy.env",
  "deploy/deploy.env",
  "deploy/production.env",
];

// Tracked, and read by a build: ignoring one would break it.
export const BUILD_INPUTS = ["scripts/rustfs-versions.env"];
