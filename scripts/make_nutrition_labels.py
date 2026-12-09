# -*- coding: utf-8 -*-
"""生成紧凑版营养成分表图片（GB 28050 风格，300DPI，适合小包装打印）"""
import os
from PIL import Image, ImageDraw, ImageFont

FONT_REG = "C:/Windows/Fonts/msyh.ttc"      # 微软雅黑
FONT_BOLD = "C:/Windows/Fonts/msyhbd.ttc"  # 微软雅黑粗体

# 字号（打印在 60~80mm 宽标签上仍清晰）
F_NAME = 34      # 样品名称/规格
F_TITLE = 54     # 营养成分表
F_HEAD = 34      # 表头
F_BODY = 36      # 表格内容
F_NOTE = 30      # 底部提示

W = 1050          # 图片宽度（300DPI 下约 89mm，缩小打印依旧清晰）
MARGIN = 20
PAD_X = 18        # 单元格左右内边距
LINE_H_HEAD = 62
LINE_H_BODY = 58
LINE_H_NOTE = 54

# 三列宽度比例：项目 / 每100克 / NRV%
COL_RATIO = (0.33, 0.39, 0.28)

LABELS = [
    {
        "file": "臭宝5.0版大片腐竹包_营养成分表.png",
        "name": "臭宝5.0版大片腐竹包",
        "spec": "20g/包",
        "rows": [
            ("能量", "2662 千焦（kJ）", "32%"),
            ("蛋白质", "26.0 克（g）", "43%"),
            ("脂肪", "53.7 克（g）", "90%"),
            ("—饱和脂肪", "8.3 克（g）", "42%"),
            ("碳水化合物", "13.7 克（g）", "5%"),
            ("—糖", "5.1 克（g）", ""),
            ("钠", "8 毫克（mg）", "0%"),
        ],
    },
    {
        "file": "响铃卷_营养成分表.png",
        "name": "响铃卷",
        "spec": "12g/包",
        "rows": [
            ("能量", "3085 千焦（kJ）", "37%"),
            ("蛋白质", "17.8 克（g）", "30%"),
            ("脂肪", "72.3 克（g）", "121%"),
            ("—饱和脂肪", "11.7 克（g）", "59%"),
            ("碳水化合物", "6.3 克（g）", "2%"),
            ("—糖", "0.8 克（g）", ""),
            ("钠", "0 毫克（mg）", "0%"),
        ],
    },
    {
        "file": "腐竹_营养成分表.png",
        "name": "腐竹",
        "spec": "500g/包",
        "rows": [
            ("能量", "1816 千焦（kJ）", "22%"),
            ("蛋白质", "36.9 克（g）", "62%"),
            ("脂肪", "21.0 克（g）", "35%"),
            ("—饱和脂肪", "3.2 克（g）", "16%"),
            ("碳水化合物", "24.2 克（g）", "8%"),
            ("—糖", "7.9 克（g）", ""),
            ("钠", "41 毫克（mg）", "2%"),
        ],
    },
]

NOTE = "儿童青少年应避免过量摄入盐油糖。"
PURE_TABLE = True  # True=只输出标题+表格，不含样品名称/规格
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "营养成分表")


def font(path, size):
    return ImageFont.truetype(path, size)


def text_center_y(draw, y0, y1, text, fnt):
    """返回让文字在 [y0,y1] 内垂直居中的 y 坐标。"""
    bbox = draw.textbbox((0, 0), text, font=fnt)
    h = bbox[3] - bbox[1]
    return y0 + (y1 - y0 - h) / 2 - bbox[1]


def draw_label(item):
    f_title = font(FONT_BOLD, F_TITLE)
    f_head = font(FONT_BOLD, F_HEAD)
    f_body = font(FONT_REG, F_BODY)
    f_note = font(FONT_REG, F_NOTE)

    # 先在临时画布上测量，确定紧凑的总高度
    probe = Image.new("RGB", (10, 10))
    d = ImageDraw.Draw(probe)

    table_w = W - 2 * MARGIN
    xs = [MARGIN]
    for r in COL_RATIO:
        xs.append(xs[-1] + int(table_w * r))
    xs[-1] = W - MARGIN

    head_h = LINE_H_HEAD
    body_h = LINE_H_BODY * len(item["rows"])
    note_h = LINE_H_NOTE
    table_h = head_h + body_h + note_h

    title_h = F_TITLE + 14
    title_gap = 8  # 标题与表格间距
    if PURE_TABLE:
        H = MARGIN + title_h + title_gap + table_h + MARGIN
    else:
        f_name = font(FONT_REG, F_NAME)
        name_block_h = 2 * (F_NAME + 8)
        top_gap = 8  # 名称区与标题间距
        H = MARGIN + name_block_h + top_gap + title_h + title_gap + table_h + MARGIN

    img = Image.new("RGB", (W, H), "white")
    draw = ImageDraw.Draw(img)

    y = MARGIN
    if not PURE_TABLE:
        # —— 样品名称 / 规格 ——
        draw.text((MARGIN, y), "样品名称：" + item["name"], font=f_name, fill="black")
        y += F_NAME + 8
        draw.text((MARGIN, y), "规格：" + item["spec"], font=f_name, fill="black")
        y += F_NAME + 8 + top_gap

    # —— 标题 ——
    title = "营养成分表"
    tw = draw.textlength(title, font=f_title)
    draw.text(((W - tw) / 2, y), title, font=f_title, fill="black")
    y += title_h + title_gap

    # —— 表格 ——
    t_top, t_bottom = y, y + table_h
    # 外框（粗线，GB 28050 要求框线粗于内部线）
    draw.rectangle([MARGIN, t_top, W - MARGIN, t_bottom], outline="black", width=3)

    # 表头
    head_bottom = t_top + head_h
    heads = ["项目", "每100克（g）", "营养素参考值%"]
    aligns = ["l", "c", "c"]
    for i, htext in enumerate(heads):
        f = f_head
        if aligns[i] == "l":
            tx = xs[i] + PAD_X
        else:
            tw = draw.textlength(htext, font=f)
            tx = xs[i] + (xs[i + 1] - xs[i] - tw) / 2
        draw.text((tx, text_center_y(draw, t_top, head_bottom, htext, f)), htext, font=f, fill="black")
    # 表头下粗分隔线
    draw.line([MARGIN, head_bottom, W - MARGIN, head_bottom], fill="black", width=3)

    # 数据行
    ry = head_bottom
    for row in item["rows"]:
        r_bottom = ry + LINE_H_BODY
        for i, val in enumerate(row):
            if not val:
                continue
            f = f_body
            if i == 0:
                tx = xs[i] + PAD_X
            else:
                tw = draw.textlength(val, font=f)
                tx = xs[i] + (xs[i + 1] - xs[i] - tw) / 2
            draw.text((tx, text_center_y(draw, ry, r_bottom, val, f)), val, font=f, fill="black")
        # 行分隔细线（最后一行不画，留给提示行分隔）
        draw.line([MARGIN, r_bottom, W - MARGIN, r_bottom], fill="black", width=2)
        ry = r_bottom

    # 底部提示行（通栏）
    note_top = ry
    draw.text(
        (MARGIN + PAD_X, text_center_y(draw, note_top, t_bottom, NOTE, f_note)),
        NOTE, font=f_note, fill="black",
    )

    # 竖向分隔线（细线，盖在横线上；底部提示行为通栏，竖线止于其上沿）
    for x in xs[1:-1]:
        draw.line([x, t_top, x, note_top], fill="black", width=2)

    os.makedirs(OUT_DIR, exist_ok=True)
    fname = item["file"].replace("_营养成分表.png", "_营养成分表_纯表格.png") if PURE_TABLE else item["file"]
    out = os.path.join(OUT_DIR, fname)
    img.save(out, dpi=(300, 300))
    print(out, img.size)


if __name__ == "__main__":
    for item in LABELS:
        draw_label(item)
