const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const PDFDocument = require('pdfkit');
const { SharedStore } = require('./shared-store');

const DATA_FILE_NAME = '标签软件数据';

function resolveDataDir() {
  // electron-builder portable build: 实际 .exe 所在目录（而非自解压的 temp 目录）
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  // 其它打包形式：.exe 所在目录
  if (app.isPackaged) {
    return path.dirname(app.getPath('exe'));
  }
  // 开发模式：项目根目录
  return __dirname;
}

const dataDir = resolveDataDir();
const dataFilePath = path.join(dataDir, DATA_FILE_NAME + '.json');

function sanitizeFileName(name) {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || '标签图片';
}

function buildPdfRenderHtml(pdfPath, resultChannel) {
  const pdfJsUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.mjs')).href;
  const pdfWorkerUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.mjs')).href;
  const standardFontUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'standard_fonts')).href + '/';
  const cMapUrl = pathToFileURL(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'cmaps')).href + '/';

  return `<!doctype html>
<html>
<head>
  <meta charset="UTF-8">
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: #fff;
      overflow: hidden;
    }
    canvas {
      display: block;
      background: #fff;
    }
  </style>
</head>
<body>
  <canvas id="pdfCanvas"></canvas>
  <script>
    (async () => {
      const { ipcRenderer } = require('electron');
      const fs = require('fs');
      const pdfPath = ${JSON.stringify(pdfPath)};
      const resultChannel = ${JSON.stringify(resultChannel)};
      const pdfJsUrl = ${JSON.stringify(pdfJsUrl)};
      const workerUrl = ${JSON.stringify(pdfWorkerUrl)};
      const standardFontUrl = ${JSON.stringify(standardFontUrl)};
      const cMapUrl = ${JSON.stringify(cMapUrl)};

      try {
        const pdfjsLib = await import(pdfJsUrl);
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

        const bytes = new Uint8Array(fs.readFileSync(pdfPath));
        const pdf = await pdfjsLib.getDocument({
          data: bytes,
          standardFontDataUrl: standardFontUrl,
          cMapUrl,
          cMapPacked: true,
          useSystemFonts: true
        }).promise;
        const page = await pdf.getPage(1);
        const baseViewport = page.getViewport({ scale: 1 });
        const targetDpi = 300;
        const maxSide = 4096;
        let scale = targetDpi / 72;
        const longestSide = Math.max(baseViewport.width, baseViewport.height);
        if (longestSide * scale > maxSide) {
          scale = maxSide / longestSide;
        }

        const viewport = page.getViewport({ scale });
        const canvas = document.getElementById('pdfCanvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);

        const context = canvas.getContext('2d', { alpha: false });
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({
          canvasContext: context,
          viewport
        }).promise;

        const targetWidthUnits = 3;
        const targetHeightUnits = 4; // 宽:高 = 3:4，即长:宽 = 4:3
        const maxOutputSide = 4096;
        const maxOutputUnit = Math.floor(maxOutputSide / Math.max(targetWidthUnits, targetHeightUnits));
        let outputUnit = Math.max(
          Math.ceil(canvas.width / targetWidthUnits),
          Math.ceil(canvas.height / targetHeightUnits)
        );
        outputUnit = Math.max(1, Math.min(outputUnit, maxOutputUnit));
        const outputWidth = outputUnit * targetWidthUnits;
        const outputHeight = outputUnit * targetHeightUnits;

        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = outputWidth;
        exportCanvas.height = outputHeight;
        const exportContext = exportCanvas.getContext('2d', { alpha: false });
        exportContext.fillStyle = '#fff';
        exportContext.fillRect(0, 0, outputWidth, outputHeight);

        const drawScale = Math.min(1, outputWidth / canvas.width, outputHeight / canvas.height);
        const drawWidth = canvas.width * drawScale;
        const drawHeight = canvas.height * drawScale;
        const drawX = (outputWidth - drawWidth) / 2;
        const drawY = (outputHeight - drawHeight) / 2;
        exportContext.drawImage(canvas, drawX, drawY, drawWidth, drawHeight);

        ipcRenderer.send(resultChannel, {
          success: true,
          dataUrl: exportCanvas.toDataURL('image/jpeg', 0.95)
        });
      } catch (error) {
        ipcRenderer.send(resultChannel, {
          success: false,
          error: error && (error.stack || error.message) ? (error.stack || error.message) : String(error)
        });
      }
    })();
  </script>
</body>
</html>`;
}

async function renderPdfFirstPageToJpeg(pdfPath) {
  const resultChannel = `pdf-render-result-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const tempHtmlPath = path.join(app.getPath('temp'), `label_pdf_render_${Date.now()}_${Math.random().toString(36).slice(2)}.html`);
  let renderWindow = null;
  let timeoutId = null;
  let resultHandler = null;

  const cleanup = () => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (resultHandler) {
      ipcMain.removeListener(resultChannel, resultHandler);
      resultHandler = null;
    }
    if (renderWindow && !renderWindow.isDestroyed()) {
      renderWindow.close();
    }
    try {
      if (fs.existsSync(tempHtmlPath)) {
        fs.unlinkSync(tempHtmlPath);
      }
    } catch (e) {
      console.error('清理PDF渲染临时文件失败:', e);
    }
  };

  try {
    fs.writeFileSync(tempHtmlPath, buildPdfRenderHtml(pdfPath, resultChannel), 'utf8');

    renderWindow = new BrowserWindow({
      width: 1200,
      height: 1600,
      show: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false
      }
    });

    const resultPromise = new Promise((resolve, reject) => {
      resultHandler = (event, result) => {
        if (!result || !result.success) {
          reject(new Error(result?.error || 'PDF转图片失败'));
          return;
        }

        const base64 = result.dataUrl.replace(/^data:image\/jpeg;base64,/, '');
        resolve(Buffer.from(base64, 'base64'));
      };

      ipcMain.once(resultChannel, resultHandler);

      timeoutId = setTimeout(() => {
        reject(new Error('PDF转图片超时'));
      }, 30000);

      renderWindow.webContents.once('render-process-gone', (event, details) => {
        reject(new Error(`PDF转图片进程退出: ${details.reason}`));
      });
    });

    await renderWindow.loadFile(tempHtmlPath);
    const jpegBuffer = await resultPromise;
    cleanup();
    return jpegBuffer;
  } catch (error) {
    cleanup();
    throw error;
  }
}

let shared;
let syncTimer;
let backupTimer;
function scheduleBackup() {
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    try { shared.backup(); } catch (error) { shared.notice = '本机备份写入失败：' + error.message; }
  }, 1200);
}
function scheduleSync() {
  scheduleBackup();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => shared.sync(), 700);
}

function initializeStorage() {
  const profile = path.join(app.getPath('appData'), 'label-printer');
  const configFile = path.join(__dirname, 'cloud-access.json');
  const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile)) : {};
  shared = new SharedStore(path.join(profile, 'shared-data'), config);
  const files = fs.existsSync(dataFilePath) ? [dataFilePath] :
    [...new Set([app.getPath('userData'), profile].map(dir => path.join(dir, 'config.json')))];
  for (const file of files) {
    try {
      shared.migrate(file);
    } catch (error) {
      shared.notice = '旧数据导入失败，可从「导入」重试：' + error.message;
    }
  }
  scheduleBackup();
  shared.sync();
  setInterval(() => shared.sync(), 15000).unref();
}

let mainWindow;
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  mainWindow.loadFile('index.html');
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else app.whenReady().then(() => {
  initializeStorage();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});
app.on('before-quit', () => {
  if (shared?.data.pending.length) {
    try { shared.backup(); } catch (error) { console.error('写入备份失败', error); }
  }
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
ipcMain.handle('get-printers', async () => {
  const printers = await mainWindow.webContents.getPrintersAsync();
  return printers;
});
ipcMain.handle('save-data', (_event, key, value, base, kind) => {
  const id = shared.save(key, value, base, kind);
  scheduleSync();
  return id;
});
ipcMain.handle('get-data', (_event, key) => {
  const head = shared.heads.get(key);
  return head && { value: shared.value(head), version: head.id };
});
ipcMain.handle('get-all-labels', () => shared.labels());
ipcMain.handle('sync-status', () => shared.info());
ipcMain.handle('sync-now', async () => { await shared.sync(); return shared.info(); });
ipcMain.handle('list-history', (_event, trash) => shared.history(trash));
ipcMain.handle('view-version', (_event, id) => shared.value(shared.find(id)));
ipcMain.handle('restore-version', (_event, id, base) => {
  shared.restore(id, base);
  scheduleSync();
});
ipcMain.handle('open-backup', async () => {
  shared.backup();
  const error = await shell.openPath(shared.dir);
  if (error) throw new Error(error);
});
ipcMain.handle('export-labels', async () => {
  const labels = shared.labels().map(record => record.value);
  const { filePath } = await dialog.showSaveDialog({
    defaultPath: `labels_${new Date().toISOString().split('T')[0]}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (filePath) {
    fs.writeFileSync(filePath, JSON.stringify(labels, null, 2));
    return true;
  }
  return false;
});
ipcMain.handle('import-labels', async () => {
  const { filePaths } = await dialog.showOpenDialog({
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile']
  });
  if (filePaths && filePaths.length > 0) {
    shared.migrate(filePaths[0], '手动导入 · ' + require('os').hostname());
    scheduleSync();
    return true;
  }
  return null;
});
ipcMain.handle('generate-pdf', async (event, labelData, settings) => {
  const tempPath = path.join(app.getPath('temp'), `label_${Date.now()}.pdf`);
  const mmToPoints = (mm) => mm * 2.83465;
  let width, height;
  if (settings.paperSize === 'custom' && settings.customWidth && settings.customHeight) {
    width = mmToPoints(parseFloat(settings.customWidth));
    height = mmToPoints(parseFloat(settings.customHeight));
  } else if (settings.paperSize === '70x70mm') {
    width = mmToPoints(70);
    height = mmToPoints(70);
  } else if (settings.paperSize === '60x80mm') {
    // 60x80mm纸张 - PDF高度设大补偿打印机下移，但内容按实际高度布局
    width = mmToPoints(60);
    height = mmToPoints(100);  // PDF高度100mm
  } else if (settings.paperSize === '70x100mm') {
    width = mmToPoints(70);
    height = mmToPoints(100);
  } else {
    width = mmToPoints(76);
    height = mmToPoints(130);
  }
  // 60x80mm与70x70mm使用相同的小纸张逻辑
  const isSmallPaper = settings.paperSize === '70x70mm' || settings.paperSize === '60x80mm';
  const is60x80Paper = settings.paperSize === '60x80mm';
  const isMediumPaper = settings.paperSize === '70x100mm';
  const isBulkFood = settings.isBulkFood;
  
  // 60x80mm的实际纸张高度（用于营养成分表等底部元素定位）
  const actualPaperHeight = is60x80Paper ? mmToPoints(80) : height;
  
  // 边距设置
  let topMargin, sideMargin, bottomMargin;
  
  if (is60x80Paper) {
    topMargin = mmToPoints(2);      // 上边距2mm
    sideMargin = mmToPoints(2);     // 左右边距2mm
    bottomMargin = mmToPoints(2);   // 下边距2mm
  } else if (isSmallPaper || isMediumPaper) {
    topMargin = sideMargin = bottomMargin = mmToPoints(3);
  } else {
    topMargin = sideMargin = bottomMargin = mmToPoints(5);
  }
  
  const doc = new PDFDocument({
    size: [width, height],
    margins: {
      top: topMargin,
      bottom: bottomMargin,
      left: sideMargin,
      right: sideMargin
    }
  });
  const stream = fs.createWriteStream(tempPath);
  doc.pipe(stream);
  try {
    if (process.platform === 'win32') {
      const fontPath = 'C:/Windows/Fonts/simhei.ttf';
      if (fs.existsSync(fontPath)) {
        doc.registerFont('Chinese', fontPath);
      }
    }
  } catch (e) {
    console.log('Font registration failed:', e);
  }
  const contentWidth = width - (sideMargin * 2);
  // 使用actualPaperHeight计算内容高度，确保60x80mm布局正确
  const contentHeight = actualPaperHeight - topMargin - bottomMargin;
  let currentY = topMargin;
  
  let baseFontSize;
  if (isBulkFood) {
    if (isSmallPaper) {
      baseFontSize = 9;
    } else if (isMediumPaper) {
      baseFontSize = 10;
    } else {
      baseFontSize = Math.min(14, contentWidth / 18);
    }
  } else {
    if (isSmallPaper) {
      baseFontSize = 8;
    } else if (isMediumPaper) {
      baseFontSize = 8;
    } else {
      baseFontSize = Math.min(12, contentWidth / 20);
    }
  }
  if (isBulkFood) {
    doc.font('Chinese').fontSize(baseFontSize * 1.4)
       .text('散装食品标签', sideMargin, currentY, {
         width: contentWidth,
         align: 'center'
       });
    const textWidth = doc.widthOfString('散装食品标签');
    const lineY = currentY + baseFontSize * 1.5;
    const lineStartX = sideMargin + (contentWidth - textWidth) / 2;
    doc.moveTo(lineStartX, lineY)
       .lineTo(lineStartX + textWidth, lineY)
       .stroke();
    currentY += baseFontSize * 2.2;
  } else if (settings.showProductNameOnTop && labelData.productName) {
    doc.font('Chinese').fontSize(baseFontSize * 1.3)
       .text(labelData.productName, sideMargin, currentY, {
         width: contentWidth,
         align: 'center'
       });
    currentY += baseFontSize * 1.8;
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
  if (settings.hideExportImageFields) {
    const hiddenExportImageKeys = new Set([
      'productionDate',
      'productionDateBulk',
      'expiryDate',
      'packingDate',
      'phone',
      'operatorPhone'
    ]);
    fields = fields.filter(field => !hiddenExportImageKeys.has(field.key));
  }
  doc.fontSize(baseFontSize);
  if (labelData.cornerTag) {
    const tagText = labelData.cornerTag;
    const tagFontSize = 8;
    const tagPadding = 2;
    doc.font('Chinese').fontSize(tagFontSize);
    const tagWidth = Math.min(doc.widthOfString(tagText) + (tagPadding * 2), mmToPoints(15));
    const tagHeight = tagFontSize + (tagPadding * 2);
    const tagX = width - sideMargin - tagWidth - mmToPoints(2);
    const tagY = topMargin;
    doc.rect(tagX, tagY, tagWidth, tagHeight).stroke();
    doc.text(tagText, tagX + tagPadding, tagY + tagPadding, {
      width: tagWidth - (tagPadding * 2),
      height: tagHeight - (tagPadding * 2),
      align: 'center',
      lineBreak: true
    });
    doc.fontSize(baseFontSize);
  }
  if (isSmallPaper) {
    let fullText = '';
    const separator = '   ';
    const nutritionHeight = (!isBulkFood && labelData.nutritionImage) ? contentHeight * 0.33 : 0;
    const textAreaHeight = contentHeight - nutritionHeight;
    for (const field of fields) {
      if (labelData[field.key]) {
        if (fullText) {
          fullText += separator;
        }
        fullText += `${field.label}：${labelData[field.key]}`;
      }
    }
    // 预包装食品的额外字段
    if (!isBulkFood && labelData.extraFields && labelData.extraFields.length > 0) {
      for (const field of labelData.extraFields) {
        if (field.label && field.value) {
          if (fullText) {
            fullText += separator;
          }
          fullText += `${field.label}：${field.value}`;
        }
      }
    }
    if (fullText) {
      const maxTextHeight = textAreaHeight - 5;
      const textOptions = {
        width: contentWidth,
        align: 'left',
        lineBreak: true,
        wordSpacing: 0,
        characterSpacing: 0,
        lineGap: isBulkFood ? 1 : -1,
        paragraphGap: 0
      };
      const textHeight = doc.heightOfString(fullText, textOptions);
      if (textHeight > maxTextHeight) {
        doc.fontSize(baseFontSize * 0.9);
      }
      doc.font('Chinese').text(fullText, sideMargin, currentY, textOptions);
      currentY = topMargin + Math.min(textHeight, maxTextHeight);
    }
  } else {
    const lineGap = isBulkFood ? 3 : 2;
    for (const field of fields) {
      if (labelData[field.key]) {
        const text = `${field.label}：${labelData[field.key]}`;
        const lines = doc.heightOfString(text, { width: contentWidth });
        if (currentY + lines > height - bottomMargin) {
          break;
        }
        doc.font('Chinese').text(text, sideMargin, currentY, {
          width: contentWidth,
          align: 'left'
        });
        currentY += lines + lineGap;
      }
    }
    if (!isBulkFood && labelData.extraFields && labelData.extraFields.length > 0) {
      for (const field of labelData.extraFields) {
        if (field.label && field.value) {
          const text = `${field.label}：${field.value}`;
          const lines = doc.heightOfString(text, { width: contentWidth });
          if (currentY + lines > height - bottomMargin) {
            break;
          }
          doc.font('Chinese').text(text, sideMargin, currentY, {
            width: contentWidth,
            align: 'left'
          });
          currentY += lines + 2;
        }
      }
    }
  }
  const hasBarcode = !isBulkFood && labelData.barcode && String(labelData.barcode).trim();
  const barcodeColWidth = hasBarcode ? mmToPoints(14) : 0;
  const barcodeGap = hasBarcode ? mmToPoints(1) : 0;
  const nutritionImgWidth = contentWidth - barcodeColWidth - barcodeGap;

  if (!isBulkFood && (labelData.nutritionImage || hasBarcode)) {
    let imageY, imageHeight;
    if (isSmallPaper) {
      const totalUsableHeight = actualPaperHeight - topMargin - bottomMargin;
      imageHeight = totalUsableHeight * 0.4;
      imageY = actualPaperHeight - bottomMargin - imageHeight;
    } else if (isMediumPaper) {
      const totalUsableHeight = height - topMargin - bottomMargin;
      imageHeight = totalUsableHeight * 0.3;
      imageY = height - bottomMargin - imageHeight;
    } else {
      const remainingHeight = height - bottomMargin - currentY;
      imageY = currentY + 5;
      imageHeight = Math.min(remainingHeight - 5, contentWidth * 0.8);
    }
    const minUsableHeight = isSmallPaper ? 15 : 10;
    if (imageHeight > minUsableHeight) {
      if (labelData.nutritionImage) {
        try {
          const imageBuffer = Buffer.from(labelData.nutritionImage.split(',')[1], 'base64');
          doc.image(imageBuffer, sideMargin, imageY, {
            fit: [nutritionImgWidth, imageHeight],
            align: 'center',
            valign: 'center'
          });
        } catch (e) {
          console.error('Failed to add nutrition image:', e);
        }
      }
      if (hasBarcode) {
        try {
          const bwipjs = require('bwip-js');
          // 按条码列的宽高比反推条高，使条码尽量铺满整列且保持比例不失真：
          // rotate=R 后长边固定380px（scale=4 的 EAN-13 宽度），
          // 短边 ≈ 条高(mm) * (scale*72/25.4) + 27px（人读数字及留白）
          const pxPerMM = 4 * 72 / 25.4;
          const targetShortSide = 380 * barcodeColWidth / imageHeight;
          const barHeight = Math.max(10, Math.min(25, (targetShortSide - 27) / pxPerMM));
          const bcPng = await bwipjs.toBuffer({
            bcid: 'ean13',
            text: String(labelData.barcode).trim(),
            scale: 4,
            height: barHeight,
            includetext: true,
            textxalign: 'center',
            textsize: 8,
            rotate: 'R'
          });
          // 读取 PNG 实际像素，等比 contain 到条码列内并居中（源图比例已接近目标框，基本铺满）
          const pxW = bcPng.readUInt32BE(16);
          const pxH = bcPng.readUInt32BE(20);
          const sourceAspect = pxH / pxW;
          let renderW = barcodeColWidth;
          let renderH = renderW * sourceAspect;
          if (renderH > imageHeight) {
            renderH = imageHeight;
            renderW = renderH / sourceAspect;
          }
          const barcodeX = sideMargin + nutritionImgWidth + barcodeGap
                         + (barcodeColWidth - renderW) / 2;
          const barcodeY = imageY + (imageHeight - renderH) / 2;
          doc.image(bcPng, barcodeX, barcodeY, {
            width: renderW,
            height: renderH
          });
        } catch (e) {
          console.error('Failed to draw barcode:', e);
        }
      }
    }
  }
  doc.end();
  return new Promise((resolve) => {
    stream.on('finish', () => {
      resolve(tempPath);
    });
  });
});
ipcMain.handle('print-pdf', async (event, pdfPath, printerName, copies) => {
  try {
    if (process.platform === 'win32') {
      const ptp = require('pdf-to-printer');
      const options = {
        printer: printerName,
        copies: copies || 1,
        silent: true
      };
      await ptp.print(pdfPath, options);
      return { success: true };
    } else {
      const { exec } = require('child_process');
      const util = require('util');
      const execPromise = util.promisify(exec);
      let command;
      if (process.platform === 'darwin') {
        command = `lpr -P "${printerName}" -# ${copies || 1} "${pdfPath}"`;
      } else {
        command = `lp -d "${printerName}" -n ${copies || 1} "${pdfPath}"`;
      }
      await execPromise(command);
      return { success: true };
    }
  } catch (error) {
    console.error('Print error:', error);
    return { success: false, error: error.message };
  }
});
ipcMain.handle('preview-pdf', async (event, pdfPath) => {
  shell.openPath(pdfPath);
  return true;
});

ipcMain.handle('export-label-image', async (event, pdfPath, defaultFileName) => {
  try {
    const sourceWindow = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!sourceWindow || sourceWindow.isDestroyed()) {
      return { success: false, error: '窗口不可用' };
    }
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      return { success: false, error: 'PDF文件不存在，请先重新预览' };
    }

    const safeDefaultName = sanitizeFileName(defaultFileName);
    const { canceled, filePath } = await dialog.showSaveDialog(sourceWindow, {
      defaultPath: `${safeDefaultName}.jpg`,
      filters: [
        { name: 'JPG 图片', extensions: ['jpg', 'jpeg'] }
      ]
    });

    if (canceled || !filePath) {
      return { success: false, canceled: true };
    }

    const outputPath = /\.(jpe?g)$/i.test(filePath) ? filePath : `${filePath}.jpg`;
    const jpegBuffer = await renderPdfFirstPageToJpeg(pdfPath);
    fs.writeFileSync(outputPath, jpegBuffer);
    return { success: true, filePath: outputPath };
  } catch (error) {
    console.error('Export label image error:', error);
    return { success: false, error: error.message };
  }
});
