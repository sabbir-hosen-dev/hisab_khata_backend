<<<<<<< HEAD
import { assertEnv, env } from './config/env.js'
import { connectDb, closeDb } from './config/db.js'
import { firebaseAdmin } from './config/firebase.js'
import { createApp } from './app.js'

assertEnv()
firebaseAdmin()
await connectDb()
const server = createApp().listen(env.port, () => console.log(`Hisab Khata API listening on :${env.port}`))
const stop = async () => { server.close(); await closeDb(); process.exit(0) }
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
=======
import { env } from './config/env.js';
import { closeDb, connectDb } from './config/db.js';
import { initFirebaseAdmin } from './config/firebase.js';
import { createApp } from './app.js';

async function bootstrap() {
  initFirebaseAdmin();
  await connectDb();
  console.log(`[MongoDB] Connected to database "${env.mongodbDbName}"`);

  const app = createApp();
  const server = app.listen(env.port, () => {
    console.log(`[Server] Hisab Khata Backend running on http://localhost:${env.port}`);
  });

  const shutdown = async (signal) => {
    console.log(`\n[${signal}] Shutting down gracefully...`);
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('[Startup Failed]', err);
  process.exit(1);
});
>>>>>>> 4a7fe2f749bc46a38f53c90370ddb612b909401a
