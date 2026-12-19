# Opening every shared file in the app, and storing it small

Date: 2026-12-19

Question: how can anyone open any file a school shares (PDF, Word, PowerPoint, Excel, photo, video) inside school-os on a phone, while the school's S3 or R2 bill stays near zero?

Feeds [#623](https://github.com/Today20092/school-os/issues/623) (private file storage and preview safeguards), and through it [#629](https://github.com/Today20092/school-os/issues/629) (upload and retrieve files safely) and [#630](https://github.com/Today20092/school-os/issues/630) (previews and storage use). This note records measurements and a recommendation. Decisions go on the issues.

## Short answer

- **Today only photos open inside the app (in Staff Hub), and half the corpus is refused.** Word, PowerPoint and Excel are refused by type; a 30-second phone video is refused because it is over the 10 MB limit. PDFs open in the browser's own tab. Everything accepted is stored exactly as uploaded.
- **Three throwaway prototypes all opened 8 of 8 files in the app, and stored 10x to 35x less.** The best (C, "lean store") stored 5.12 MB of the 178.04 MB uploaded (today's rules store 41.42 MB of the half they accept). Of C's 34.7x, compression alone gives about 20.7x; the rest is storing the worksheet and reading once instead of five times, so the total depends on how often a school re-sends the same file.
- **Three things make almost all the saving, and all three are small server jobs:** store a file once however many classes it goes to (42% of C's saving), shrink video to 720p (36%), and shrink the photos inside Word, PowerPoint and PDF files while keeping them normal editable files (21%). Shrinking plain photos matters little by comparison (1%).
- **Viewing does not need a conversion server.** Viewers that run in the reader's browser (pdf.js, docx-preview, a PPTX renderer, a plain table for spreadsheets) opened every file. A LibreOffice server (prototype A) gives truer pages but its container image is 2.4 GB on disk and converting the slide deck took about 9 s on a 32-thread PC. Its memory use was not measured, so whether it fits the 2 GB server budget of `pnpm load` is open.
- **Recommendation:** C's storage rules as a background job on the server, the in-browser viewers in a sandboxed frame, and "keep full-size originals" as a school setting. See [Recommendation](#recommendation).

## Could not verify

- **Real phones.** Every "first view" time comes from desktop Edge with the iPhone 13 profile and a slowed network and CPU. No iPhone, Safari or mid-range Android was tested. Battery use was not measured.
- **Real classroom video.** The test clip is 30 seconds of *Big Buck Bunny*, an animation. Animation compresses far better than shaky, noisy phone footage, so the video saving (64 MB to 2.7 MB in C) is optimistic.
- **Microsoft Office opening the shrunk files.** LibreOffice, the in-browser viewers and python-docx/python-pptx/openpyxl/pypdf open them with the same page and slide counts. Word and PowerPoint are not installed here.
- **Arabic documents.** The corpus has none. Prototype B and A checked Arabic by eye on extra samples: docx-preview and LibreOffice shape it correctly; the PPTX renderer puts right-to-left table columns in the wrong order; one PPTX viewer (pptxviewjs) breaks Arabic into separate letters.
- **Server memory.** Peak RAM of the converters was not measured. Times come from a 32-thread PC.
- **Complex documents.** The corpus slides and worksheet have simple layouts, so viewer fidelity on busy decks (animations, charts, SmartArt) is unknown.

## How it was measured

`pnpm bench:files` runs [scripts/bench-files/run.ts](../../scripts/bench-files/run.ts). It feeds every corpus file to a pipeline, plus four more copies each of the worksheet and the reading (the same file sent to five classes), and reports bytes stored (counting each stored key once), bytes a reader downloads before seeing the first page or frame, whether the file opens in the app, and processing time. [baseline.ts](../../scripts/bench-files/baseline.ts) is today's rule set, imported from `apps/server/src/storage.ts`.

The corpus is built by `uv run scripts/bench-files/corpus.py` and is not committed:

| File | MB | What it stands for |
|---|---|---|
| photo-12mp.jpg | 2.52 | A 12 MP phone photo (CC0, Wikimedia Commons) |
| screenshot-phone.png | 0.20 | A phone screenshot of a web page |
| worksheet.docx | 10.78 | A worksheet with two full-size phone photos pasted in |
| lesson-slides.pptx | 18.41 | 12 slides, 8 with full-size photos |
| gradebook.xlsx | 0.01 | 30 students by 40 assignments |
| scanned-letter.pdf | 2.42 | 3 pages scanned at 300 dpi in colour |
| reading-text.pdf | 7.26 | 5 pages of text with one large photo |
| video-1080p-30s.mp4 | 64.31 | 30 s of 1080p H.264 at 17 Mb/s, a phone's bitrate |

Quality was checked for every lossy output with SSIM (1.0 is identical). Photos and video were compared at the size they are stored, documents by rendering each page or the first screen before and after. The bar was 0.95.

I re-ran prototype C from its pushed commit in a clean checkout: same 5.12 MB, 34.7x, 8/8, and every fidelity check passed.

## Results

| | Today | A: server converts | B: device does it | C: lean store |
|---|---|---|---|---|
| Stored, MB (of 178.04 uploaded) | 41.42, 4 files refused | 10.15 without originals; 82.45 keeping Office originals; 188.19 keeping all | 17.66 | **5.12** |
| Smaller by | 1.0x | 17.5x without originals | 10.1x | **34.7x** (about 20.7x without the repeats) |
| Opens in the app | 2 of 8 (photo, screenshot, in Staff Hub) | 8 of 8 | 8 of 8 | 8 of 8 |
| Same file stored once | No | No | No | Yes |
| What runs on the server | Nothing | LibreOffice in Gotenberg (2.4 GB image), ffmpeg, sharp, qpdf | Nothing | sharp, ffmpeg, MuPDF, a zip library |
| Office viewer | None | pdf.js on a converted PDF, true pages | docx-preview, pptx-renderer, SheetJS | docx-preview, pptx-renderer, read-excel-file |

Per file, stored MB and quality:

| File | Original | A (no originals) | B | C | Quality, C |
|---|---|---|---|---|---|
| photo-12mp.jpg | 2.52 | 0.47 AVIF | 0.61 WebP | 0.21 AVIF | SSIM 0.967 |
| screenshot-phone.png | 0.20 | 0.07 | 0.14 | 0.06 | 0.998 |
| worksheet.docx | 10.78 | 0.21 (PDF) | 1.13 | 0.53 | first screen 0.989 |
| lesson-slides.pptx | 18.41 | 0.82 (PDF) | 2.02 | 0.94 | first screen 0.992 |
| gradebook.xlsx | 0.01 | 0.02 | 0.01 | 0.01 | unchanged |
| scanned-letter.pdf | 2.42 | 0.60 | 0.75 | 0.48 | pages 0.990 |
| reading-text.pdf | 7.26 | 0.33 | 0.37 | 0.22 | pages 0.998 to 1.000 |
| video-1080p-30s.mp4 | 64.31 | 5.50 | 6.66 | 2.68 | 0.974 |

First view on a slowed "phone" profile was 0.3 to 5.6 seconds across the prototypes. The prototypes used slightly different network profiles and counted first-view bytes differently (A leaves out viewer code and counts a video's poster frame; B counts the whole file plus viewer code; C counts viewer code plus the video buffered at the first frame), so compare times within one prototype, not across them. Within B and C, PowerPoint and Word were slowest (2.9 to 5.6 s), because the viewer code and the whole file load first; PDFs took 1.2 to 3.6 s and video 0.3 to 1.5 s.

Details, settings and screenshots: [prototype A](../../prototypes/file-viewing/a/README.md), [prototype B](../../prototypes/file-viewing/b/README.md), [prototype C](../../prototypes/file-viewing/c/README.md).

### What each prototype taught

- **A, server converts.** Turning every Office file into a PDF gives one viewer for everything and the truest pages, Arabic included (with Arabic fonts installed). But keeping the Office original next to the PDF stores more than today, and dropping it means a teacher can no longer download an editable deck. The converter is the heaviest part of the system.
- **B, device does it.** The phone can shrink photos and video before upload with no new server, using the browser's own encoder and mediabunny (the useful part of [VERT](https://github.com/VERT-sh/VERT)). It saves upload time on slow connections. But a modified app can upload anything, so the server must check and shrink anyway, and encoding video on a mid-range phone may take minutes for a long clip. VERT's document conversion (pandoc in WebAssembly) reflows documents and loses their layout, so it does not help viewing.
- **C, lean store.** One stored copy per file, named by its content, and shrinking the photos *inside* documents, beat converting them. The shrunk Word and PowerPoint files stay normal editable files, so nothing needs a second copy.

### Ideas tried and dropped

- **AV1 video**: about 25% smaller than H.264, but iPhones before the 15 Pro cannot play it.
- **WebP for photos**: 25% (A, 573 against 459 KB) to 140% (C, 493 against 206 KB) larger than AVIF at the same quality bar. AVIF needs iOS 16 or later.
- **AVIF encoding in the browser**: Edge returned PNG instead.
- **Linearised PDFs**: no gain with pdf.js range requests.
- **Office images at 75 dpi**: slide quality fell below the bar (0.943).
- **pptxviewjs**: breaks Arabic.
- **SheetJS `sheet_to_html`**: puts untrusted cell content into HTML.

### Newer formats: H.265, AV1 and JPEG XL

Measured after the prototypes, on the same corpus and the same PC (ffmpeg 8 with x264 and x265, ImageMagick with libjxl 0.13). Browser support is from [caniuse](https://caniuse.com), read 2026-12-19.

**Video, the 30-second clip at 720p:**

| Encoding | MB | SSIM | Encode time |
|---|---|---|---|
| H.264, CRF 30, medium (prototype C) | 2.65 | 0.972 | 4 s |
| H.265, CRF 30, medium | 2.25 | 0.974 | 8 s |
| H.265, CRF 32, slow | 1.97 | 0.970 | 17 s |
| AV1, CRF 50 (prototype C) | 2.05 | 0.981 | 13 s |

- **CRF does most of the work.** Constant-quality encoding at 720p takes the 64.31 MB clip to 2.65 MB (24x). A newer codec saves another 15 to 25% on top.
- **AV1 cannot play on older Apple devices.** Safari plays AV1 only on devices with an AV1 hardware decoder: iPhone 15 Pro and newer, M3 Macs and newer. Chrome, Firefox, Edge, Samsung Internet and Android decode it in software.
- **Decoding AV1 in the page is possible but not worth it.** A WebAssembly AV1 decoder could draw frames on older iPhones, but it would drain battery on the slowest devices and lose the platform player: full screen, picture-in-picture, AirPlay, captions, lock-screen controls and audio sync. Storing an H.264 copy beside the AV1 one costs more than AV1 saves.
- **H.265** plays on iPhones and on most recent Android phones and PCs, but not in every browser; this note did not check which.

**Photos, the 12 MP photo at 2048 px:**

| Format | KB | SSIM |
|---|---|---|
| AVIF (prototype C) | 206 | 0.967 |
| JPEG XL, quality 70 | 424 | 0.952 |
| JPEG XL, quality 60 | 339 | 0.935 |

- **AVIF stays the format people see.** JPEG XL was twice the size at lower SSIM (SSIM may favour AVIF's smoothing). JPEG XL also does not show in Edge or Samsung Internet; it shows in Chrome 155+, Firefox 158+ and Safari 17+ (still images).
- **JPEG XL fits kept originals.** It can repack a JPEG without changing any pixel and rebuild the exact original file on download. The JPEG committee confirms the exact restore ([jpeg.org](https://jpeg.org/jpegxl/)), and the format's community site claims an average 20% saving ([jpegxl.info](https://jpegxl.info/)); not measured here, because ImageMagick re-encodes pixels instead (the 2.52 MB photo became 7.07 MB) and `cjxl`, which does the lossless repack, is not installed.

## Recommendation

1. **Shrink on the server, in a background job after upload** (the job worker from #123). Name each stored file by the SHA-256 of its content, inside its school's own key space (ADR 0004), so dedup never crosses schools, and keep a map from the upload's hash, so the same file sent to five classes is stored once. Encode photos as AVIF at up to 2048 px, video as H.264 720p at constant quality (CRF), and the images inside DOCX, PPTX and PDF files at up to 1600 px. Keep a file as uploaded when it does not parse or does not get smaller. Skip signed PDFs, because rewriting them breaks the signature.
2. **Make "keep full-size originals" a school setting.** Whether a school pays to keep print-quality photos and full-resolution video is its choice ([The school decides its own rules](../principles.md#the-school-decides-its-own-rules)). Suggested default: off, since storage cost is the aim and shrunk documents stay editable. The owner should confirm this default. When a school keeps originals, store JPEG originals as lossless JPEG XL and give back the exact JPEG on download.
3. **Switch video to AV1 when the school's devices can play it.** Have the app count, without identifying anyone, how many signed-in devices report smooth AV1 playback (the Media Capabilities API). When nearly all can, encode new video as AV1 and re-encode old video in the background. Until then, H.264.
4. **Run the shrinking jobs on the school's mini PC** ([#482](https://github.com/Today20092/school-os/issues/482)) when the school has one: it takes jobs from the queue, so heavy encoding stays off the app server and can use slower settings that make smaller files. While it is off, files stay as uploaded and still open.
5. **Open files with viewers that run in the browser**: pdf.js for PDFs, docx-preview for Word, the PPTX renderer for slides, a plain table for spreadsheets, and the browser's own image and video players. Run them in a sandboxed frame on a separate origin with a strict content security policy, so a hostile document cannot reach the app. Add a LibreOffice conversion add-on later only if the pilot finds decks the browser viewer gets wrong.
6. **Shrink on the device later, as an extra.** It saves upload time on slow connections, mostly for video, but the server stays the one that checks and shrinks.
7. **Show Google Docs and Drive links with Google's own preview.** They cost no storage. This needs no Google API; the copy-per-student work stays in [#39](https://github.com/Today20092/school-os/issues/39).

### Cost

R2 charges $0.015 per GB-month for standard storage today, rising to $0.0185 for new subscriptions from 1 January 2027 and for existing ones from 15 March 2027; infrequent access is $0.01, and downloads are free ([R2 pricing](https://developers.cloudflare.com/r2/pricing/), read 2026-12-19). At $0.0185, a school that keeps 1 TB of uploads pays about $18.50 a month (and today's rules would refuse much of it); at 20x smaller, under $1.

## Before building

- **Security.** sharp (libvips), ffmpeg and MuPDF parse untrusted files. Run them in a sandbox with time, memory and output-size limits, and limit how much a zip may expand. None of the prototypes did.
- **Accessibility.** Every prototype drew pages on a canvas with no text layer, page controls or keyboard support. The real viewer needs pdf.js's text layer, keyboard paging and zoom, and captions for video.
- **Offline and privacy.** Nothing was cached. The viewer code can join the service worker's static cache. Files cannot: file responses are `private, no-store` and stay out of every cache ([Privacy rules](../privacy.md)), so offline viewing of files needs its own privacy decision (see the session-scoped cache in #451).
- **Access.** Dedup shares one stored object between records, so every read must still check that this person may see this record now, and a stored copy must be deleted only when no record points to it. Reads must not rely on long-lived URLs, so access ends when membership ends.
- **Not covered here.** #623 also asks for evidence on large and abandoned transfers, virus scanning, restore from backup and access after membership loss. This note does not measure them.
- **Licences.** All GPL-compatible: MuPDF is AGPL-3.0, ffmpeg with x264 is GPL, LibreOffice MPL-2.0, mediabunny MPL-2.0, pdf.js, docx-preview, the PPTX renderer and sharp Apache-2.0, libvips LGPL-3.0.

## Next measurement

Run the same harness on real devices (an iPhone with Safari, a mid-range Android), with real classroom phone video, Arabic Word and PowerPoint files, and a busy slide deck, and measure the server's peak memory on a 2 GB machine.
