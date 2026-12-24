# Integrations catalogue

This file lists the software schools already use and says how school-os connects to each one. It is a proposal, like [the roadmap](roadmap.md). Stages follow [roadmap.md](roadmap.md). Tracking issue: [#57](https://github.com/Today20092/school-os/issues/57).

**Background research (read this first, not repeated here):** [`research/2026-12-08-school-platform-integrations.md`](research/2026-12-08-school-platform-integrations.md) (sign-in, Google and Microsoft APIs, OneRoster, LTI, migration, Stripe, Step Up, notifications, adapter seams). The pilot school's own tools: `01-tech/tools-map.md` in the same repo.

**Decided:** school-os does not build accounting, payroll or donation processing; it connects to them ([#32](https://github.com/Today20092/school-os/issues/32)). Sign-in is OIDC only, no SAML ([#10](https://github.com/Today20092/school-os/issues/10)).

Checked on 2026-12-08. Vendor pages change; check a product's docs again before building its connection.

## The idea in one paragraph

school-os should not write one connector per product. It should offer a small set of standard doors (the generic surface below), and most products then connect through one of them: OIDC for sign-in, OneRoster for rosters, LTI 1.3 for learning tools, iCal for calendars, SMTP for email, a REST API with webhooks for everything else, and ready-made apps for n8n, Zapier and Make so a school can connect a product nobody wrote a connector for. Custom connectors are kept for the few products where a school's money or daily work depends on them (Google Workspace, Stripe, the accounting export, the pilot school's scholarship flow).

## Key words

- **Stage:** alpha, pilot, beta, 1.0 or later, as in [roadmap.md](roadmap.md).
- **Priority:** **high** = the pilot school uses it, or most US private schools do. **medium** = common, but a school can live without the connection. **low** = niche, or a generic door covers it.
- **Route:** how school-os connects. OIDC, REST API, webhooks, CSV, OneRoster (CSV file or REST), LTI 1.3, iCal, SMTP, MCP, an automation app (n8n, Zapier, Make, Activepieces), or **none** (the product works beside school-os and needs no link).
- **OSS:** open source. "Yes" means the source is public under an open licence.
- **(unverified)** marks a fact I could not confirm on a first-party page. "Fetch blocked" means the vendor page refused automated reading; the fact comes from that vendor's own page as shown in a search result.

## Generic integration surface

These doors are what make "integrate with anything" true. The column "In features.md" says whether [features.md](features.md) already lists the feature.

| Surface | What it unlocks | In features.md | Stage | Issue |
|---|---|---|---|---|
| OIDC sign-in (school-os as client) | Google, Microsoft Entra, Keycloak, Authentik, Zitadel, Okta: any identity provider a school already has | Yes (Google sign-in, Other sign-in providers) | pilot (Google), later (others) | [#10](https://github.com/Today20092/school-os/issues/10) |
| school-os as an OIDC provider | Tools without Google accounts (Zulip, Metabase, a wiki) let parents and staff sign in with their school-os account. Better Auth has an [OAuth 2.1 and OpenID Connect provider plugin](https://www.better-auth.com/docs/plugins/oauth-provider). | **New** | later | none yet |
| Public REST API with an OpenAPI description | Any program reads and changes data. The OpenAPI file lets n8n, Zapier, Make, agents and code generators build clients without hand work. Scoped keys per program. | Public API: yes. OpenAPI description: **new** | 1.0 | [#33](https://github.com/Today20092/school-os/issues/33) |
| Webhooks | Other programs hear about events (new enrolment, payment, absence) without polling. Signed payloads, retries, a delivery log. | Yes | 1.0 | [#34](https://github.com/Today20092/school-os/issues/34) |
| CSV import and export | The floor for every product with no API: School Pro, MealTime, transport, PhotoDay, payroll, library | Import: yes (core import). Grade export, full data export: yes. CSV export on every list: covered by full data export | pilot | [#22](https://github.com/Today20092/school-os/issues/22) (import) |
| OneRoster 1.2 CSV export, pushed by SFTP on a schedule | Clever and ClassLink read it, and through them MindPlay, IXL, Khan Academy, MAP Growth, Star, i-Ready, Seesaw, GoGuardian, Raptor and many more. Clever accepts OneRoster files over SFTP ([Clever](https://support.clever.com/hc/s/articles/115001975103?language=en_US)). | Export: yes. Scheduled SFTP drop: **new** | beta | [#35](https://github.com/Today20092/school-os/issues/35) |
| OneRoster 1.2 REST API | Live rostering for Microsoft School Data Sync, Clever, ClassLink and tools that read OneRoster directly | Yes | later | [#35](https://github.com/Today20092/school-os/issues/35) (REST part later) |
| iCal feeds | Google Calendar, Outlook, Apple Calendar, the school website's calendar | Yes (Calendar feed) | pilot (per #4) | [#36](https://github.com/Today20092/school-os/issues/36) |
| SMTP email out | Workspace relay, SES, Postmark, Resend, Brevo, Cloudflare Email: any provider | Yes (Notifications) | alpha | [#27](https://github.com/Today20092/school-os/issues/27) |
| LTI 1.3 platform (with Deep Linking, grade return, roster service) | Kahoot, Nearpod, Edpuzzle, Turnitin, Book Creator and hundreds of other tools | Yes | 1.0 | [#37](https://github.com/Today20092/school-os/issues/37) |
| MCP server over the public API | AI assistants (Claude, ChatGPT, Copilot and teachers' own tools) act with the user's permissions | Yes (Agent-ready actions) | 1.0 | [#30](https://github.com/Today20092/school-os/issues/30) |
| Automation apps: n8n node, Zapier app, Make app, Activepieces piece | A school connects any of the thousands of apps these hubs already support, with no school-os code. n8n and Activepieces are open source. | **New** | 1.0 (n8n), later (Zapier, Make, Activepieces) | [#38](https://github.com/Today20092/school-os/issues/38) |
| S3-compatible storage | File uploads and backups to AWS S3, Cloudflare R2, Backblaze B2, MinIO | Yes (File uploads) | pilot | [#11](https://github.com/Today20092/school-os/issues/11) (backups) |

**Order of work (analysis):** CSV and OIDC come first because the pilot needs them. OneRoster CSV with an SFTP drop comes next because one file reaches most rostered tools. The REST API, OpenAPI, webhooks and the n8n node come together at 1.0, because each makes the others more useful and they share one permission model. The MCP server sits on the same API. LTI waits, because the background note found no maintained TypeScript LTI platform library and the pilot school's tools roster through Clever or ClassLink, not LTI.

## Catalogue

### Identity and sign-in

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google (Workspace accounts) | School Google accounts | No | OIDC | [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) | pilot | high (pilot school) |
| Microsoft Entra ID | Microsoft 365 school accounts | No | OIDC | [Entra OIDC](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc) | later | high (most schools on Microsoft) |
| Keycloak | Self-hosted identity server | Yes | OIDC | [Docs](https://www.keycloak.org/docs/latest/server_admin/index.html) | later | low |
| Authentik | Self-hosted identity server | Yes | OIDC | [Docs](https://goauthentik.io/docs/) | later | low |
| Zitadel | Identity server, hosted or self-hosted | Yes | OIDC | [API](https://zitadel.com/docs/apis/introduction) | later | low |
| Okta | Commercial identity service | No | OIDC | [OIDC API](https://developer.okta.com/docs/reference/api/oidc/) | later | low |
| Clever SSO, ClassLink LaunchPad | Single sign-on portals for K–12 tools | No | school-os appears as an app in them (unverified whether they offer OIDC to a new app; both are listed under Rostering below) | see Rostering | later | medium |

### Email and productivity suites

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google Workspace (Directory, Drive, Calendar, Classroom) | Accounts, mail, files, calendars | No | `google-workspace` module: Admin SDK Directory sync, Drive copy per student, Calendar push; Classroom import is in [#22](https://github.com/Today20092/school-os/issues/22) | [Admin SDK Directory](https://developers.google.com/admin-sdk/directory) | beta (Calendar push later) | high (pilot school) |
| Microsoft 365 | Accounts, Outlook, OneDrive, Teams | No | `microsoft-365` module through Microsoft Graph; School Data Sync takes SDS v2.1 CSV or the OneRoster REST API, not OneRoster CSV ([#40](https://github.com/Today20092/school-os/issues/40)) | [Microsoft Graph](https://learn.microsoft.com/en-us/graph/overview) | later | high (most schools) |
| Zoho Workplace | Mail and office suite, common outside the US | No | OIDC, SMTP, iCal (unverified for schools) | not checked | later | low |
| ArtCraft (WordCraft, GridCraft, DeckCraft and others) | Free editors for documents, sheets and slides that run in the browser | Yes | Possible: editor in a frame, files passed by its `postMessage` bridge, after a trial ([#1014](https://github.com/Today20092/school-os/issues/1014), [research](research/2026-12-24-embedding-artcraft-apps.md)) | [Bridge](https://github.com/storytold/wordcraft/blob/main/packaging/web/README.md) | later | low |

### Video meetings

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Zoom | Meetings; the pilot school's Quran classes | No | Beta: paste a meeting link on the class (features.md "Meeting link"). Later: create meetings through the API | [Zoom API](https://developers.zoom.us/docs/api/) | beta (link), later (API) | high (pilot school) |
| Google Meet | Meetings in Workspace | No | Same as Zoom; Meet API can create meeting spaces | [Meet API](https://developers.google.com/workspace/meet/api/guides/overview) | beta (link), later (API) | high |
| Microsoft Teams meetings | Meetings in Microsoft 365 | No | Link; Graph later | [Graph Teams](https://learn.microsoft.com/en-us/graph/teams-concept-overview) | beta (link), later | medium |
| Jitsi Meet | Self-hosted meetings | Yes | Link | [Handbook](https://jitsi.github.io/handbook/docs/intro) | beta (link) | low |
| BigBlueButton | Self-hosted virtual classroom | Yes | Link; it has an API and LTI | [API](https://docs.bigbluebutton.org/development/api/) | beta (link) | low |

### File storage

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google Drive | Files in Workspace | No | `google-workspace` module, `drive.file` scope | [Drive API](https://developers.google.com/drive/api/guides/about-sdk) | beta | high (pilot school) |
| OneDrive / SharePoint | Files in Microsoft 365 | No | `microsoft-365` module, Graph | [OneDrive API](https://learn.microsoft.com/en-us/onedrive/developer/rest-api/) | later | medium |
| Dropbox | Cloud files | No | Links only | [HTTP API](https://www.dropbox.com/developers/documentation/http/overview) | later | low |
| Nextcloud | Self-hosted files | Yes | WebDAV; OIDC sign-in | [WebDAV](https://docs.nextcloud.com/server/latest/developer_manual/client_apis/WebDAV/index.html) | later | low |

### Calendars

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google Calendar | Personal and shared calendars | No | iCal feed first; Calendar API push later | [Calendar API](https://developers.google.com/calendar/api/guides/overview) | pilot (feed), later (push) | high (pilot school) |
| Outlook calendar | Microsoft calendars | No | iCal feed; Graph later | [Graph](https://learn.microsoft.com/en-us/graph/overview) | pilot (feed) | medium |
| Apple Calendar and any iCal app | Phone calendars | No | iCal feed ([RFC 5545](https://datatracker.ietf.org/doc/html/rfc5545)) | standard | pilot | high |
| School website calendar (the pilot school's Astro site) | Public events | Yes (the pilot school's own) | Public iCal feed of school events | standard | pilot | high (pilot school) |

### Accounting

school-os exports payments and invoices; it does not keep the books ([#32](https://github.com/Today20092/school-os/issues/32)).

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| QuickBooks Online | Small-business accounting; the most common choice for US private schools (unverified count) | No | Accounting export: CSV first, then API push of invoices, payments and customers; QBO also has webhooks | [QBO API](https://developer.intuit.com/app/developer/qbo/docs/get-started), [webhooks](https://developer.intuit.com/app/developer/qbo/docs/develop/webhooks) | 1.0 | high |
| Xero | Accounting, common in the UK, Australia, New Zealand | No | Same as QuickBooks | [Accounting API](https://developer.xero.com/documentation/api/accounting/overview) | 1.0 | high (outside the US) |
| Wave | Free accounting for small organisations | No | CSV; Wave publishes a public API | [Developer portal](https://developer.waveapps.com/hc/en-us) (fetch blocked) | later | low |
| Odoo | ERP with accounting | Yes (Community edition) | CSV; external API (XML-RPC/JSON-RPC) | [External API](https://www.odoo.com/documentation/18.0/developer/reference/external_api.html) | later | low |
| ERPNext (Frappe) | ERP with accounting; also has an education app | Yes | CSV; REST API | [REST API](https://docs.frappe.io/framework/user/en/api/rest) | later | low |
| GnuCash | Desktop accounting | Yes | CSV import only (no network API) | [Docs](https://www.gnucash.org/docs.phtml) | 1.0 (CSV) | low |
| Akaunting | Web accounting | Yes | CSV; REST API | [REST API](https://akaunting.com/hc/docs/developers/restful-api/) | later | low |
| Sage Intacct, Blackbaud Financial Edge NXT | Larger-school and non-profit accounting | No | CSV export (unverified APIs for this use) | not checked | later | medium |

### Payroll and HR

school-os keeps staff records; payroll stays in the payroll product. The connection is a staff export (new hires, leavers, job changes), not pay runs.

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Paychex | Payroll | No | CSV staff export; API needs a partner agreement (unverified terms) | [Developer](https://developer.paychex.com/) | 1.0 (CSV) | high (the pilot school uses Paychex or ADP, unverified which) |
| ADP | Payroll | No | CSV staff export; API through ADP Marketplace (unverified terms) | [Developer](https://developers.adp.com/) | 1.0 (CSV) | high (same) |
| Gusto | Payroll for small employers | No | CSV; API for partner apps | [Docs](https://docs.gusto.com/app-integrations/docs/introduction) | later | medium |
| Rippling | Payroll, HR, devices | No | CSV; API; Rippling can also act as identity provider (unverified OIDC) | [Developer](https://developer.rippling.com/) | later | medium |
| BambooHR | HR records | No | CSV; REST API | [API](https://documentation.bamboohr.com/docs/getting-started) | later | medium |
| OrangeHRM | HR records | Yes | CSV; REST API | [API docs](https://orangehrm.github.io/orangehrm-api-doc/) | later | low |

### Payments

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Stripe | Cards and US bank debit (ACH); Connect for a hosted multi-school service | No | Payment adapter: Stripe API plus webhooks into the family ledger (background note §6) | [API](https://docs.stripe.com/api), [webhooks](https://docs.stripe.com/webhooks), [ACH](https://docs.stripe.com/payments/ach-direct-debit) | 1.0 | high |
| PayPal | Wallet and card payments; the pilot school shows it for gifts | No | Payment adapter (second); or record manually | [REST API](https://developer.paypal.com/api/rest/) | later | medium |
| Square | Card payments in person and online | No | Payment adapter (later) | [Docs](https://developer.squareup.com/docs) | later | low |
| Plaid | Bank account linking | No | Not needed directly: Stripe Financial Connections covers bank verification (background note §6) | [Docs](https://plaid.com/docs/) | later | low |
| Zelle, cheques, cash | Payments outside any API | No | Office records them by hand on the family ledger | none | 1.0 | high (the pilot school shows Zelle) |

### Tuition management and financial aid

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| FACTS Management (tuition, aid, FACTS SIS) | Tuition plans, incidental billing, financial aid; very common in US private and faith schools (unverified share) | No | A school uses FACTS **instead of** `billing`: CSV import of balances and aid awards, CSV export of families and students. FACTS lists API partners ([partners](https://factsmgt.com/partners/), fetch blocked); a FACTS API Library exists for FACTS SchoolManagement in Australia ([API Library](https://fsm-support.factsmgt.com.au/hc/en-us/articles/26734108446989-API-Library)). No US API docs found. | partner-only (unverified) | 1.0 (CSV) | high |
| Blackbaud Tuition Management (Smart Tuition) | Tuition billing within Blackbaud | No | CSV. SKY API has a School API; no tuition endpoints found ([SKY API](https://developer.blackbaud.com/skyapi/)) | SKY API (no tuition endpoints found) | later | medium |
| Step Up For Students (EMA) | Florida scholarships (FTC, FES-EO, FES-UA); schools confirm enrolment and invoice in EMA | No | No API found (background note §6). school-os records expected and received scholarship money per quarter on the family ledger, and exports the enrolment, fee and attendance numbers the office types into EMA | none found | 1.0 | high (pilot school) |
| Ravenna Financial Aid (formerly SSS by NAIS, renamed 2026-07-01) | Financial-aid need assessment for independent schools | No | CSV import of award decisions (unverified export format) | none found | later | medium |
| Clarity | Financial aid, contracts and billing for private schools | No | CSV; Clarity syncs aid awards with Finalsite Enrollment ([Finalsite help](https://schooladmin.zendesk.com/hc/en-us/articles/39654487147277-Overview-of-the-Clarity-Financial-Aid-Integration)), so a partner API exists (unverified for others) | not public | later | low |
| TADS | Tuition and aid (now with SSS in the same group, unverified) | No | CSV | not checked | later | low |

### Donations and fundraising

school-os records gifts on the family record; it does not process them ([#32](https://github.com/Today20092/school-os/issues/32)).

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Zeffy | Free donation and ticket platform; the pilot school's only online giving tool | No | Zeffy API (read payments, contacts, campaigns) and webhooks; Zapier app; CSV export ([Zeffy help](https://support.zeffy.com/do-you-integrate-with-other-tools)) | [API docs](https://www.zeffy.com/api/docs) | 1.0 | high (pilot school) |
| Givebutter | Donations, events, CRM | No | REST API; CSV | [API](https://docs.givebutter.com/api-reference/authentication) | later | medium |
| Donorbox | Donation forms | No | REST API; Zapier | [API (GitHub)](https://github.com/donorbox/donorbox-api) | later | medium |
| Bloomerang | Donor CRM | No | REST API (private key); CSV | [REST API](https://bloomerang.com/api/rest-api) | later | medium |
| CiviCRM | Open-source donor and contact CRM | Yes | REST API (APIv4); CSV | [API](https://docs.civicrm.org/dev/en/latest/api/) | later | low |
| Blackbaud Raiser's Edge NXT | Donor CRM for larger schools | No | SKY API | [SKY API](https://developer.blackbaud.com/skyapi/) | later | medium |

### Rostering

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| OneRoster 1.2 | 1EdTech standard for rosters, classes and grades, as CSV or REST | standard | school-os exports CSV (beta) and later serves REST | [1EdTech](https://www.1edtech.org/standards/oneroster) | beta (CSV), later (REST) | high |
| Clever | Rostering hub and SSO portal used by many K–12 tools | No | OneRoster CSV over SFTP into Clever ([Clever](https://support.clever.com/hc/s/articles/115001975103?language=en_US)) | [Clever API](https://dev.clever.com/docs) | beta | high (MindPlay, MAP, IXL, Khan all roster through it) |
| ClassLink | Rostering hub (Roster Server, built on OneRoster) and LaunchPad SSO | No | OneRoster CSV or REST into Roster Server (unverified that ClassLink ingests a CSV from a small SIS without a partner step) | [Roster Server](https://www.classlink.com/products/roster-server), [developer](https://developer.classlink.com/) | beta | high (MindPlay supports it) |
| Microsoft School Data Sync | Builds Teams classes from SIS data | No | SDS v2.1 CSV (a small extra export) or OneRoster REST, which needs Microsoft's partner sign-up ([#40](https://github.com/Today20092/school-os/issues/40)) | [Graph](https://learn.microsoft.com/en-us/graph/overview) | later | medium |
| Google Classroom SIS roster sync | Google's own SIS import to Classroom | No | Not for a new SIS without Google partnership (background note) | — | later | low |

### Learning tools (LTI 1.3 and rostered apps)

Most of these reach students through Clever or ClassLink rostering plus Google sign-in, which school-os covers with the OneRoster export. LTI matters for tools that live inside a course and send grades back.

| Product | What it does | OSS | Route | Public API / source | Stage | Priority |
|---|---|---|---|---|---|---|
| MindPlay | Reading practice; the pilot school's weekly report | No | Clever or ClassLink rostering; no LTI found ([MindPlay Clever](https://support.mindplay.com/s/article/Administration-Clever)) | none | beta (via Clever) | high (pilot school) |
| IXL | Practice in maths, English and more | No | Clever, ClassLink, OneRoster SFTP from an SIS; LTI 1.3 for Canvas and Brightspace ([IXL](https://www.ixl.com/membership/administrators/tech-integration)) | none public | beta (OneRoster), later (LTI) | high (pilot school, unverified use) |
| Khan Academy | Free lessons and practice; Khan Academy Districts | No | Districts plan rosters through Clever or ClassLink; free teacher accounts need neither. No LTI found ([Khan help](https://support.khanacademy.org/hc/en-us/articles/38441228895245), fetch blocked) | none | beta (via Clever) | high |
| Quizlet | Flashcards | No | Embed links. A university reports Quizlet withdrew LTI ([UW–Madison KB](https://kb.wisconsin.edu/dle/109833)) (unverified on Quizlet's site) | none | later | low |
| Kahoot! | Quiz games | No | LTI 1.3 Advantage, 1EdTech certified ([Kahoot help](https://support.kahoot.com/hc/en-us/articles/31372435758867-Kahoot-LTI-1-3-Advantage-Integration-Overview), fetch blocked) | none | later | medium |
| Nearpod | Interactive lessons | No | LTI 1.3 (Schoology, Canvas, Brightspace guides) ([Nearpod](https://nearpod.com/schoologyltiadvantage/), fetch blocked) | none | later | medium |
| Edpuzzle | Video lessons with questions | No | LMS integrations with grade sync (Canvas, Blackboard, Teams and others) ([Edpuzzle help](https://support.edpuzzle.com/hc/en-us/sections/360006699191-LMS-Integrations), fetch blocked); LTI version not confirmed | none | later | medium |
| Turnitin | Plagiarism checking and feedback | No | Turnitin Advantage (LTI 1.3) ([Turnitin](https://guides.turnitin.com/hc/en-us/articles/21329890144909-Introducing-Turnitin-Advantage-LTI-1-3), fetch blocked); also a paid Core API ([developers](https://developers.turnitin.com/)) | partner API | later | medium (high schools) |
| Seesaw | Elementary portfolios and family view | No | Clever or ClassLink rostering ([Seesaw help](https://help.seesaw.me/hc/en-us/articles/115005962523-Using-Clever-or-ClassLink-with-Seesaw), fetch blocked); LTI not found | none | beta (via Clever) | medium |
| Book Creator | Make digital books | No | LTI (its help page says LTI 1.0; 1.3 unverified); needs school plan ([Book Creator help](https://intercom.help/bookcreator/en/articles/2433533-adding-book-creator-to-your-lms)) | none | later | low |
| Google Assignments (Workspace LTI) | Google's grading tool inside an LMS | No | LTI 1.3, but Google lists only Canvas, Schoology and Moodle (background note §4) | — | later | low |
| College Board (AP Classroom) | AP course work; the pilot school students use it | No | none; link only (unverified integration options) | not checked | — | medium (pilot school) |
| H5P | Interactive content | Yes | LTI 1.3 (via h5p.com) or embedded (unverified) | not checked | later | low |

### Assessments

| Product | What it does | OSS | Route | Public API / source | Stage | Priority |
|---|---|---|---|---|---|---|
| NWEA MAP Growth | Growth testing; the pilot school tests with it | No | Roster through Clever ([NWEA](https://connection.nwea.org/s/article/About-Clever-for-MAP-Suite?language=en_US)); bring scores back as a CSV import for the scholarship test score report | none public found | beta (roster), 1.0 (scores) | high (pilot school, unverified use) |
| i-Ready (Curriculum Associates) | Diagnostic and lessons | No | OneRoster 1.1 certified ([1EdTech](https://site.imsglobal.org/certifications/curriculum-associates/i-ready)); Clever/ClassLink (unverified on vendor site) | none public | beta (OneRoster) | medium |
| Renaissance Star | Reading and maths screening | No | Clever rostering ([Renaissance](https://star-help.renaissance.com/hc/en-us/articles/17820289035803-Using-Clever-with-Renaissance-Software)); score CSV import | none public | beta (roster), 1.0 (scores) | medium |
| Florida state tests and scholarship test reporting | Norm-referenced tests for scholarship students | No | CSV export (features.md "Test score report") | none | 1.0 | high (pilot school) |

### Messaging

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Twilio | SMS and voice | No | SMS adapter for emergency texts ([#23](https://github.com/Today20092/school-os/issues/23)) | [Messaging](https://www.twilio.com/docs/messaging) | pilot (emergency SMS) | high |
| Telnyx | SMS, often cheaper | No | Second SMS adapter | [Messaging](https://developers.telnyx.com/docs/messaging/messages/send-message) | later | medium |
| WhatsApp Business Platform (Cloud API) | WhatsApp messages from the school; templates outside a 24-hour window (background note §7) | No | `sms-whatsapp` module | [Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api) | later | high (the pilot school's families use WhatsApp) |
| ParentSquare | School-to-family messaging | No | It would compete with `messaging`. If a school keeps it: OneRoster or CSV roster (unverified which formats it accepts for a small SIS) | not checked | later | medium |
| Remind | Class messaging | No | SIS sync accepts OneRoster CSV, CSV, Clever or ClassLink ([Remind help](https://help.remind.com/hc/en-us/articles/360000336184-Manage-your-SIS-sync), fetch blocked) | none public | beta (OneRoster) | medium |
| ClassDojo | Elementary class and family messaging | No | Rostering from an SIS ([ClassDojo help](https://help.classdojo.com/hc/en-us/articles/42698608734861-Rostering-Overview), fetch blocked; formats unverified) | none public | beta (OneRoster, unverified) | medium |
| Zulip | Optional connector for schools already running Zulip | Yes | `zulip` module, [#28](https://github.com/Today20092/school-os/issues/28) | [API](https://zulip.com/api/) | later | optional ([built-in Staff Hub](communications/README.md)) |
| Slack | Staff chat | No | Incoming webhooks or an automation app | [API](https://api.slack.com/) | later | low |
| Microsoft Teams chat | Staff chat in Microsoft 365 | No | Graph or an automation app | [Graph Teams](https://learn.microsoft.com/en-us/graph/teams-concept-overview) | later | low |

### Email delivery

All of these accept SMTP, so one SMTP setting covers them ([#27](https://github.com/Today20092/school-os/issues/27)). Provider HTTP APIs are optional extras.

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google Workspace SMTP relay | Mail through the school's own Workspace | No | SMTP | background note §2 | alpha | high (pilot school) |
| Amazon SES | Bulk email | No | SMTP or API | [SES SMTP](https://docs.aws.amazon.com/ses/latest/dg/send-email-smtp.html) | alpha | medium |
| Postmark | Transactional email | No | SMTP or API | [Developer](https://postmarkapp.com/developer) | alpha | medium |
| Resend | Transactional email | No | SMTP or API | [API](https://resend.com/docs/api-reference/introduction) | alpha | medium |
| Brevo | Email and SMS marketing | No | SMTP or API | [Developers](https://developers.brevo.com/) | alpha | low |
| Mailchimp | Newsletters | No | Export families as a list (CSV or API); school-os does not send newsletters through it | [Developer](https://mailchimp.com/developer/) | later | medium |
| Cloudflare Email Service | Email sending (beta) and routing | No | SMTP | background note §7 | alpha | low |

### Forms and e-signature

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google Forms | Forms; the pilot school's climate survey | No | `documents` module replaces most forms; Forms API to read responses if needed | [Forms API](https://developers.google.com/forms/api/guides) | later | medium |
| Jotform | Online forms | No | Webhooks or automation app into the school-os API | [API](https://api.jotform.com/docs/) | later | low |
| Documenso | E-signature | Yes (AGPL-3.0) | API and webhooks for permission slips; self-hostable next to school-os | [Public API](https://docs.documenso.com/developers/public-api), [source](https://github.com/documenso/documenso) | 1.0 | high (fits the open-source stack) |
| DocuSign | E-signature | No | eSignature REST API | [API](https://developers.docusign.com/docs/esign-rest-api/) | later | medium |
| Dropbox Sign (HelloSign) | E-signature | No | API | [API](https://developers.hellosign.com/) | later | low |

### Device management and student safety

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Google Admin (Chromebooks) | Chromebook and account management | No | Directory sync (beta); device list through Admin SDK later | [Chrome OS devices](https://developers.google.com/admin-sdk/directory/reference/rest/v1/chromeosdevices) | later | high (pilot school) |
| GoGuardian | Web filtering and classroom control | No | Clever, ClassLink or OneRoster ([GoGuardian](https://docs.goguardian.com/products/org-management/clever-classlink-sync)) | none public | beta (OneRoster) | medium |
| Securly | Filtering and safety | No | OneRoster sync ([Securly](https://learn.securly.com/public?article=4264ffc8-4e56-42f9-9fef-3f62f98e5fe2)) | none public | beta (OneRoster) | medium |
| Lightspeed Systems | Filtering and analytics | No | OneRoster import ([Lightspeed](https://help.lightspeedsystems.com/s/article/Rostering)) | none public | beta (OneRoster) | medium |
| Apple School Manager, Jamf, Intune | iPad and Windows management | No | They read SFTP CSV or OneRoster (unverified for each) | not checked | later | low |

### Library

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Follett Destiny | School library system | No | Patron CSV import; Destiny Open APIs (REST) ([Destiny help](https://destinyhelp240prod.follettsoftware.com/Content/d_API.htm)) | Destiny Open APIs | later | medium |
| Koha | Open-source library system | Yes | Patron CSV import; REST API | [Web services](https://koha-community.org/manual/latest/en/html/webservices.html) | later | low |

### Cafeteria and lunch

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| MealTime | Meal accounts and point of sale | No | Nightly student text-file import ([MealTime guide](https://mealtimeclm.freshdesk.com/support/solutions/articles/60001645272-mealtime-s-transition-guide)) | none public | later (CSV) | low |
| LINQ Nutrition | Nutrition and meal payments | No | SIS integration (method unverified) ([LINQ](https://www.linq.com/solutions/integrations/sis-integration/), fetch blocked) | not public | later | low |
| `cafeteria` module | school-os's own lunch orders | Yes | built in | — | later | low |

### Transportation

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Transfinder (Routefinder PLUS) | Bus routing | No | Student CSV export; it advertises SIS integration ([Transfinder](https://www.transfinder.com/solutions/Routefinder_PLUS)) | not public | later | low |
| Tyler Traversa, Edulog | Bus routing | No | Student CSV export (unverified formats) | not checked | later | low |

### Visitor management

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Raptor | Visitor, volunteer and emergency management | No | Through Clever ([Clever setup guide](https://support.clever.com/s/articles/000001570?language=en_US)) or CSV of students, guardians and custody notes (unverified fields) | not public | beta (via Clever) | medium |

### Websites and CMS

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| The pilot school's Astro site | Public website | Yes (the pilot school's) | Public iCal feed; link to the admissions form; later read public data through the API | — | beta | high (pilot school) |
| WordPress | Common school CMS | Yes | iCal feed plugin; embed; REST API for posts if needed | [REST API](https://developer.wordpress.org/rest-api/) | beta (iCal) | medium |
| Finalsite | Private-school websites and enrollment | No | iCal; Finalsite has a constituent API ([Finalsite API](https://www.finalsite.com/api/index.cfm), fetch blocked) | yes (scope unverified) | later | medium |

### Automation hubs

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| n8n | Workflow automation, self-hostable | Yes (fair-code licence, unverified whether OSI-approved) | A school-os community node over the REST API and webhooks | [Node docs](https://docs.n8n.io/integrations/creating-nodes/overview/), [community nodes](https://docs.n8n.io/integrations/community-nodes/) | 1.0 | high |
| Zapier | Hosted automation, largest app list | No | A Zapier app (triggers from webhooks, actions on the API) | [Platform](https://docs.zapier.com/platform/home) | later | high |
| Make | Hosted automation | No | A Make custom app | [Custom apps](https://developers.make.com/custom-apps-documentation) | later | medium |
| Activepieces | Automation, self-hostable | Yes (MIT core, unverified) | A piece | [Build pieces](https://www.activepieces.com/docs/build-pieces/building-pieces/start-building) | later | low |

### Analytics and BI

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Metabase | Dashboards on a database | Yes | Read-only database user per school, or the REST API | [API](https://www.metabase.com/docs/latest/api) | later | medium |
| Looker Studio | Google's free dashboards | No | Google Sheets export, or a community connector over the API | [Connectors](https://developers.google.com/looker-studio/connector) | later | low |
| Google Sheets / Excel | Ad-hoc reports | No | CSV export | — | pilot | high |

### AI assistants

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Any MCP client (Claude, ChatGPT, Copilot, local models) | AI assistants that call tools | mixed | MCP server over the public API, acting with the user's permissions ([#30](https://github.com/Today20092/school-os/issues/30)) | [MCP spec](https://modelcontextprotocol.io/specification) | 1.0 | high |

### Backups and object storage

| Product | What it does | OSS | Route | Public API | Stage | Priority |
|---|---|---|---|---|---|---|
| Amazon S3 | Object storage | No | S3 API | [S3 API](https://docs.aws.amazon.com/AmazonS3/latest/API/Welcome.html) | pilot | medium |
| Cloudflare R2 | Object storage, no egress fees | No | S3 API | [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/) | pilot | high (the pilot school uses Cloudflare) |
| Backblaze B2 | Cheap object storage | No | S3 API | [S3-compatible API](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api) | pilot | medium |
| MinIO / Garage | Self-hosted S3 | Yes | S3 API | not checked | pilot | low |

### Student information systems a school leaves

Migration in is [#22](https://github.com/Today20092/school-os/issues/22) and [#17](https://github.com/Today20092/school-os/issues/17). Listed so the catalogue is complete.

| Product | Route | Priority |
|---|---|---|
| School Pro | Vendor export, format unknown | high (pilot school) |
| Google Classroom | Classroom API or Takeout | high (pilot school) |
| Canvas, Moodle | Common Cartridge, QTI, Canvas API | medium |
| Gibbon, OpenSIS, FACTS SIS, Blackbaud, Veracross, PowerSchool, Rediker | OneRoster CSV where offered, else CSV | medium |

## Not verified

- Market share claims ("most common", "very common") for QuickBooks Online and FACTS among US private schools: no primary survey read.
- Whether Clever and ClassLink accept a OneRoster feed from a small, unlisted SIS without a partner agreement. Clever documents OneRoster SFTP files; the partner terms were not read.
- Whether Clever or ClassLink can add school-os as an OIDC sign-in app.
- FACTS: no US public API docs. Blackbaud: no tuition endpoints found in SKY API.
- Ravenna (formerly SSS) and Clarity export formats; LINQ, MealTime-with-Heartland, Transfinder, Traversa and Edulog import formats.
- LTI versions for Edpuzzle and Book Creator; Quizlet's LTI withdrawal is reported only by a university page.
- ParentSquare's accepted roster formats; ClassDojo's formats.
- Payroll partner API terms (Paychex, ADP, Gusto, Rippling).
- n8n and Activepieces licence details.
- Which of Paychex or ADP the pilot school uses, and whether the pilot school uses IXL and MAP today (seen only in Drive file names, per the pilot school's tools map).
- Pages marked "fetch blocked" were seen only as search results from the vendor's own site.

## Tracking

The issues for high-priority products and surfaces (#33 to #56) are listed in the tracking issue [#57](https://github.com/Today20092/school-os/issues/57) "Integrations catalogue" (label `integration`), a sub-issue of the map [#1](https://github.com/Today20092/school-os/issues/1).
