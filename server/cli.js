// Administration from the command line (run on the server):
//   npm run cli -- create-user <username> <admin|team_leader|viewer>   (asks for the password)
//   npm run cli -- reset-password <username>
//   npm run cli -- backup
//   npm run cli -- restore <backup-file>        (stop the server first)
//   npm run cli -- import-roster <file.pdf> [--confirm]   (parse; optionally confirm as <system>)
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { openDb, DATA_DIR, now, audit } from './db.js';
import { hashPassword, passwordProblem, ROLES } from './auth.js';
import { backupNow, BACKUP_DIR } from './backup.js';
import { parseRosterPdf } from './roster/parse.js';
import * as store from './store.js';

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(a);
    });
  });
}

async function newPassword() {
  const pw = process.env.OT_NEW_PASSWORD || (await ask('Password: ', true));
  const problem = passwordProblem(pw);
  if (problem) throw new Error(problem);
  if (!process.env.OT_NEW_PASSWORD) {
    const again = await ask('Repeat password: ', true);
    if (again !== pw) throw new Error('Passwords do not match.');
  }
  return pw;
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'create-user') {
    const [username, role] = args;
    if (!username || !ROLES.includes(role)) throw new Error(`Usage: create-user <username> <${ROLES.join('|')}>`);
    const db = openDb();
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new Error('User exists.');
    const pw = await newPassword();
    db.prepare('INSERT INTO users(username, display_name, role, password_hash, active, created_at, updated_at) VALUES (?,?,?,?,1,?,?)').run(username, username, role, hashPassword(pw), now(), now());
    audit(db, 'cli', 'user.create', 'user', username, { role });
    console.log(`Created ${role} "${username}".`);
  } else if (cmd === 'reset-password') {
    const db = openDb();
    const u = db.prepare('SELECT * FROM users WHERE username = ?').get(args[0]);
    if (!u) throw new Error('No such user.');
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(await newPassword()), now(), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    audit(db, 'cli', 'user.password', 'user', u.id);
    console.log('Password changed.');
  } else if (cmd === 'backup') {
    console.log(backupNow(openDb(), 'manual'));
  } else if (cmd === 'restore') {
    const src = path.resolve(args[0] && !args[0].includes('/') ? path.join(BACKUP_DIR, args[0]) : args[0] || '');
    if (!fs.existsSync(src)) throw new Error('Backup file not found.');
    const target = path.join(DATA_DIR, 'ot.db');
    if (fs.existsSync(target)) {
      const keep = `${target}.before-restore-${Date.now()}`;
      fs.copyFileSync(target, keep);
      console.log(`Current database saved as ${keep}`);
    }
    for (const ext of ['-wal', '-shm']) fs.rmSync(target + ext, { force: true });
    fs.copyFileSync(src, target);
    audit(openDb(), 'cli', 'backup.restore', 'backup', path.basename(src));
    console.log('Restored. Start the server again.');
  } else if (cmd === 'import-roster') {
    const file = args[0];
    const parse = await parseRosterPdf(fs.readFileSync(file), { fileName: path.basename(file) });
    console.log(`Period ${parse.periodStart} – ${parse.periodEnd}; ${parse.staff.length} staff; totals checked ${parse.verification.totalsChecked}, mismatched ${parse.verification.totalsMismatched}`);
    for (const i of parse.issues) console.log(`  [${i.level}] ${i.message}`);
    if (args.includes('--confirm')) {
      const db = openDb();
      if (store.findActiveByHash(db, parse.fileHash)) throw new Error('This file is already imported.');
      const up = path.join(DATA_DIR, 'uploads');
      fs.mkdirSync(up, { recursive: true });
      fs.copyFileSync(file, path.join(up, `${parse.fileHash}.pdf`));
      const id = store.insertPreview(db, parse, { fileName: path.basename(file), storedFile: `${parse.fileHash}.pdf`, username: 'cli' });
      console.log(store.confirmRoster(db, id, {}, 'cli'));
    }
  } else {
    console.log(fs.readFileSync(new URL(import.meta.url)).toString().split('\n').filter((l) => l.startsWith('//')).join('\n'));
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
}
