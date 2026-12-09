// 使用独立数据库和两个本机目录验证断网、并发以及请求重试。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { SharedStore } = require('../shared-store');

async function test() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'label-sync-test-'));
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const config = { url: 'http://127.0.0.1:' + port + '/', token: 'test-token' };
  const server = spawn(process.env.PYTHON || 'python', [path.resolve(__dirname, '../server/service.py')], {
    cwd: dir, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, LABEL_TOKEN: config.token, LABEL_PORT: String(port) }
  });
  const closed = once(server, 'exit');
  const client = (name, transport) => new SharedStore(path.join(dir, name), config, transport);
  const online = async store => {
    await store.sync();
    assert.equal(store.status, '已连接', store.lastError);
    assert.equal(store.data.pending.length, 0);
  };
  try {
    let status;
    for (let i = 0; i < 50 && status !== 403; i++) {
      try { status = (await fetch(config.url + 'get')).status; } catch { await sleep(100); }
    }
    assert.equal(status, 403);
    const original = { id: 'x', labelName: '原版' };
    const file = path.join(dir, 'legacy.json');
    fs.writeFileSync(file, JSON.stringify({ labels: [original], labelSettings_x: { paperSize: '60x80mm' } }));
    const a = client('a');
    a.migrate(file, '甲');
    await online(a);
    let b = client('b');
    const secondFile = path.join(dir, 'other.json');
    fs.writeFileSync(secondFile, JSON.stringify({ labels: [original, { id: 'y', labelName: '另一台电脑的标签' }] }));
    b.migrate(secondFile, '乙');
    await online(b);
    await online(a);
    assert.equal(a.labels().length, 2);
    assert.equal(a.data.events.length, 3);

    const key = 'label/x';
    const base = a.heads.get(key).id;
    a.save(key, { ...original, labelName: '甲的改动' }, base);
    await online(a);
    b.request = async () => { throw Error('模拟断网'); };
    const offline = b.save(key, { ...original, labelName: '乙的离线改动' }, base);
    await b.sync();
    assert.equal(b.status, '同步暂不可用');
    b = client('b');
    assert.equal(b.value(b.heads.get(key)).labelName, '乙的离线改动');
    assert.equal(b.data.pending[0].id, offline);
    await online(b);
    assert.equal(b.find(offline).active, 0);
    assert.equal(b.value(b.heads.get(key)).labelName, '甲的改动');
    b.restore(offline, b.heads.get(key).id);
    await online(b);
    await online(a);
    assert.equal(a.value(a.heads.get(key)).labelName, '乙的离线改动');

    const target = a.heads.get(key);
    a.save(key, a.value(target), target.id, 'delete');
    // 服务器已提交，但客户端未收到响应，重启后应去重。
    a.request = async (url, options) => {
      const response = await fetch(url, options);
      if (options.method === 'POST') throw Error('模拟回包丢失');
      return response;
    };
    await a.sync();
    assert.equal(a.data.pending.length, 1);
    const resumed = client('a');
    await online(resumed);
    const tombstone = resumed.heads.get(key);
    assert.equal(resumed.data.events.filter(e => e.kind === 'delete').length, 1);
    assert.equal(resumed.history(true).length, 1);
    const c = client('c');
    fs.writeFileSync(file, JSON.stringify({ labels: [{ ...original, labelName: '很久以前的副本' }] }));
    c.migrate(file);
    await online(c);
    assert.equal(c.labels().some(e => e.value.id === 'x'), false);
    assert.equal(c.heads.get(key).id, tombstone.id);
    c.restore(tombstone.id, tombstone.id);
    await online(c);
    await online(b);
    assert.equal(b.history(true).length, 0);
    assert.equal(b.value(b.heads.get(key)).labelName, '乙的离线改动');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.dir, '标签软件数据.json'))).labels,
      b.labels().map(e => e.value));
    const apiHeaders = { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' };
    const put = async value => fetch(config.url + 'set', {
      method: 'POST', headers: apiHeaders, body: JSON.stringify({ key: 'lastProductionDate', value })
    });
    assert.equal((await put('2026-12-08')).status, 200);
    assert.equal((await put('2026-12-09')).status, 200);
    assert.equal((await put('2026-12-08')).status, 409);
    const response = await fetch(config.url + 'get?key=lastProductionDate', { headers: apiHeaders });
    assert.equal((await response.json()).value, '2026-12-09');
    console.log('通过：旧数据合并、离线重启、两端冲突、历史还原、回包丢失重试、回收站和本机备份');
  } finally {
    server.kill();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
