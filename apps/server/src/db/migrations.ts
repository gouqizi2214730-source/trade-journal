/**
 * 版本化 SQLite 迁移系统。
 * 启动时自动在 IMMEDIATE 事务内执行，无需用户手动运行迁移命令。
 */
import type Database from "better-sqlite3";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const V1_INITIAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  broker TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('sync', 'import', 'manual')),
  currency TEXT NOT NULL DEFAULT 'USD',
  initial_balance REAL NOT NULL DEFAULT 0,
  profit_calc_method TEXT NOT NULL DEFAULT 'fifo' CHECK (profit_calc_method IN ('fifo', 'lifo', 'wavg')),
  credentials_enc TEXT,
  auto_sync INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  last_sync_status TEXT CHECK (last_sync_status IS NULL OR last_sync_status IN ('ok', 'error')),
  last_sync_error TEXT,
  ibkr_sync_time_zone TEXT,
  snapshot_json TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  fee REAL NOT NULL DEFAULT 0,
  commission REAL,
  swap REAL,
  executed_at TEXT NOT NULL,
  asset_class TEXT,
  source TEXT NOT NULL CHECK (source IN ('sync', 'import', 'manual')),
  external_id TEXT,
  position_id TEXT,
  group_key TEXT,
  position_effect TEXT CHECK (position_effect IS NULL OR position_effect IN ('open', 'close', 'inout')),
  reported_gross_pnl REAL,
  preserve_fee INTEGER NOT NULL DEFAULT 0,
  multiplier REAL,
  sequence INTEGER,
  import_metadata_json TEXT,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS executions_account_hash ON executions (account_id, content_hash);
CREATE INDEX IF NOT EXISTS executions_account_symbol ON executions (account_id, symbol);
CREATE INDEX IF NOT EXISTS executions_account_executed ON executions (account_id, executed_at);
CREATE INDEX IF NOT EXISTS executions_account_external ON executions (account_id, external_id);
CREATE INDEX IF NOT EXISTS executions_account_position ON executions (account_id, position_id);

CREATE TABLE IF NOT EXISTS playbooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  rules_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trades (
  key TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  asset_class TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('long', 'short')),
  status TEXT NOT NULL CHECK (status IN ('open', 'win', 'loss', 'breakeven')),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  quantity REAL NOT NULL,
  open_quantity REAL NOT NULL,
  avg_entry REAL NOT NULL,
  avg_exit REAL,
  gross_pnl REAL NOT NULL,
  fees REAL NOT NULL,
  commission_total REAL NOT NULL DEFAULT 0,
  swap_total REAL NOT NULL DEFAULT 0,
  net_pnl REAL NOT NULL,
  contract_multiplier REAL,
  position_id TEXT,
  execution_count INTEGER NOT NULL,
  execution_ids_json TEXT NOT NULL,
  exits_json TEXT NOT NULL,
  duration_ms INTEGER,
  notes TEXT,
  tags_json TEXT,
  mistakes_json TEXT,
  playbook_id TEXT REFERENCES playbooks(id) ON DELETE SET NULL,
  rating INTEGER,
  stop_loss REAL,
  profit_target REAL,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS trades_account_closed ON trades (account_id, closed_at);
CREATE INDEX IF NOT EXISTS trades_account_status_closed ON trades (account_id, status, closed_at);
CREATE INDEX IF NOT EXISTS trades_account_opened ON trades (account_id, opened_at);
CREATE INDEX IF NOT EXISTS trades_symbol_closed ON trades (symbol, closed_at);
CREATE INDEX IF NOT EXISTS trades_closed ON trades (closed_at);
CREATE INDEX IF NOT EXISTS trades_opened ON trades (opened_at);

CREATE TABLE IF NOT EXISTS candles_cache (
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  resolution TEXT NOT NULL,
  time INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume REAL NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (provider, symbol, resolution, time)
);
CREATE INDEX IF NOT EXISTS candles_cache_lookup ON candles_cache (provider, symbol, resolution, time);

CREATE TABLE IF NOT EXISTS candles_coverage (
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  resolution TEXT NOT NULL,
  day_start INTEGER NOT NULL,
  bar_count INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (provider, symbol, resolution, day_start)
);

CREATE TABLE IF NOT EXISTS trade_locations (
  trade_key TEXT PRIMARY KEY REFERENCES trades(key) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  entry_at TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  context_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_locations_provider ON trade_locations (provider);

CREATE TABLE IF NOT EXISTS broker_state (
  scope TEXT NOT NULL,
  state_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (scope, state_key)
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  payload_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_logs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  broker TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  inserted INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  equity REAL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_logs_account_finished ON sync_logs (account_id, finished_at);

CREATE TABLE IF NOT EXISTS import_sources (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  format TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_source_aliases (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  format TEXT NOT NULL,
  alias_key TEXT NOT NULL,
  source_id TEXT NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS import_source_alias_unique ON import_source_aliases (account_id, format, alias_key);

CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  format TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  raw_hash TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  source_ids_json TEXT NOT NULL,
  from_time TEXT NOT NULL,
  to_time TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS import_batch_unique ON import_batches (account_id, format, fingerprint);

CREATE TABLE IF NOT EXISTS journal_days (
  date TEXT PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('system', 'user')),
  created_at TEXT NOT NULL,
  deleted_at TEXT
);

INSERT OR IGNORE INTO folders (id, name, kind, created_at) VALUES
  ('all', '全部笔记', 'system', '2026-01-01T00:00:00Z'),
  ('trade-notes', '交易笔记', 'system', '2026-01-01T00:00:00Z'),
  ('daily-journal', '每日日志', 'system', '2026-01-01T00:00:00Z'),
  ('session-recaps', '时段回顾', 'system', '2026-01-01T00:00:00Z'),
  ('my-notes', '我的笔记', 'system', '2026-01-01T00:00:00Z');

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES folders(id),
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags_json TEXT,
  trade_key TEXT,
  day_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_folder ON notes (folder_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_owner ON attachments (owner_type, owner_id);

CREATE TABLE IF NOT EXISTS note_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trade_rule_checks (
  id TEXT PRIMARY KEY,
  trade_key TEXT NOT NULL REFERENCES trades(key) ON DELETE CASCADE,
  playbook_id TEXT NOT NULL REFERENCES playbooks(id) ON DELETE CASCADE,
  rule TEXT NOT NULL,
  followed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_rule_checks_trade ON trade_rule_checks (trade_key);

CREATE TABLE IF NOT EXISTS progress_rules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  stage TEXT NOT NULL,
  weekdays_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS progress_checks (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES progress_rules(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  done INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS progress_checks_date ON progress_checks (date);

CREATE TABLE IF NOT EXISTS missed_trades (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  playbook_id TEXT REFERENCES playbooks(id) ON DELETE SET NULL,
  entry REAL,
  stop REAL,
  target REAL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS trade_excursions (
  trade_key TEXT PRIMARY KEY REFERENCES trades(key) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  provider TEXT NOT NULL,
  symbol TEXT NOT NULL,
  resolution TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  estimate_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS market_csv_datasets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  resolution TEXT NOT NULL,
  currency TEXT NOT NULL,
  price_basis TEXT NOT NULL,
  bars_json TEXT NOT NULL,
  bar_count INTEGER NOT NULL,
  first_time INTEGER NOT NULL,
  last_time INTEGER NOT NULL,
  imported_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS market_csv_symbol_resolution ON market_csv_datasets (symbol, resolution);

CREATE TABLE IF NOT EXISTS prop_accounts (
  id TEXT PRIMARY KEY,
  firm TEXT NOT NULL,
  name TEXT NOT NULL,
  program TEXT NOT NULL,
  status TEXT NOT NULL,
  currency TEXT NOT NULL,
  size_minor INTEGER,
  parent_id TEXT REFERENCES prop_accounts(id),
  journal_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  opened_on TEXT NOT NULL,
  closed_on TEXT,
  renewal_on TEXT,
  renewal_minor INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prop_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES prop_accounts(id),
  firm TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  split_bps INTEGER NOT NULL,
  fee_minor INTEGER NOT NULL,
  occurred_on TEXT NOT NULL,
  due_on TEXT,
  status TEXT NOT NULL,
  parent_id TEXT REFERENCES prop_entries(id),
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  voided INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prop_entries_account_date ON prop_entries (account_id, occurred_on);
CREATE INDEX IF NOT EXISTS prop_entries_date ON prop_entries (occurred_on);

CREATE TABLE IF NOT EXISTS prop_receipts (
  id TEXT PRIMARY KEY,
  payout_id TEXT NOT NULL REFERENCES prop_entries(id),
  kind TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  occurred_on TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  voided INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prop_receipts_payout ON prop_receipts (payout_id);

CREATE TABLE IF NOT EXISTS prop_audit (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prop_audit_entity ON prop_audit (entity_type, entity_id);
`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "fupanbook_v2_initial",
    sql: V1_INITIAL_SCHEMA,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export function runMigrations(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
  const applied = new Set(
    (sqlite.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (r) => r.version,
    ),
  );
  const record = sqlite.prepare(
    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    sqlite.exec(migration.sql);
    record.run(migration.version, migration.name, new Date().toISOString());
  }
}
