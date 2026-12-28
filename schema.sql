CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  market TEXT NOT NULL CHECK (market IN ('telegram', 'mrkt', 'portals', 'fragment')),
  collection TEXT NOT NULL,
  gift_number INTEGER NOT NULL,
  model TEXT NOT NULL,
  model_rarity REAL DEFAULT 0,
  backdrop TEXT NOT NULL,
  backdrop_rarity REAL DEFAULT 0,
  pattern TEXT NOT NULL,
  pattern_rarity REAL DEFAULT 0,
  price_gram REAL NOT NULL,
  model_floor REAL DEFAULT 0,
  collection_floor REAL DEFAULT 0,
  is_monochrome INTEGER DEFAULT 0,
  image_url TEXT DEFAULT '',
  buy_url TEXT NOT NULL,
  tg_url TEXT NOT NULL,
  listed_at INTEGER NOT NULL,
  created_at INTEGER DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_listings_listed_at ON listings(listed_at DESC);
CREATE INDEX IF NOT EXISTS idx_listings_market ON listings(market);
CREATE INDEX IF NOT EXISTS idx_listings_collection_model ON listings(collection, model);

CREATE TABLE IF NOT EXISTS model_floors (
  collection TEXT NOT NULL,
  model TEXT NOT NULL,
  floor_gram REAL NOT NULL,
  collection_floor_gram REAL DEFAULT 0,
  floor_portals REAL,
  floor_telegram REAL,
  floor_mrkt REAL,
  floor_fragment REAL,
  updated_at INTEGER DEFAULT (unixepoch()),
  PRIMARY KEY (collection, model)
);
CREATE TABLE IF NOT EXISTS floor_cache (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_market_floors (
  collection TEXT NOT NULL,
  model TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN ('telegram', 'mrkt', 'portals', 'fragment', 'tonnel')),
  price_gram REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (collection, model, market)
);

CREATE TABLE IF NOT EXISTS filters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER DEFAULT 1,
  collections_json TEXT DEFAULT '[]',
  models_json TEXT DEFAULT '[]',
  backdrops_json TEXT DEFAULT '[]',
  patterns_json TEXT DEFAULT '[]',
  min_price REAL,
  max_price REAL,
  numbers_expr TEXT DEFAULT '',
  rare_numbers_only INTEGER DEFAULT 0,
  min_below_floor_pct REAL DEFAULT 0,
  monochrome_mode TEXT DEFAULT 'any' CHECK (monochrome_mode IN ('any', 'only', 'without')),
  markets_json TEXT DEFAULT '[]',
  created_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS sent_alerts (
  listing_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  filter_id INTEGER,
  reason TEXT NOT NULL,
  sent_at INTEGER DEFAULT (unixepoch()),
  PRIMARY KEY (listing_id, user_id)
);

CREATE TABLE IF NOT EXISTS watchlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('collection', 'gift')),
  target_key TEXT NOT NULL,
  target_price_gram REAL,
  created_at INTEGER DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS market_status (
  market TEXT PRIMARY KEY,
  ok INTEGER DEFAULT 0,
  last_sync INTEGER,
  last_count INTEGER DEFAULT 0,
  last_error TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER PRIMARY KEY,
  show_number_pattern INTEGER DEFAULT 1,
  show_stars INTEGER DEFAULT 1,
  show_usdt INTEGER DEFAULT 1,
  show_collection_floor INTEGER DEFAULT 1,
  show_popularity INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  market TEXT NOT NULL,
  collection TEXT NOT NULL,
  model TEXT NOT NULL,
  price_gram REAL NOT NULL,
  sold_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id INTEGER PRIMARY KEY,
  tier INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS license_keys (
  code TEXT PRIMARY KEY,
  tier INTEGER NOT NULL,
  duration_days INTEGER NOT NULL,
  created_by INTEGER,
  used_by INTEGER,
  used_at INTEGER,
  created_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS listing_views (
  listing_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (listing_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_listing_views_listing_id ON listing_views(listing_id);

CREATE TABLE IF NOT EXISTS price_snapshots (
  bucket_ts INTEGER NOT NULL,
  collection TEXT NOT NULL,
  model TEXT NOT NULL,
  market TEXT NOT NULL,
  floor_gram REAL NOT NULL,
  avg_gram REAL NOT NULL,
  lots_count INTEGER NOT NULL,
  PRIMARY KEY (bucket_ts, collection, model, market)
);
CREATE INDEX IF NOT EXISTS idx_price_snapshots_lookup
  ON price_snapshots(collection, model, bucket_ts DESC);

CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  name TEXT,
  text TEXT,
  at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_chat_user_at ON chat(user_id, at DESC);
