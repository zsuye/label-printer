const storageAPI = window.electronAPI;
const el = id => document.getElementById(id);
let historyRows = [];
let trashMode = false;
let shownRows = 50;
const kindNames = { seed: '导入', set: '保存', delete: '删除', restore: '恢复' };

function recordName(row) {
    if (row.key === 'inputHistory') return '输入记忆';
    if (row.key === 'lastProductionDate') return '上次生产日期';
    if (row.key.startsWith('labelSettings_')) {
        const label = labels.find(item => item.id === row.key.slice(14));
        return '打印设置 · ' + (label?.labelName || label?.productName || row.key.slice(14));
    }
    return row.title;
}

function button(text, action) {
    const element = document.createElement('button');
    element.className = 'btn btn-small';
    element.textContent = text;
    element.onclick = async () => {
        element.disabled = true;
        try { await action(); } catch (error) { reportError(error); }
        finally { element.disabled = false; }
    };
    return element;
}

function renderHistory() {
    const term = el('historySearch').value.trim().toLowerCase();
    const list = el('historyRows');
    list.replaceChildren();
    const matches = historyRows.filter(r => [recordName(r), r.source, kindNames[r.kind],
        r.conflict ? '不同版本' : ''].join(' ').toLowerCase().includes(term));
    if (!matches.length) list.textContent = term ? '没有匹配的记录' : (trashMode ? '回收站为空' : '暂无修改记录');
    for (const row of matches.slice(0, shownRows)) {
        const entry = document.createElement('section');
        entry.className = 'history-entry';
        const name = document.createElement('strong');
        name.textContent = recordName(row);
        const meta = document.createElement('small');
        meta.textContent = [new Date(row.stamp).toLocaleString('zh-CN'), row.source, kindNames[row.kind],
            row.conflict ? '不同版本，已保留' : (row.current ? '当前版本' : '')].filter(Boolean).join(' · ');
        const details = document.createElement('div');
        details.hidden = true;
        const actions = document.createElement('div');
        actions.className = 'history-actions';
        actions.append(button('查看内容', async () => {
            if (!details.childElementCount) {
                const value = await storageAPI.viewVersion(row.id);
                const pre = document.createElement('pre');
                pre.textContent = typeof value === 'string' ? value : JSON.stringify(value, (key, v) =>
                    key === 'nutritionImage' && v ? '见下图' : v, 2);
                details.append(pre);
                if (value?.nutritionImage?.startsWith('data:image/')) {
                    const img = document.createElement('img');
                    img.src = value.nutritionImage;
                    details.append(img);
                }
            }
            details.hidden = !details.hidden;
        }));
        if (!row.current || row.kind === 'delete') actions.append(button('恢复此版本', async () => {
            if (!confirm('将「' + recordName(row) + '」恢复为此版本？当前内容会保存在修改记录中。')) return;
            await flushForm();
            await storageAPI.restoreVersion(row.id, row.head);
            await loadLabels();
            await openHistory(trashMode);
            showSuccessMessage('已恢复此版本');
        }));
        entry.append(name, meta, actions, details);
        list.append(entry);
    }
    if (matches.length > shownRows) list.append(button('显示更多', () => { shownRows += 50; renderHistory(); }));
}

async function openHistory(trash) {
    await flushForm();
    trashMode = trash;
    historyRows = await storageAPI.listHistory(trash);
    el('historyTitle').textContent = trash ? '回收站' : '修改记录';
    shownRows = 50;
    if (!el('historyDialog').open) {
        el('historySearch').value = '';
        el('historyDialog').showModal();
    }
    renderHistory();
}

let checking = false;
async function refreshStorage() {
    if (checking) return;
    checking = true;
    try {
        const state = await storageAPI.syncStatus();
        const text = state.status === '同步暂不可用' ? '离线 · 使用本机数据' :
            (state.status === '已连接' && !state.pending ? '云端已同步' : state.status);
        el('syncStatus').textContent = text + (state.pending ? ' · ' + state.pending + ' 项待上传' : '');
        el('syncStatus').title = state.error || '';
        if (state.notice) el('storageError').textContent = state.notice;
        el('historyBtn').textContent = state.conflicts ? '修改记录 (' + state.conflicts + ')' : '修改记录';
        if (generation !== state.generation && !writesPending && !dirty) {
            await loadLabels();
            generation = state.generation;
        }
    } finally { checking = false; }
}

function setupSharedControls() {
    el('historyBtn').onclick = () => openHistory(false);
    el('trashBtn').onclick = () => openHistory(true);
    el('backupBtn').onclick = () => storageAPI.openBackup();
    el('syncBtn').onclick = async () => {
        el('syncBtn').disabled = true;
        try { await flushForm(); await storageAPI.syncNow(); await refreshStorage(); }
        finally { el('syncBtn').disabled = false; }
    };
    el('closeHistory').onclick = () => el('historyDialog').close();
    el('historySearch').oninput = () => { shownRows = 50; renderHistory(); };
    refreshStorage().catch(reportError);
    setInterval(() => refreshStorage().catch(reportError), 1800);
}

window.addEventListener('unhandledrejection', event => {
    reportError(event.reason);
    event.preventDefault();
});
window.addEventListener('beforeunload', event => {
    if (!dirty && !writesPending) return;
    event.returnValue = false;
    flushForm().then(() => window.close()).catch(reportError);
});
