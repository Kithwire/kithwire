# RustFS build pins

Kithwire stores files in [RustFS](https://rustfs.com/) 1.1.0 (Apache 2.0), an S3-compatible object store. Use `docker compose up -d` for development and `docker compose -f deploy/docker-compose.yml up -d --build` for deployment. The version defaults are checked in. You do not need Node or a Go compiler on the host, and you do not export any version by hand.

The build starts from the official multi-architecture image `rustfs/rustfs:1.1.0`, pinned by manifest digest. It then bundles the Node initializer with `esbuild`, a development dependency of the gateway, from the frozen lockfile. CI on Linux and macOS downloads the official RustFS release binaries instead, and checks them against pinned SHA-256 values.

A cold build needs network access to the Docker registries and npm. CI also needs GitHub releases for the binaries. A warm build uses the local Docker layers again while the image digests, the lockfile, and the initializer inputs do not change. A cleared cache, `--no-cache`, or a changed input causes a rebuild. See Docker's [cache invalidation rules](https://docs.docker.com/build/cache/invalidation/).

The development Compose file needs no settings. The deployable file has no default secrets, so first fill in `deploy/.env` from `deploy/.env.example` (see [the operations guide](operations.md)).

Two files are the source of truth for the pins:

- `scripts/rustfs-versions.env` holds the RustFS version, the SHA-256 checksums of the release binaries, and the manifest digests of the RustFS and Node images.
- `.nvmrc` holds the exact Node version for the initializer and CI.

Generated `ARG` defaults in `scripts/Rustfs.Dockerfile` repeat these values, so a direct Compose build uses the same inputs. `node scripts/gateway-image-pin.mjs --write` generates the Node pin of the gateway image from the same two files. CI runs that script with `--check`.

To update a version:

1. Find the new tag and its digest in the [Node](https://hub.docker.com/_/node) or [RustFS](https://hub.docker.com/r/rustfs/rustfs) registry.
2. Update the two source files.
3. Run these commands:

```bash
node scripts/rustfs-container-pins.mjs --write
node scripts/rustfs-container-pins.mjs --check
node --test scripts/test/rustfs-container-pins.test.mjs scripts/test/rustfs-registry.test.mjs
```

`--write` checks the registry before it changes a Dockerfile. It asks Docker Hub's [Registry V2 manifest endpoint](https://distribution.github.io/distribution/spec/api/#existing-manifests) for each exact RustFS and Node tag, and compares the answer with the pinned digest. A timeout, a missing tag, a malformed response, or a different digest stops the command. Thus a version update can never keep an old digest. The anonymous pull token stays in memory, and error logs never show it. The optional form `--write --verify-registry` runs the same mandatory check.

`--check` runs offline in CI. It examines the generated defaults and the stage references. Builds always use the pinned digests, even if a tag moves or a tag lookup fails. For an online comparison of tags and digests, run `--check --verify-registry`.

Shell exports have priority over `.env`, in development Compose and in the setup initializer. This is the same rule that the gateway uses. An exported empty value hides the value in `.env`, and the storage defaults or credential aliases then apply. Only the development file has these defaults and aliases. In the deployable file, a necessary setting that is unset or empty stops Compose.

The two stacks run `rustfs` differently, but both check its health at `/health/ready`:

- **Development:** Compose publishes the S3 API on `127.0.0.1:9000` and the RustFS Console on `127.0.0.1:9001` (`RUSTFS_CONSOLE_ENABLE=true`). It sets the CORS origins with `RUSTFS_CORS_ALLOWED_ORIGINS` and keeps data in the `rustfsdata` volume. The default credentials are `rustfsadmin`/`rustfsadmin`.
- **Deployment:** Compose disables the RustFS Console (`RUSTFS_CONSOLE_ENABLE=false`). It publishes only the S3 API, on `RUSTFS_BIND` (default `127.0.0.1:9000`).

`pnpm rustfs:setup` (`bash scripts/setup-rustfs.sh`) creates the bucket. It runs on the host if Node has `util.parseEnv` and the AWS SDK is present. If not, it runs the bundled `rustfs-init` container. The command uses the first credentials that it finds:

1. `S3_ACCESS_KEY`/`S3_SECRET_KEY`
2. `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY`
3. `RUSTFS_ROOT_USER`/`RUSTFS_ROOT_PASSWORD`
4. `rustfsadmin` for both values

The `rustfs-init` container maps published loopback ports to the internal ports of the RustFS server. If it finds no server, it uses the host alias of the container runtime on macOS, or host networking on Linux. An explicit IPv6 loopback endpoint keeps its address family. A remote S3 endpoint keeps its configured host and port.

If you set `RUSTFS_GATEWAY_ACCESS_KEY` and `RUSTFS_GATEWAY_SECRET_KEY`, `rustfs-init` also creates or updates a RustFS user for the gateway. The permissions of this user apply to one bucket:

- `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` on `uploads/*` and `apps/*`
- `s3:ListBucket` and `s3:GetBucketLocation` on the bucket

The deployable stack gives this credential to the gateway, never the RustFS root credential. To rotate the secret, run the initializer again with a new value.

The images contain no RustFS CLI. For this reason, `scripts/rustfs-admin.mjs` calls `/rustfs/admin/v3` directly to create the policy, create the user, and attach one to the other. It signs each call with the root credential. The access key must have 3 to 20 characters and must differ from the root user. The secret key must have 8 to 40 characters and must differ from the root password.
