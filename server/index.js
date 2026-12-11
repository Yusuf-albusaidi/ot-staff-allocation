// Starts the server:  npm start
//   OT_PORT        port (default 8080)
//   OT_HOST        bind address (default 127.0.0.1; put a TLS reverse proxy in front)
//   OT_DATA_DIR    where the database, uploads and backups are kept (default ./data)
//   OT_SECURE_COOKIES=1  mark the session cookie Secure (set this behind HTTPS)
import http from 'node:http';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { scheduleBackups } from './backup.js';

const db = openDb();
const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
if (!users) {
  console.log('No user accounts yet. Create the first administrator with:\n  npm run cli -- create-user <username> admin');
}
scheduleBackups(db);
const port = Number(process.env.OT_PORT || 8080);
const host = process.env.OT_HOST || '127.0.0.1';
const server = http.createServer(createApp(db, { secureCookies: process.env.OT_SECURE_COOKIES === '1' }));
server.requestTimeout = 60e3;
server.listen(port, host, () => console.log(`OT allocation server on http://${host}:${port}`));
