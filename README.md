# হিসাব খাতা — Backend (Node.js + Express + MongoDB)

**MongoDB is the only database.** Firebase is used for **Authentication only**: every request carries a Firebase ID token, the API verifies it with the
Firebase Admin SDK and derives the user id from the verified token (never from the request). No Firestore, no Realtime Database, no Firebase Storage.

## Run locally
```bash
npm install
cp .env.example .env      # MONGODB_URI, Firebase service account, CORS_ORIGINS
npm run dev               # http://localhost:8080   (health check: GET /api/health)
npm test                  # accounting engine + helper tests (no database needed)
```
* **MongoDB Atlas:** create a free cluster + database user, allow your server IP, copy the connection string to `MONGODB_URI`. Indexes are created on start.
  Use Atlas (replica set) so multi-document transactions work; for a plain local `mongod` set `MONGO_USE_TRANSACTIONS=false`.
* **Firebase service account:** Console → Project settings → Service accounts → Generate key. Put it in `.env` as `FIREBASE_SERVICE_ACCOUNT_BASE64`
  (`base64 -w0 serviceAccount.json`). Never commit it.

## Deploy on Render
Push this folder to GitHub → Render → *New Web Service* (reads `render.yaml`) → set `MONGODB_URI`, `FIREBASE_SERVICE_ACCOUNT_BASE64`, `CORS_ORIGINS`
(your Vercel/Netlify URL, comma separated, no trailing slash). Health check path: `/api/health`. Start command: `npm start`. A `Dockerfile` is included for other hosts.
Free Render services sleep when idle (first request is slow).

## Structure
```
src/config   env validation, MongoDB connection + indexes + transaction helper, Firebase Admin
src/middleware  auth (token verification), zod validation
src/lib      groupLedger (accounting engine), personal (balances/filters/budgets), settings schema, recurrence, friends, activity/notifications
src/routes   me, accounts, transactions, categories, debts, planning (budgets/goals/recurring), kitab, groups, friends, notifications, reports, data
tests        accounting + helper unit tests (node:test)
```

## API (all under `/api`, Bearer token required except `/health`)
| Area | Routes |
|---|---|
| Profile / settings | `GET/PATCH /me`, `GET/PUT/DELETE /me/settings`, `/me/session(s)`, `/me/revoke-sessions`, `/me/activity`, `/me/storage`, `/me/feedback`, `DELETE /me` |
| Accounts | `GET/POST /accounts`, `PATCH /accounts/:id`, `POST /accounts/:id/archive|restore`, `POST /accounts/transfer` |
| Transactions | `GET/POST /transactions`, `GET/PATCH/DELETE /transactions/:id` (+`/restore`, `/duplicate`) |
| Custom values ("অন্যান্য") | `GET/POST /categories`, `PATCH/DELETE /categories/:id` |
| Debts, budgets, goals, recurring | `/debts`, `/budgets`, `/goals`, `/recurring` |
| হিসাব কিতাব | `/kitab/overview`, `/kitab/ledgers…`, `/kitab/transactions/:id` |
| Friends | `GET /friends`, `POST /friends/requests`, `POST /friends/requests/:id/accept|reject`, `DELETE /friends/requests/:id`, `DELETE /friends/:userId` |
| Groups | `GET/POST /groups`, `POST /groups/pair`, `POST /groups/join`, `/groups/:id…` (members, requests, transactions, summary, report, activity) |
| Reports / data | `GET /reports/dashboard`, `GET /data/export`, `GET /data/backup`, `POST /data/restore` |
| Notifications | `/notifications`, `POST /notifications/reminder` |

## Group accounting (authoritative on the server — `src/lib/groupLedger.js`)
* Wallet = deposits − withdrawals − wallet expenses + refunds.
* Member net = deposited − withdrawn + paid-from-pocket + settlements paid − (share − refund share) − settlements received (+ admin adjustments). The sum of all nets equals the wallet.
* A *pocket* expense never changes the wallet; it creates a receivable for the payer. Examples from the product spec are covered by tests
  (A deposits 2000 and B spends 2500 → B is owed 500; 1000+1000 deposits, 600+400 spent → wallet 1000).
* Equal / custom / percent splits always sum exactly to the amount (rounding remainder goes to the first participant); the server re-validates every split.
* Writes to a group run inside a MongoDB transaction that first bumps a counter on the group document, so concurrent writers are serialized and wallet / settlement limits cannot be overspent. `clientId` is an idempotency key (duplicate → `409 DUPLICATE`).
* **History is never destroyed.** Edit keeps the previous version in `history`; delete = `voided` with a reason; "delete group" is a soft delete (status `deleted`, restorable by the owner); removing a friend or leaving/removal from a group keeps every record. Former members get **read-only** access to history up to the moment they left.
* Two-member groups (`POST /groups/pair`) require an accepted friendship and are capped at exactly 2 members on every join path.

## Security
Helmet, CORS allow-list, global + stricter (join / restore) rate limits, zod validation on every body/query, ownership check (`userId`) on every personal document,
membership check on every group route (404 for non-members), idempotent writes, safe error responses (no stack traces), backup restore = insert-if-missing only (never overwrites),
account deletion needs a recent sign-in and an explicit confirmation word.

## Known limitations
* Ids are strings (Firebase uid / prefixed ids) instead of ObjectId, for idempotency and stable references.
* Integration tests against a live MongoDB are not included; only the pure accounting/helper logic is unit-tested here.
* No push server: reminders fire while the app is open.
