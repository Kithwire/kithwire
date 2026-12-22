# Security policy

## Supported versions

Kithwire is pre-1.0. Security fixes land on `master` and ship in the next release. We support only the latest release and do not backport fixes to earlier ones. If you need a fix before the release, run the `master` commit that contains it.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub. In this repository, open the **Security** tab and select **Report a vulnerability**, or go to <https://github.com/Kithwire/kithwire/security/advisories/new>. Only the maintainers can read the report.

Do not open a public issue, pull request, or discussion for a suspected vulnerability. Never publish exploit details.

Include these details in your report:

- **Version and component:** The commit or release that you tested, and the affected part: gateway, Admin API, Console, SDK, example, or container image.
- **Configuration:** The settings that affect the problem, such as the policy preset, Console status, proxies in front of the gateway, and non-default environment variables.
- **Steps to reproduce:** The requests, WebSocket frames, or script. Include the response that you received and the response that you expected.
- **Impact:** What an attacker can read, write, or disrupt. State the necessary credential: none, a session, an API key with its grants, or an Operator role.
- **Evidence:** Logs or traces. Remove all tokens, API keys, and personal data first.

Test only against your own deployment and your own data.

## What to expect

The maintainer replies in the advisory thread, confirms or disputes the report, and prepares the fix privately. We publish the advisory together with the fix. The advisory credits the reporter, unless the reporter asks to stay anonymous. Kithwire has one maintainer, so we do not promise a response time.

We do not offer a bug bounty or paid rewards.

## Scope notes

The items below are documented behavior, not vulnerabilities:

- `GET /health`, `GET /ready`, and `GET /metrics` need no authentication by default. Restrict these routes in your deployment. To protect `/metrics` with a token, set `METRICS_BEARER_TOKEN`.
- `metadata.visible_to` is only a hint to the client. Every member of a channel receives every message in that channel.
- The example apps, the demo session backend (`pnpm example:services`), and the credentials from `scripts/dev-credentials.mjs` are for local use only. The demo user selector does not authenticate anyone.
- Authorization changes reach connected sockets through Postgres `LISTEN`/`NOTIFY`, so they take effect after the notification latency. Examples are a revoked session, a removed member, and a policy change.
