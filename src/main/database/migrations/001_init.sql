-- 001_init.sql
-- 剑网三副本账本 · 初始表结构
--
-- 设计原则：以"场次"为中心。一场副本 = raids 一行 + 明细若干行，
-- 聚合值冗余在 raids 上供列表直读。详见 doc/plan.md 第 4 节。
--
-- 注意：本文件是结构定义，执行时机为 M1 接入 better-sqlite3 之后。
-- 修改规则：只增不删，新增改动另起 002_xxx.sql。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- 角色档案
CREATE TABLE IF NOT EXISTS characters (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  server            TEXT NOT NULL,
  school            TEXT,
  school_confirmed  INTEGER NOT NULL DEFAULT 0,
  role_dir          TEXT,
  note              TEXT,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (name, server)
);

-- ---------------------------------------------------------------- 副本场次
CREATE TABLE IF NOT EXISTS raids (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id            INTEGER NOT NULL,
  dungeon_name            TEXT NOT NULL,
  difficulty              TEXT,
  started_at              DATETIME NOT NULL,
  ended_at                DATETIME,
  player_count            INTEGER,
  player_count_confirmed  INTEGER NOT NULL DEFAULT 0,
  include_in_stats        INTEGER NOT NULL DEFAULT 1,
  status                  TEXT NOT NULL DEFAULT 'draft'
                            CHECK (status IN ('draft', 'confirmed', 'excluded')),
  source                  TEXT NOT NULL DEFAULT 'auto'
                            CHECK (source IN ('auto', 'manual')),
  source_file             TEXT,
  content_hash            TEXT,
  income_total            REAL NOT NULL DEFAULT 0,
  expense_total           REAL NOT NULL DEFAULT 0,
  net_total               REAL NOT NULL DEFAULT 0,
  note                    TEXT,
  created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (character_id) REFERENCES characters (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_raids_char_time ON raids (character_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_raids_content_hash
  ON raids (content_hash) WHERE content_hash IS NOT NULL;

-- ---------------------------------------------------------------- 掉落明细
CREATE TABLE IF NOT EXISTS raid_loot (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  raid_id     INTEGER NOT NULL,
  record_key  TEXT,
  item_name   TEXT,
  quality     INTEGER,
  source_npc  TEXT,
  buyer       TEXT,
  price       REAL NOT NULL DEFAULT 0,
  category    TEXT NOT NULL DEFAULT 'loot'
                CHECK (category IN ('loot', 'subsidy', 'manual')),
  n_ui_id     INTEGER,
  occurred_at DATETIME,
  FOREIGN KEY (raid_id) REFERENCES raids (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_loot_raid ON raid_loot (raid_id);

-- ---------------------------------------------------------------- 收支明细
CREATE TABLE IF NOT EXISTS raid_accounts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  raid_id        INTEGER NOT NULL,
  record_key     TEXT,
  character_name TEXT NOT NULL,
  counterparty   TEXT,
  direction      TEXT NOT NULL CHECK (direction IN ('income', 'expense')),
  amount         REAL NOT NULL DEFAULT 0 CHECK (amount >= 0),
  kind           TEXT NOT NULL DEFAULT 'trade'
                   CHECK (kind IN ('salary', 'subsidy', 'trade', 'system', 'manual')),
  map_id         INTEGER,
  occurred_at    DATETIME,
  FOREIGN KEY (raid_id) REFERENCES raids (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_accounts_raid ON raid_accounts (raid_id);

-- ---------------------------------------------------------------- 导入日志
CREATE TABLE IF NOT EXISTS import_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  file_path     TEXT NOT NULL,
  content_hash  TEXT NOT NULL,
  import_key    TEXT NOT NULL,
  parsed_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status        TEXT NOT NULL
                  CHECK (status IN ('success', 'parse_error', 'skipped', 'duplicate')),
  error_message TEXT,
  raw_copy_path TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_import_key ON import_logs (import_key);
CREATE INDEX IF NOT EXISTS idx_import_hash ON import_logs (content_hash);

-- ---------------------------------------------------------------- 修改留痕
CREATE TABLE IF NOT EXISTS edit_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  target_table TEXT NOT NULL,
  target_id    INTEGER NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  before_json  TEXT,
  after_json   TEXT,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_edit_target ON edit_logs (target_table, target_id);
