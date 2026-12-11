// Browser stand-in for node:sqlite (DatabaseSync), backed by sql.js (SQLite compiled to
// WebAssembly). Only what the server code uses: exec, prepare().all/get/run, close.
let SQL = null;
let initialBytes = null;
let current = null;

/** Called once at start-up with the loaded sql.js module and the saved database (or null). */
export function setSqlJs(sqlJs, bytes) {
  SQL = sqlJs;
  initialBytes = bytes || null;
}

/** The open database, to save it after changes. */
export const currentDb = () => current;

const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v);

class StatementSync {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
  }

  all(...params) {
    const st = this.db.prepare(this.sql);
    try {
      st.bind(params.map(norm));
      const rows = [];
      while (st.step()) rows.push(st.getAsObject());
      return rows;
    } finally {
      st.free();
    }
  }

  get(...params) {
    return this.all(...params)[0];
  }

  run(...params) {
    const st = this.db.prepare(this.sql);
    try {
      st.run(params.map(norm));
    } finally {
      st.free();
    }
    const changes = this.db.getRowsModified();
    const lastInsertRowid = this.db.exec('SELECT last_insert_rowid()')[0].values[0][0];
    return { changes, lastInsertRowid };
  }
}

export class DatabaseSync {
  constructor() {
    if (!SQL) throw new Error('SQLite is not loaded yet.');
    this.db = initialBytes ? new SQL.Database(initialBytes) : new SQL.Database();
    current = this;
  }

  exec(sql) {
    this.db.exec(sql);
  }

  prepare(sql) {
    return new StatementSync(this.db, sql);
  }

  /** the whole database file, to save in the browser or download */
  export() {
    return this.db.export();
  }

  close() {
    this.db.close();
  }
}
