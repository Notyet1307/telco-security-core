-- 一份数据库只对应一个客户域。版本号只在成功提交新增数据时递增。
CREATE TABLE local_scope(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  name TEXT NOT NULL
) STRICT;
CREATE TABLE revision(
  id INTEGER PRIMARY KEY,
  imported_at TEXT NOT NULL
) STRICT;
CREATE TABLE event(
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  source TEXT NOT NULL,
  revision INTEGER NOT NULL REFERENCES revision(id)
) STRICT;
CREATE TABLE fact(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('host_service','service_duty')),
  subject TEXT NOT NULL,
  target TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT CHECK(valid_to IS NULL OR valid_to > valid_from),
  recorded_at TEXT NOT NULL,
  source TEXT NOT NULL,
  supersedes TEXT UNIQUE REFERENCES fact(id),
  revision INTEGER NOT NULL REFERENCES revision(id)
) STRICT;
CREATE INDEX fact_lookup ON fact(kind,subject,valid_from,recorded_at);
PRAGMA application_id = 0x54534331;
PRAGMA user_version = 1;
