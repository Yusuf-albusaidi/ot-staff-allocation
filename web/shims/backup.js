// Website edition: there is no server folder to back up. Data is downloaded and restored
// from Users & audit → Data in this browser (web/main.js).
export const BACKUP_DIR = '/data/backups';

export function backupNow() {
  throw new Error('In the website edition, use "Download data" to keep a copy.');
}

export const listBackups = () => [];
export function scheduleBackups() {}
