# Friday AI (`FRIDAY-AI-Ext`)

> **Voice-first, security-hardened AI browser assistant** — wake on `"Hey Friday"`, verify with passkey + live voice challenge-response + separate-device phone approval, execute authorized actions across **Chrome, Edge, Brave, Opera, and Firefox** from one TypeScript codebase, and lock instantly at any moment.

**Owner / Maintainer:** [Isha740](https://github.com/Isha740) · **Repository:** `https://github.com/Isha740/FRIDAY-AI-Ext` · **Version:** `0.1.0`

---

## Table of Contents

1. [Overview & Core Goals](#1-overview--core-goals)
2. [7-Layer Security Architecture (No Secret Words)](#2-7-layer-security-architecture-no-secret-words)
3. [System Architecture & Tech Stack](#3-system-architecture--tech-stack)
4. [Friday's State Machine & Lock Rules](#4-fridays-state-machine--lock-rules)
5. [User Workflows & Failure Paths](#5-user-workflows--failure-paths)
6. [Challenge-Response & Voice Authentication](#6-challenge-response--voice-authentication)
7. [Risk Tiers & Static Authorization Table](#7-risk-tiers--static-authorization-table)
8. [12 Security Rules](#8-12-security-rules)
9. [Data Design (IndexedDB + PostgreSQL)](#9-data-design-indexeddb--postgresql)
10. [OAuth 2.0 PKCE Design](#10-oauth-20-pkce-design)
11. [Voice Stack & Persona Layer](#11-voice-stack--persona-layer)
12. [Reliability & Cross-Browser Plan](#12-reliability--cross-browser-plan)
13. [Repository Structure](#13-repository-structure)
14. [Local Setup & Development](#14-local-setup--development)
15. [Deployment Guide (Docker, Cloud, Extension Stores, Native Host, Phone PWA)](#15-deployment-guide)
16. [Testing & Verification](#16-testing--verification)
17. [Roadmap (M1–M7)](#17-roadmap-m1m7)

---

## 1. Overview & Core Goals

Friday is a voice-first AI assistant living in the browser as a Manifest V3 extension:

- **Cross-Browser from One Codebase:** Emits tailored MV3 packages for **Chrome, Edge, Brave, Opera, and Firefox** (with Safari conversion supported later via Apple's converter).
- **Natural Human-Like Persona:** Casual, playful, balanced, or professional context-aware replies that avoid repetition and never mask errors.
- **Secure by Design:** Only the verified owner can unlock, command, or approve actions. **Secret words are NOT used anywhere in this design.**
- **Reliable & Auditable:** Deterministic 10-state machine, abort signals across every execution layer, idempotent retries with exponential backoff, offline queueing for cloud tasks, and tamper-evident hash-chained audit logs.
- **Accessible:** Full keyboard navigation, text fallback input, live captions, easy mute toggle, and manual/hotkey lock controls.

---

## 2. 7-Layer Security Architecture (No Secret Words)

1. **Passkey Unlock (WebAuthn):** Fingerprint, face, or device PIN. Friday always starts `LOCKED` on browser start.
2. **Voice Verification + Anti-Spoofing:** Speaker embedding check on every command plus liveness & replay/synthetic-voice screening.
3. **Separate-Device Phone Approval:** High and critical actions require explicit biometric/passkey confirmation in the paired Phone Approval PWA.
4. **Deterministic On-Screen Confirmation:** Shows exact structured action parameters generated in code (never LLM prose), requiring voice + screen tap for medium/high/critical actions.
5. **Device Binding:** Extension and phone bind cryptographic ECDSA P-256 device keys; stolen tokens or copied extensions on unbound machines are rejected.
6. **Safety Nets:** Rate limits, 3-failure voice lockout with phone alert, append-only hash-chained audit log, reversible task undo, global **Kill Switch**, and single-use hashed recovery codes.
7. **AI-Side Prompt Injection Defense:** Web pages, emails, files, and search results are tagged `UNTRUSTED_DATA_NEVER_INSTRUCTIONS` and stripped of role tags; authorization and risk tiering live strictly in code outside the LLM.

---

## 3. System Architecture & Tech Stack

| Component | Location | Role & Stack |
|---|---|---|
| **Shared Core** | [`shared/`](shared/) | TypeScript types, Zod action schemas, deterministic `FridayStateMachine`, static `RISK_TABLE`, permission checks, WebCrypto AES-GCM & SHA-256 hash-chaining, prompt-injection wrapper, persona fallbacks. |
| **Extension Service Worker** | [`extension/src/background/serviceWorker.ts`](extension/src/background/serviceWorker.ts) | MV3 orchestrator using `webextension-polyfill`, `FridayStateMachine`, alarms, `idle` OS screen-lock listener, `Ctrl+Shift+L` global lock shortcut, abort propagation, and offline queue. |
| **Offscreen Audio Worker** | [`extension/src/audio/`](extension/src/audio/) | Holds microphone (`getUserMedia`), VAD/wake-word listener, speaker embedding extraction + anti-spoofing, TTS output. Zeroes raw PCM buffers immediately after feature extraction. |
| **Content Scripts** | [`extension/src/content/contentScript.ts`](extension/src/content/contentScript.ts) | Executes in-page DOM actions (`read_page_title`, `read_page_summary`, `fill_form`, `click_element`), tags all DOM data as untrusted, and renders a closed Shadow DOM confirmation overlay. |
| **Popup & Onboarding UI** | [`extension/src/popup/`](extension/src/popup/), [`extension/src/options/`](extension/src/options/) | Passkey unlock, recovery code fallback, text/voice command box, live captions, confirmation card, history + undo, 7-step onboarding wizard, audit integrity verifier, and Kill Switch. |
| **Backend API** | [`backend/`](backend/) | Fastify + TypeScript + PostgreSQL + Redis + `@simplewebauthn/server` + `jose` JWTs + Multi-Provider LLM adapter (`gemini` / `openai` / `anthropic` / `mock`) + PKCE OAuth broker + hash-chained audit log + SSE event stream. |
| **Phone Approval PWA** | [`phone-app/`](phone-app/) | Installable Vite PWA (`manifest.webmanifest` + `sw.js`) for QR pairing, reviewing exact high/critical action details, approving/denying with passkey/biometric prompt, and triggering the global Kill Switch. |
| **Native Messaging Host** | [`native-host/`](native-host/) | Optional stdio Native Messaging host for local file management strictly inside explicit `FRIDAY_ALLOWED_DIRS` allowlists with path-traversal protection. |

---

## 4. Friday's State Machine & Lock Rules

All authorization lives in [`shared/src/stateMachine.ts`](shared/src/stateMachine.ts) — never inside the LLM.

```text
LOCKED ──(passkey success)──▶ UNLOCKED_IDLE ──("Hey Friday")──▶ LISTENING
  ▲                                 ▲                                │
  │                                 │ (timeout / decline / denied)   ▼ (command parsed)
  │                                 └────────── AWAITING_CONFIRM ◀── VERIFYING
  │                                                   │
  │                                    ┌──────────────┴──────────────┐
  │                                    ▼ (low/med)                   ▼ (high/critical)
  │                                EXECUTING ◀──(phone approved)── AWAITING_APPROVAL
  │                                    │
  │     ("finish and lock") ──────────▶┼──▶ COMPLETING_THEN_LOCK ───┐
  │                                    ▼                            ▼
  │     ("Friday, lock") ──▶ CANCELLING ──▶ LOCKED ◀── REPORTING ◀──┘
  └───────────────────────────────────────────────────────┘ (if lockAfterTask)
```

### Lock Rules
1. **`"Friday, lock"`** works in **any unlocked state**, takes priority over everything, and requires **no confirmation**. Active tasks receive an immediate `AbortSignal`, reversible steps roll back, incomplete/irreversible steps are reported honestly, in-memory sessions clear, and the backend revokes the session token.
2. **`"Complete the ongoing task and lock"`** sets `lockAfterTask = true`, refuses all new commands, and locks immediately after speaking the completion report.
3. **Manual & Global Lock:** Popup **Lock Friday** button, `Ctrl+Shift+L` (`Cmd+Shift+L` on macOS), idle session expiry, and OS screen lock (`browser.idle`) all lock immediately even if the voice stack fails.

---

## 5. User Workflows & Failure Paths

### 5.1 One-Time Onboarding (`options.html`)
1. Choose username and backend URL, generate browser ECDSA P-256 device key, and bind device.
2. Register browser passkey (WebAuthn).
3. Speak 8–10 varied phrases for voice enrollment (stored solely as an AES-256-GCM encrypted embedding in IndexedDB; raw audio is discarded).
4. Scan QR code in the Phone Approval PWA (`phone-app`) to pair phone device.
5. Connect Google (Gmail/Drive) and/or Microsoft (Outlook/OneDrive) via OAuth 2.0 PKCE with incremental least-privilege scopes.
6. Save single-use recovery codes offline (shown once).
7. Configure personality style (`playful`, `balanced`, `professional`), short-reply mode, session length, and wake sensitivity.

### 5.2 Daily Unlock & Task Flow
- Browser starts **`LOCKED`**. Click extension icon (or `Ctrl+Shift+F`) -> WebAuthn passkey tap -> enters `UNLOCKED_IDLE` (default 30 minutes).
- `"Hey Friday"` -> wake, greet user by username -> capture speech/text -> classify risk tier from static table -> voice + challenge-response verification -> read back exact structured confirmation & show on screen -> (for `high`/`critical`) request Phone Approval PWA confirmation -> check granted permissions -> execute with progress events -> report in persona -> log to hash-chained audit trail.

### 5.3 Failure Paths
- **Voice mismatch:** Re-challenge with a fresh phrase. **3 consecutive failures** lock the account for cooldown (`LOCKOUT_MINUTES`), revoke active sessions, and push a security alert to the phone.
- **Phone approval denied or timed out:** Nothing runs; Friday says so plainly.
- **Task fails midway:** Honest report, rollback of reversible steps, full audit record preserved.
- **Offline:** Local commands (`open_tab`, `search_web`, `read_page_title`, `list_tabs`, `check_status`) and `"Friday, lock"` work offline; cloud tasks queue in IndexedDB (`queue`) or decline clearly.

---

## 6. Challenge-Response & Voice Authentication

- Generated per task attempt in [`shared/src/challenge.ts`](shared/src/challenge.ts) (3 random non-secret words).
- A recording of an old attempt cannot match the fresh challenge.
- Speaker embedding similarity (`cosineSimilarity` against encrypted vault embedding) + anti-spoofing liveness analysis in [`extension/src/audio/voiceEngine.ts`](extension/src/audio/voiceEngine.ts).
- Passkey tap fallback is supported when sick or in heavy background noise.

---

## 7. Risk Tiers & Static Authorization Table

Defined in [`shared/src/riskTable.ts`](shared/src/riskTable.ts). Unknown actions fail closed to `critical`.

| Tier | Example Actions | Required Checks |
|---|---|---|
| **Low** | `open_tab`, `search_web`, `read_page_title`, `read_page_summary`, `list_tabs`, `check_status` | Unlocked session + voice match on wake |
| **Medium** | `fill_form`, `click_element`, `download_file`, `draft_email`, `list_local_files` | Low + single-use challenge phrase + spoken & on-screen tap confirmation |
| **High** | `send_email`, `delete_file`, `move_file`, `write_local_file`, `make_payment`, `change_settings` | Medium + separate-device Phone Approval PWA confirmation |
| **Critical** | `change_security_settings`, `add_account`, `export_data`, `revoke_device`, `re_enroll_voice` | High + fresh passkey tap on this device |

---

## 8. 12 Security Rules

1. Authorization runs in deterministic code before any tool call; the LLM can propose, never approve.
2. Confirmation text is built strictly from structured `Action` fields, never model prose.
3. Web pages, emails, files, and search results are untrusted data (`UNTRUSTED_DATA_NEVER_INSTRUCTIONS`) and can never issue commands.
4. LLM API keys and OAuth refresh tokens remain strictly on the backend, never in the extension.
5. Least-privilege permissions, optional permissions (`downloads`, `nativeMessaging`, `tabs`), strict MV3 CSP (`object-src 'none'`), no remotely loaded code.
6. Short-lived session JWTs bound to `userId`, `sessionId`, and `deviceId`.
7. Rate limiting (`@fastify/rate-limit` + Redis), repeated-failure lockout, and phone alerts.
8. Append-only PostgreSQL `audit_log` with SHA-256 `prev_hash` -> `hash` chaining (`/api/audit/verify`).
9. Voice embeddings & vault data encrypted at rest with AES-256-GCM.
10. Global Kill Switch (`POST /api/auth/kill-switch`) revokes all sessions, OAuth connections, and bound devices.
11. Recovery codes are SHA-256 hashed on the backend and single-use.
12. CI runs secret scanning, dependency audits, unit/security suites, and cross-browser manifest verification.

---

## 9. Data Design (IndexedDB + PostgreSQL)

### 9.1 Extension Storage ([`extension/src/storage/db.ts`](extension/src/storage/db.ts))
- `settings`: username, personality style, short-reply mode, voiceId, sessionLengthMinutes, wakeSensitivity, muted, backendUrl
- `vault`: userId, deviceId, devicePublicKey, AES-GCM encrypted voice embedding, cached permissions
- `session` (**in-memory only**, cleared on lock): state, sessionId, sessionToken, expiresAt, lockAfterTask
- `tasks`: recent task records and step status for history and undo
- `queue`: pending offline tasks

### 9.2 Backend PostgreSQL Schema ([`backend/src/db/schema.sql`](backend/src/db/schema.sql))
Includes all 12 specification tables: `users`, `devices`, `webauthn_credentials`, `sessions`, `oauth_connections`, `permissions`, `tasks`, `task_steps`, `approvals`, `recovery_codes`, `audit_log`, and `lockouts`.

---

## 10. OAuth 2.0 PKCE Design

- **Providers:** Google (`gmail.compose`, `gmail.send`, `drive.file`) and Microsoft (`Mail.ReadWrite`, `Mail.Send`, `Files.ReadWrite`).
- **PKCE Flow:** Extension calls `/api/oauth/:provider/start`, opens provider consent via `browser.identity.launchWebAuthFlow`, backend exchanges code with `code_verifier`, encrypts refresh token with `MASTER_ENCRYPTION_KEY` (AES-256-GCM), and populates rows in `permissions`.
- **Incremental & Revocable:** Scopes map directly to allowed action types; disconnecting a provider or triggering the Kill Switch revokes tokens and clears permissions.

---

## 11. Voice Stack & Persona Layer

- **Voice Stack:** In-browser VAD/wake listener, Whisper WASM/cloud STT with text fallback (never relying on Firefox-unsupported `SpeechRecognition`), ECAPA-TDNN / spectral embedding speaker verification via ONNX Runtime Web, and consistent female TTS output.
- **Persona Layer:** Separates factual `ActionResult` (`{ task, status, durationMs, errors }`) from conversational phrasing (`playful`, `balanced`, `professional`, plus `shortReplyMode`), time-of-day awareness, and offline template fallbacks. Errors and incomplete steps are always reported plainly.

---

## 12. Reliability & Cross-Browser Plan

- Idempotent steps with `retryWithBackoff`, `AbortController` propagation, persisted task records, `/health` & `/health/ready` endpoints, and graceful offline degradation.
- `scripts/build.mjs --all-browsers` builds from a single TypeScript source tree and emits tailored MV3 manifests into:
  - `extension/dist-browsers/chrome`
  - `extension/dist-browsers/edge`
  - `extension/dist-browsers/brave`
  - `extension/dist-browsers/opera`
  - `extension/dist-browsers/firefox`

---

## 13. Repository Structure

```text
FRIDAY-AI-Ext/
├── shared/                 # Core state machine, schemas, static risk table, crypto, persona
├── extension/              # Cross-browser MV3 extension (SW, offscreen audio, content, popup, options)
├── backend/                # Fastify API, PostgreSQL schema, Redis rate limits, multi-LLM & OAuth proxy
├── phone-app/              # Installable Phone Approval PWA + QR pairing + Kill Switch
├── native-host/            # Optional sandboxed Native Messaging Host for local files
├── scripts/                # setup.mjs, build.mjs, release.mjs, check-secrets.mjs
├── tests/                  # Unit, voice FAR/FRR evaluation, security, and Playwright E2E tests
├── .github/workflows/      # CI verification matrix & tagged release packaging
├── docker-compose.yml      # PostgreSQL 16 + Redis 7 + Backend + Phone PWA stack
├── .env.example            # Environment variable template (never commit .env)
└── README.md               # Complete documentation
```

---

## 14. Local Setup & Development

### Prerequisites
- **Node.js** `>= 22.0.0` & **npm** `>= 10.0.0`
- **Docker** (optional, for PostgreSQL 16 & Redis 7; backend also supports in-memory dev/test mode when `DATABASE_URL` is unset)

### Quick Start

```bash
# 1. Run automated setup (creates .env, installs git pre-push secret hook, installs deps, builds all browsers)
npm run setup

# 2. Or manually:
cp .env.example .env
npm install
npm run build:all-browsers

# 3. Start Backend API (port 8787)
npm run dev:backend

# 4. Start Phone Approval PWA (port 5174)
npm run dev:phone
```

### Load the Extension in Your Browser
- **Chrome / Edge / Brave / Opera:** Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, `opera://extensions`), enable **Developer mode**, click **Load unpacked**, and select `extension/dist-browsers/<browser>`.
- **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select `extension/dist-browsers/firefox/manifest.json`.

### Multi-Provider AI Configuration (`.env`)
Set `AI_PROVIDER` to one of:
- `gemini` (set `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-2.5-flash`)
- `openai` (set `OPENAI_API_KEY` and `OPENAI_MODEL=gpt-4o-mini`)
- `anthropic` (set `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL=claude-3-5-sonnet-latest`)
- `mock` (offline deterministic intent parser + template persona fallbacks)

---

## 15. Deployment Guide

### Production Stack with Docker Compose
1. Copy `.env.example` to `.env` and set strong random values for `MASTER_ENCRYPTION_KEY` and `JWT_SIGNING_SECRET`, plus your real `WEBAUTHN_RP_ID`, `WEBAUTHN_EXPECTED_ORIGINS`, `PUBLIC_BASE_URL`, `AI_PROVIDER`, and OAuth credentials.
2. Launch PostgreSQL, Redis, Backend API, and Phone Approval PWA:
   ```bash
   docker compose up -d --build
   ```
3. Verify readiness:
   ```bash
   curl http://localhost:8787/health/ready
   ```
4. Serve both the Backend API and Phone PWA behind HTTPS (required for WebAuthn Passkeys and Web Push in production) using Caddy, Nginx, Cloudflare Tunnel, or your cloud load balancer.

### Packaging Browser Store Releases
```bash
npm run build:all-browsers
npm run release
```
Produces browser packages in `extension/dist-browsers/<browser>` and SHA-256 checksums in `dist/releases/v0.1.0/SHA256SUMS.txt`. Tagging `v*` triggers `.github/workflows/release.yml`.

### Optional Native Messaging Host Setup
1. Update `allowed_origins` in [`native-host/manifests/com.friday.ai.host.json`](native-host/manifests/com.friday.ai.host.json) with your extension ID and point `path` to your built `native-host/dist/index.js` launcher script.
2. Set `FRIDAY_ALLOWED_DIRS` to the specific directories Friday is permitted to access.
3. Register the manifest path in Chrome/Edge/Firefox Native Messaging registry keys (Windows) or `/etc/opt/chrome/native-messaging-hosts/` (Linux).

---

## 16. Testing & Verification

```bash
# Typecheck all workspaces
npm run typecheck

# Run unit tests, voice FAR/FRR evaluation, native-host allowlist tests, and security suite
npm test

# Run secret leak scan
npm run lint:secrets

# Run Playwright cross-browser manifest & E2E checks
npm run test:e2e
```

---

## 17. Roadmap (M1–M7)

- **M1 Foundation:** Monorepo, setup script, cross-browser extension skeleton, deterministic 10-state machine, lock commands (`"Friday, lock"`, `"Complete the ongoing task and lock"`).
- **M2 Identity:** WebAuthn passkey registration/login, ECDSA device binding, short-lived sessions, recovery codes, backend auth.
- **M3 Voice:** Wake-word listener, STT + text fallback, speaker embedding verification, anti-spoofing, single-use challenge phrases, TTS output.
- **M4 Agent:** Multi-provider LLM intent proxy, prompt-injection isolation, Google & Microsoft PKCE OAuth, permission checks, deterministic confirmations.
- **M5 Approval:** QR pairing, Phone Approval PWA, real-time SSE events, high/critical gating, remote Kill Switch.
- **M6 Personality:** Separated Action + Persona layers, personality dial, short-reply mode, task history, reversible undo.
- **M7 Hardening:** Hash-chained audit log, Redis rate limits, 3-failure lockout, Docker deployment, CI cross-browser matrix, release packaging.
