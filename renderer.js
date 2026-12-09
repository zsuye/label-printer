// 全局变量
let labels = [];
let currentLabel = null;
let inputHistory = {};
let currentPdfPath = null;
let selectLabelRequestId = 0;

const versions = new WeakMap();
let dirty = false;
let formTimer;
let writing = Promise.resolve();
let writesPending = 0;
let generation = -1;

function formChanged() {
    if (!currentLabel) return;
    dirty = true;
    onFormDataChange();
    clearTimeout(formTimer);
    formTimer = setTimeout(() => flushForm().catch(reportError), 500);
}

function reportError(error) {
    const status = document.getElementById('storageError');
    status.textContent = '操作失败：' + (error.message || error);
}

async function flushForm() {
    clearTimeout(formTimer);
    if (!dirty || !currentLabel) return writing;
    const target = currentLabel;
    applyFormDataToLabel(target);
    dirty = false;
    try {
        await saveLabelsToStorage(target);
        renderLabelList();
    } catch (error) {
        if (currentLabel === target) dirty = true;
        throw error;
    }
}

function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

function getFormData() {
    const formData = {
        labelName: document.getElementById('labelName').value,
        productName: document.getElementById('productName').value,
        ingredients: document.getElementById('ingredients').value,
        standardNo: document.getElementById('standardNo').value,
        licenseNo: document.getElementById('licenseNo').value,
        shelfLifeType: document.getElementById('shelfLifeType').value,
        normalDays: document.getElementById('normalDays').value,
        frozenDays: document.getElementById('frozenDays').value,
        netContent: document.getElementById('netContent').value,
        boxSpec: document.getElementById('boxSpec').value,
        origin: document.getElementById('origin').value,
        usage: document.getElementById('usage').value,
        manufacturer: document.getElementById('manufacturer').value,
        phone: document.getElementById('phone').value,
        address: document.getElementById('address').value,
        allergen: document.getElementById('allergen').value,
        tips: document.getElementById('tips').value,
        extraFields: getExtraFields(),
        cornerTag: document.getElementById('cornerTag').value,
        barcode: document.getElementById('barcode').value.replace(/\D/g, ''),
        isBulkFood: document.getElementById('isBulkFood').checked,
        operator: document.getElementById('operator').value,
        operatorPhone: document.getElementById('operatorPhone').value
    };
    
    formData.shelfLife = generateShelfLifeText(formData);
    formData.storageCondition = generateStorageCondition(formData);
    return formData;
}

function applyFormDataToLabel(label, formData = getFormData()) {
    if (!label) return null;
    Object.assign(label, formData);
    return label;
}

// 保存标签 - 修复版
async function saveLabel(e, showMessage = true) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
    if (!currentLabel) return;
    
    try {
        await flushForm();
        renderLabelList();
        await saveInputHistory();
        
        if (showMessage) {
            showSuccessMessage('标签已保存到本机');
        }
    } catch (error) {
        console.error('保存标签时出错:', error);
        if (showMessage) {
            showSuccessMessage('保存失败：' + error.message);
        }
    }
    return false;
}


// 非阻塞的成功提示
function showSuccessMessage(message) {
    // 创建一个临时提示元素
    const toast = document.createElement('div');
    toast.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        background: #28a745;
        color: white;
        padding: 10px 20px;
        border-radius: 4px;
        box-shadow: 0 2px 5px rgba(0,0,0,0.2);
        z-index: 10000;
        animation: slideIn 0.3s ease;
    `;
    toast.textContent = message;
    document.body.appendChild(toast);
    
    // 3秒后自动消失
    setTimeout(() => {
        toast.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => {
            document.body.removeChild(toast);
        }, 300);
    }, 2000);
}

// 设置事件监听器 - 修复版
function setupEventListeners() {
    // 搜索
    document.getElementById('searchInput').addEventListener('input', renderLabelList);
    
    // 新增标签
    document.getElementById('addLabelBtn').addEventListener('click', createNewLabel);
    // 复制标签按钮
    document.getElementById('copyLabelBtn').addEventListener('click', copyCurrentLabel);
    
    // 导入导出
    document.getElementById('importBtn').addEventListener('click', importLabels);
    document.getElementById('exportBtn').addEventListener('click', exportLabels);
    
    // 保质期类型变化
    document.getElementById('shelfLifeType').addEventListener('change', updateShelfLifeInputs);
    
    // 纸张大小变化
    document.getElementById('paperSize').addEventListener('change', (e) => {
        const customInputs = document.getElementById('customSizeInputs');
        customInputs.style.display = e.target.value === 'custom' ? 'flex' : 'none';
    });
    
    // 营养成分表上传
    document.getElementById('nutritionImage').addEventListener('change', handleImageUpload);
    
    // 【新增】散装食品模式切换 - 作为标签属性的一部分
    document.getElementById('isBulkFood').addEventListener('change', (e) => {
        const bulkFields = document.querySelectorAll('.bulk-food-field');
        bulkFields.forEach(field => {
            field.style.display = e.target.checked ? 'block' : 'none';
        });
        // 更新生产日期标签文字（仅在打印区域）
        updateProductionDateLabel(e.target.checked);
        // 清空预览，提示重新预览
        currentPdfPath = null;
        document.getElementById('previewContent').innerHTML = '<p>模式已切换，点击预览按钮查看效果</p>';
    });
    
    // 表单提交
    const labelForm = document.getElementById('labelForm');
    labelForm.removeEventListener('submit', saveLabel);
    labelForm.addEventListener('submit', function(e) {
        e.preventDefault();
        e.stopPropagation();
        saveLabel(e);
        return false;
    }, false);
    
    // 删除标签
    document.getElementById('deleteLabelBtn').addEventListener('click', deleteCurrentLabel);
    
    // 添加额外字段
    document.getElementById('addExtraFieldBtn').addEventListener('click', addExtraField);
    
    // 预览和打印
    document.getElementById('previewBtn').addEventListener('click', previewLabel);
    document.getElementById('exportImageBtn').addEventListener('click', exportLabelImage);
    document.getElementById('printBtn').addEventListener('click', printLabel);
    
    // 生产日期变化时更新保质期至
    document.getElementById('productionDate').addEventListener('change', updateExpiryDate);

      // 添加全局键盘快捷键监听
    document.addEventListener('keydown', (e) => {
        // Ctrl+S 或 Cmd+S (Mac)
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault(); // 阻止浏览器默认的保存行为
            
            // 只有在编辑视图显示时才保存
            if (document.getElementById('editorView').style.display !== 'none' && currentLabel) {
                saveLabel();
            }
        }
        
        // 可选：添加其他快捷键
        // Ctrl+N 新建标签
        if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
            e.preventDefault();
            createNewLabel();
        }
        
        // Ctrl+P 打印（仅在有当前标签时）
        if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
            e.preventDefault();
            if (currentLabel) {
                printLabel();
            }
        }
        
        // Ctrl+E 导出
        if ((e.ctrlKey || e.metaKey) && e.key === 'e') {
            e.preventDefault();
            exportLabels();
        }
        
        // Ctrl+I 导入
        if ((e.ctrlKey || e.metaKey) && e.key === 'i') {
            e.preventDefault();
            importLabels();
        }
        
        // ESC 键清除建议列表
        if (e.key === 'Escape') {
            hideSuggestions();
        }
    });
    // 监听经营者字段变化
    document.getElementById('operator').addEventListener('input', (e) => {
        const isBulkFood = document.getElementById('isBulkFood').checked;
        if (isBulkFood) {
            updateProductionDateLabel(true);
            // 清空PDF缓存，需要重新预览
            currentPdfPath = null;
            document.getElementById('previewContent').innerHTML = '<p>经营者信息已变更，点击预览按钮查看效果</p>';
        }
    });
}

// 确保DOM加载完成后初始化 - 重要！
document.addEventListener('DOMContentLoaded', async () => {
    await loadLabels();
    await loadPrinters().catch(reportError);
    await loadInputHistory(); // 改为await确保加载完成
    
    // 先设置基础事件监听
    setupEventListeners();
    setupFormChangeListeners();
    const form = document.getElementById('labelForm');
    form.addEventListener('input', formChanged);
    form.addEventListener('change', formChanged);
    document.getElementById('extraFields').addEventListener('click', event => {
        if (event.target.matches('button')) removeExtraField(event.target);
    });
    setupSharedControls();
    
    // 然后设置输入记忆（延迟一下确保DOM完全就绪）
    setTimeout(() => {
        setupInputMemory();
    }, 100);
    
    // 设置今天的日期为默认生产日期
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('productionDate').value = today;
    
    // 添加CSS动画
    if (!document.getElementById('toastAnimations')) {
        const style = document.createElement('style');
        style.id = 'toastAnimations';
        style.textContent = `
            @keyframes slideIn {
                from { transform: translateX(100%); opacity: 0; }
                to { transform: translateX(0); opacity: 1; }
            }
            @keyframes slideOut {
                from { transform: translateX(0); opacity: 1; }
                to { transform: translateX(100%); opacity: 0; }
            }
        `;
        document.head.appendChild(style);
    }
});

// 调试函数 - 检查输入框状态
function checkInputStatus() {
    const inputs = document.querySelectorAll('input, textarea, select');
    console.log('===== 输入框状态检查 =====');
    inputs.forEach(input => {
        console.log(`${input.id || input.name || 'unnamed'}: 
            disabled=${input.disabled}, 
            readonly=${input.readOnly}, 
            type=${input.type},
            listeners=${input.onclick ? 'has-onclick' : 'no-onclick'}`);
    });
    
    // 检查是否有遮罩层
    const suggestionList = document.getElementById('suggestionList');
    console.log('建议列表状态:', suggestionList.style.display, suggestionList.style.zIndex);
}

// 在控制台可以调用这个函数来调试
window.debugInputs = checkInputStatus;

// 加载标签列表
async function loadLabels() {
    const rows = await window.electronAPI.getAllLabels();
    if (writesPending) return;
    const old = new Map(labels.map(label => [label.id, label]));
    const active = currentLabel;
    labels = rows.map(({ value, version }) => {
        const previous = old.get(value.id);
        if (previous && (versions.get(previous) === version || (previous === active && dirty))) return previous;
        versions.set(value, version);
        return value;
    });
    if (active) {
        const updated = labels.find(label => label.id === active.id);
        if (!updated && dirty) labels.push(active);
        else if (!updated) closeEditor();
        else if (updated !== active) {
            currentLabel = updated;
            fillForm(updated);
            onFormDataChange();
        }
    }
    renderLabelList();
}

// 渲染标签列表
function renderLabelList() {
    const labelList = document.getElementById('labelList');
    const searchTerm = document.getElementById('searchInput').value.toLowerCase();
    
    // 按标签名称排序
    const sortedLabels = [...labels].sort((a, b) => 
        (a.labelName || a.productName || '').localeCompare(b.labelName || b.productName || '', 'zh-CN')
    );

    // 过滤搜索结果（同时搜索标签名称和品名）
    const filteredLabels = sortedLabels.filter(label => 
        (label.labelName || label.productName || '').toLowerCase().includes(searchTerm) ||
        (label.productName || '').toLowerCase().includes(searchTerm)
    );
    
    labelList.innerHTML = '';
    
    filteredLabels.forEach((label, index) => {
        const item = document.createElement('div');
        item.className = 'label-item';
        item.dataset.id = label.id;
        
        if (currentLabel && currentLabel.id === label.id) {
            item.classList.add('active');
        }
        
        item.innerHTML = `
    <div class="label-item-name">${escapeText(label.labelName || label.productName || '未命名标签')}</div>
    <div class="label-item-info">${escapeText(label.productName)} | ${escapeText(label.netContent)}</div>
`;
        
        item.addEventListener('click', () => selectLabel(label));
        labelList.appendChild(item);
    });
}

// 选择标签
async function selectLabel(label) {
    const requestId = ++selectLabelRequestId;
    if (currentLabel && currentLabel.id !== label.id && document.getElementById('editorView').style.display !== 'none') {
        await flushForm();
        if (requestId !== selectLabelRequestId) return;
        renderLabelList();
    }
    
    const selectedLabel = labels.find(l => l.id === label.id) || label;
    currentLabel = selectedLabel;
    
    // 清空之前的PDF路径，确保切换标签后重新生成PDF
    currentPdfPath = null;
    
    // 更新列表选中状态
    document.querySelectorAll('.label-item').forEach(item => {
        item.classList.remove('active');
        if (item.dataset.id === selectedLabel.id) {
            item.classList.add('active');
        }
    });
    
    // 显示编辑器视图
    document.getElementById('welcomeView').style.display = 'none';
    document.getElementById('editorView').style.display = 'flex';
    
    // 填充表单
    fillForm(selectedLabel);
    
    // 加载该标签的打印设置
    await loadLabelSettings(selectedLabel.id);
    
    // 清空预览区域，提示用户需要重新预览
    document.getElementById('previewContent').innerHTML = '<p>标签已切换，点击预览按钮查看新标签效果</p>';
}


// 填充表单
function fillForm(label) {
    const nutritionInput = document.getElementById('nutritionImage');
    if (nutritionInput) {
        nutritionInput.value = '';
    }
    
    document.getElementById('labelName').value = label.labelName || '';
    document.getElementById('productName').value = label.productName || '';
    document.getElementById('ingredients').value = label.ingredients || '';
    document.getElementById('standardNo').value = label.standardNo || '';
    document.getElementById('licenseNo').value = label.licenseNo || '';
    document.getElementById('netContent').value = label.netContent || '';
    document.getElementById('boxSpec').value = label.boxSpec || '';
    document.getElementById('origin').value = label.origin || '';
    document.getElementById('usage').value = label.usage || '';
    document.getElementById('manufacturer').value = label.manufacturer || '';
    document.getElementById('phone').value = label.phone || '';
    document.getElementById('address').value = label.address || '';
    document.getElementById('allergen').value = label.allergen || '';
    document.getElementById('tips').value = label.tips || '';
    document.getElementById('cornerTag').value = label.cornerTag || '';
    document.getElementById('barcode').value = label.barcode || '';
    
    // 【新增】填充散装食品模式和字段
    const isBulkFood = label.isBulkFood || false;
    document.getElementById('isBulkFood').checked = isBulkFood;
    document.getElementById('operator').value = label.operator || '';
    document.getElementById('operatorPhone').value = label.operatorPhone || '';
    
    // 显示/隐藏散装食品字段
    const bulkFields = document.querySelectorAll('.bulk-food-field');
    bulkFields.forEach(field => {
        field.style.display = isBulkFood ? 'block' : 'none';
    });
    
    // 更新生产日期标签文字
    updateProductionDateLabel(isBulkFood);
    
    // 保质期类型
    document.getElementById('shelfLifeType').value = label.shelfLifeType || 'normal';
    updateShelfLifeInputs();
    
    document.getElementById('normalDays').value = label.normalDays || '';
    document.getElementById('frozenDays').value = label.frozenDays || '';
    
    // 营养成分表图片
    if (label.nutritionImage) {
        const preview = document.getElementById('nutritionPreview');
        preview.innerHTML = `<img src="${escapeText(label.nutritionImage)}" alt="营养成分表">`;
    } else {
        document.getElementById('nutritionPreview').innerHTML = '';
    }
    
    // 额外字段
    renderExtraFields(label.extraFields || []);
}

// 渲染额外字段
function renderExtraFields(fields) {
    const container = document.getElementById('extraFields');
    container.innerHTML = '';
    
    fields.forEach((field, index) => {
        const div = document.createElement('div');
        div.className = 'extra-field';
        div.innerHTML = `
            <input type="text" placeholder="字段名称" value="${escapeText(field.label)}" data-field="label">
            <input type="text" placeholder="字段值" value="${escapeText(field.value)}" data-field="value">
            <button type="button" class="btn btn-small">删除</button>
        `;
        container.appendChild(div);
    });
}

// 添加额外字段
function addExtraField() {
    const container = document.getElementById('extraFields');
    const div = document.createElement('div');
    div.className = 'extra-field';
    div.innerHTML = `
        <input type="text" placeholder="字段名称" data-field="label">
        <input type="text" placeholder="字段值" data-field="value">
        <button type="button" class="btn btn-small">删除</button>
    `;
    container.appendChild(div);
}

// 删除额外字段
function removeExtraField(indexOrElement) {
    if (typeof indexOrElement === 'number') {
        renderExtraFields(getExtraFields().filter((_, i) => i !== indexOrElement));
    } else {
        indexOrElement.parentElement.remove();
    }
    formChanged();
}

// 获取额外字段数据
function getExtraFields() {
    const fields = [];
    document.querySelectorAll('#extraFields .extra-field').forEach(field => {
        const label = field.querySelector('[data-field="label"]').value;
        const value = field.querySelector('[data-field="value"]').value;
        if (label || value) {
            fields.push({ label, value });
        }
    });
    return fields;
}



// 更新保质期输入框
function updateShelfLifeInputs() {
    const type = document.getElementById('shelfLifeType').value;
    const normalDays = document.getElementById('normalDays');
    const frozenDays = document.getElementById('frozenDays');
    
    switch(type) {
        case 'dual':
            normalDays.style.display = 'block';
            frozenDays.style.display = 'block';
            normalDays.placeholder = '常温天数';
            break;
        case 'frozen':
            normalDays.style.display = 'none';
            frozenDays.style.display = 'block';
            frozenDays.placeholder = '冷冻天数';
            break;
        case 'cold':
            normalDays.style.display = 'block';
            frozenDays.style.display = 'none';
            normalDays.placeholder = '冷藏天数';
            break;
        default:
            normalDays.style.display = 'block';
            frozenDays.style.display = 'none';
            normalDays.placeholder = '保质天数';
    }
}

// 处理图片上传
function handleImageUpload(e) {
    const file = e.target.files[0];
    const targetLabelId = currentLabel && currentLabel.id;
    if (!file) return;
    if (!targetLabelId) {
        e.target.value = '';
        return;
    }
    const formDataSnapshot = getFormData();
    
    const reader = new FileReader();
    reader.onload = async (event) => {
        const label = labels.find(l => l.id === targetLabelId);
        if (!label) {
            e.target.value = '';
            return;
        }
        
        if (currentLabel && currentLabel.id === targetLabelId) {
            applyFormDataToLabel(label);
        } else {
            Object.assign(label, formDataSnapshot);
        }
        label.nutritionImage = event.target.result;
        await saveLabelsToStorage(label);
        
        if (currentLabel && currentLabel.id === targetLabelId) {
            currentPdfPath = null;
            const preview = document.getElementById('nutritionPreview');
            preview.innerHTML = `<img src="${escapeText(event.target.result)}" alt="营养成分表">`;
            document.getElementById('previewContent').innerHTML = '<p>营养成分表已更新，点击预览按钮查看最新效果</p>';
        }
        
        e.target.value = '';
    };
    reader.onerror = () => {
        showSuccessMessage('营养成分表读取失败，请重新上传');
        e.target.value = '';
    };
    reader.readAsDataURL(file);
}

// 创建新标签
async function createNewLabel() {
    await flushForm();
    const label = {
        id: crypto.randomUUID(),
        labelName: '新标签',
        productName: '',
        createdAt: new Date().toISOString()
    };
    
    await saveLabelsToStorage(label);
    labels.push(label);
    renderLabelList();
    selectLabel(label);
}



// 复制当前标签
async function copyCurrentLabel() {
    await flushForm();
    if (!currentLabel) {
        showSuccessMessage('请先选择一个标签');
        return;
    }
    
    // 创建新标签，复制所有属性
    const newLabel = {
        ...currentLabel, // 复制所有属性
        id: crypto.randomUUID(), // 新的唯一ID
        labelName: `${currentLabel.labelName || currentLabel.productName} - 副本`, // 添加副本标识
        createdAt: new Date().toISOString()
    };
    
    // 如果有营养成分表图片，也复制
    if (currentLabel.nutritionImage) {
        newLabel.nutritionImage = currentLabel.nutritionImage;
    }
    
    // 如果有额外字段，深拷贝
    if (currentLabel.extraFields) {
        newLabel.extraFields = JSON.parse(JSON.stringify(currentLabel.extraFields));
    }
    
    // 添加到标签列表
    await saveLabelsToStorage(newLabel);
    labels.push(newLabel);
    renderLabelList();
    
    // 选中新标签
    selectLabel(newLabel);
    
    // 显示成功提示
    showSuccessMessage('标签复制成功！请修改标签名称');
    
    // 自动聚焦到标签名称输入框，方便用户修改
    setTimeout(() => {
        document.getElementById('labelName').focus();
        document.getElementById('labelName').select();
    }, 100);
}

// 生成保质期文本 - 符合GB7718-2025标准
function generateShelfLifeText(label) {
    const type = label.shelfLifeType;
    const normal = label.normalDays;
    const frozen = label.frozenDays;
    
    switch(type) {
        case 'normalWithCold':
            return `${normal}天`;
        case 'normalWithFrozen':
            return `${normal}天`;
        case 'frozen':
            return `${frozen}天`;
        case 'cold':
            return `${normal}天`;
        case 'dual':
            return `常温${normal}天，冷冻${frozen}天`;
        default:
            return `${normal}天`;
    }
}

// 生成贮存条件 - 符合GB7718-2025标准
function generateStorageCondition(label) {
    const type = label.shelfLifeType;
    
    switch(type) {
        case 'normalWithCold':
            return '常温贮存，开封后需冷藏';
        case 'normalWithFrozen':
            return '常温贮存，开封后需冷冻';
        case 'frozen':
            return '冷冻贮存（≤-18℃）';
        case 'cold':
            return '冷藏贮存（0~4℃）';
        case 'dual':
            return '常温贮存或冷冻贮存（≤-18℃）';
        default:
            return '常温贮存，避免阳光直射';
    }
}

function closeEditor() {
    clearTimeout(formTimer);
    dirty = false;
    currentLabel = null;
    currentPdfPath = null;
    document.getElementById('welcomeView').style.display = 'flex';
    document.getElementById('editorView').style.display = 'none';
}

async function deleteCurrentLabel() {
    const target = currentLabel;
    if (!target) return;
    await flushForm();
    await saveLabelsToStorage(target, 'delete');
    labels = labels.filter(label => label !== target);
    if (currentLabel === target) closeEditor();
    renderLabelList();
    showSuccessMessage('标签已移入回收站');
}

function saveLabelsToStorage(label, kind = 'set') {
    const snapshot = structuredClone(label);
    writesPending++;
    const save = writing.catch(() => {}).then(async () => {
        const version = await window.electronAPI.writeLabel(snapshot, versions.get(label) || null, kind);
        versions.set(label, version);
    });
    writing = save.finally(() => { writesPending--; });
    return writing;
}

// 加载打印机列表
async function loadPrinters() {
    const printers = await window.electronAPI.getPrinters();
    const select = document.getElementById('printerSelect');
    
    select.innerHTML = '<option value="">选择打印机...</option>';
    printers.forEach(printer => {
        const option = document.createElement('option');
        option.value = printer.name;
        option.textContent = printer.displayName || printer.name;
        if (printer.isDefault) {
            option.selected = true;
        }
        select.appendChild(option);
    });
}

// 加载标签设置
async function loadLabelSettings(labelId) {
    const settings = await window.electronAPI.getData(`labelSettings_${labelId}`) || {};
    if (!currentLabel || currentLabel.id !== labelId) return;
    
    const paperSize = settings.paperSize || '76x130mm';
    document.getElementById('paperSize').value = paperSize;
    if (paperSize === 'custom') {
        document.getElementById('customSizeInputs').style.display = 'flex';
        document.getElementById('customWidth').value = settings.customWidth || '';
        document.getElementById('customHeight').value = settings.customHeight || '';
    } else {
        document.getElementById('customSizeInputs').style.display = 'none';
        document.getElementById('customWidth').value = '';
        document.getElementById('customHeight').value = '';
    }
    
    document.getElementById('showProductNameOnTop').checked = settings.showProductNameOnTop === true;
    
    // 加载上次的生产日期
    const lastProductionDate = await window.electronAPI.getData('lastProductionDate');
    if (!currentLabel || currentLabel.id !== labelId) return;
    if (lastProductionDate) {
        document.getElementById('productionDate').value = lastProductionDate;
    }
}

// 保存标签设置
async function saveLabelSettings() {
    if (!currentLabel) return;
    
    const settings = {
        paperSize: document.getElementById('paperSize').value,
        customWidth: document.getElementById('customWidth').value,
        customHeight: document.getElementById('customHeight').value,
        showProductNameOnTop: document.getElementById('showProductNameOnTop').checked
    };
    
    await window.electronAPI.saveData(`labelSettings_${currentLabel.id}`, settings);
    
    // 保存生产日期/分装日期
    const productionDate = document.getElementById('productionDate').value;
    if (productionDate) {
        await window.electronAPI.saveData('lastProductionDate', productionDate);
    }
}

function updateProductionDateLabel(isBulkFood) {
    const dateField = document.getElementById('productionDate').parentElement.querySelector('label');
    if (dateField) {
        if (isBulkFood) {
            // 检查是否有经营者信息
            const hasOperator = document.getElementById('operator').value && 
                               document.getElementById('operator').value.trim() !== '';
            dateField.textContent = hasOperator ? '分装日期 *' : '生产日期 *';
        } else {
            dateField.textContent = '生产日期 *';
        }
    }
}

// 更新保质期到期日 - 改进版本
function updateExpiryDate() {
    if (!currentLabel) return;
    
    const productionDate = document.getElementById('productionDate').value;
    if (!productionDate) return;
    
    const date = new Date(productionDate);
    let expiryText = '';
    
    const type = currentLabel.shelfLifeType;
    const normal = parseInt(currentLabel.normalDays);
    const frozen = parseInt(currentLabel.frozenDays);
    
    if (type === 'dual' && normal && frozen) {
        const normalExpiry = new Date(date);
        normalExpiry.setDate(normalExpiry.getDate() + normal);
        const frozenExpiry = new Date(date);
        frozenExpiry.setDate(frozenExpiry.getDate() + frozen);
        
        expiryText = `常温${formatDate(normalExpiry)}，冷冻${formatDate(frozenExpiry)}`;
    } else if (type === 'frozen' && frozen) {
        const expiry = new Date(date);
        expiry.setDate(expiry.getDate() + frozen);
        expiryText = formatDate(expiry);
    } else if (normal) {
        const expiry = new Date(date);
        expiry.setDate(expiry.getDate() + normal);
        expiryText = formatDate(expiry);
    }
    
    currentLabel.expiryDate = expiryText;
    return expiryText;
}

// 格式化日期
function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}年${month}月${day}日`;
}

// 预览中的条形码占位（实际条形码由 PDF 生成）
function renderBarcodePlaceholder(barcode) {
    return `<div style="width:40px;min-width:40px;border:1px solid #333;background:repeating-linear-gradient(90deg,#000 0 2px,#fff 2px 4px);display:flex;align-items:center;justify-content:center;">
              <span style="writing-mode:vertical-rl;transform:rotate(180deg);background:#fff;padding:2px 1px;font-size:9px;letter-spacing:1px;">${escapeText(barcode)}</span>
            </div>`;
}

// 生成预览HTML - 改进版，支持自适应布局
function generatePreviewHTML(labelData, settings) {
    let html = '';
    // 60x80mm与70x70mm使用相同的小纸张逻辑
    const isSmallPaper = settings.paperSize === '70x70mm' || settings.paperSize === '60x80mm';
    const isMediumPaper = settings.paperSize === '70x100mm';
    const isCustomSmall = settings.paperSize === 'custom' &&
                         parseFloat(settings.customWidth) < 75 &&
                         parseFloat(settings.customHeight) < 75;
    const isBulkFood = settings.isBulkFood;
    let fontSize;
    if (isBulkFood) {
        if (isSmallPaper || isCustomSmall) {
            fontSize = '11px';
        } else if (isMediumPaper) {
            fontSize = '12px';
        } else {
            fontSize = '14px';
        }
    } else {
        if (isSmallPaper || isCustomSmall) {
            fontSize = '10px';
        } else if (isMediumPaper) {
            fontSize = '10px';
        } else {
            fontSize = '12px';
        }
    }
    html = `<div style="font-size:${fontSize};line-height:${isBulkFood ? '1.6' : '1.5'};">`;
    if (labelData.cornerTag) {
        const tagFontSize = '8px';
        html += `
            <div style="
                position: absolute;
                top: -5px;
                right: -5px;
                border: 1px solid #333;
                padding: 2px 4px;
                font-size: ${tagFontSize};
                line-height: 1.2;
                background: white;
                max-width: 50px;
                word-wrap: break-word;
                text-align: center;
                z-index: 10;
            ">${escapeText(labelData.cornerTag)}</div>
        `;
    }
    if (isBulkFood) {
        const titleSize = isSmallPaper ? '12px' : isMediumPaper ? '14px' : '16px';
        html += `<div style="text-align:center;font-size:${titleSize};font-weight:bold;margin-bottom:10px;border-bottom:1px solid #333;padding-bottom:5px;">散装食品标签</div>`;
    } else if (settings.showProductNameOnTop && labelData.productName) {
        const titleSize = isSmallPaper || isMediumPaper ? '11px' : '16px';
        html += `<div style="text-align:center;font-size:${titleSize};font-weight:bold;margin-bottom:8px;">${escapeText(labelData.productName)}</div>`;
    }
    let fields;
    if (isBulkFood) {
        fields = [
            { key: 'productName', label: '产品名称' },
            { key: 'origin', label: '产地' },
            { key: 'ingredients', label: '配料' },
            { key: 'licenseNo', label: '生产许可证号' },
            { key: 'productionDateBulk', label: '生产日期' },
            { key: 'shelfLife', label: '保质期' }
        ];
        if (labelData.packingDate) {
            fields.push({ key: 'packingDate', label: '分装日期' });
        }
        fields.push(
            { key: 'storageCondition', label: '贮存条件' },
            { key: 'usage', label: '食用方法' },
            { key: 'manufacturer', label: '生产商' },
            { key: 'address', label: '生产商地址' },
            { key: 'phone', label: '生产商电话' },
            { key: 'operator', label: '经营者' },
            { key: 'operatorPhone', label: '经营者电话' },
            { key: 'tips', label: '温馨提示' }
        );
    } else {
        fields = [
            { key: 'productName', label: '品名' },
            { key: 'ingredients', label: '配料' },
            { key: 'standardNo', label: '产品标准号' },
            { key: 'licenseNo', label: '生产许可证号' },
            { key: 'shelfLife', label: '保质期' },
            { key: 'productionDate', label: '生产日期' },
            { key: 'expiryDate', label: '保质期至' },
            { key: 'storageCondition', label: '贮存条件' },
            { key: 'netContent', label: '净含量' },
            { key: 'boxSpec', label: '箱规' },
            { key: 'origin', label: '产地' },
            { key: 'usage', label: '食用方法' },
            { key: 'manufacturer', label: '生产商' },
            { key: 'phone', label: '联系电话' },
            { key: 'address', label: '地址' },
            { key: 'allergen', label: '致敏物质提示' },
            { key: 'tips', label: '温馨提示' }
        ];
    }
    if (isSmallPaper || isCustomSmall) {
        html += '<div style="word-wrap:break-word;word-break:break-word;">';
        let fullText = '';
        const separator = '&nbsp;&nbsp;';
        for (const field of fields) {
            if (labelData[field.key]) {
                if (fullText) {
                    fullText += separator;
                }
                fullText += `<strong>${escapeText(field.label)}：</strong>${escapeText(labelData[field.key])}`;
            }
        }
        // 预包装食品显示额外字段
        if (!isBulkFood && labelData.extraFields && labelData.extraFields.length > 0) {
            for (const field of labelData.extraFields) {
                if (field.label && field.value) {
                    if (fullText) {
                        fullText += separator;
                    }
                    fullText += `<strong>${escapeText(field.label)}：</strong>${escapeText(field.value)}`;
                }
            }
        }
        html += fullText;
        html += '</div>';
        // 营养成分表（仅预包装食品）
        if (!isBulkFood && labelData.nutritionImage) {
            const hasBarcode = labelData.barcode && labelData.barcode.trim();
            if (hasBarcode) {
                html += `<div style="margin-top:8px;height:33%;max-height:33%;overflow:hidden;display:flex;gap:4px;">
                           <div style="flex:1;display:flex;align-items:center;justify-content:center;overflow:hidden;">
                             <img src="${escapeText(labelData.nutritionImage)}" style="width:100%;height:100%;object-fit:contain;">
                           </div>
                           ${renderBarcodePlaceholder(labelData.barcode)}
                         </div>`;
            } else {
                html += `<div style="margin-top:8px;height:33%;max-height:33%;overflow:hidden;display:flex;align-items:center;justify-content:center;">
                           <img src="${escapeText(labelData.nutritionImage)}" style="width:100%;height:100%;object-fit:contain;">
                         </div>`;
            }
        }
    } else {
        // 中等和大纸张：传统布局
        for (const field of fields) {
            if (labelData[field.key]) {
                html += `<div style="margin-bottom:${isBulkFood ? '4px' : '2px'};"><strong>${escapeText(field.label)}：</strong>${escapeText(labelData[field.key])}</div>`;
            }
        }
        // 预包装食品显示额外字段
        if (!isBulkFood && labelData.extraFields && labelData.extraFields.length > 0) {
            labelData.extraFields.forEach(field => {
                if (field.label && field.value) {
                    html += `<div><strong>${escapeText(field.label)}：</strong>${escapeText(field.value)}</div>`;
                }
            });
        }
        // 营养成分表（仅预包装食品）
        if (!isBulkFood && labelData.nutritionImage) {
            const hasBarcode = labelData.barcode && labelData.barcode.trim();
            if (isMediumPaper) {
                if (hasBarcode) {
                    html += `<div style="margin-top:8px;height:25%;max-height:25%;overflow:hidden;display:flex;gap:4px;">
                               <div style="flex:1;overflow:hidden;"><img src="${escapeText(labelData.nutritionImage)}" style="width:100%;height:100%;object-fit:contain;"></div>
                               ${renderBarcodePlaceholder(labelData.barcode)}
                             </div>`;
                } else {
                    html += `<div style="margin-top:8px;height:25%;max-height:25%;overflow:hidden;">
                               <img src="${escapeText(labelData.nutritionImage)}" style="width:100%;height:100%;object-fit:contain;">
                             </div>`;
                }
            } else {
                if (hasBarcode) {
                    html += `<div style="margin-top:10px;display:flex;gap:4px;align-items:stretch;">
                               <div style="flex:1;"><img src="${escapeText(labelData.nutritionImage)}" style="max-width:100%;"></div>
                               ${renderBarcodePlaceholder(labelData.barcode)}
                             </div>`;
                } else {
                    html += `<div style="margin-top:10px;">
                               <img src="${escapeText(labelData.nutritionImage)}" style="max-width:100%;">
                             </div>`;
                }
            }
        }
    }
    html += '</div>';
    return html;
}

// 更新预览区域的样式以适应不同纸张
function updatePreviewAreaStyle(settings) {
    const previewContent = document.getElementById('previewContent');
    // 判断纸张类型 - 60x80mm与70x70mm使用相同的小纸张逻辑
    const isSmallPaper = settings.paperSize === '70x70mm' || settings.paperSize === '60x80mm';
    const isMediumPaper = settings.paperSize === '70x100mm';
    const isCustomSmall = settings.paperSize === 'custom' &&
                         parseFloat(settings.customWidth) < 75 &&
                         parseFloat(settings.customHeight) < 75;
    if (isSmallPaper || isCustomSmall) {
        // 小纸张预览样式
        previewContent.style.minHeight = '300px';
        previewContent.style.maxHeight = '400px';
        previewContent.style.padding = '10px';
        previewContent.className = 'preview-content preview-content-small';
    } else if (isMediumPaper) {
        // 70x100mm预览样式
        previewContent.style.minHeight = '350px';
        previewContent.style.maxHeight = '500px';
        previewContent.style.padding = '12px';
        previewContent.className = 'preview-content preview-content-medium';
    } else {
        // 正常纸张预览样式
        previewContent.style.minHeight = '400px';
        previewContent.style.maxHeight = '600px';
        previewContent.style.padding = '15px';
        previewContent.className = 'preview-content';
    }
}

function buildExportImageFileName(label) {
    return (label.labelName || label.productName || '标签图片')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
        .replace(/\s+/g, ' ')
        .trim() || '标签图片';
}

// 预览标签 - 更新版
async function previewLabel(options = {}) {
    if (!currentLabel) {
        showSuccessMessage('请先选择一个标签');
        return false;
    }
    const updatePreview = options.updatePreview !== false;
    const cachePdf = options.cachePdf !== false;
    await flushForm();
    
    const productionDate = document.getElementById('productionDate').value;
    if (!productionDate) {
        const isBulkFood = currentLabel.isBulkFood || false;
        showSuccessMessage(isBulkFood ? '请输入分装日期' : '请输入生产日期');
        return false;
    }
    // 保存设置
    await saveLabelSettings();
    // 从标签数据读取是否为散装食品模式
    const isBulkFood = currentLabel.isBulkFood || false;
    // 准备标签数据
    let labelData = {
        ...currentLabel
    };
    if (isBulkFood) {
        // 散装食品模式
        const hasOperator = currentLabel.operator && currentLabel.operator.trim() !== '';
        
        if (hasOperator) {
            // 有经营者信息：显示生产日期和分装日期
            const packingDate = new Date(productionDate);
            const productionDateBulk = new Date(packingDate);
            productionDateBulk.setDate(productionDateBulk.getDate() - 2); // 生产日期为分装日期前两天
            labelData.packingDate = formatDate(packingDate);
            labelData.productionDateBulk = formatDate(productionDateBulk);
        } else {
            // 没有经营者信息：只显示生产日期（使用用户输入的日期）
            labelData.productionDateBulk = formatDate(new Date(productionDate));
            // 不设置 packingDate
        }
        
        // 计算保质期至（基于生产日期）
        if (currentLabel.normalDays) {
            const prodDate = labelData.productionDateBulk ? 
                new Date(labelData.productionDateBulk.replace(/年/g, '-').replace(/月/g, '-').replace(/日/g, '')) : 
                new Date(productionDate);
            const expiry = new Date(prodDate);
            expiry.setDate(expiry.getDate() + parseInt(currentLabel.normalDays));
            labelData.expiryDate = formatDate(expiry);
        }
    } else {
        // 预包装食品模式
        labelData.productionDate = formatDate(new Date(productionDate));
        labelData.expiryDate = updateExpiryDate();
    }
    // 获取打印设置
    const settings = {
        paperSize: document.getElementById('paperSize').value,
        customWidth: document.getElementById('customWidth').value,
        customHeight: document.getElementById('customHeight').value,
        showProductNameOnTop: document.getElementById('showProductNameOnTop').checked,
        isBulkFood: isBulkFood, // 传递模式标识
        hideExportImageFields: options.hideExportImageFields === true
    };
    if (updatePreview) {
        // 更新预览区域样式
        updatePreviewAreaStyle(settings);
    }
    // 生成PDF
    const generatedPdfPath = await window.electronAPI.generatePDF(labelData, settings);
    if (cachePdf) {
        currentPdfPath = generatedPdfPath;
    }
    if (updatePreview) {
        // 显示预览内容
        const previewContent = document.getElementById('previewContent');
        previewContent.innerHTML = generatePreviewHTML(labelData, settings);
    }
    return generatedPdfPath;
}

// 可选：也可以在表单发生变化时清空PDF缓存
function onFormDataChange() {
    // 当表单数据发生变化时，清空PDF缓存，确保下次预览/打印使用最新数据
    currentPdfPath = null;
    
    // 清空预览内容，提示用户重新预览
    const previewContent = document.getElementById('previewContent');
    if (previewContent.innerHTML !== '<p>点击预览按钮查看标签效果</p>') {
        previewContent.innerHTML = '<p>内容已修改，点击预览按钮查看最新效果</p>';
    }
}
// 可以为主要的输入框添加change监听器
function setupFormChangeListeners() {
    const mainInputs = [
        'productName', 'ingredients', 'standardNo', 'licenseNo',
        'netContent', 'boxSpec', 'origin', 'usage', 'manufacturer',
        'phone', 'address', 'allergen', 'tips', 'shelfLifeType',
        'normalDays', 'frozenDays', 'barcode'
    ];
    
    mainInputs.forEach(inputId => {
        const element = document.getElementById(inputId);
        if (element) {
            element.addEventListener('change', onFormDataChange);
            element.addEventListener('input', onFormDataChange);
        }
    });
    
    // 生产日期变化时也清空PDF缓存
    document.getElementById('productionDate').addEventListener('change', onFormDataChange);
}

// 显示生产日期确认弹窗，返回确认后的日期(YYYY-MM-DD)，取消则返回 null
function confirmProductionDate(initialDate, copies) {
    return new Promise((resolve) => {
        const modal = document.getElementById('dateConfirmModal');
        const input = document.getElementById('dateConfirmInput');
        const formatted = document.getElementById('dateConfirmFormatted');
        const copiesEl = document.getElementById('dateConfirmCopies');
        const titleEl = document.getElementById('dateConfirmTitle');
        const labelEl = document.getElementById('dateConfirmLabel');
        const okBtn = document.getElementById('dateConfirmOk');
        const cancelBtn = document.getElementById('dateConfirmCancel');

        // 散装食品+有经营者时，主输入框含义为"分装日期"
        const isBulkFood = currentLabel && currentLabel.isBulkFood;
        const hasOperator = isBulkFood && currentLabel.operator && currentLabel.operator.trim() !== '';
        const dateName = hasOperator ? '分装日期' : '生产日期';
        titleEl.textContent = `请确认${dateName}`;
        labelEl.textContent = dateName;

        input.value = initialDate;
        copiesEl.textContent = copies;
        const updateFormatted = () => {
            if (input.value) {
                formatted.textContent = formatDate(new Date(input.value));
            } else {
                formatted.textContent = '(未填写)';
            }
        };
        updateFormatted();

        const cleanup = () => {
            modal.style.display = 'none';
            input.removeEventListener('input', updateFormatted);
            okBtn.removeEventListener('click', onOk);
            cancelBtn.removeEventListener('click', onCancel);
            modal.removeEventListener('click', onOverlayClick);
            document.removeEventListener('keydown', onKey);
        };
        const onOk = () => {
            const v = input.value;
            if (!v) {
                showSuccessMessage(`请输入${dateName}`);
                return;
            }
            cleanup();
            resolve(v);
        };
        const onCancel = () => {
            cleanup();
            resolve(null);
        };
        const onOverlayClick = (e) => {
            if (e.target === modal) onCancel();
        };
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onCancel();
            } else if (e.key === 'Enter' && document.activeElement !== cancelBtn) {
                e.preventDefault();
                onOk();
            }
        };

        input.addEventListener('input', updateFormatted);
        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        modal.addEventListener('click', onOverlayClick);
        document.addEventListener('keydown', onKey);

        modal.style.display = 'flex';
        setTimeout(() => okBtn.focus(), 0);
    });
}

// 导出当前标签为JPG图片：先生成打印PDF，再从PDF渲染图片
async function exportLabelImage() {
    if (!currentLabel) {
        showSuccessMessage('请先选择一个标签');
        return;
    }

    const exportBtn = document.getElementById('exportImageBtn');
    const originalText = exportBtn.textContent;

    try {
        exportBtn.disabled = true;
        exportBtn.textContent = '导出中...';

        const exportPdfPath = await previewLabel({
            hideExportImageFields: true,
            updatePreview: false,
            cachePdf: false
        });
        if (!exportPdfPath) {
            return;
        }

        const result = await window.electronAPI.exportLabelImage(
            exportPdfPath,
            buildExportImageFileName(currentLabel)
        );

        if (result.success) {
            showSuccessMessage('图片导出成功！');
        } else if (!result.canceled) {
            showSuccessMessage(`图片导出失败：${result.error || '未知错误'}`);
        }
    } catch (error) {
        console.error('导出图片出错:', error);
        showSuccessMessage('图片导出过程中出现错误，请重试');
    } finally {
        exportBtn.disabled = false;
        exportBtn.textContent = originalText;
        hideSuggestions();
    }
}

// 打印标签
async function printLabel() {
    if (!currentLabel) {
        showSuccessMessage('请先选择一个标签');
        return;
    }

    const productionDate = document.getElementById('productionDate').value;
    if (!productionDate) {
        showSuccessMessage('请输入生产日期');
        return;
    }

    const printer = document.getElementById('printerSelect').value;
    if (!printer) {
        showSuccessMessage('请选择打印机');
        return;
    }

    const copies = parseInt(document.getElementById('printCopies').value) || 1;

    // 打印前确认生产日期
    const confirmedDate = await confirmProductionDate(productionDate, copies);
    if (!confirmedDate) {
        return;
    }
    if (confirmedDate !== productionDate) {
        document.getElementById('productionDate').value = confirmedDate;
        document.getElementById('productionDate').dispatchEvent(new Event('change', { bubbles: true }));
    }

    try {
        // 禁用打印按钮，防止重复点击
        const printBtn = document.getElementById('printBtn');
        printBtn.disabled = true;
        printBtn.textContent = '打印中...';
        
        // 强制重新生成PDF，确保打印的是当前标签
        // 移除 if (!currentPdfPath) 的判断，每次都重新生成
        const previewReady = await previewLabel();
        if (!previewReady) {
            return;
        }
        
        // 打印
        const result = await window.electronAPI.printPDF(currentPdfPath, printer, copies);
        
        if (result.success) {
            showSuccessMessage(`成功发送到打印机，共${copies}份`);
        } else {
            showSuccessMessage(`打印失败：${result.error || '未知错误'}`);
        }
    } catch (error) {
        console.error('打印出错:', error);
        showSuccessMessage('打印过程中出现错误，请重试');
    } finally {
        // 恢复打印按钮
        const printBtn = document.getElementById('printBtn');
        printBtn.disabled = false;
        printBtn.textContent = '打印';
        
        // 确保建议列表被隐藏
        hideSuggestions();
        
        // 重新聚焦到当前活动元素，防止焦点丢失
        if (document.activeElement && document.activeElement.tagName === 'BUTTON') {
            document.activeElement.blur();
        }
    }
}

// 导入标签
async function importLabels() {
    await flushForm();
    const imported = await window.electronAPI.importLabels();
    if (imported) {
        await loadLabels();
        showSuccessMessage('导入成功！');
    }
}

// 导出标签
async function exportLabels() {
    await flushForm();
    const success = await window.electronAPI.exportLabels();
    if (success) {
        showSuccessMessage('导出成功！');
    }
}

// 全局变量，用于控制建议列表的显示
let hideTimeout = null;
let isMouseOverSuggestions = false;

// 输入记忆功能
function setupInputMemory() {
    const inputs = document.querySelectorAll('input[type="text"], textarea, select');
    
    inputs.forEach(input => {
        input.addEventListener('focus', (e) => {
            showSuggestions(e.target);
        });
        
        input.addEventListener('blur', (e) => {
            // 更新输入历史
            updateInputHistory(e.target.id, e.target.value);
            

            
            // 处理建议列表
            hideTimeout = setTimeout(() => {
                if (!isMouseOverSuggestions) {
                    hideSuggestions();
                }
            }, 800);
        });
        
        input.addEventListener('keydown', (e) => {
            handleSuggestionNavigation(e);
        });
        
        input.addEventListener('input', (e) => {
            showSuggestions(e.target);
        });
    });
    
    // 点击其他地方隐藏建议列表
    document.addEventListener('click', (e) => {
        const suggestionList = document.getElementById('suggestionList');
        const isInput = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA';
        const isSuggestion = e.target.classList.contains('suggestion-item');
        const isSuggestionList = e.target.id === 'suggestionList' ||
                                e.target.closest('#suggestionList');
        
        if (!isInput && !isSuggestion && !isSuggestionList) {
            clearTimeout(hideTimeout);
            hideSuggestions();
        }
    });
}

// 显示建议列表 - 改进版
function showSuggestions(input) {
    // 清除之前的隐藏定时器
    if (hideTimeout) {
        clearTimeout(hideTimeout);
        hideTimeout = null;
    }
    
    // 确保输入框没有被禁用
    if (input.disabled || input.readOnly) {
        return;
    }
    
    const fieldId = input.id;
    if (!fieldId) return;
    
    const history = inputHistory[fieldId] || [];
    const currentValue = input.value.toLowerCase();
    
    const filtered = history.filter(item => 
        item && item.toLowerCase().includes(currentValue) && item !== input.value
    );
    
    const suggestionList = document.getElementById('suggestionList');
    
    if (filtered.length === 0) {
        hideSuggestions();
        return;
    }
    
    suggestionList.innerHTML = '';
    
    // 添加鼠标事件监听
    suggestionList.addEventListener('mouseenter', () => {
        isMouseOverSuggestions = true;
        if (hideTimeout) {
            clearTimeout(hideTimeout);
            hideTimeout = null;
        }
    });
    
    suggestionList.addEventListener('mouseleave', () => {
        isMouseOverSuggestions = false;
        // 鼠标离开建议列表后，延迟隐藏
        hideTimeout = setTimeout(() => {
            hideSuggestions();
        }, 300);
    });
    
    filtered.slice(0, 10).forEach((item, index) => {
        const div = document.createElement('div');
        div.className = 'suggestion-item';
        div.textContent = item;
        div.dataset.index = index;
        
        // 使用mousedown而不是click，避免blur事件冲突
        div.addEventListener('mousedown', (e) => {
            e.preventDefault(); // 阻止默认行为，防止输入框失去焦点
            e.stopPropagation(); // 阻止事件冒泡
            input.value = item;
            hideSuggestions();
            // 触发input事件，以便其他监听器能够响应
            input.dispatchEvent(new Event('input', { bubbles: true }));
            // 重新聚焦到输入框
            setTimeout(() => {
                input.focus();
            }, 10);
        });
        
        // 添加hover效果
        div.addEventListener('mouseenter', () => {
            // 清除之前的选中状态
            suggestionList.querySelectorAll('.suggestion-item').forEach(item => {
                item.classList.remove('selected');
            });
            div.classList.add('selected');
        });
        
        suggestionList.appendChild(div);
    });
    
    // 定位建议列表
    const rect = input.getBoundingClientRect();
    suggestionList.style.left = rect.left + 'px';
    suggestionList.style.top = (rect.bottom + 2) + 'px';
    suggestionList.style.width = rect.width + 'px';
    suggestionList.style.display = 'block';
    
    // 确保建议列表不会超出视窗
    const listRect = suggestionList.getBoundingClientRect();
    if (listRect.bottom > window.innerHeight) {
        suggestionList.style.top = (rect.top - listRect.height - 2) + 'px';
    }
    if (listRect.right > window.innerWidth) {
        suggestionList.style.left = (window.innerWidth - listRect.width - 10) + 'px';
    }
}

// 隐藏建议列表 - 改进版
function hideSuggestions() {
    const suggestionList = document.getElementById('suggestionList');
    if (suggestionList) {
        suggestionList.style.display = 'none';
        suggestionList.innerHTML = '';
        // 移除鼠标事件监听器（通过克隆节点的方式）
        const newSuggestionList = suggestionList.cloneNode(false);
        suggestionList.parentNode.replaceChild(newSuggestionList, suggestionList);
        newSuggestionList.id = 'suggestionList';
        newSuggestionList.className = 'suggestion-list';
    }
    
    // 重置状态
    isMouseOverSuggestions = false;
    if (hideTimeout) {
        clearTimeout(hideTimeout);
        hideTimeout = null;
    }
}

// 处理建议列表键盘导航 - 改进版
function handleSuggestionNavigation(e) {
    const suggestionList = document.getElementById('suggestionList');
    if (!suggestionList || suggestionList.style.display === 'none') return;
    
    const items = suggestionList.querySelectorAll('.suggestion-item');
    if (items.length === 0) return;
    
    const selected = suggestionList.querySelector('.selected');
    let index = selected ? parseInt(selected.dataset.index) : -1;
    
    switch(e.key) {
        case 'ArrowDown':
            e.preventDefault();
            index = (index + 1) % items.length;
            break;
        case 'ArrowUp':
            e.preventDefault();
            index = index <= 0 ? items.length - 1 : index - 1;
            break;
        case 'Enter':
            if (selected) {
                e.preventDefault();
                e.target.value = selected.textContent;
                hideSuggestions();
                // 触发input事件
                e.target.dispatchEvent(new Event('input', { bubbles: true }));
                return;
            }
            break;
        case 'Escape':
            e.preventDefault();
            hideSuggestions();
            return;
        case 'Tab':
            // Tab键时隐藏建议
            hideSuggestions();
            return;
        default:
            return;
    }
    
    items.forEach(item => item.classList.remove('selected'));
    if (items[index]) {
        items[index].classList.add('selected');
        // 确保选中项可见
        items[index].scrollIntoView({ block: 'nearest' });
    }
}

// 加载输入历史
async function loadInputHistory() {
    inputHistory = await window.electronAPI.getData('inputHistory') || {};
}

// 保存输入历史
async function saveInputHistory() {
    await window.electronAPI.saveData('inputHistory', inputHistory);
}

// 更新输入历史
function updateInputHistory(fieldId, value) {
    if (!value || !fieldId || value.trim() === '') return;
    
    if (!inputHistory[fieldId]) {
        inputHistory[fieldId] = [];
    }
    
    // 移除重复项
    inputHistory[fieldId] = inputHistory[fieldId].filter(item => item !== value);
    
    // 添加到开头
    inputHistory[fieldId].unshift(value);
    
    // 限制历史记录数量
    if (inputHistory[fieldId].length > 20) { // 增加到20条
        inputHistory[fieldId] = inputHistory[fieldId].slice(0, 20);
    }
    
    // 异步保存，避免阻塞
    setTimeout(() => {
        saveInputHistory();
    }, 100);
}
