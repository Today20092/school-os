# Can school-os embed the ArtCraft apps?

Checked 2026-12-24. Question: can teachers and staff edit documents, spreadsheets and slides inside school-os with the free, open-source [ArtCraft](https://github.com/storytold) apps, so a school does not need paid office software?

Feeds [#1014](https://github.com/Today20092/school-os/issues/1014). This note recommends; the decision goes on the issue.

## Short answer

- **Yes, it is possible, and free.** Each app has a web build made of static files. WordCraft, GridCraft and DeckCraft document a bridge that lets the page around them send a file in and take the saved file back.
- **Not yet for students or families.** The three office apps are alpha, and their web builds have open problems with Arabic, screen readers and download size.
- **Keep it on the roadmap under Later.** Finish file storage ([#629](https://github.com/Today20092/school-os/issues/629)) first, then run the trial below with WordCraft. If it passes, offer "Edit in browser" to staff on computers as a school setting that is off by default.

## Could not verify

- **Nothing was run.** This comes from the apps' source, hosting guides, release files and issue lists. No app was opened in a browser, a Chromebook, a phone or a screen reader.
- **The bug reports.** They are users' reports. We did not reproduce them.
- **File fidelity.** No Word, Excel or PowerPoint file was opened and saved.
- **Readiness figures** are the makers' own estimates.

## The apps

Compressed size is the web build's release zip on 2026-12-24. "Bridge documented" means the app's hosting guide on its main branch describes `?host=parent`.

| App | Used for | Version | Compressed size | Bridge documented | Makers' readiness estimate |
|---|---|---|---|---|---|
| [WordCraft](https://github.com/storytold/wordcraft) | Documents | 0.22.0 | 46 MB | Yes | about 60% |
| [GridCraft](https://github.com/storytold/gridcraft) | Spreadsheets | 0.20.0 | 14 MB | Yes | about 50% |
| [DeckCraft](https://github.com/storytold/deckcraft) | Slides | 0.20.0 | 14 MB | Yes | about 55% |
| [PdfCraft](https://github.com/storytold/pdfcraft) | PDFs | 0.23.2 | 49 MB | Yes | not checked |
| [FigCraft](https://github.com/storytold/figcraft) | Interface design | 0.21.0 | 15 MB | Yes | not checked |
| [FilmCraft](https://github.com/storytold/filmcraft) | Video | 0.21.1 | 24 MB | Yes | not checked |
| [LightCraft](https://github.com/storytold/lightcraft) | Photo library | 0.23.0 | 92 MB | Yes | not checked |
| [VectorCraft](https://github.com/storytold/vectorcraft) | Drawing | 0.27.0 | 92 MB | No, but the source has a `host.rs` | not checked |
| [DesignCraft](https://github.com/storytold/designcraft) | Page layout, flyers | 0.23.0 | 51 MB | No | not checked |
| [PhotoCraft](https://github.com/storytold/photocraft) | Photo editing | 0.24.6 | 35 MB | No | not checked |

WordCraft's hosting guide says its download is about 5 MB compressed. The 0.22.0 release file is 133 MB, or 46 MB zipped, so go by the file.

**Licence.** The code is MIT or Apache-2.0, our choice, which fits our AGPL-3.0. We must ship the licence and notice files. The ArtCraft name and logo are trademarks outside that licence ([brand terms](https://github.com/storytold/wordcraft/blob/main/docs/brand/LICENSE-brand.txt)): do not use them in our branding or marketing, and a modified build must drop them.

## How it would connect

The page opens the editor in a frame with `?host=parent`. The two sides exchange messages ([WordCraft's guide](https://github.com/storytold/wordcraft/blob/main/packaging/web/README.md)); the other apps use their own prefix.

| Message | Direction | Meaning |
|---|---|---|
| `wordcraft:ready` | editor to page | Send the file now |
| `wordcraft:open` | page to editor | File name and bytes |
| `wordcraft:save` | editor to page | File name and bytes to store |
| `wordcraft:dirty` | editor to page | Unsaved changes appeared or went away |
| `wordcraft:failed` | editor to page | The editor could not start |

An unofficial [Nextcloud add-on](https://github.com/ManuelDell/artcraft-office-nextcloud) already connects WordCraft, GridCraft, DeckCraft and PdfCraft to stored files. It uses this bridge for GridCraft and PdfCraft.

What school-os would add:

- **Server:** check permission on open and again on save, and store each save as a new version. Never overwrite the original.
- **Overlapping edits:** the bridge passes whole files, so there is no live co-editing. Refuse or warn when the file changed since it was opened.
- **Exports:** the editor also sends PDF and other exports as `save` messages, so the page must not store one over the document.
- **Leaving:** the page must warn about unsaved changes, because the editor leaves that to it.
- **Limits:** uploads are capped at 10 MB and Office files are refused today. See [File viewing and storage](2026-12-19-file-viewing-and-storage.md).

### Security

That earlier note says untrusted files should open in a frame on a separate origin. The ArtCraft bridge only answers a page on its own origin. Both can hold if a small relay page sits on the editors' origin, frames the editor there, and passes messages to school-os after checking the sender. This is a design idea and has not been tested.

The editors' origin needs its own content security policy that allows WebAssembly and framing by school-os. The app's own policy (`frame-ancestors 'none'`, no WebAssembly) can stay strict, apart from allowing that one frame source.

## What is in the way

- **Arabic.** Users report [disconnected letters in GridCraft](https://github.com/storytold/gridcraft/issues/5340) and [boxes instead of Arabic in DeckCraft](https://github.com/storytold/deckcraft/issues/2934), both in web build 0.20. WordCraft handles Arabic text but has [open right-to-left work](https://github.com/storytold/wordcraft/issues/66).
- **Accessibility.** WordCraft's web build draws on a canvas, and [screen readers cannot read the document](https://github.com/storytold/wordcraft/issues/10970). The report says GridCraft and DeckCraft draw the same way.
- **Phones and tablets.** There are open reports about the on-screen keyboard in [GridCraft](https://github.com/storytold/gridcraft/issues/5097) and [WordCraft](https://github.com/storytold/wordcraft/issues/6001).
- **Speed of change.** The office apps' repositories date from October 2026 and publish nightly builds. Pin a version and test each upgrade.

## Compared with Google Docs

Google Docs costs eligible schools nothing and has live co-editing. [features.md](../features.md) already says we link to it. Embedding ArtCraft is for schools that do not want Google, or want files kept on their own server.

## Trial

The steps and pass conditions are on [#1014](https://github.com/Today20092/school-os/issues/1014). Start with WordCraft, with fake files only. Decide build, wait or drop for each app, and record the result here. Before the trial, check the releases again: these apps change weekly.
