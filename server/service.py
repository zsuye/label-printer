"""标签共享存储。SQLite 事务内比较基础版本并保留每一份不同的修改。"""
import hashlib
import hmac
import json
import os
import re
import sqlite3
import uuid
import zlib
from datetime import datetime, timezone
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

DATABASE = os.environ.get("LABEL_DATABASE", "labels.sqlite3")
TOKEN = os.environ["LABEL_TOKEN"]
LIMIT = 32 * 1024 * 1024
DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def connect():
    db = sqlite3.connect(DATABASE, timeout=20)
    db.row_factory = sqlite3.Row
    return db


def initialize():
    with closing(connect()) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS objects(hash TEXT PRIMARY KEY, content BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS events(
                seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
                key TEXT NOT NULL, base TEXT, kind TEXT NOT NULL, source TEXT NOT NULL,
                stamp TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS events_head ON events(key, active, seq);
        """)


def production_date(value):
    """返回可比较的生产日期，日期格式无效时返回 None。"""
    if not isinstance(value, str) or not DATE_PATTERN.fullmatch(value):
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return None


def write_event(db, e):
    key, ident, kind = e["key"], e["id"], e["kind"]
    if not re.fullmatch(r"(?:label/[^/]{1,180}|labelSettings_[^/]{1,180}|lastProductionDate|inputHistory)", key):
        raise ValueError("数据名称无效")
    if not re.fullmatch(r"[0-9a-f-]{32,64}", ident) or kind not in ("seed", "set", "delete", "restore"):
        raise ValueError("版本无效")
    if db.execute("SELECT 1 FROM events WHERE id=?", (ident,)).fetchone():
        return
    value = e["value"]
    if key.startswith("label/") and (not isinstance(value, dict) or str(value.get("id")) != key[6:]):
        raise ValueError("标签编号无效")
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
    digest = hashlib.sha256(raw).hexdigest()
    head = db.execute("SELECT id,kind,hash FROM events WHERE key=? AND active=1 ORDER BY seq DESC LIMIT 1", (key,)).fetchone()
    base = e.get("base")
    active = (head is None and base is None) or (head is not None and head["id"] == base)
    if key == "lastProductionDate" and head:
        # 生产日期按日期值合并。较晚日期可以覆盖较早日期，即使两台电脑基于不同的旧版本提交。
        current_raw = db.execute("SELECT content FROM objects WHERE hash=?", (head["hash"],)).fetchone()["content"]
        current_date = production_date(json.loads(zlib.decompress(current_raw)))
        incoming_date = production_date(value)
        if current_date and incoming_date:
            active = incoming_date >= current_date
    if head and head["kind"] == "delete" and kind != "restore":
        active = False
    db.execute("INSERT OR IGNORE INTO objects VALUES(?,?)", (digest, zlib.compress(raw, 3)))
    db.execute("INSERT INTO events(id,key,base,kind,source,stamp,hash,active) VALUES(?,?,?,?,?,?,?,?)",
               (ident, key, base, kind, str(e["source"])[:128], str(e["stamp"])[:64], digest, int(active)))


def read_events(db, after):
    result, size = [], 0
    rows = db.execute("""SELECT e.seq,e.id,e.key,e.base,e.kind,e.source,e.stamp,e.active,o.content
        FROM events e JOIN objects o ON e.hash=o.hash WHERE seq>? ORDER BY seq LIMIT 64""", (after,))
    for row in rows:
        raw = zlib.decompress(row["content"])
        if result and size + len(raw) > 4 * 1024 * 1024:
            break
        event = dict(row)
        del event["content"]
        event["value"] = json.loads(raw)
        result.append(event)
        size += len(raw)
    return result


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_request(self):
        path = urlsplit(self.path)
        if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + TOKEN):
            return self.reply(403, {"error": "无访问权限"})
        try:
            with closing(connect()) as db:
                if self.command == "GET" and path.path == "/get":
                    query = parse_qs(path.query)
                    if "key" in query:
                        row = db.execute("""SELECT e.id,e.kind,o.content FROM events e JOIN objects o
                            ON e.hash=o.hash WHERE e.key=? AND e.active=1 ORDER BY e.seq DESC LIMIT 1""",
                                         (query["key"][0],)).fetchone()
                        if not row:
                            return self.reply(404, {"error": "记录不存在"})
                        deleted = row["kind"] == "delete"
                        return self.reply(200, {"version": row["id"], "deleted": deleted,
                                                "value": None if deleted else json.loads(zlib.decompress(row["content"]))})
                    after = int(query.get("after", ["0"])[0])
                    return self.reply(200, {"events": read_events(db, after)})
                if self.command != "POST" or path.path != "/set":
                    return self.reply(404, {})
                length = int(self.headers.get("Content-Length", "0"))
                if length < 1 or length > LIMIT:
                    return self.reply(413, {"error": "请求大小超出限制"})
                batch = json.loads(self.rfile.read(length))
                single = isinstance(batch, dict)
                if single:
                    item = batch
                    batch = [{"id": item.get("id") or str(uuid.uuid4()), "key": item["key"],
                              "value": item["value"], "base": item.get("version"), "kind": "set",
                              "source": item.get("source", "接口写入"),
                              "stamp": datetime.now(timezone.utc).isoformat()}]
                if not isinstance(batch, list) or not 1 <= len(batch) <= 64:
                    raise ValueError("批次无效")
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    for event in batch:
                        write_event(db, event)
                if single:
                    row = db.execute("SELECT id,active FROM events WHERE id=?", (batch[0]["id"],)).fetchone()
                    return self.reply(200 if row["active"] else 409,
                                      {"version": row["id"], "conflict": not bool(row["active"])})
                self.reply(200, {"ok": True})
        except (ValueError, KeyError, TypeError) as error:
            self.reply(400, {"error": str(error)})
        except sqlite3.Error:
            self.log_error("SQLite operation failed")
            self.reply(503, {"error": "存储暂不可用"})

    do_GET = handle_request
    do_POST = handle_request


if __name__ == "__main__":
    initialize()
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("LABEL_PORT", 17846))), Handler).serve_forever()

