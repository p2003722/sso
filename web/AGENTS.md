<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Project Security & Coding Standards (SSO v2.0)

### TypeScript
- **Zero `any`**: All `catch` blocks must use `catch (err: unknown)` with `instanceof Error` checks. No `any[]` types.
- **Error Logging**: Use `devError()` from `@/lib/utils` instead of `console.error()` in client-side code. `devError` only logs in development.
- **API Client**: Use the `api` object from `@/lib/api` for all API calls instead of raw `fetch()`. It auto-adds `/api` prefix, `credentials: 'include'`, and Content-Type.

### Security
- **Open Redirects**: All user-supplied redirect URLs must pass through `validateRedirect()` from `@/lib/utils`.
- **Sensitive URL Params**: Clear `temp_token`, `user_id` from URL using `history.replaceState` immediately after reading.
- **Error Boundaries**: Every route group must have an `error.tsx` file.

### Architecture
- **Profile Page**: Split into 5 sub-components in `profile/components/`. New profile features should be added as separate components, NOT in the main `page.tsx`.
  - `PasswordModal.tsx` — Password change
  - `TwoFactorSection.tsx` — 2FA setup/disable
  - `PasskeySection.tsx` — Passkey management
  - `BindingSection.tsx` — Email/phone binding
  - `CancelAccountModal.tsx` — Account deletion
