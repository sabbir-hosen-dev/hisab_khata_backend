import { createApp } from '../src/app.js';
import { connectDb } from '../src/config/db.js';
import { initFirebaseAdmin } from '../src/config/firebase.js';

const app = createApp();

let initPromise;

export default async function handler(req, res) {
  try {
    if (!initPromise) {
      initPromise = (async () => {
        initFirebaseAdmin();
        await connectDb();
      })();
    }

    await initPromise;
    return app(req, res);
  } catch (error) {
    console.error('API initialization failed:', error);
    return res.status(500).json({
      error: 'Server initialization failed'
    });
  }
}
