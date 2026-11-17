# StudyFlow — Personal Study Organizer

StudyFlow is a browser-based study organizer for managing academic subjects, lectures, grades, and study progress. The interface is primarily in Arabic and uses a right-to-left layout.

## Features

- Organize a personal list of academic subjects
- Add and manage theory and practical lectures
- Track lecture study status and subject progress
- Record and update grades
- Attach files to lectures and subject/course records
- Import lecture files automatically from a linked local `StudyFlow Inbox` folder on Chrome/Edge desktop, mapped by subject, source, type, and lecture IDs; create folders only for enabled lecture sections and maintain folders 1–15 in each enabled section. On the first import after this update, the linked Inbox contents are cleared once and rebuilt; subsequent imports preserve source files
- Manage enabled lecture sections, Telegram folder linking/synchronization, and database backup/restore from the Settings page
- Export and restore a complete local database backup, including stored file contents
- View overall and per-subject progress summaries
- Export supported records to PDF
- Store data locally in the browser using IndexedDB (schema version 9)
- Timo selects relevant records per question, resolves ordinal lecture references, and includes a bounded recent conversation context
- Timo supports confirmed batches of 2–5 allow-listed actions and keeps a bounded local activity log
- Extract selectable text from attached PDF, TXT, Markdown, CSV, JSON, and XML lecture files on demand; extracted text is cached separately from originals
- Review local storage estimates, largest attachments, possible duplicate candidates, and persistent-storage status from Settings
- Export and restore extracted document text as part of complete database backups
- Responsive dashboard with subject navigation and forms

## Tech Stack

- HTML5
- CSS3
- Vanilla JavaScript using ES modules
- IndexedDB for browser-side data storage
- PDF-Lib for PDF export
- Web App Manifest and service-worker-related assets

## Development checks

- Run `npm test` with Node.js 22 or newer to execute the context and memory tests.
- PDF text extraction loads PDF.js from a CDN on first use; scanned PDFs need OCR, which is not currently included.
- The Cloudflare Worker source and deployment settings are managed outside this repository and are not included here.

## Getting Started

1. Clone or download this repository.
2. Open the project through a local development server (recommended because the app uses JavaScript modules and browser APIs).
3. Open the app's `index.html` through that server.
4. Add your subjects, lectures, grades, and related files.

> Note: StudyFlow stores its data in the browser on the device where it is used. It does not currently provide account-based cloud synchronization. Clearing browser storage or changing browsers/devices may make locally stored data unavailable, so export or back up important information.

## Project Structure

- `index.html` — application shell, navigation, and main interface
- `css/` — stylesheets
- `js/app.js` — application UI and interaction logic
- `js/storage.js` — local database operations
- `js/ai/ai-client.js` — AI request and response validation
- `js/ai/context-manager.js` — question-aware context selection
- `js/ai/memory-manager.js` — bounded local chat history and conversation context
- `js/ai/document-manager.js` — on-demand file extraction and local text retrieval
- `js/ai/pdf-extractor.js` — PDF.js text extraction
- `js/ai/storage-manager.js` — browser storage diagnostics
- `js/ai/activity-manager.js` — local action activity history
- `telegram-sync/` — optional local Telegram connector with full-history first scan, Gemini classification, duplicate checks, and browser-to-IndexedDB import
- `js/backup.js` — complete database backup and restore
- `js/progress.js` — progress calculations and lecture status helpers
- `js/navigation.js` — in-app navigation
- `js/validation.js` — form validation
- `js/vendor/pdf-lib.min.js` — PDF generation library

## Author

**Ghadeer Debo** — [GitHub](https://github.com/ghadeer351)


## Optional local Telegram account sync

The `telegram-sync/` companion is separate from the existing StudyFlow Inbox folder importer. It runs on the user's computer and binds only to loopback. On first activation it scans the full accessible history of selected groups; later runs use saved per-group cursors. When StudyFlow is open, its browser integration sends queued PDF/text documents through the existing Gemini Worker, matches them against the current subjects and enabled sections, adds confident matches to IndexedDB, and routes uncertain items to a local review queue. See [telegram-sync/README.md](telegram-sync/README.md) for setup and current format limitations.
