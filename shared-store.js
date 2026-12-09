const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const atomic = require('atomically');

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const keyPattern = /^(?:label\/[^/]{1,180}|labelSettings_[^/]{1,180}|lastProductionDate|inputHistory)$/u;

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}

class SharedStore {
  constructor(dir, config, request = fetch) {
    this.dir = dir;
    this.config = config;
    this.request = request;
    this.index = path.join(dir, 'index.json');
    this.objects = path.join(dir, 'objects');
    fs.mkdirSync(this.objects, { recursive: true });
    this.data = fs.existsSync(this.index)
      ? JSON.parse(fs.readFileSync(this.index, 'utf8'))
      : { cursor: 0, events: [], pending: [], imports: {}, lastSync: null };
    this.status = '正在连接';
    this.notice = '';
    this.generation = 0;
    this.refreshHeads();
  }

  refreshHeads() {
    this.heads = new Map();
    for (const event of this.data.events) {
      if (event.active) this.heads.set(event.key, event);
    }
    for (const event of this.data.pending) {
      const head = this.heads.get(event.key);
      event.active = (head?.id || null) === event.base && (head?.kind !== 'delete' || event.kind === 'restore');
      if (event.active) this.heads.set(event.key, event);
    }
  }

  commit(next) {
    atomic.writeFileSync(this.index, JSON.stringify(next));
    this.data = next;
    this.refreshHeads();
    this.generation++;
  }

  pack(value) {
    const raw = Buffer.from(JSON.stringify(sorted(value)));
    if (raw.length > 30 * 1024 * 1024) throw new Error('单条记录超过 30 MB，请缩小图片后重试');
    const hash = sha(raw);
    const file = path.join(this.objects, hash);
    if (!fs.existsSync(file)) atomic.writeFileSync(file, zlib.gzipSync(raw, { level: 3 }));
    return hash;
  }

  value(event) {
    return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(this.objects, event.hash))));
  }

  make(key, value, base, kind, source = os.hostname()) {
    if (!keyPattern.test(key)) throw new Error('数据名称无效');
    if (key.startsWith('label/') && (!value || String(value.id) !== key.slice(6))) throw new Error('标签编号无效');
    const hash = this.pack(value);
    const id = kind === 'seed' ? sha(key + '\n' + hash) : crypto.randomUUID();
    const title = key.startsWith('label/') ? (value.labelName || value.productName || '未命名标签') : key;
    return { id, key, base, kind, source, stamp: new Date().toISOString(), hash, title };
  }

  save(key, value, base, kind = 'set') {
    const event = this.make(key, value, base ?? null, kind);
    const head = this.heads.get(key);
    if (kind === 'set' && head?.hash === event.hash && head.kind !== 'delete') return head.id;
    this.commit({ ...this.data, pending: [...this.data.pending, event] });
    return event.id;
  }

  migrate(file, source = os.hostname()) {
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file);
    const fingerprint = sha(raw);
    if (this.data.imports[file] === fingerprint) return;
    const data = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    const labels = Array.isArray(data) ? data : data.labels;
    if (labels !== undefined && !Array.isArray(labels)) throw new Error('旧文件中的标签列表格式有误');
    const known = new Set([...this.data.events, ...this.data.pending].map(event => event.key + ':' + event.hash));
    const added = [];
    const add = (key, value) => {
      const event = this.make(key, value, null, 'seed', source);
      const contentId = event.key + ':' + event.hash;
      if (!known.has(contentId)) {
        known.add(contentId);
        added.push(event);
      }
    };
    for (const label of labels || []) {
      if (!label || typeof label !== 'object' || Array.isArray(label)) throw new Error('旧文件包含无效标签');
      const id = String(label.id ?? sha(JSON.stringify(sorted(label))));
      add('label/' + id, { ...label, id });
    }
    for (const [key, value] of Object.entries(data)) {
      if (keyPattern.test(key) && !key.startsWith('label/')) add(key, value);
    }
    this.commit({ ...this.data, pending: [...this.data.pending, ...added],
      imports: { ...this.data.imports, [file]: fingerprint } });
  }

  labels() {
    return [...this.heads.values()].filter(e => e.key.startsWith('label/') && e.kind !== 'delete')
      .map(e => ({ value: this.value(e), version: e.id }));
  }

  history(trash) {
    const events = trash ? [...this.heads.values()].filter(e => e.kind === 'delete') :
      [...this.data.events, ...this.data.pending];
    return events.slice().reverse().map(e => ({
      id: e.id, key: e.key, title: e.title, kind: e.kind, source: e.source, stamp: e.stamp,
      conflict: !e.active, current: this.heads.get(e.key)?.id === e.id,
      head: this.heads.get(e.key)?.id
    }));
  }

  find(id) {
    const event = this.data.pending.find(e => e.id === id) || this.data.events.find(e => e.id === id);
    if (!event) throw new Error('找不到该版本');
    return event;
  }

  restore(id, expected) {
    const event = this.find(id);
    if (this.heads.get(event.key)?.id !== expected) throw new Error('该记录已有新版本，请重新打开历史记录');
    return this.save(event.key, this.value(event), expected, 'restore');
  }

  async api(route, body) {
    const headers = { Authorization: 'Bearer ' + this.config.token };
    const options = { headers, signal: AbortSignal.timeout(25000), redirect: 'error' };
    if (body) {
      options.method = 'POST';
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const res = await this.request(this.config.url + route, options);
    if (!res.ok) throw new Error('服务返回 ' + res.status);
    return res.json();
  }

  async pull() {
    for (;;) {
      const { events } = await this.api('get?after=' + this.data.cursor);
      if (!events.length) return;
      const incoming = events.map(({ value, ...event }) => ({
        ...event, hash: this.pack(value),
        title: event.key.startsWith('label/') ? value.labelName || value.productName || '未命名标签' : event.key
      }));
      const seen = new Set(incoming.map(e => e.id));
      this.commit({ ...this.data, cursor: incoming.at(-1).seq, events: this.data.events.concat(incoming),
        pending: this.data.pending.filter(e => !seen.has(e.id)) });
    }
  }

  async exchange() {
    try {
      await this.pull();
      while (this.data.pending.length) {
        const batch = [];
        let bytes = 0;
        for (const event of this.data.pending.slice(0, 64)) {
          const entry = { ...event, value: this.value(event) };
          const size = Buffer.byteLength(JSON.stringify(entry));
          if (batch.length && bytes + size > 4 * 1024 * 1024) break;
          batch.push(entry);
          bytes += size;
        }
        await this.api('set', batch);
        await this.pull();
      }
      this.status = '已连接';
      const lastSync = new Date().toISOString();
      // 空轮询不重写整个历史索引。
      if (!this.data.lastSync || this.backedUpCursor !== this.data.cursor) {
        this.backup();
        this.commit({ ...this.data, lastSync });
        this.backedUpCursor = this.data.cursor;
      }
    } catch (error) {
      this.status = '同步暂不可用';
      this.lastError = error.message;
    }
  }

  sync() {
    if (!this.running) this.running = this.exchange().finally(() => { this.running = null; });
    return this.running;
  }

  backup() {
    const data = { labels: [] };
    for (const event of this.heads.values()) {
      if (event.kind === 'delete') continue;
      const value = this.value(event);
      if (event.key.startsWith('label/')) data.labels.push(value);
      else data[event.key] = value;
    }
    atomic.writeFileSync(path.join(this.dir, '标签软件数据.json'), JSON.stringify(data, null, 2));
  }

  info() {
    return { status: this.status, error: this.status === '同步暂不可用' ? this.lastError : '',
      pending: this.data.pending.length, generation: this.generation, notice: this.notice,
      conflicts: this.data.events.filter(e => !e.active && e.key.startsWith('label/')).length };
  }
}

module.exports = { SharedStore };
