# StudyFlow — Personal Study Organizer

StudyFlow is a browser-based study organizer for managing academic subjects, lectures, grades, appointments, and study progress. The interface is primarily in Arabic and uses a right-to-left layout.

## Features

- Organize academic subjects and their theory/practical lectures.
- Track lecture study status and subject progress.
- Record and update grades and exam appointments.
- Attach files to lectures and subject/course records.
- Import lecture files from a linked local `StudyFlow Inbox` folder on Chrome or Edge desktop.
- Manage lecture sections and local folder importing from Settings.
- Export and restore a complete local database backup, including stored file contents.
- View overall and per-subject progress summaries.
- Analyze exam risk and the study pressure between consecutive exams using subject difficulty and lecture status.
- Generate an automatic daily study plan, with editable daily study-hour capacity, manual lecture-to-day assignment, and dedicated plans between consecutive exams.
- Configure subject difficulty and average lecture duration, plus the daily study-hour target.
- Export supported records to PDF.
- Store data locally in the browser using IndexedDB.
- Review local storage estimates and attachment sizes.
- Responsive dashboard with subject navigation and forms.

## Tech Stack

- HTML5 and CSS3
- Vanilla JavaScript using ES modules
- IndexedDB for browser-side data storage
- PDF-Lib for PDF export
- Web App Manifest

## Development checks

Run `npm test` with Node.js 22 or newer.

## Getting Started

1. Clone or download this repository.
2. Open the project through a local development server (recommended because the app uses JavaScript modules and browser APIs).
3. Open the app's `index.html` through that server.
4. Add your subjects, lectures, grades, and related files.

> StudyFlow stores data in the browser on the device where it is used. It does not currently provide account-based cloud synchronization. Export or back up important information before clearing browser storage or changing browsers/devices.

## Project Structure

- `index.html` — application shell and navigation
- `css/` — stylesheets
- `js/app.js` — application UI and interaction logic
- `js/storage.js` — local database operations
- `js/storage-manager.js` — browser storage diagnostics
- `js/backup.js` — complete database backup and restore
- `js/importer.js` — local lecture-folder importing
- `js/progress.js` — progress calculations and lecture status helpers
- `js/intelligence.js` — workload estimates, exam-risk analysis, interval analysis, and daily study-plan generation
- `js/navigation.js` — in-app navigation
- `js/validation.js` — form validation
- `js/vendor/pdf-lib.min.js` — PDF generation library

## Author

**Ghadeer Debo** — [GitHub](https://github.com/ghadeer351)
