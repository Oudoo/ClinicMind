# Tenancy: audit and plan (Phase A, for Gate 1)

Status: **Gate 1 approved on 2026-12-08: "go with the defaults".** Every default in section 6
is the decision. Implementation (Phase B) follows the stages in section 3, in order.

Still needed from the owner before either clinic can be created, because no default can stand
in for them:

- for each of 180 Clinics and Sportive Hub: the owner's full name and e-mail, and the first
  clinic's name;
- the new database project for real clients, added as a repository secret (default 2).

Scope: the brief "Build multi-tenant management into ClinicMind" and the
`multi-tenant-management` skill (one database and one process per client, a separate control
plane, a signed policy each tenant obeys offline). Paths are relative to the repository root.
Lines marked *(unverified)* were inferred, not read in code or run.

## 0. The premise has changed: ClinicMind is not a single-client application

The brief assumes an application that serves one organisation. ClinicMind already serves many,
in the shared-table style:

- 83 models carry `tenantId`; all 83 have a row-level-security policy
  (`prisma/migrations/20261022000001_vector_index_rls_audit/migration.sql:24-43` and 16 later
  migrations). The app connects as `clinicmind_app` through one connection pool per tenant
  (`src/lib/db.ts:104-124`).
- A platform console lives inside the app at `/platform` (`src/app/platform/`,
  `src/modules/platform/service.ts`, `/api/tenants*`). Its users are `SUPER_ADMIN` accounts in
  a tenant row named `platform`, in the same `users` table as clinic staff.
- A sign-in looks the e-mail up across every active tenant (`src/lib/auth/login.ts:44-56`).

So the work is not "add tenancy". It is **convert a shared-table tenancy into a silo and
replace the in-app console with a control plane**. Section 2 argues the decision.

## 1. Audit findings

Severity is for a system that holds two real clinics' patients. "Today" means the defect exists
now, tenancy or not. Findings 1, 4 and 2 were re-read in the code after the audit.

### 1.1 Defects that exist today (fixed in Stage 0 whatever is decided)

| # | Risk | Where | What it exposes or breaks | Severity |
|---|---|---|---|---|
| 1 | Front desk reads clinical records | `src/app/api/patients/[id]/route.ts:22`, `src/modules/patients/service.ts:779-796` | `patients:read` returns medical history, medications, full visit rows (notes, transcript, summary) and timeline bodies. `RECEPTIONIST` and `ASSISTANT` hold `patients:read` but not `consultations:read` (`src/lib/auth/rbac.ts:198-220`). | High |
| 2 | Meta webhook picks the clinic from the URL only | `src/app/api/integrations/messaging/inbound/[tenantSlug]/route.ts:91-120`, `src/modules/messaging/inbound.ts:80-115` | The app secret is one global variable and the payload's phone-number or page id is never matched to the clinic's configuration. With two clinics on one Meta app, one clinic's messages can be stored under the other. | High |
| 3 | Outbound WhatsApp: global token, clinic-chosen number id | `src/modules/messaging/provider.ts:203-212` | An owner who enters another clinic's phone-number id sends as that clinic, if the token covers both. | Medium |
| 4 | No ceiling on the clinician flag; the invitation link is returned to the inviter | `src/app/api/users/route.ts:90,113`, `src/app/api/users/[id]/route.ts:47-49`, `src/modules/import/dentolize-import.ts:420` | A non-clinician owner invites a second account with `isClinician: true` (or re-invites an imported doctor who has no password), opens the returned link and signs clinical notes as that person. Roles themselves are ceiling-checked (`grantableRoles`, `rbac.ts:242`). | Medium |
| 5 | No way to disable a user or change a role | no code writes `DISABLED`; `docs/RUNBOOK.md:105,111` describes it | A member of staff who leaves keeps signing in until someone edits the database. | Medium |
| 6 | Suspension is not applied to public links | `src/modules/quotes/service.ts:980-991`, `src/modules/finance/invoices.ts:546-548`, `src/modules/concierge/checkins.ts:192-199` | A suspended clinic's quote, invoice and check-in links still open and accept answers. | Low to medium |
| 7 | Invitation and reset links are logged when mail is not configured | `src/lib/mailer.ts:25-38`; the Hostinger environment sets no `SMTP_URL` (`scripts/hostinger-api.mjs:257-270`) | Account-takeover links sit in the runtime log. | Medium |
| 8 | The platform administrator on the live demo uses the public demo password | `prisma/seed.ts:23,142`, `docs/HOSTINGER.md` | Anyone can sign in as the operator of that deployment. Harmless while it holds only the demo clinic; a reason never to add a real clinic there. | High if real clients were added |
| 9 | A failed sign-in writes lockout rows in every tenant that has the e-mail | `src/lib/auth/login.ts:44-84` | One person's typo counts against the same e-mail at another clinic. | Low |
| 10 | Slugs and custom domains are publicly testable | `src/app/api/tls/ask/route.ts:34-42`, `src/app/login/page.tsx:26-30` | The client list can be enumerated. | Low |

The skill's "replay returns a stored result to anyone who knows the id" defect does not exist:
ClinicMind has no offline queue, idempotency keys or replay endpoint. The only dedupe is inbound
messages by `externalId`, scoped to the tenant (`src/modules/messaging/inbound.ts:255-272`).

### 1.2 Tenancy risks (what the shared model depends on, or what blocks a silo)

| # | Risk | Where | What it would leak or break | Severity |
|---|---|---|---|---|
| 11 | Wildcard operator; role-only gate; no approval, expiry or second factor | `src/lib/auth/rbac.ts:58-103`, `src/modules/platform/service.ts:395-438` | `SUPER_ADMIN` holds every permission. An operator can invite an address they control as a clinic owner with signing rights and read everything. `platform:manage` is checked by role only; nothing checks the account is in the `platform` tenant. No TOTP exists anywhere (`User.mfaEnabled` is unused). | High |
| 12 | The system connection bypasses row-level security inside every process | `src/lib/db.ts:100-102`; about 85 references (sign-in, sessions, tokens, audit, console, public links, jobs) | No `FORCE ROW LEVEL SECURITY`: any code path on the owner connection sees all clinics. Isolation rests on every one of those call sites filtering correctly. | High |
| 13 | `tenants` has no policy and the app role has full write access | `prisma/migrations/20261028233000_application_role/migration.sql:22`, `src/lib/tenant-settings.ts:17,34-41` | One missed filter reads or changes another clinic's status, branding or settings, which hold the encrypted AI keys. | Medium |
| 14 | Isolation is silently off when `DATABASE_URL` is the owner | `src/lib/db.ts:101,237-260`, `scripts/hostinger-build.mjs:102` (warns only) | A misconfigured deploy has no isolation and still starts. | Medium |
| 15 | One secret set for the whole deployment | `src/lib/auth/tokens.ts:20`, `src/lib/embed.ts:93`, `src/lib/ai/tenant-config.ts:179-182` | Sessions, embed tokens and the encryption key are shared by all clinics. | Medium |
| 16 | The Hostinger deploy derives the database and every secret from one repository secret | `scripts/hostinger-api.mjs:241-272` | A second domain deployed today would share the demo's database and session secret, and be seeded with the demo clinic. | High for a silo |
| 17 | A build's `.env` is copied into the standalone bundle and auto-loaded | Next's standalone output *(behaviour at runtime unverified)* | A second process started from the same build inherits the first one's variables for anything it does not set. | High for a silo |
| 18 | Whole-database backups, unencrypted, one file for all clinics | `scripts/backup.sh:18-26,52`, `docker-compose.prod.yml:124` | A clinic cannot be exported, restored or deleted on its own. On Hostinger nothing in the repository backs the database up at all. | Medium |
| 19 | Every job loops over all active tenants on the system connection | `src/modules/jobs/run.ts:23-51`, e.g. `src/modules/appointments/jobs.ts:42` | 18 jobs each rely on a correct per-tenant filter. | Medium |
| 20 | Per-tenant pools: about 20 clinics per process | `src/lib/db.ts:50-52,116-124` | Connection exhaustion as clinics are added. | Medium |
| 21 | The embed secret can act as any active user, including the owner | `src/app/api/embed/token/route.ts:77-88` | Whoever holds a clinic's embed secret has the clinic. By design; noted because it is a credential outside the role model. | Medium |
| 22 | Rate limits live in process memory; `X-Forwarded-For` is trusted | `src/lib/auth/rate-limit.ts:17`, `src/proxy.ts:99-103` | Hostinger runs two copies of the app, so budgets are halved *(header handling at the edge unverified)*. | Low |
| 23 | No plans, modules or quotas | `prisma/schema.prisma:130-147` | Nothing to migrate; all of it is new. `tenant:billing` is defined and unused. | Information |
| 24 | No location-level access | `src/lib/auth/session.ts:35-48`; `User.clinicId` is never used for access | Every member of staff reaches every clinic of their tenant. No cross-tenant leak, but the skill's "location" half of the delegation ceiling has nothing to attach to. | Information |

### 1.3 What already works in the silo's favour

- No files on disk: uploads are rows in `file_blobs` (`prisma/schema.prisma:1956-1973`), so a
  clinic's database is its whole data set.
- Sessions are database rows keyed by a per-deployment secret; cookies are host-only
  (`src/lib/auth/session.ts:159-167`). Two origins cannot share a session once secrets differ.
- Invitations are already single-use, hashed, expiring, and take the role from the invitation
  row, never the acceptance request (`src/lib/auth/auth-tokens.ts:27-38,102-106`).
- A real test suite exists: about 99 vitest files (roughly 1,300 tests) against PostgreSQL as
  the restricted role, plus Playwright. Stage 0 does not need to build a baseline.
- Each Hostinger website is its own Node process with its own environment variables, and the
  deploy script already creates a website for a new domain
  (`scripts/hostinger-api.mjs:275-300`). One site per client is how the hosting works anyway.

### 1.4 Sensitive data (defines the `operations` support scope)

Clinical tables: `MedicalHistory`, `Medication`, `Visit`, `Consultation`, `AiRun`, `AiFeedback`,
`Document`, `TimelineEvent`, `KnowledgeEmbedding`, `Procedure`, `ConciergeEnrolment`,
`ConciergeTask`, `CheckIn`, `Escalation`, `IntakeSubmission`, `AppointmentNote`, `FileBlob`,
`SafetyOverride`, `LabOrder`, `LabOrderFile`, `PreApproval`, `Quote`, `QuoteItem`, `Recall`,
`RecallActivity`; plus `Patient` (identity and clinical notes), `Conversation`, `Message`,
`Coverage` and the before/after snapshots in `AuditLog`.

Permissions that read them, all excluded from an `operations` grant: `patients:read`,
`patients:export`, `consultations:read`, `consultations:sign`, `ai:assistant`, `evidence:ask`,
`appointments:read` (appointment notes), `concierge:read`, `lab:read`, `recalls:read`,
`quotes:read`, `insurance:read`, `insurance:write`, `conversations:read`, `audit:read`,
and `reports:read` / `analytics:read` where a report lists patients by name.

An `operations` grant is left with: team and roles, clinics, settings, integrations status,
plan and usage, job and delivery health, and counts.

## 2. Isolation decision

**Recommendation: the silo, as the brief asks, with the existing row-level security kept
underneath as a second barrier.**

The skill's own table points both ways here, and the honest reading is:

| Skill's question | ClinicMind | Points to |
|---|---|---|
| Young, ORM-only, tenant context everywhere? | Yes: Prisma throughout, policy on all 83 tables, isolation tests | Shared tables |
| Every tenant hosted, online, one Postgres? | Yes today | Shared tables |
| How bad is one missed filter? | Another clinic's patients | Silo |
| Per-client export, restore and deletion trivially correct? | Not possible today (finding 18) | Silo |
| Can the provider be kept out of clinical data? | No: findings 11 and 12. The system connection that bypasses the policies lives in the same process as the console | Silo |

What decides it:

1. **The operator boundary cannot be made credible in the shared model.** The brief requires
   that no operator reads a clinic's patients without an owner-approved grant. In one process
   with a policy-bypassing connection, that is a promise about every one of those call sites. In a silo the
   control plane has no connection string to a clinic's database at all.
2. **Health data.** The skill's deciding question is the cost of one missed filter. Findings 2,
   12, 13 and 19 are four independent places where today's isolation depends on a filter being
   right.
3. **The hosting already gives one process per domain.** `180cm.growcdx.com` and
   `sportivecm.growcdx.com` must each be a Hostinger website. Giving each its own database and
   secrets is the smaller step from there, not the larger.
4. **Cost at this size is small.** Two clinics, tens later. The skill's limit for a silo is
   thousands of tenants.

What the silo costs, plainly: one Hostinger website and one database per client; a deploy per
client on every release; no cross-clinic SQL reporting; and the existing in-app console is
retired for clients (it stays only on the demo).

**How "the process is the tenant" is achieved without rewriting business code:** the `tenantId`
columns and policies stay exactly as they are. A clinic's database simply contains one clinic
row. A process started in silo mode refuses to boot if its database holds more than one clinic,
answers 404 for `/platform` and `/api/tenants*`, and has no `SUPER_ADMIN` role to grant.

Three modes, chosen by configuration, never by a request:

| Mode | Set by | Behaviour |
|---|---|---|
| Standalone | nothing set | Exactly today's application, console included. The demo and the whole existing test suite run here. |
| Tenant (silo) | `CLINICMIND_MODE=tenant` | One clinic per database; console and tenant-creation routes answer 404; the gate obeys the signed policy when one is present. |
| Platform | `PLATFORM_MODE=true` | The control plane: its own database, cookie and operator table; every clinic page and API answers 404. |

## 3. Staged plan

All nine stages are in scope, as the brief requires. Sizes are relative to the importer delivered
last week (= 1). I will not give calendar dates I cannot keep; the stage reports will show real
progress.

| Stage | What is built for ClinicMind | Main files and modules | Size |
|---|---|---|---|
| 0 Safety net | Fix findings 1, 4, 5, 6, 7 and the webhook pair 2 and 3 (match the payload's number or page id to the clinic; per-clinic app secret and token). Each fix arrives with a test that fails on today's code. | `src/modules/patients/service.ts`, `src/app/api/users/*`, `src/modules/messaging/*`, `src/lib/mailer.ts`, public-link services | 2 |
| 1 Isolation | `CLINICMIND_ENV_FILE`: read only that file, fail the boot if unreadable, log which file loaded; no `.env` in the bundle. Silo mode and its boot check. `new-tenant` (role, empty database, `REVOKE CONNECT, TEMPORARY … FROM PUBLIC`, data folder 0700, env file 0600 with fresh secrets, proxy block and service unit; refuses a taken name, port, domain or non-empty database; rolls back; `--list` without secrets). Per-clinic role names instead of the cluster-wide `clinicmind_app`. A Hostinger adapter that does the same through website variables. | `src/lib/env.ts`, `src/lib/db.ts`, `src/instrumentation.ts`, new `scripts/start.mjs`, `scripts/new-tenant.ts`, `scripts/hostinger-api.mjs`, `scripts/db-app-role.ts` | 3 |
| 2 Tenant identity | `isOwner` (at least one active owner, last owner protected); TOTP for clinic staff (owner actions need a fresh code); disable and role change; custom roles over the built-in roles with a permission matrix; delegation ceiling on user create and update, role create and edit, invitation issue and accept; a permission catalogue generated from the checks in the code, with a test that keeps it complete; owner recovery; sessions list and revoke; correlation id on every audit row. | `src/lib/auth/*`, `src/app/api/users/*`, new `src/modules/identity/*`, `prisma/schema.prisma` (additive) | 4 |
| 3 Control plane | Platform mode; second Prisma schema and database (`pf_*` tables); cookie `cm_platform`; operators with forced password change, mandatory TOTP, ten recovery codes; roles owner, admin, support, billing, security; `platform bootstrap`, `platform reset-mfa`. | new `prisma/platform/schema.prisma`, `src/platform/*`, `src/proxy.ts`, `scripts/platform.ts` | 4 |
| 4 Policy and gate | Canonical JSON and HMAC-SHA256 as in the skill; monotonic versions; `tenant_policy` table plus a mirror in the data folder; lifecycle × capability matrix; modules and quotas; the gate at the session resolver every API route shares, with a test that walks all 226 route files; `surfaceGate` on public, embed, webhook and intake routes; `jobAllowed()` in the job runner; refusal codes mapped to English text in the UI. | new `src/modules/policy/*`, `src/lib/auth/session.ts`, `src/lib/api.ts`, `src/modules/jobs/run.ts` | 4 |
| 5 Servers and agent protocol | Hosted path: authority row, `sha256(credential)` and the derived signing key on the platform, credential in the clinic's environment; heartbeat every 60 s, outbound only, health and counts only; clone, concurrent-instance and regression flags. Enrollment codes and one-writer-per-clinic only if a client will run its own server (question 3). | `src/modules/policy/agent.ts`, `src/platform/agent/*`, `src/modules/jobs/scheduler.ts` | 2 (+2 on-premises) |
| 6 Provisioning | Durable, idempotent steps: authority → files → start → health → policy → owner. On Hostinger the infrastructure steps stop at `awaiting_operator` with the exact deploy request to push; health, policy and owner then complete on their own. No bootstrap password on disk: the first account is the owner invitation. | `src/platform/provisioning/*` | 3 |
| 7 Support, export, deletion, adoption | Support grants (reason, reference, scope, default 8 h, at most 72 h) the owner approves, or an emergency grant from the security role; a read-only account; one-time token; every request re-checks; banner; audit names the real operator. Export with SHA-256 and a one-time owner download. Reconciliation report: row counts per table plus ClinicMind invariants (invoice totals = lines; payments allocated ≤ invoice totals; appointments per status; open instalments). Deletion with 30 days' grace and legal hold. `platform adopt --dry-run`. | `src/modules/support/*`, `src/modules/export/*`, `scripts/tenant-admin.ts`, `scripts/platform.ts` | 4 |
| 8 Consoles | Operators' console (dashboard, directory, new-tenant wizard with a watchable run, per-tenant pages, plans, operators, audit, bulk actions with a dry run) and the clinic's "Organisation" screen in Settings (owners, invitations, custom roles, sessions, support approvals, plan and usage, export, platform link) plus the banner. Existing design system, English, left-to-right. | `src/app/platform/*` (new, platform mode), `src/app/dashboard/settings/*`, `src/components/dashboard/shell.tsx` | 4 |
| Tests and documents | The 27 acceptance tests ported and named by rule; the end-to-end harness (a real control plane and two real tenant processes on free ports, own env file, database and data folder, a cookie jar per identity, nothing mocked); route sweep for 500s; `ARCHITECTURE.md`, `RUNBOOK.md`, `CHECKLIST.md`, handover note, `AGENTS.md` rules. | `e2e-tenancy/*`, `docs/tenancy/*` | 4 |

**Recommended order of going live** (the brief's Gate 2 stays your decision each time):

1. After Stages 0 to 2 pass: create the two clinics on their own sites and databases. Isolation
   does not depend on the control plane; a clinic that is not yet enrolled runs unrestricted.
2. After Stages 3 to 8 pass: start the control plane and adopt both clinics and the demo.
   Adoption moves no data.

The alternative is to hold both clinics back until everything is finished.

Acceptance tests that will be marked "not applicable" rather than passed, with the reason:
test 15 (offline replay: ClinicMind has no such feature) and, unless question 3 is yes, the
on-premises half of test 24. The brief's must-pass item 10 is met with the defects that do exist
today (findings 1, 4, 5, 6) in place of the replay defect.

Things in the brief I propose to do differently, each for a stated reason:

- **Location-scoped access is not built.** Invitations record a home clinic, and the clinic
  quota is enforced, but staff keep reaching every clinic of their own tenant as today
  (finding 24). Adding per-location access is a product change beyond tenancy.
- **Export format.** `pg_dump` where the binary exists; otherwise a built-in logical archive of
  the clinic's own database, restorable by our restore command and proven by the same
  reconciliation report. Shared Node hosting normally has no `pg_dump` *(unverified on
  Hostinger)*.
- **Data folder on Hostinger.** A directory in the site's home, outside the app directory; the
  env "file" is the website's variable set. The file-based layout is built and tested for a VPS
  and for the end-to-end harness.

## 4. Configuration and layout

### Hosted on Hostinger (proposed for now)

| | Demo (today) | 180 Clinics | Sportive Hub | Control plane |
|---|---|---|---|---|
| Domain | `cm.growcdx.com` | `180cm.growcdx.com` | `sportivecm.growcdx.com` | `platformcm.growcdx.com` (proposed) |
| Mode | standalone | tenant | tenant | platform |
| Database | the demo's | `cm_180` | `cm_sportive` | `cm_platform` |
| Owner / app role | as today | `cm_180_owner` / `cm_180_app` | `cm_sportive_owner` / `cm_sportive_app` | `cm_platform_owner` |
| Secrets | as today | its own | its own | its own |

- Each database: `CREATE ROLE … LOGIN`, `CREATE DATABASE … OWNER`, then
  `REVOKE CONNECT, TEMPORARY ON DATABASE … FROM PUBLIC`. One clinic's role cannot open
  another's database.
- Per-site secrets (`AUTH_SECRET`, `EMBED_SIGNING_SECRET`, `CRON_SECRET`,
  `DATA_ENCRYPTION_KEY`, database passwords, the platform credential) are derived per site from
  one new repository secret, so a re-run produces the same values and never rotates a live
  site. Nothing is printed; the workflow log stays free of values, as today.
- Host names are lower case: `sportivecm.growcdx.com`.
- The demo keeps its public password and must never hold a real clinic.

### File-based (VPS, and the end-to-end harness)

```
/etc/clinicmind/<name>.env            0600  the only file the process reads (CLINICMIND_ENV_FILE)
/var/lib/clinicmind/<name>/           0700  data folder, outside the app directory
    .platform-credential              0600  on-premises enrollment only
    .platform-policy.json             0600  mirror of the last verified policy
    .authority-key                    0600  machine key
    exports/                                one-time downloads
/etc/systemd/system/clinicmind-<name>.service
/etc/caddy/sites/<name>.caddy
```

## 5. Data model

All additive. A clinic that never enrols is unaffected.

**Control plane database** (second Prisma schema, its own migrations; no clinical table exists
in it): `PfOperator`, `PfSession`, `PfPlan`, `PfTenant`, `PfTenantEvent`, `PfSubscription`,
`PfOverride`, `PfProvisionRun`, `PfProvisionStep`, `PfAuthority`, `PfEnrollmentCode` (only with
on-premises), `PfSupportGrant`, `PfAction`, `PfChangeRequest`, `PfAudit`. Columns follow the
skill's `data-model.md`, in PostgreSQL types (`timestamptz`, `jsonb`, enums).

**Each clinic's database:**

- `User`: `isOwner`, `customRoleId`, `isSupport`; `mfaEnabled` and `mfaSecret` exist and are
  put to use; add `mfaPendingSecret`, `mfaLastStep`, `recoveryCodes`.
- `AuditLog`: `correlationId`, `realOperator`.
- `AuthToken`: kinds `OWNER_INVITE`, `OWNER_RECOVERY`, `SUPPORT_SIGNIN`, `EXPORT_DOWNLOAD`;
  `customRoleId`, `issuedVia`, `platformRef`.
- New: `TenantRole` (label, base role, permissions, kind custom or support, active),
  `TenantPolicy` (version, document, signature, received, applied), `SupportGrant`,
  `TenantExport`, `PlanChangeRequest`. All carry `tenantId` and a policy like every other
  table, so the existing row-level-security test keeps covering them.

**Proposed modules** (core can never be switched off; a module outside the plan refuses writes
and keeps its data readable and exportable):

| Module | Covers |
|---|---|
| `core` | patients, calendar and appointments, consultations and clinical records, lab orders, recalls, intake, team, settings, import, audit |
| `billing` | quotes, invoices, payments, instalments, cash shifts and day close |
| `finance` | expenses, suppliers, doctor pay, financial reports |
| `insurance` | payers, contracts, cover, claims, pre-approvals |
| `engagement` | leads, campaigns, the inbox (WhatsApp, Messenger, Instagram), templates |
| `concierge` | after-care check-ins, escalations, reviews |
| `ai` | assistant, dictation and drafting, evidence research |
| `analytics` | analytics, targets, alerts |
| `embed` | embedding ClinicMind in the clinic's website |

**Proposed plans** (no prices; patients are counted and warned, never blocked):

| Plan | Modules | Users | Clinics |
|---|---|---|---|
| Starter | core, billing | 10 | 1 |
| Standard | Starter + finance, engagement, concierge | 25 | 3 |
| Complete | everything | 100 | 10 |

## 6. Questions for Gate 1, each with my default

| # | Question | Default if you say "go with the defaults" |
|---|---|---|
| 1 | Hosting and domains | Hostinger, one website per client: `180cm.growcdx.com`, `sportivecm.growcdx.com`, control plane at `platformcm.growcdx.com`. I do not know how many Node.js sites the plan allows; three more are needed. |
| 2 | Database | PostgreSQL, one database per client. **A new Neon project for real clients, on a paid plan with backups, added as a repository secret.** The demo's project is a free one sized for a demo. |
| 3 | On-premises | No client runs its own server. Enrollment codes and the one-writer rule are not built. |
| 4 | Operators | You as platform owner (which also carries security). One more named person as support if you want one. |
| 5 | Sensitive data | The lists in 1.4. |
| 6 | Modules and plans | The tables in section 5. Both clients start on Complete with a 30-day trial. |
| 7 | Billing | Manual subscriptions. |
| 8 | Data rules | 30 days' deletion grace; exports kept 7 days; legal hold available. **Residency is for you to confirm with counsel:** the databases would sit outside the clinics' country, and if the clinics are in Egypt, Law 151/2020 treats health data as sensitive and regulates transfers abroad. |
| 9 | The existing client | The demo clinic at `cm.growcdx.com` is adopted as Tenant #1, owner `owner@demo.clinic`, and stays in standalone mode with its public demo accounts. |
| 10 | The two clients | **I need, for each of 180 Clinics and Sportive Hub: the owner's full name and e-mail, the first clinic's name, and the time zone and currency** (default Africa/Cairo and EGP). |
| 11 | When the clinics go live | After Stages 0 to 2 (isolated, not yet enrolled), then enrolled when the control plane is finished. |
| 12 | Mail | Invitation links are shown once to the operator to hand over, and never logged. Add `SMTP_URL` later if you want them e-mailed. |

## Assumptions made so far

- The feature branch and draft pull request the brief asks for replace this session's usual
  "commit to `main`" for this work only.
- The skill is not committed to the repository: the repository is public and the skill
  describes another product's internals.
- The existing console and its tests stay, in standalone mode only, so the pre-existing suite
  keeps passing unchanged.
