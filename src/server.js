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
