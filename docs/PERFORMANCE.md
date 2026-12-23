# HR Hub performance changes

## December 23 speed and safety pass

Every page asks for several things at once. Each request used to run as a locking transaction that also saved the session's activity time, so the requests of one page cancelled and retried each other, and every click on a notification or announcement loaded and locked the whole database.

- Page reads run in read-only transactions. They take no locks, never delay someone who is saving, and are tried up to four times after a brief outage. A read that has something to save (an onboarding reminder, or the first annotation of an old document) falls back to the normal transaction.
- The activity time of a session is saved separately, at most once every five minutes. The two-hour idle sign-out is therefore accurate to within about five minutes. The save changes an existing session only, so it cannot bring back one that was signed out.
- Notification clicks and "I have read this" on announcements load and save only that person's rows. They no longer rewrite the shared record, so everyone can open a new announcement at the same moment. Announcement pictures and onboarding plans load only what they need.
- Leave requests and holiday shifts no longer carry a copy of the profile photo. Screens take the photo from the employee list or the staffing data. Lists that only need names use `GET /api/employees?photos=0`, which leaves the field out. Copies stored earlier stay in the database but are not sent.
- Records are compared regardless of field order, because Firestore can return fields in another order than they were saved in.

Measured with synthetic data (94 people, 63 leave requests). The first group runs the real adapter against an in-memory model of Firestore's locks with 30 ms per call; the second is a browser with a 20 Mbit/s, 220 ms connection. Neither is a measurement of the live site.

| Case | Before | After |
| --- | --- | --- |
| Home page, all six requests | 1.6 to 3.7 s | 0.11 to 0.15 s |
| Home page in three tabs | 5.3 to 6.0 s | 0.2 s |
| 30 people opening the home page together | 13 s, 26 of 30 with a failed request | 1.5 s, none failed |
| 30 people opening a new announcement together | 3.8 s median, 9.8 s slowest | 0.4 s |
| Same 30 people, server heap limited to 256 MB | server ran out of memory | all 180 requests answered |
| Leave Approvals / Reports page | 1.6 s, 2.5 MB | 0.6 s, 25 KB or less |
| HR dashboard after sign-in | 3.7 s, 2.6 MB | 3.2 s, 1.6 MB |

Not changed: the HR dashboard, Employees and holiday pages still receive every profile photo once, and leave history is not paginated.

## October 22 performance pass

The first pass removed unnecessary metadata writes and reduced page-read collection counts. This pass addresses repeated dashboard requests, document bytes, historical records during saves and uncompressed downloads.

- Personal dashboard core data now loads through one authenticated endpoint instead of four requests. Administration core data uses one endpoint instead of three. Documents and staffing detail load after the useful summary.
- Both endpoints reuse the existing data selectors. My Workspace remains restricted to the current employee, including when that employee is an administrator. The administration endpoint requires current administrator permissions.
- Identical in-flight JSON requests share one network call. Dashboard responses alone are retained for five seconds in bounded memory. Writes, manual refresh, focus and visibility changes clear the cache. Authentication changes reset its identity and discard late responses from the former session. HR responses and credentials are never persisted by this cache.
- Document lists fetch metadata rather than inline file contents. The selected file is fetched for preview/download. Legacy records are annotated with availability and MIME fields on a successful read, using merge writes that preserve the original bytes. At most 100 legacy annotations are written per transaction. Legacy file-returning endpoints remain compatible.
- Leave submissions read the current employee's balances and request history. Reviews and cancellations read the selected request and that employee's balances. Ledger, audit and new attachment rows are appended without scanning their history. The metadata serialization barrier and atomic approval/balance checks remain in place.
- Reviewed holiday and document writes load related collections only. Unknown operations retain the broad transaction path. Only loaded rows participate in deletion diffs.
- Onboarding summary counts no longer construct complete plan views or load file/message collections.
- Static text assets are compressed during the build with Brotli and gzip. Request handlers negotiate the encoding and preserve content type, Vary and immutable caching. Large authenticated JSON responses use async gzip when accepted, while retaining private/no-store headers. Small responses avoid compression overhead.
- Authenticated API responses include a numeric Server-Timing duration to help distinguish application processing time from transfer/network delay.

## Verification

- TypeScript and production build: passed.
- Automated suite: 137 tests passed, including dashboard HTTP privacy, current balances, cache invalidation, document ownership, compressed response integrity and encoding negotiation.
- Real persistence-adapter tests verify file-byte preservation, metadata-only queries, scoped leave accounting and retention of unrelated/historical records. A fixture with ten 300 KB documents returns under 5 KB of projected metadata.
- The live site previously returned its main JavaScript uncompressed despite accepting gzip/Brotli. The new build's main JavaScript is 453,099 bytes raw and 130,254 bytes with Brotli (71.3% smaller).

The repeatable local HTTP comparison uses 90 synthetic accounts, temporary file persistence and loopback networking. Each employee loads the same core data using either four separate endpoints or the combined endpoint. The table records completed core dashboard time, not individual API latency.

| Concurrent users | Mode | Requests | Failures | Median dashboard | 95th percentile dashboard |
| --- | --- | --- | --- | --- | --- |
| 3 | separate core requests | 12 | 0 | 52 ms | 65 ms |
| 3 | combined dashboard | 3 | 0 | 26 ms | 29 ms |
| 30 | separate core requests | 120 | 0 | 261 ms | 419 ms |
| 30 | combined dashboard | 30 | 0 | 55 ms | 106 ms |
| 90 | separate core requests | 360 | 0 | 620 ms | 1063 ms |
| 90 | combined dashboard | 90 | 0 | 155 ms | 276 ms |

These are isolated local timings, not Cloud Run/Firestore capacity certification. The adapter tests use a Firestore test double and do not measure real database latency, locking or index configuration. No production employee data or credentials were used. A saved holiday was also confirmed visible to another synthetic employee.

```sh
npm run lint
npm run build
npm test
node --import tsx scripts/check-local-capacity.mjs
```

## Remaining live checks

Measure authenticated dashboard and mutation p50/p95 time, error rates, transaction retries, CPU/memory and cold starts in a separate staging project with synthetic data and the production Firestore schema. Include simultaneous sign-ins, ordinary reads and approvals at 3, 30 and 90 users. Complete the authenticated browser walkthrough for employee/admin controls.

Cloud Run/Firestore locations, minimum instances and scaling limits require cloud access and have not been changed. Keeping a minimum instance can reduce cold starts and affects hosting cost. Duplicate regional build triggers previously failed independently of the serving us-central1 deployment.

Remaining limits include broad reads for unreviewed operations, non-paginated historical views and synchronous bcrypt authentication checks. This release does not promise zero delay or certify a complete 90-person production workload.

References:
- https://googleapis.dev/nodejs/firestore/latest/Query.html
- https://firebase.google.com/docs/firestore/transaction-data-contention
- https://docs.cloud.google.com/run/docs/configuring/min-instances
