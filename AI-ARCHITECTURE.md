# Timo AI architecture

## Current browser-to-model flow

1. `app.js` captures the user's message.
2. The context manager selects the smallest useful subset of StudyFlow records for that request.
3. The memory manager adds a bounded recent conversation window (up to 10 messages).
4. If the question clearly refers to an attached PDF lecture, the PDF extractor can extract selectable text and cache it locally in IndexedDB.
5. `ai-client.js` builds a strict JSON instruction and sends it to the Cloudflare Worker.
6. The Worker forwards the request to Gemini and returns the model response.
7. The browser validates the response and executes only explicitly allow-listed local actions after checking record IDs and arguments.

## Data boundaries

- StudyFlow records and original attachments remain in the browser's IndexedDB.
- Only the selected context, recent conversation window, and relevant extracted document text are sent to the Worker/model.
- The complete IndexedDB database is not sent.
- The Worker URL is public, but its API key must remain in Worker secrets, never in browser JavaScript.
- Chat history and a bounded action activity log are stored locally on this browser. The conversation window is included in a model request; it is not server-side persistent memory.
- Multi-action batches allow 2–5 allow-listed operations after one confirmation. They run sequentially, not transactionally; a later failure can leave earlier operations committed.
- Extracted PDF text is cached locally in a dedicated IndexedDB store. It can be deleted and rebuilt without deleting the original PDF.

## PDF limitations

PDF text extraction uses PDF.js loaded from a CDN on first use. It requires an internet connection to load the parser. Text-based PDFs are supported; scanned/image-only pages require OCR, which is not included here. Extraction is capped to limit memory use and prompt size.

## Storage and backup

- Original attachment blobs remain unchanged.
- Extracted text is stored separately and is included in database backups.
- Storage estimates are browser-reported and approximate. Duplicate candidates based on identical filename and size are not guaranteed byte-identical files.
- No cloud file upload or cross-device synchronization is introduced by this architecture.

## Cloudflare Worker deployment

The Worker source and deployment configuration are not present in this repository. Client-side changes can call the existing endpoint, but Worker code, provider model settings, secrets, rate limiting, and deployment cannot be changed from this repository alone.
