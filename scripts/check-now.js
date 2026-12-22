// Run one check of every watched item from the command line (or cron).
import { openDb } from '../lib/db.js';
import { buildNotifier } from '../lib/notify.js';
import { checkAll } from '../lib/checker.js';
import { loadDotEnv } from '../server.js';

loadDotEnv();
const db = openDb(process.env.DATA_DIR || './data');
const notifier = buildNotifier(process.env);
const results = await checkAll(db, { notifier });
for (const r of results) {
  console.log(`${r.item.shop}\t${r.item.name}${r.item.size ? ' (' + r.item.size + ')' : ''}\t${r.error ? 'ERROR ' + r.error : (r.price ?? '–') + (r.available ? '' : ' (out of stock)') + (r.hit ? ' HIT' : '') + (r.alerted ? ' alert sent' : '')}`);
}
db.close();
