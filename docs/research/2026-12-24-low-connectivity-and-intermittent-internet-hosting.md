# How should school-os work for schools with slow, flaky, or part-of-day internet?

Checked 2026-12-24. Question: how should school-os serve schools that have slow or metered mobile data, internet for only part of the day, frequent power cuts, few or no student devices, and no printer, without changing the Florida pilot?

Feeds [#1016](https://github.com/Today20092/school-os/issues/1016) and its child issues [#1017](https://github.com/Today20092/school-os/issues/1017) through [#1023](https://github.com/Today20092/school-os/issues/1023). This note recommends; decisions go on the issues.

## Short answer

- **Use a progressive three-tier ladder, all scheduled under Later.** Tier 1 hardens the browser app for slow, flaky, and metered 2G/3G links. Tier 2 adds an optional on-campus primary box with an outbound-only Cloud Companion for schools that have internet only part of the day. Tier 3 adds explicit offline study packs, opt-in offline practice quizzes, low-cost family SMS or WhatsApp digests, and a staff-only profile for schools with no student devices or printer.
- **Avoid multi-master gradebook sync.** For part-of-day internet schools, make the campus box the single writer for school records (keeping [ADR 0004](../adr/0004-one-database-per-school.md) and [#19](https://github.com/Today20092/school-os/issues/19)). The hosted Cloud Companion serves a read-only mirror plus an append-only home inbox for family messages, absence notes, and student homework turn-ins.
- **Replace international SMS for developing-country schools.** Twilio outbound SMS to Nigeria starts around $0.3868 USD per segment. Local Nigerian routes cost roughly 4 to 7 NGN per SMS, WhatsApp utility messages cost $0.0067 USD in Nigeria ($0.0040 USD in Rest of Africa), and a local Android phone with a SIM card can send SMS over campus Wi-Fi with zero internet.
- **Protect four cheap seams now without adding pilot scope.** Keep mutations idempotent, keep shared instructional files separate from private student files ([#447](https://github.com/Today20092/school-os/issues/447)), avoid mandatory cloud-only dependencies in `apps/server`, and keep bundles and API payloads small.

## Could not verify

- **Nothing was run or measured.** No test ran on real 2G/3G throttling, low-RAM Android phones, or a Raspberry Pi under power loss. Hardware and latency numbers come from official project docs.
- **Regional messaging rates and carrier rules change often.** Twilio, Africa's Talking, and Meta WhatsApp prices were read from published rate summaries on 2026-12-24 and not tested with live Nigerian accounts or Nigerian Communications Commission (NCC) Sender ID registration.
- **No school outside the US was interviewed yet.** The Nigeria scenario reflects general infrastructure constraints (intermittent power, metered data, few devices, WhatsApp and SMS dominance) rather than field interviews at a specific school.

## What school-os has today

School-os already includes several pieces that help on flaky links:

- **App-shell Service Worker:** `apps/web/sw.js` caches static app shell assets.
- **Idempotent offline write queue:** `apps/web/src/lib/offline-queue.ts` and `apps/web/src/lib/api-client.ts` queue 7 mutations in `localStorage` (`core.setLanguage`, `attendance.take`, `attendance.takeGroup`, `gradebook.setResult`, `assignments.grade`, `messaging.send`, `staffHub.send`) with per-person scoping, multi-tab locking, and an `Idempotency-Key` header. RPC calls time out after 20 seconds (`CALL_TIMEOUT_MS = 20_000`) so blackholed links fail into the queue.
- **Pluggable SMS sender seam:** `apps/server/src/alerts.ts` already sends emergency alerts through an `SmsSender` interface and counts GSM segments with `smsSegments`.
- **Planned caching work:** [ADR 0003](../adr/0003-no-zero-sync-engine-in-v1.md) rejects Zero in v1 in favor of an offline queue and client cache. [#442](https://github.com/Today20092/school-os/issues/442) covers the IndexedDB read cache ([#446](https://github.com/Today20092/school-os/issues/446), [#451](https://github.com/Today20092/school-os/issues/451)) and an optional stateless LAN file cache ([#447](https://github.com/Today20092/school-os/issues/447), [#453](https://github.com/Today20092/school-os/issues/453), [#455](https://github.com/Today20092/school-os/issues/455)). [#448](https://github.com/Today20092/school-os/issues/448) is an untriaged idea for on-premises self-hosting.

Five gaps block truly slow, intermittent, or low-device schools:

1. **Single-shot file uploads:** `apps/web/src/main.tsx` sends `POST /files` as one unchunked request. A 4 MB phone photo on 2G fails and restarts from zero.
2. **Small text-only queue with no stale-write check:** `localStorage` caps around 5 MB and cannot store binary homework attachments cleanly. `Idempotency-Key` stops duplicate saves, but a delayed offline edit can still overwrite a newer online edit (except `staffHub.send`, which checks for `409`).
3. **Cloud-only sign-in:** `apps/server/src/auth.ts` supports only Google OAuth and email magic links. Both fail during an internet outage or at schools without Google Workspace or email.
4. **No multi-day offline packs or offline practice quizzes:** Students cannot pack a class unit for home or complete practice quizzes offline.
5. **No campus-primary sync or low-cost regional messaging:** Multi-user campus work stops during multi-hour internet outages, and `alertSms` currently wires only Twilio.

## What proven offline-first systems do

Four mature systems operate in schools and clinics with poor power and connectivity:

| System | Licence | Offline pattern worth copying | What to avoid |
|---|---|---|---|
| [Kolibri](https://github.com/learningequality/kolibri) | MIT | Runs a local school server on low-power hardware ([1 GB RAM on Linux; Raspberry Pi 3, 4, or 5 serves up to about 30 concurrent users](https://kolibri.readthedocs.io/en/latest/install/system_requirements.html)), imports [content over USB](https://kolibri.readthedocs.io/en/latest/manage/resources.html), syncs facilities periodically ([Facility sync docs](https://kolibri.readthedocs.io/en/latest/manage/facilities.html)), and allows simple learner usernames or passwordless sign-in for young children. | Peer-to-peer multi-facility merge complexity for a full SIS gradebook. |
| [Moodle App](https://docs.moodle.org/en/Moodle_app_offline_features) | GPL-3.0 | Explicit course/activity download before going offline. Strict guardrails on offline quizzes: teacher must opt in, **no time limit**, **deferred feedback only**, and no IP restriction. | Trying to enforce timed high-stakes exams against untrusted client clocks. |
| [DHIS2 Android Capture](https://github.com/dhis2/dhis2-android-capture-app) | BSD-3-Clause | Offline-first form capture that surfaces server import collisions as `409 Conflict` for human review, plus an SMS fallback transport using an Android phone as a local gateway ([DHIS2 docs](https://docs.dhis2.org/)). | Complex generic tracker rule engines that schools do not need. |
| [Internet-in-a-Box](https://github.com/iiab/iiab) and [Kiwix](https://kiwix.org/en/) | GPL-2.0 / GPL-3.0 | Cheap Raspberry Pi 4 or 5 with SSD running as a local Wi-Fi hotspot ([Internet-in-a-Box](https://internet-in-a-box.org/), [Kiwix](https://kiwix.org/en/)) so campus phones connect with zero external router or ISP. | Storing active databases on consumer SD cards, which wear out and corrupt on power loss. |

## Progressive three-tier architecture

### Tier 1: Slow, metered, flaky internet (every school)

Tier 1 keeps cloud hosting as the default and makes the web app work on 100 to 500 kbps shared links and expensive prepaid mobile data:

- **Low-Data / Text-First mode ([#1017](https://github.com/Today20092/school-os/issues/1017)):** Available as a school default and a per-user override. Auto-suggests turning on when Chromium exposes `navigator.connection.saveData === true` or `2g`/`slow-2g`, and stays manually toggleable because [NetworkInformation.saveData](https://developer.mozilla.org/en-US/docs/Web/API/NetworkInformation/saveData) is Chromium-only and absent in Firefox and Safari. Hides non-essential images, avatars, and videos behind tap-to-load boxes showing exact byte sizes (for example `PDF, 320 KB`), and turns off speculative route preloading.
- **Client-side pre-upload photo compression ([#1017](https://github.com/Today20092/school-os/issues/1017)):** Shrinks 4 to 8 MB phone photos in the browser (max 1600 px, WebP or JPEG, around 150 to 300 KB) before upload, complementing server-side storage compression in [File viewing and storage](2026-12-19-file-viewing-and-storage.md).
- **Resumable chunked uploads ([#1017](https://github.com/Today20092/school-os/issues/1017)):** Adopt [tus 1.0.0](https://tus.io/protocols/resumable-upload) (MIT) via [`@tus/server`](https://github.com/tus/tus-node-server) (MIT, handles standard Web `Request` and `Response` in Hono) and [`tus-js-client`](https://github.com/tus/tus-js-client) (MIT). Clients check `HEAD` for `Upload-Offset`, send chunks via `PATCH` with `Upload-Checksum`, and resume after drops or reloads without restarting from byte zero.
- **IndexedDB offline queue with conflict checks ([#1018](https://github.com/Today20092/school-os/issues/1018)):** Move queued writes from `localStorage` to IndexedDB so offline homework submissions and messages can hold compressed binary attachments. Attach `expectedVersion` or `baseUpdatedAt` to queued updates. When a server record changed in the meantime (for example, a teacher marks a student Absent offline at 8:15 a.m., the office marks them Late at 8:30 a.m., and the teacher reconnects at 2:00 p.m.), the server returns `409 Conflict` with the current record summary and surfaces a clear choice in `RefusedBanner` instead of silently overwriting.
- **Cross-browser flush ([#1018](https://github.com/Today20092/school-os/issues/1018)):** Keep foreground flush (`online`, focus/visibility, timer) as the baseline across all browsers. Add the [Background Synchronization API](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API) (`SyncManager`) only as a progressive enhancement because it is Chromium-only and unsupported in Firefox and Safari.
- **Existing Tier 1 pieces:** IndexedDB read cache ([#451](https://github.com/Today20092/school-os/issues/451)) and optional stateless LAN blob cache ([#455](https://github.com/Today20092/school-os/issues/455)).

### Tier 2: Internet only part of the day and unreliable power

When campus internet is off for 6 to 20 hours a day, cloud-primary hosting stops multi-user campus work: teachers cannot push a new worksheet to students, the office cannot see classroom attendance, and new sessions cannot start.

The recommended model is **On-Campus Primary plus an optional Hosted Cloud Companion** ([#1020](https://github.com/Today20092/school-os/issues/1020)):

1. **On-campus primary box:** Runs the standard single-school Docker stack (`apps/server` and PostgreSQL, [ADR 0004](../adr/0004-one-database-per-school.md)) on a low-power machine with 2 to 4 GB RAM (mini PC, Raspberry Pi 4 or 5, or a repurposed laptop) and an SSD. Campus devices work at full LAN speed all day even with zero internet.
2. **Power-cut safety:** PostgreSQL durability requires `fsync = on` and storage that does not lose buffered writes on power failure ([PostgreSQL Reliability and the Write-Ahead Log](https://www.postgresql.org/docs/current/wal-reliability.html)). Do not store the database on a consumer SD card. Pair the box with a small UPS or 12V DC battery backup that triggers clean shutdown on low battery and auto-boots when power returns.
3. **Optional built-in Wi-Fi hotspot:** Document an access-point setup (following [Kolibri Raspberry Pi](https://kolibri.readthedocs.io/en/latest/install/raspberry_pi.html) and [Internet-in-a-Box](https://internet-in-a-box.org/)) so phones connect directly to the box when the school has no separate router.
4. **Outbound-only Cloud Companion:** Most cellular and satellite uplinks sit behind carrier-grade NAT (CGNAT) with no public IP or open inbound ports. Whenever the campus box detects internet, it opens an **outbound HTTPS connection** to our hosted Cloud Companion to:
   - Push encrypted backups and a read-only snapshot so parents and staff at home can view grades, attendance, assignments, and notices with a clear "Last updated at ..." timestamp.
   - Pull an **append-only home inbox** (family messages, absence notes, student homework submissions) queued on the cloud while campus was offline, and ingest each item idempotently on campus.
   - Keep the Cloud Companion blocked from direct gradebook, roster, or permission edits so there are zero multi-master write conflicts.
5. **USB ("sneakernet") fallback:** Extend `pnpm school-os` ([ADR 0008](../adr/0008-install-and-admin-command-line.md)) with encrypted USB backup/restore and offline container update bundles for schools whose uplink is out for days or too slow to pull images.

### Tier 3: Multi-day personal offline and low-device schools

#### Two-bucket cache, offline packs, and practice quizzes ([#1021](https://github.com/Today20092/school-os/issues/1021))

Where students share classroom tablets or a family shares one phone, personal records must never leak across users, while textbooks and lesson files should not be re-downloaded for every login:

- **Shared instructional bucket (device-wide):** Lesson readings, worksheets, and compressed videos with zero student PII (aligned with [#447](https://github.com/Today20092/school-os/issues/447)) stay cached across logins.
- **Personal records bucket (person-scoped):** Grades, rosters, attendance, messages, and submissions stay scoped by `personId` and wipe on sign-out, `401`, or inactivity timeout (aligned with [#446](https://github.com/Today20092/school-os/issues/446)). Sensitive categories (health, custody, discipline, billing) stay memory-only everywhere.
- **Explicit "Save for offline" packs:** A button on a class or unit downloads its readings and assignment prompts, shows exact pack size and free space via [StorageManager.estimate()](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/estimate), and requests [StorageManager.persist()](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist).
- **Safari 7-day storage cap:** WebKit deletes all script-writable storage (IndexedDB, Cache API, Service Worker caches) after 7 days without user interaction in regular Safari tabs, while Home Screen web apps keep an independent counter ([WebKit Full Third-Party Cookie Blocking](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/)). Warn iOS users to add school-os to the Home Screen before relying on multi-day packs.
- **Opt-in offline practice quizzes:** Following Moodle's proven rule, keep timed exam quizzes online-only and server-enforced by default. Add a per-quiz teacher setting "Allow offline completion" for untimed practice or take-home work (deferred feedback, monotonic elapsed timer instead of the device's wall clock, which is often wrong on old hardware without NTP).

#### Local sign-in without Google or email ([#1019](https://github.com/Today20092/school-os/issues/1019))

School-os already uses Better Auth, which ships built-in support for local credentials and session tuning:

- [Username plugin](https://www.better-auth.com/docs/plugins/username) with `emailAndPassword` for 100% offline local sign-in on campus boxes or schools without email.
- [Phone number plugin](https://www.better-auth.com/docs/plugins/phone-number) for regions where families identify by mobile number rather than email.
- [Passkey plugin](https://www.better-auth.com/docs/plugins/passkey) for phishing-resistant local sign-in on modern devices.
- [Session management](https://www.better-auth.com/docs/concepts/session-management) (`expiresIn`, `updateAge`) configurable per school role and device policy, plus optional revocable QR or PIN cards for young students only (never for staff/admin) and local audit-logged admin password resets.

#### Reaching families without smartphones, email, or printers ([#1022](https://github.com/Today20092/school-os/issues/1022), [#1023](https://github.com/Today20092/school-os/issues/1023))

In countries like Nigeria, many families have basic phones or WhatsApp rather than email or web browsers, and many schools have zero student devices and no printer.

| Channel (Nigeria benchmark, checked 2026-12-24) | Approximate cost per message | Works without internet? | Notes and compliance |
|---|---|---|---|
| [Twilio SMS (Nigeria)](https://www.twilio.com/en-us/sms/pricing/ng) | About $0.3868 USD per segment | No | International route; requires NCC Sender ID registration (2 to 3 weeks) and faces carrier Do-Not-Disturb filtering. |
| [Africa's Talking SMS (Nigeria)](https://africastalking.com/pricing) | Roughly 4 to 7 NGN per SMS (about $0.003 to $0.005 USD depending on exchange rate and tier) | No | Local direct telco routing; requires Sender ID registration for DND compliance. |
| [WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/pricing) | $0.0067 USD per utility/service message in Nigeria ($0.0040 USD in Rest of Africa) | No | Cheapest cloud option for richer digests and short voice notes for low-literacy guardians; first 1,000 service messages per month per number are free, while standard utility messages are billed per delivered message. |
| [`capcom6/android-sms-gateway`](https://github.com/capcom6/android-sms-gateway) (Apache-2.0) | Local SIM carrier bundle rate | **Yes (local HTTP mode)** | Runs on a cheap Android phone on campus Wi-Fi; campus server posts to the phone's local IP with zero cloud account or ISP required. |

Two practical rules follow from this table:

1. **Generalize `SmsSender` beyond Twilio ([#1022](https://github.com/Today20092/school-os/issues/1022)):** Support regional aggregators and a local HTTP Android SMS gateway alongside Twilio, warn staff about GSM-7 (160 chars) versus Unicode/Arabic (70 chars) segment counts, and support batched weekly family digests over SMS and WhatsApp ([#55](https://github.com/Today20092/school-os/issues/55)). Keep ink-saving printables (attendance capture sheets, multi-up progress slips, QR login cards) optional for schools that own a printer.
2. **Make "Staff-only / zero-student-device" a first-class profile ([#1023](https://github.com/Today20092/school-os/issues/1023)):** A school with 1 office laptop and teachers' personal Android phones can disable student/parent web portals in one setting, store students and guardians as directory records without email addresses or logins, and run rosters, attendance, gradebooks, and SMS/WhatsApp family digests cleanly on 360 px screens.

## Guardrails to keep in Pilot and Beta

None of the tickets below enter the Pilot or Beta milestones. Ongoing work protects future low-connectivity hosting at near-zero cost by keeping four habits:

1. Keep new write procedures idempotent (`Idempotency-Key`) and avoid assuming immediate synchronous responses where avoidable.
2. Keep shared instructional files separated from private student files ([#447](https://github.com/Today20092/school-os/issues/447)).
3. Keep `apps/server` free of mandatory cloud-only dependencies (keep local disk storage, optional Google OAuth, and optional SMTP).
4. Keep route bundles light and API responses compact.

## Roadmap tickets

All new issues live in the **Later** milestone under umbrella [#1016](https://github.com/Today20092/school-os/issues/1016) and build on [#442](https://github.com/Today20092/school-os/issues/442), [#448](https://github.com/Today20092/school-os/issues/448), [#23](https://github.com/Today20092/school-os/issues/23), and [#55](https://github.com/Today20092/school-os/issues/55).

| Issue | Tier | Scope |
|---|---|---|
| [#1016](https://github.com/Today20092/school-os/issues/1016) | All | Umbrella: Low-connectivity, intermittent-internet, and low-resource school hosting |
| [#1017](https://github.com/Today20092/school-os/issues/1017) | Tier 1 | Low-Data mode, client-side photo compression, and resumable chunked uploads (`tus`) |
| [#1018](https://github.com/Today20092/school-os/issues/1018) | Tier 1 | IndexedDB offline write queue, binary attachments, and conflict-safe `409` version checks |
| [#1019](https://github.com/Today20092/school-os/issues/1019) | Tiers 1 to 3 | Offline-capable local sign-in (username/phone + password, student QR/PIN cards) and configurable session windows |
| [#1020](https://github.com/Today20092/school-os/issues/1020) | Tier 2 | On-campus primary box, outbound Cloud Companion mirror, append-only home inbox, and USB fallback |
| [#1021](https://github.com/Today20092/school-os/issues/1021) | Tier 3 | Two-bucket cache, explicit "Save for offline" packs, and opt-in offline practice quizzes |
| [#1022](https://github.com/Today20092/school-os/issues/1022) | Tier 3 | Regional and local offline Android SMS gateways, batched SMS/WhatsApp digests, and optional ink-saving printables |
| [#1023](https://github.com/Today20092/school-os/issues/1023) | Tier 3 | First-class "Staff-only / zero-student-device" profile for low-resource schools |
