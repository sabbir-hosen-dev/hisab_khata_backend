<<<<<<< HEAD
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








=======
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
# Hisab Khata Backend

A REST API backend for **Hisab Khata**, built with Node.js, Express, MongoDB, and Firebase Authentication. It provides personal accounting, isolated personal ledgers (Hisab Kitab), group accounting, friends, planning, reports, notifications, custom values, and file uploads.

> **Database:** MongoDB  
> **Authentication:** Firebase Authentication ID tokens verified by Firebase Admin SDK  
> **Firestore:** Not used by this backend  
> **API prefix:** `/api`

---

## Table of contents

- [Features](#features)
- [Technology stack](#technology-stack)
- [Requirements](#requirements)
- [Project structure](#project-structure)
- [Installation](#installation)
- [Environment configuration](#environment-configuration)
- [Run the server](#run-the-server)
- [API routes](#api-routes)
- [Authentication](#authentication)
- [Examples](#examples)
- [MongoDB collections](#mongodb-collections)
- [Security and operational notes](#security-and-operational-notes)
- [Tests and checks](#tests-and-checks)
- [Troubleshooting](#troubleshooting)

## Features

- Firebase ID-token authentication and user profile synchronization.
- Personal accounts and account-to-account transfers.
- Personal income/expense transactions, transaction restore, and soft deletion.
- Personal debts and debt payment entries.
- Separate **Hisab Kitab** ledgers and their transactions/reports. These ledgers are stored separately from the main personal account balance.
- Group Hisab: multi-member groups, two-person pair groups, invite codes, join approval, deposits, expenses, settlements, and member access roles.
- Friends and friend requests.
- Budgets, savings goals, and recurring items.
- Dashboard reports and data export.
- Notifications and activity history.
- User-defined custom values.
- Authenticated JPG, PNG, WebP, and PDF uploads (maximum 5 MB per file).
- Helmet security headers, CORS configuration, request rate limiting, and centralized error handling.

## Technology stack

| Area | Technology |
|---|---|
| Runtime | Node.js (20+) |
| API | Express 4 |
| Database | MongoDB Node.js driver |
| Authentication | Firebase Admin SDK |
| Security | Helmet, CORS, express-rate-limit |
| Logging | Morgan |
| Uploads | Multer |
| Configuration | dotenv |

## Requirements

- Node.js **20 or newer**
- npm
- A MongoDB database (MongoDB Atlas or a reachable local MongoDB server)
- Firebase project with Firebase Authentication enabled, plus a Firebase Admin service-account credential for production authentication

Check versions:

```bash
node -v
npm -v
```

## Project structure

```text
hisab-khata-backend/
├── .env.example
├── .gitignore
├── Dockerfile
├── package.json
├── README.md
├── uploads/
│   └── .gitkeep
├── tests/
│   └── helpers.test.js
└── src/
    ├── app.js                 # Express app, middleware and route mounting
    ├── server.js              # Startup, database connection and shutdown
    ├── config/
    │   ├── db.js              # MongoDB connection and indexes
    │   ├── env.js             # Environment configuration
    │   └── firebase.js        # Firebase Admin initialization/token check
    ├── middleware/
    │   ├── auth.js            # Authentication middleware
    │   ├── errorHandler.js    # 404 and centralized error handling
    │   └── validate.js        # Request validation helpers
    ├── lib/                   # Shared settings, activity, recurring,
    │                          # friends and group-ledger helpers
    └── routes/                # REST API route modules
```

## Installation

Clone the repository (or open the project directory in your terminal):

```bash
git clone https://github.com/sabbir-hosen-dev/hisab_khata_backend.git
cd hisab_khata_backend
```

Install dependencies:




```bash
npm install
```

If you already downloaded/cloned the project, skip `git clone` and run `npm install` inside the backend folder.

## Environment configuration

Create your local environment file:

```bash
cp .env.example .env
```

Open `.env` and configure the values:

```env
PORT=5000
NODE_ENV=development

MONGODB_URI=mongodb+srv://<username>:<password>@cluster0.mongodb.net/?retryWrites=true&w=majority
MONGODB_DB_NAME=hisab_khata

CORS_ORIGINS=http://localhost:5173,http://localhost:3000

FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json

# Keep false for normal/production authentication.
ALLOW_DEV_AUTH_BYPASS=false
```

### MongoDB setup

**MongoDB Atlas**
1. Create a cluster in MongoDB Atlas.
2. Create a database user and password.
3. Add the development machine/server IP to the Atlas Network Access allowlist. For a temporary test only, Atlas offers an allow-from-anywhere rule; restrict it before production.
4. Copy the Node.js connection string.
5. Replace the username, password, and cluster host in `MONGODB_URI`.
6. Set `MONGODB_DB_NAME=hisab_khata`.

If the database name does not exist yet, MongoDB creates the database when the application first writes data. The backend also creates the required indexes during startup.

**Local MongoDB**

```env
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_DB_NAME=hisab_khata
```

The MongoDB server must be running and reachable from the Node.js process.

### Firebase Admin setup

The frontend signs the user in with Firebase Authentication and sends its Firebase ID token to this API. The backend verifies that token with Firebase Admin SDK. Firebase Admin is used for token verification; application records are stored in MongoDB, not Firestore.

Recommended setup:
1. In Firebase Console, open **Project settings → Service accounts**.
2. Generate a private service-account key.
3. Save it in the backend root as `serviceAccountKey.json`.
4. Set `FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json`.

Alternatively, configure `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` as environment variables. When using an environment variable for the private key, preserve newlines as `\n`.

**Never commit `.env` or `serviceAccountKey.json` to Git.** Keep the service-account key private and rotate it immediately if it is exposed.

### Development-only authentication bypass

For local API testing without Firebase credentials, you may set:

```env
ALLOW_DEV_AUTH_BYPASS=true
```

Then send a development token such as:

```http
Authorization: Bearer dev:dev-user-1:dev@example.com:Dev%20User
```

Use a URL-safe/encoded name if it contains spaces or special characters. This bypass is strictly for local development. Set it to `false` (or remove it) before deployment. Never enable it on a public production server.

## Run the server

Development mode (Node watch mode):

```bash
npm run dev
```

Production mode:

```bash
npm start
```

By default, the API starts at:

```text
http://localhost:5000
```

Health check:

```bash
curl http://localhost:5000/api/health
```

A successful response has this general shape:

```json
{
  "ok": true,
  "service": "hisab-khata-backend",
  "database": "mongodb",
  "firestore": false,
  "timestamp": "ISO-8601 timestamp"
}
```

The health route confirms the HTTP service is responding. Successful startup also logs the MongoDB connection. Do not treat the health endpoint alone as a complete database or authentication diagnostic.

## API routes

All endpoints below are mounted under `http://localhost:5000`. Unless marked **Public**, the route requires a valid Firebase ID token (or the development token when the local bypass is explicitly enabled).

### Service

| Method | Endpoint | Authentication | Purpose |
|---|---|---|---|
| GET | `/api/health` | Public | API health/status |

### Authentication and user profile

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/sync` | Verify authenticated user and synchronize the user record |
| GET | `/api/me` | Get current user's profile |
| PATCH | `/api/me` | Update current user's profile |
| GET | `/api/me/settings` | Get user settings |
| PATCH | `/api/me/settings` | Update user settings |
| POST | `/api/me/verify-pin` | Verify the user's PIN |
| POST | `/api/me/settings/reset` | Reset settings |
| GET | `/api/me/activity` | Get activity history |
| GET | `/api/me/backup` | Get current user's backup data |
| DELETE | `/api/me` | Delete current user's account/data (review implementation and consequences before use) |

### Personal accounts and transactions

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/accounts` | List personal accounts |
| POST | `/api/accounts` | Create an account |
| PATCH | `/api/accounts/:id` | Update an account |
| DELETE | `/api/accounts/:id` | Delete/archive an account according to route logic |
| POST | `/api/accounts/transfer` | Transfer between accounts |
| GET | `/api/transactions` | List/filter personal transactions |
| POST | `/api/transactions` | Create a personal transaction |
| GET | `/api/transactions/:id` | Get one transaction |
| PATCH | `/api/transactions/:id` | Update a transaction |
| DELETE | `/api/transactions/:id` | Delete a transaction |
| POST | `/api/transactions/:id/restore` | Restore a deleted transaction |

### Debts

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/debts` | List debts |
| POST | `/api/debts` | Create a debt |
| POST | `/api/debts/:id/entries` | Add a payment/entry to a debt |
| DELETE | `/api/debts/:id` | Delete a debt |

### Separate Hisab Kitab ledgers

These endpoints use dedicated `hisabKitabLedgers` and `hisabKitabTransactions` collections. They are separate from the personal accounts/transactions balance.

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/kitab/ledgers` | List personal ledgers |
| POST | `/api/kitab/ledgers` | Create a ledger |
| GET | `/api/kitab/ledgers/:id` | Get a ledger and its details |
| PATCH | `/api/kitab/ledgers/:id` | Update a ledger |
| DELETE | `/api/kitab/ledgers/:id` | Delete/archive a ledger according to route logic |
| POST | `/api/kitab/ledgers/:id/transactions` | Add a transaction to a ledger |
| PATCH | `/api/kitab/transactions/:txId` | Update a ledger transaction |
| DELETE | `/api/kitab/transactions/:txId` | Delete a ledger transaction |
| GET | `/api/kitab/ledgers/:id/report` | Get a ledger report |

### Planning: budgets, savings and recurring items

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/planning/budgets` | List budgets |
| POST | `/api/planning/budgets` | Create a budget |
| DELETE | `/api/planning/budgets/:id` | Delete a budget |
| GET | `/api/planning/savings` | List savings goals |
| POST | `/api/planning/savings` | Create a savings goal |
| POST | `/api/planning/savings/:id/contribute` | Add money to a savings goal |
| DELETE | `/api/planning/savings/:id` | Delete a savings goal |
| GET | `/api/planning/recurring` | List recurring items |
| POST | `/api/planning/recurring` | Create a recurring item |
| PATCH | `/api/planning/recurring/:id` | Update a recurring item |
| DELETE | `/api/planning/recurring/:id` | Delete a recurring item |

### Group Hisab

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/groups` | List groups for current user |
| POST | `/api/groups` | Create a multi-member group |
| POST | `/api/groups/pair` | Create or retrieve a two-member group with a friend |
| POST | `/api/groups/join` | Join/request to join using invite code |
| GET | `/api/groups/:groupId` | Get group dashboard, transactions, settlements and accounting |
| PATCH | `/api/groups/:groupId` | Update group settings (admin/owner) |
| DELETE | `/api/groups/:groupId` | Delete a group (owner only) |
| POST | `/api/groups/:groupId/members/:memberUid/approve` | Approve a pending member (admin/owner) |
| DELETE | `/api/groups/:groupId/members/:memberUid` | Remove a member or leave a group |
| POST | `/api/groups/:groupId/deposits` | Add money to group wallet |
| POST | `/api/groups/:groupId/expenses` | Add a group expense |
| DELETE | `/api/groups/:groupId/transactions/:txId` | Delete a group transaction |
| POST | `/api/groups/:groupId/settlements` | Record a settlement/payment between members |

Group expenses support wallet-funded or personal-pocket payments. The route implementation also supports split methods; check `src/routes/groups.js` for the accepted split payload fields and validation before building a client request. Group permissions depend on membership and role.

### Friends

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/friends` | List friends/requests |
| POST | `/api/friends/request` | Send a friend request |
| POST | `/api/friends/requests/:id/respond` | Accept/reject/respond to a friend request |

### Custom values

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/custom-values` | List custom values |
| POST | `/api/custom-values` | Create a custom value |
| PATCH | `/api/custom-values/:id` | Update a custom value |
| DELETE | `/api/custom-values/:id` | Delete a custom value |

### Reports

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/reports/dashboard` | Dashboard summary/report |
| GET | `/api/reports/export` | Export report/data |

### Notifications

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/notifications` | List notifications |
| PATCH | `/api/notifications/:id/read` | Mark one notification as read |
| POST | `/api/notifications/read-all` | Mark all notifications as read |
| DELETE | `/api/notifications/:id` | Delete a notification |

### File uploads

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/uploads` | Upload one authenticated file; multipart field name is `file` |

Uploaded files are served from `/uploads/<filename>`. Accepted MIME types are JPEG, PNG, WebP, and PDF. Maximum file size is 5 MB. The API returns a relative `file.url`; prepend the backend origin when using it from the frontend.

## Authentication

For protected routes, send the Firebase Authentication ID token in the request header:

```http
Authorization: Bearer YOUR_FIREBASE_ID_TOKEN
Content-Type: application/json
```

Frontend example:

```js
const token = await firebaseUser.getIdToken();

const response = await fetch(`${API_BASE_URL}/api/me`, {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});

const data = await response.json();
```

For JSON requests, include `Content-Type: application/json`. For file uploads, use `FormData` and do not manually set the multipart `Content-Type` header; the browser sets its boundary.

## Examples

### Check API health

```bash
curl http://localhost:5000/api/health
```

### Call a protected endpoint

Replace the token with a valid Firebase ID token:

```bash
curl http://localhost:5000/api/me \
  -H "Authorization: Bearer YOUR_FIREBASE_ID_TOKEN"
```

### Create a personal account

The exact accepted fields and validation are defined in `src/routes/accounts.js`. Example shape (confirm field names there before integrating):

```bash
curl -X POST http://localhost:5000/api/accounts \
  -H "Authorization: Bearer YOUR_FIREBASE_ID_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Cash","type":"cash","openingBalance":0}'
```

### Upload a file

```bash
curl -X POST http://localhost:5000/api/uploads \
  -H "Authorization: Bearer YOUR_FIREBASE_ID_TOKEN" \
  -F "file=@./receipt.jpg"
```

## MongoDB collections

The database connection setup creates indexes for these collections:

| Collection | Use |
|---|---|
| `users` | User profiles/auth identity |
| `accounts` | Personal accounts |
| `transactions` | Personal income/expense transactions |
| `debts` | Personal debts and entries |
| `hisabKitabLedgers` | Isolated personal ledgers |
| `hisabKitabTransactions` | Transactions inside isolated ledgers |
| `budgets` | Budgets |
| `savingsGoals` | Savings goals |
| `recurring` | Recurring items |
| `groups` | Group details and members |
| `groupTransactions` | Group deposits and expenses |
| `groupSettlements` | Member settlements |
| `friendRequests` | Friend requests |
| `customValues` | User-defined values |
| `notifications` | User notifications |
| `activity` | Activity log |

Indexes are created automatically by `src/config/db.js` when the server connects. Some additional collections may be created by route logic as features are used.

## Security and operational notes

- Do not commit `.env`, Firebase service-account JSON files, database credentials, or private keys.
- Use a strong MongoDB database password and restrict Atlas network access.
- Set an explicit `CORS_ORIGINS` list for the deployed frontend. Separate multiple origins with commas.
- Keep `ALLOW_DEV_AUTH_BYPASS=false` in production.
- Use HTTPS in production.
- The API applies Helmet, CORS, and a global rate limit of 600 requests per 15 minutes per client IP.
- JSON request bodies are limited to 2 MB.
- Uploads are limited to 5 MB and a small allowlist of MIME types.
- Back up MongoDB regularly and test restoration.
- The `uploads/` directory is local disk storage. For multi-instance/cloud deployment, use persistent storage or object storage and ensure uploaded files are backed up.
- Review account deletion, group permissions, and data-retention behavior before production release.

## Tests and checks

Run the test suite:

```bash
npm test
```

Run the syntax check:

```bash
npm run check
```

## Troubleshooting

### MongoDB server selection timeout

- Confirm `MONGODB_URI` is correct.
- Confirm the Atlas database user/password are correct (URL-encode special characters in the password).
- Confirm the server IP is allowed in Atlas Network Access.
- Confirm local MongoDB is running if using `mongodb://127.0.0.1:27017`.

### Firebase Admin SDK is not configured

- Confirm `FIREBASE_SERVICE_ACCOUNT_PATH` points to a valid service-account JSON file, or configure all three `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` values.
- Ensure the service account belongs to the same Firebase project that issues the frontend ID tokens.

### CORS error

- Add the exact frontend origin (scheme + hostname + port) to `CORS_ORIGINS`.
- Restart the backend after changing `.env`.

### 401 Unauthorized

- Send `Authorization: Bearer <ID_TOKEN>`.
- Refresh the Firebase ID token using `getIdToken()`.
- Ensure the frontend and backend use the same Firebase project.

### 403 Forbidden

- The authenticated user may not have the required group role or membership status. Check the endpoint's authorization rules.

### Port already in use

Change `PORT` in `.env`, then restart the server.

---

## License

No license has been specified in this repository. All rights are reserved by default unless the repository owner adds a license.
