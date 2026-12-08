# Hisab Khata (হিসাব খাতা) — Backend API

**100% MongoDB + Node.js + Express + Firebase Auth Token Verification (Zero Firestore)**

## ১. প্রজেক্ট আর্কিটেকচার
- **Database:** MongoDB Atlas / Local MongoDB (`mongodb` অফিশিয়াল ড্রাইভার — কোনো Firestore নেই)
- **Authentication:** Firebase Admin SDK দিয়ে শুধুমাত্র ইউজারের Firebase ID Token ভেরিফাই করা হয়
- **Modules:**
  1. `আমার হিসাব` (`/api/accounts`, `/api/transactions`, `/api/debts`, `/api/planning`)
  2. `হিসাব কিতাব` (`/api/kitab` — সম্পূর্ণ আলাদা পার্সোনাল লেজার সিস্টেম)
  3. `Group হিসাব` (`/api/groups`, `/api/friends` — ওয়ালেট + পার্সোনাল পকেট স্প্লিট + সেটেলমেন্ট)
  4. `গ্লোবাল কাস্টম ইনপুট` (`/api/custom-values` — "অন্যান্য" অপশনের জন্য)
  5. `রিপোর্ট ও সেটিংস` (`/api/reports`, `/api/me`, `/api/notifications`, `/api/uploads`)

## ২. সেটআপ ও চালানোর নিয়ম (PC / Termux)

```bash
# ১. ফোল্ডারে প্রবেশ করুন
cd hisab-khata-backend

# ২. প্যাকেজ ইনস্টল করুন
npm install

# ৩. এনভায়রনমেন্ট ফাইল তৈরি করুন
cp .env.example .env
```

এরপর `.env` ফাইলে নিচের তথ্যগুলো বসান:
- `MONGODB_URI`: আপনার MongoDB Atlas কানেকশন স্ট্রিং
- `MONGODB_DB_NAME`: `hisab_khata`
- `FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json` (অথবা `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`)

```bash
# ৪. অটোমেটেড টেস্ট চালান
npm test

# ৫. সার্ভার চালু করুন
npm run dev
```

সার্ভার চালু হলে ব্রাউজারে `http://localhost:5000/api/health` ওপেন করলে `"database": "mongodb", "firestore": false` দেখতে পাবেন।
# hisab_khata_backend
