const { openDb, getUnreadCount } = require('./dist/db');
const { loadConfig } = require('./dist/config');

try {
  const c = loadConfig();
  const db = openDb(c.dbPath);
  const n = getUnreadCount(db);
  db.close();

  if (n > 0) {
    console.log('[mail] ' + n + ' unread brief' + (n > 1 ? 's' : '') + '. Run /mail digest');
  }
} catch (e) {
  console.log('[mail] offline');
}
