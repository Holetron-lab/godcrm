# Staging browser infrastructure — ticket 283068, conversation 3660

Preparation package only. Backend prerequisite is
`d8cf33eef8f15a99e84667485a46c43015044aff` (integration ticket 283066).
Combine that candidate with this infrastructure change through the main reservation
flow. Record the **final integrated SHA**; neither prerequisite SHA alone describes
the combined installation. Do not deploy this branch's older base by itself.

Installation/activation remains **BLOCKED_CHANNEL** until the owner names the
administrator principal, authenticated execution channel and exact authorized
operations on .128 and .205. An agent shell, review ticket or SSH access is not
that channel. No production release, runtime restart or broker migration is
authorized by this document. Production HOLD; Ring 1 NO-TOUCH.

## Fixed target and recovery prerequisites

| Component | Required target / check |
| --- | --- |
| Browser and fixture API | `https://dev.godcrm.ai`, IPv4 `<LEGACY_IP>`, TLS verification enabled |
| Attestor SSH | `<LEGACY_IP>:22`, dedicated forced-command key, strict known_hosts |
| Application | `/root/production/business-crm`, PM2 `godcrm`, port `5000`, actual database `godcrm_test` |
| DB-backed qualification helpers | Separate run on `.205:5434`; never .128, Ring 1 or runtime DB |
| Worker/reaper/qualification | `.128`, independent browser units; do not stop the CRM runtime |

The legacy `.72:2222` is not a fallback. Only explicit negative tests retain it.
Before each write create and verify backup under `/root/backups/temp/`, including
absent paths, ownership/modes, unit files/config, image export digest and ledger
with WAL consistency. Verify restoration in a disposable location. Keep the four
separate recovery baselines and rollback order in README.md.

## Independent installation sequence

1. Confirm integration of both changes, clean committed source, exact SHA and no
   competing deploy/qualification. Build and seal from that committed snapshot
   using README.md's offline `package.py prepare` / Docker / `package.py seal`
   recipe. Preserve image ID, installation pin, all group pins and full file map.
   Reaper unit and `ssh_config.example` are now part of the egress pin. The SSH
   example is a measured template; administrator must provision the actual config
   separately and compare its bytes to the template.
2. Verify named .128/.205 administrators and authorization references before using
   `install.py` through their approved channel. Existing installation requires an
   upgrade plan; never remove directories to bypass the first-install guard.
   Installer creates no sessions, grants or acceptance and starts no services.
3. On .205, install the measured `remote_attest.py` and `runtime-check.mjs` into
   `/opt/godcrm-staging-attestor` with pinned runtime/dependencies. Use a dedicated
   SSH key restricted to the fixed Python forced command, source .128 and no
   forwarding/PTY/user rc. Preserve unrelated authorized_keys entries. Independently
   verify .205's host key through the administrator's trusted channel; keyscan
   alone is not trust evidence. Provision root-owned 0600 known_hosts and
   ssh_config on .128. Do not copy .72's host key or disable host-key checking.
4. The staging deployment administrator writes deployment.json only from the
   final authorized DEV deployment, covering backend/dist/lock files and asset.
   Read back bytes, owner/mode, digest and a fresh nonce receipt. Require final SHA,
   zero file drift, actual `godcrm_test`, `godcrm :5000` and the canonical cwd.
   A source integration does not prove a broker or DEV runtime update.
5. Worker, qualifier and reaper allow AF_UNIX/AF_INET and only `.205/32`, with
   IPAddressDeny=any. Qualification checks disk bytes, effective policy and absence
   of drop-ins for all three. API cleanup uses HTTPS port 443 in application code;
   systemd IPAddressAllow limits addresses, not ports. Do not add general DNS or
   Internet egress. The fixture API resolves dev.godcrm.ai: administrator must
   provision and verify a single `.205` mapping in root-controlled `/etc/hosts`
   (backup first), so cleanup works under the same confinement without DNS.
   Verify resolution and TLS from the installed service context. A resolution,
   policy or TLS failure blocks qualification rather than widening the allowlist.

## QA identity and sessions — administrator provisioning only

Provision through authenticated **staging API/UI**, after runtime DB verification;
do not use production credentials, sign a token with a copied secret or write SQL.
Read the current schema before any table-row write. Stop if schema or authorized
identity provisioning is unavailable. Use existing supported identity endpoints;
this package does not add an administrative bootstrap endpoint.

The write identity must be non-admin and own one dedicated empty QA Space/Project,
with no other memberships or shared resources. Verify identity, role, ownership,
project-to-space relation and complete accessible space/project lists via API
readback. Record only non-secret IDs, counts, checks and expiry in evidence.
Confirm no access to an unrelated controlled test resource. Keep the read-only
inspection identity/session separate. Do not use a general admin session to make
qualification pass.

Provision .128 root:root 0600 regular files, no symlinks:

- `administrator.json`: exact `principal`, `channel`, `authorization_ref` from
  owner authorization, never placeholder values.
- `staging-session.json`: existing read-only inspection session.
- `staging-write-session.json`: `origin=https://dev.godcrm.ai`,
  `database=godcrm_test`, `read_only=false`, `expires_at` in epoch milliseconds,
  `storageState` with host-only Secure cookies for that identity. Session lifetime
  must cover the complete run deadline plus at least 60 seconds for cleanup.
- `sorting-fixture.json`: exactly `{"project_id": <verified dedicated project ID>}`.

The runtime validates format/expiry; those labels do not establish server-side
authorization. Administrator must prove the identity's actual access. Keep raw
sessions out of tickets, chat, logs and artifacts. Staging refresh can replace QA
identity/data: revalidate after refresh; do not reuse cached IDs or renew silently.

## Qualification, acceptance and MCP pilot

Follow the separate request/interlock/receipt sequence in README.md after actual
installation. Run five suites and eleven capabilities, including table_sorting,
under installed systemd confinement. Verify Save/readback/reload/no sorting,
failed PATCH retry, RU/EN, desktop/mobile, both themes and axe.

For durable cleanup create only the dedicated synthetic fixture, terminate only
its disposable browser worker, and verify independent reaper deletion through the
API plus an empty fixture list. Record run IDs, timings and sanitized evidence.
Do not terminate the CRM/broker; use a disposable broker for broker-death tests.
Expired sessions or unconfirmed DELETE leave cleanup pending and block PASS.

Review installed receipts independently, publish acceptance through the named
administrator, then request exact job/final-SHA-bound grant through the authorized
provisioner. Perform document 236575 (widget 218) pilot: three successive calls of
each enabled real MCP operation, negative identity/job/space/SHA/expiry/suite/extra
field cases and cleanup. Tool assignment or a direct shell harness is insufficient.
Only then perform authenticated live Gate 1 on DEV. Full G9 is not part of this task.

Return requested/integrated/deployed SHA, pins/image/host-key fingerprints,
non-secret identity verification, qualification/cleanup/MCP evidence and Gate 1.
Missing administrator/channel, installation, identity or transport evidence stays
BLOCKED/NOT TESTED; never manufacture acceptance or grants to bootstrap the test.
