import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { ACTIVE, failRequest } from './validation.mjs';

export function openStore(file) {
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS requests (
      requestId TEXT PRIMARY KEY, textHash TEXT NOT NULL, sessionId TEXT NOT NULL,
      rpcId TEXT NOT NULL UNIQUE, status TEXT NOT NULL, turn INTEGER,
      reply TEXT NOT NULL, error TEXT, createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL UNIQUE, payload TEXT NOT NULL
    );
  `);
  if (!db.prepare('PRAGMA table_info(requests)').all().some(column => column.name === 'replyMessages')) {
    db.exec("ALTER TABLE requests ADD COLUMN replyMessages TEXT NOT NULL DEFAULT '[]'");
  }
  db.prepare("UPDATE requests SET status='uncertain', error='bridge_restarted' WHERE status IN ('submitting','accepted','running')").run();
  return {
    db,
    getRequest(requestId) {
      return db.prepare('SELECT * FROM requests WHERE requestId=?').get(requestId);
    },
    getRpc(rpcId) {
      return db.prepare('SELECT * FROM requests WHERE rpcId=?').get(rpcId);
    },
    getTurn(sessionId, turn) {
      return db.prepare('SELECT * FROM requests WHERE sessionId=? AND turn=?').all(sessionId, turn);
    },
    listUnsettled() {
      return db.prepare("SELECT * FROM requests WHERE status IN ('submitting','accepted','running','uncertain')").all();
    },
    insertRequest(record) {
      db.prepare('INSERT INTO requests (requestId,textHash,sessionId,rpcId,status,turn,reply,error,createdAt) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?)')
        .run(record.requestId, record.textHash, record.sessionId, record.rpcId, 'submitting', '', Date.now());
    },
    updateRequest(requestId, fields) {
      const record = this.getRequest(requestId);
      if (!record) throw new Error('request_missing');
      const next = { ...record, ...fields };
      db.prepare('UPDATE requests SET status=?, turn=?, reply=?, error=?, replyMessages=? WHERE requestId=?')
        .run(next.status, next.turn, next.reply, next.error,
          typeof next.replyMessages === 'string' ? next.replyMessages : JSON.stringify(next.replyMessages), requestId);
      return this.getRequest(requestId);
    },
    hasActive() {
      return this.listUnsettled().some(record => ACTIVE.has(record.status));
    },
    appendEvent(source, event) {
      db.prepare('INSERT OR IGNORE INTO events (source,payload) VALUES (?,?)').run(source, JSON.stringify(event));
      db.prepare('DELETE FROM events WHERE id < ?').run(this.getCursor() - 2000);
    },
    getCursor() {
      return db.prepare('SELECT COALESCE(MAX(id),0) AS cursor FROM events').get().cursor;
    },
    readEvents(after, limit, conversation = false) {
      const cursor = this.getCursor();
      const first = db.prepare('SELECT MIN(id) AS id FROM events').get().id;
      if (after > cursor || (first !== null && after < first - 1)) failRequest(409, 'cursor_expired');
      const rows = db.prepare('SELECT id,payload FROM events WHERE id>? ORDER BY id LIMIT ?').all(after, limit);
      const scanned = rows.map(row => ({ ...JSON.parse(row.payload), id: row.id }));
      const events = conversation ? scanned.map(event => ['assistant', 'user'].includes(event.kind)
        ? { ...event, time: Number.isFinite(event.time) ? event.time : null, attachments: event.attachments ?? [] } : event) : scanned.filter(event => event.kind !== 'user').flatMap(event => {
        if (event.kind !== 'assistant') return [event];
        if (!event.text) return [];
        const { id, kind, sessionId, messageId, text, requestId } = event;
        return [{ id, kind, sessionId, messageId, text, ...(requestId ? { requestId } : {}) }];
      });
      // A legacy page can contain only hidden users: still advance over the full scanned batch.
      return { events, cursor: rows.length ? rows.at(-1).id : after };
    },
    closeStore() {
      db.close();
    },
  };
}

export function describeRequest(record) {
  return {
    requestId: record.requestId, status: record.status, sessionId: record.sessionId,
    reply: record.reply, error: record.error,
  };
}
