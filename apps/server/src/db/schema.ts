/**
 * 复盘本 v2 数据库 Schema（Drizzle ORM + better-sqlite3）。
 *
 * 全新干净结构（不强制兼容旧版 journal.db）：
 * - 完整的外键约束与级联删除（account -> executions / trades / sync_logs / broker_state / oauth_tokens）
 * - 结构化成交流水列（external_id、position_id、group_key、position_effect、reported_gross_pnl、commission、swap、preserve_fee、multiplier）
 * - 独立专用表替代 settings 杂项堆砌：candles_cache、trade_locations、oauth_tokens、broker_state、sync_logs、schema_migrations
 * - 面向大账本过滤与聚合的复合索引
 */
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

export const schemaMigrations = sqliteTable("schema_migrations", {
  version: integer("version").primaryKey(),
  name: text("name").notNull(),
  appliedAt: text("applied_at").notNull(),
});

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  broker: text("broker").notNull().default(""),
  kind: text("kind", { enum: ["sync", "import", "manual"] }).notNull(),
  currency: text("currency").notNull().default("USD"),
  initialBalance: real("initial_balance").notNull().default(0),
  profitCalcMethod: text("profit_calc_method", { enum: ["fifo", "lifo", "wavg"] })
    .notNull()
    .default("fifo"),
  /** AES-256-GCM 加密的凭据信封（仅 kind = "sync" 时存在） */
  credentialsEnc: text("credentials_enc"),
  autoSync: integer("auto_sync", { mode: "boolean" }).notNull().default(false),
  lastSyncAt: text("last_sync_at"),
  lastSyncStatus: text("last_sync_status", { enum: ["ok", "error"] }),
  lastSyncError: text("last_sync_error"),
  ibkrSyncTimeZone: text("ibkr_sync_time_zone"),
  /** 最新同步快照：{ equity, balance?, cash?, margin?, leverage?, positions, fetchedAt } */
  snapshotJson: text("snapshot_json"),
  archivedAt: text("archived_at"),
  createdAt: text("created_at").notNull(),
});

export const executions = sqliteTable(
  "executions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    side: text("side", { enum: ["buy", "sell"] }).notNull(),
    quantity: real("quantity").notNull(),
    price: real("price").notNull(),
    /** 净费用成本：commission - swap（swap 为正表示赚取隔夜息，负表示支出） */
    fee: real("fee").notNull().default(0),
    /** 手续费/佣金（正数表示支出） */
    commission: real("commission"),
    /** 隔夜息/资金费（负数表示支出，正数表示收入） */
    swap: real("swap"),
    executedAt: text("executed_at").notNull(),
    assetClass: text("asset_class"),
    source: text("source", { enum: ["sync", "import", "manual"] }).notNull(),
    /** 券商原生成交 ID（如 Exness deal_id、Bybit execId、长桥 trade_id） */
    externalId: text("external_id"),
    /** 券商原生持仓 ID（用于外汇/CFD 锁仓独立撮合） */
    positionId: text("position_id"),
    /** 撮合隔离分组键（如 exness:pos:123、sync-hedge:long） */
    groupKey: text("group_key"),
    positionEffect: text("position_effect", { enum: ["open", "close", "inout"] }),
    /** 券商直接回报的毛盈亏（账户币种，外汇/黄金/CFD 精确盈亏） */
    reportedGrossPnl: real("reported_gross_pnl"),
    preserveFee: integer("preserve_fee", { mode: "boolean" }).notNull().default(false),
    multiplier: real("multiplier"),
    sequence: integer("sequence"),
    importMetadataJson: text("import_metadata_json"),
    /** 内容去重键 */
    contentHash: text("content_hash").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("executions_account_hash").on(table.accountId, table.contentHash),
    index("executions_account_symbol").on(table.accountId, table.symbol),
    index("executions_account_executed").on(table.accountId, table.executedAt),
    index("executions_account_external").on(table.accountId, table.externalId),
    index("executions_account_position").on(table.accountId, table.positionId),
  ],
);

export const playbooks = sqliteTable("playbooks", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  rulesJson: text("rules_json").notNull().default("[]"),
  createdAt: text("created_at").notNull(),
});

export const trades = sqliteTable(
  "trades",
  {
    key: text("key").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    assetClass: text("asset_class"),
    direction: text("direction", { enum: ["long", "short"] }).notNull(),
    status: text("status", { enum: ["open", "win", "loss", "breakeven"] }).notNull(),
    openedAt: text("opened_at").notNull(),
    closedAt: text("closed_at"),
    quantity: real("quantity").notNull(),
    openQuantity: real("open_quantity").notNull(),
    avgEntry: real("avg_entry").notNull(),
    avgExit: real("avg_exit"),
    grossPnl: real("gross_pnl").notNull(),
    fees: real("fees").notNull(),
    commissionTotal: real("commission_total").notNull().default(0),
    swapTotal: real("swap_total").notNull().default(0),
    netPnl: real("net_pnl").notNull(),
    contractMultiplier: real("contract_multiplier"),
    positionId: text("position_id"),
    executionCount: integer("execution_count").notNull(),
    executionIdsJson: text("execution_ids_json").notNull(),
    exitsJson: text("exits_json").notNull(),
    durationMs: integer("duration_ms"),
    // ---- 用户标注列（重建回合时严格保留） ----
    notes: text("notes"),
    tagsJson: text("tags_json"),
    mistakesJson: text("mistakes_json"),
    playbookId: text("playbook_id").references(() => playbooks.id, { onDelete: "set null" }),
    rating: integer("rating"),
    stopLoss: real("stop_loss"),
    profitTarget: real("profit_target"),
    reviewedAt: text("reviewed_at"),
  },
  (table) => [
    index("trades_account_closed").on(table.accountId, table.closedAt),
    index("trades_account_status_closed").on(table.accountId, table.status, table.closedAt),
    index("trades_account_opened").on(table.accountId, table.openedAt),
    index("trades_symbol_closed").on(table.symbol, table.closedAt),
    index("trades_closed").on(table.closedAt),
    index("trades_opened").on(table.openedAt),
  ],
);

/** 持久化 K 线缓存（仅存已收盘的历史 K 线，替代全量 JSON 文件重写） */
export const candlesCache = sqliteTable(
  "candles_cache",
  {
    provider: text("provider").notNull(),
    symbol: text("symbol").notNull(),
    resolution: text("resolution").notNull(),
    /** UTC K 线开盘毫秒时间戳 */
    time: integer("time").notNull(),
    open: real("open").notNull(),
    high: real("high").notNull(),
    low: real("low").notNull(),
    close: real("close").notNull(),
    volume: real("volume").notNull(),
    fetchedAt: integer("fetched_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.symbol, table.resolution, table.time] }),
    index("candles_cache_lookup").on(table.provider, table.symbol, table.resolution, table.time),
  ],
);

/** 已完整拉取过的日 K 线区间标记（避免对休市/无成交交易日重复请求） */
export const candlesCoverage = sqliteTable(
  "candles_coverage",
  {
    provider: text("provider").notNull(),
    symbol: text("symbol").notNull(),
    resolution: text("resolution").notNull(),
    /** UTC 日起始毫秒时间戳 */
    dayStart: integer("day_start").notNull(),
    barCount: integer("bar_count").notNull(),
    fetchedAt: integer("fetched_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.symbol, table.resolution, table.dayStart] }),
  ],
);

/** 入场位置自动标注结果（替代 settings 表的 zhLoc:* 杂项） */
export const tradeLocations = sqliteTable(
  "trade_locations",
  {
    tradeKey: text("trade_key")
      .primaryKey()
      .references(() => trades.key, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    provider: text("provider").notNull(),
    symbol: text("symbol").notNull(),
    entryAt: text("entry_at").notNull(),
    computedAt: text("computed_at").notNull(),
    contextJson: text("context_json").notNull(),
  },
  (table) => [index("trade_locations_provider").on(table.provider)],
);

/** 券商运行时状态（如 Exness access-point 缓存、时钟偏移、增量游标） */
export const brokerState = sqliteTable(
  "broker_state",
  {
    scope: text("scope").notNull(),
    stateKey: text("state_key").notNull(),
    valueJson: text("value_json").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.scope, table.stateKey] })],
);

/** 加密存储的 OAuth 令牌与动态注册客户端（如长桥 OAuth 2.0） */
export const oauthTokens = sqliteTable("oauth_tokens", {
  id: text("id").primaryKey(),
  provider: text("provider").notNull(),
  payloadEnc: text("payload_enc").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** 同步执行历史日志 */
export const syncLogs = sqliteTable(
  "sync_logs",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    broker: text("broker").notNull(),
    status: text("status", { enum: ["ok", "error"] }).notNull(),
    inserted: integer("inserted").notNull().default(0),
    duplicates: integer("duplicates").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    equity: real("equity"),
    durationMs: integer("duration_ms").notNull().default(0),
    error: text("error"),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at").notNull(),
  },
  (table) => [index("sync_logs_account_finished").on(table.accountId, table.finishedAt)],
);

export const importSources = sqliteTable("import_sources", {
  id: text("id").primaryKey(),
  accountId: text("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  format: text("format").notNull(),
  name: text("name").notNull(),
  createdAt: text("created_at").notNull(),
});

export const importSourceAliases = sqliteTable(
  "import_source_aliases",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    format: text("format").notNull(),
    aliasKey: text("alias_key").notNull(),
    sourceId: text("source_id")
      .notNull()
      .references(() => importSources.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("import_source_alias_unique").on(table.accountId, table.format, table.aliasKey),
  ],
);

export const importBatches = sqliteTable(
  "import_batches",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    format: text("format").notNull(),
    fingerprint: text("fingerprint").notNull(),
    rawHash: text("raw_hash").notNull(),
    timeZone: text("time_zone").notNull(),
    sourceIdsJson: text("source_ids_json").notNull(),
    fromTime: text("from_time").notNull(),
    toTime: text("to_time").notNull(),
    snapshotJson: text("snapshot_json").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("import_batch_unique").on(table.accountId, table.format, table.fingerprint),
  ],
);

export const journalDays = sqliteTable("journal_days", {
  date: text("date").primaryKey(),
  note: text("note").notNull().default(""),
  updatedAt: text("updated_at").notNull(),
});

export const folders = sqliteTable("folders", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["system", "user"] })
    .notNull()
    .default("user"),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const notes = sqliteTable(
  "notes",
  {
    id: text("id").primaryKey(),
    folderId: text("folder_id")
      .notNull()
      .references(() => folders.id),
    title: text("title").notNull().default(""),
    content: text("content").notNull().default(""),
    tagsJson: text("tags_json"),
    tradeKey: text("trade_key"),
    dayDate: text("day_date"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("notes_folder").on(table.folderId)],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const attachments = sqliteTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    ownerType: text("owner_type").notNull(),
    ownerId: text("owner_id").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    data: blob("data", { mode: "buffer" }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("attachments_owner").on(table.ownerType, table.ownerId)],
);

export const noteTemplates = sqliteTable("note_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  content: text("content").notNull(),
});

export const tradeRuleChecks = sqliteTable(
  "trade_rule_checks",
  {
    id: text("id").primaryKey(),
    tradeKey: text("trade_key")
      .notNull()
      .references(() => trades.key, { onDelete: "cascade" }),
    playbookId: text("playbook_id")
      .notNull()
      .references(() => playbooks.id, { onDelete: "cascade" }),
    rule: text("rule").notNull(),
    followed: integer("followed", { mode: "boolean" }).notNull(),
  },
  (table) => [index("trade_rule_checks_trade").on(table.tradeKey)],
);

export const progressRules = sqliteTable("progress_rules", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  stage: text("stage").notNull(),
  weekdaysJson: text("weekdays_json").notNull(),
  createdAt: text("created_at").notNull(),
  archivedAt: text("archived_at"),
});

export const progressChecks = sqliteTable(
  "progress_checks",
  {
    id: text("id").primaryKey(),
    ruleId: text("rule_id")
      .notNull()
      .references(() => progressRules.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    done: integer("done", { mode: "boolean" }).notNull(),
  },
  (table) => [index("progress_checks_date").on(table.date)],
);

export const missedTrades = sqliteTable("missed_trades", {
  id: text("id").primaryKey(),
  symbol: text("symbol").notNull(),
  direction: text("direction").notNull(),
  observedAt: text("observed_at").notNull(),
  playbookId: text("playbook_id").references(() => playbooks.id, { onDelete: "set null" }),
  entry: real("entry"),
  stop: real("stop"),
  target: real("target"),
  notes: text("notes").notNull().default(""),
  createdAt: text("created_at").notNull(),
  archivedAt: text("archived_at"),
});

export const tradeExcursions = sqliteTable("trade_excursions", {
  tradeKey: text("trade_key")
    .primaryKey()
    .references(() => trades.key, { onDelete: "cascade" }),
  fingerprint: text("fingerprint").notNull(),
  provider: text("provider").notNull(),
  symbol: text("symbol").notNull(),
  resolution: text("resolution").notNull(),
  fetchedAt: text("fetched_at").notNull(),
  estimateJson: text("estimate_json").notNull(),
});

export const marketCsvDatasets = sqliteTable(
  "market_csv_datasets",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    resolution: text("resolution").notNull(),
    currency: text("currency").notNull(),
    priceBasis: text("price_basis").notNull(),
    barsJson: text("bars_json").notNull(),
    barCount: integer("bar_count").notNull(),
    firstTime: integer("first_time").notNull(),
    lastTime: integer("last_time").notNull(),
    importedAt: text("imported_at").notNull(),
  },
  (table) => [index("market_csv_symbol_resolution").on(table.symbol, table.resolution)],
);

export const propAccounts = sqliteTable("prop_accounts", {
  id: text("id").primaryKey(),
  firm: text("firm").notNull(),
  name: text("name").notNull(),
  program: text("program").notNull(),
  status: text("status").notNull(),
  currency: text("currency").notNull(),
  sizeMinor: integer("size_minor"),
  parentId: text("parent_id").references((): AnySQLiteColumn => propAccounts.id),
  journalAccountId: text("journal_account_id").references(() => accounts.id, {
    onDelete: "set null",
  }),
  openedOn: text("opened_on").notNull(),
  closedOn: text("closed_on"),
  renewalOn: text("renewal_on"),
  renewalMinor: integer("renewal_minor"),
  notes: text("notes").notNull().default(""),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  revision: integer("revision").notNull().default(1),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const propEntries = sqliteTable(
  "prop_entries",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").references(() => propAccounts.id),
    firm: text("firm").notNull(),
    kind: text("kind").notNull(),
    category: text("category").notNull(),
    currency: text("currency").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    splitBps: integer("split_bps").notNull(),
    feeMinor: integer("fee_minor").notNull(),
    occurredOn: text("occurred_on").notNull(),
    dueOn: text("due_on"),
    status: text("status").notNull(),
    parentId: text("parent_id").references((): AnySQLiteColumn => propEntries.id),
    reference: text("reference").notNull().default(""),
    notes: text("notes").notNull().default(""),
    voided: integer("voided", { mode: "boolean" }).notNull().default(false),
    revision: integer("revision").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("prop_entries_account_date").on(table.accountId, table.occurredOn),
    index("prop_entries_date").on(table.occurredOn),
  ],
);

export const propReceipts = sqliteTable(
  "prop_receipts",
  {
    id: text("id").primaryKey(),
    payoutId: text("payout_id")
      .notNull()
      .references(() => propEntries.id),
    kind: text("kind").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    occurredOn: text("occurred_on").notNull(),
    reference: text("reference").notNull().default(""),
    notes: text("notes").notNull().default(""),
    voided: integer("voided", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("prop_receipts_payout").on(table.payoutId)],
);

export const propAudit = sqliteTable(
  "prop_audit",
  {
    id: text("id").primaryKey(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    beforeJson: text("before_json"),
    afterJson: text("after_json").notNull(),
    reason: text("reason").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("prop_audit_entity").on(table.entityType, table.entityId)],
);
