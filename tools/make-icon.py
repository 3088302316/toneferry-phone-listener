# -*- coding: utf-8 -*-
"""从上游 Toneferry 的 icon.ico 生成四角透明的 toneferry-icon.ico（仅本地使用，不随仓库分发）。

用法：
    pip install pillow numpy
    python tools/make-icon.py

需要联网下载上游公开仓库里的 public/icon.ico；生成结果写到项目根目录 toneferry-icon.ico。
"""
import os
import urllib.request
from collections import deque

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = os.path.join(HERE, "_official_icon.ico")
DST = os.path.join(ROOT, "toneferry-icon.ico")
URL = "https://raw.githubusercontent.com/magicflower2/Toneferry/main/public/icon.ico"


def main():
    if not os.path.exists(SRC):
        print("下载上游图标:", URL)
        req = urllib.request.Request(URL, headers={"User-Agent": "phone-listener"})
        with urllib.request.urlopen(req, timeout=60) as r, open(SRC, "wb") as f:
            f.write(r.read())

    im = Image.open(SRC)
    im.size = (256, 256)
    im.load()
    img = im.convert("RGBA")
    a = np.array(img)
    h, w = a.shape[:2]
    mn = a[:, :, :3].astype(int).min(axis=2)

    # 从四个角向内泛洪，把相连的近白像素当作背景
    mask = np.zeros((h, w), bool)
    dq = deque()

    def white(y, x):
        return mn[y, x] >= 232

    for y, x in [(0, 0), (0, w - 1), (h - 1, 0), (h - 1, w - 1)]:
        if white(y, x) and not mask[y, x]:
            mask[y, x] = True
            dq.append((y, x))
    while dq:
        y, x = dq.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and not mask[ny, nx] and white(ny, nx):
                mask[ny, nx] = True
                dq.append((ny, nx))

    print("背景像素:", int(mask.sum()), "/", h * w)
    a[:, :, 3][mask] = 0

    # 边缘柔化：紧邻透明区的亮像素按亮度给半透明，收敛白边
    near = np.zeros_like(mask)
    r = 2
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            near |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    edge = near & (~mask) & (mn >= 180)
    alpha = np.clip((255 - mn) * 255 // 75, 0, 255)
    a[:, :, 3][edge] = np.minimum(a[:, :, 3][edge], alpha[edge].astype(np.uint8))

    out = Image.fromarray(a)
    out.save(DST, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (256, 256)])
    print("已生成:", DST)


if __name__ == "__main__":
    main()
