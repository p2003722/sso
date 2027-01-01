# SSO Unified Identity & Agent Auth Center

[简体中文](./README.md) | **English**

A lightweight, zero-external-dependency **Identity Provider & AI Agent Authorization Center** built for indie hackers, homelab operators, and small teams. Powered by **Go + pure-Go SQLite + Next.js 16**, it runs comfortably with tens of megabytes of RAM and pairs seamlessly with PayGate.

---

## Highlights

- **Zero External Dependencies**: Pure-Go SQLite (WAL mode, CGO-free). No PostgreSQL or Redis required.
- **Universal Prebuilt Docker Images**: Frontend requests use runtime server-issued hourly portal tickets (`X-Web-Ticket`) instead of baking `NEXT_PUBLIC_SSO_SIGN_KEY` at build time, enabling truly portable multi-arch (`linux/amd64`, `linux/arm64`) images.
- **First-Boot Web Setup Wizard (`/setup`)**: When starting with an empty database and no preset password, `/setup` guides you through creating the built-in `admin` superuser and initial branding (always protected by a one-time `setup_token.txt`).
- **Hot-Reload Branding (SSR Zero Flash)**: Update site title, brand name, logo, favicon, and footer text live from the admin console with `.env` fallback.
- **Modern Auth Stack**: Passkeys (WebAuthn), TOTP 2FA (off / smart / strict modes), cross-device QR login relay, multi-account switcher, email/SMS OTP, and 15 social OAuth providers.
- **OIDC / OAuth 2.0 Ready**: PKCE (`S256`), refresh token rotation & reuse detection, Back-channel SLO, dual-track portal/app sessions, **OIDC `groups` / `roles` claims**, wildcard redirect URIs (`https://*.proxy.example.com/callback`), and WeChat OA OAuth relay.
- **AI Agent Identity**: RFC 8628 Device Flow, Client Credentials, opt-in Dynamic Client Registration (RFC 7591), human-in-the-loop delegated tokens with RFC 8693 `act` claims, rule-based security auditing, and two-step confirmed AI Ops assistant.
- **Observability**: Built-in zero-dependency Prometheus `/metrics` endpoint guarded by `METRICS_TOKEN` or loopback/private network restriction.

---

## Quick Start

```bash
cp server/.env.example server/.env
# Configure SSO_SIGN_KEY and ENCRYPTION_KEY for production
docker compose up -d --build
```

Open `http://localhost:3000/setup` to complete the initial setup wizard.

To run **SSO + PayGate together** with one command, check `deploy/fullstack-with-sso/` in the PayGate repository.

## Documentation & Recipes

- Integration Cookbook (Chinese): [docs/cookbook/README.md](./docs/cookbook/README.md)
- Minimal Go OIDC + PKCE example: [examples/oidc-quickstart](./examples/oidc-quickstart/README.md)
- MiniApp & Native REST docs: [sdk/docs/REST.md](./sdk/docs/REST.md)
- Security Policy: [SECURITY.md](./SECURITY.md)
- Contributing Guide: [CONTRIBUTING.md](./CONTRIBUTING.md)

## License

Released under the [Apache License 2.0](./LICENSE).
