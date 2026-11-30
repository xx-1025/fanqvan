# 动作条 -> 逐帧透明 webp（阿七专用）
#
# 用法：`python tools/cut-strip.py <动作名> <条图路径> <格数>`
#   例：python tools/cut-strip.py spin .workbuddy/tmp/a7gen/xxx.png 4
# 输出 public/assets/chef/a7-<动作名>-1.webp ... -N.webp
#
# 为什么是「一张图切 N 帧」而不是「生成 N 张单图」：
#   分开生成时，模型每次都会把人物重画一遍，比例、肩宽、脚的位置都会漂；
#   同一次生成的四格天然同一套比例，切开来才是真的逐帧动画。
#
# 抠图为什么不用「亮度 >= 238」：白卫衣、眼白也是白的，全局抠会在身上挖洞。
#   这里从四个角 flood fill，只吃掉**和画布边缘连通**的浅色。
#   阈值取 200 是为了把脚底那圈淡灰投影一起吃掉（投影 ~225，会留一圈脏边）。
#
# 对齐为什么不用每帧自己的 bbox 归一：剪刀甩开后 bbox 会变宽变高，
#   每帧各归一一次，人物在画面里就会「一帧大一帧小」。
#   所以统一取各帧身高的中位数算一个缩放系数，所有帧共用。
import os
import sys
from PIL import Image, ImageChops, ImageDraw, ImageFilter

W, H = 460, 577          # 与其它厨师帧同画布（CSS 按 460/577 算宽高比）
BASE = 'public/assets/chef/'


def alpha_of(im):
    """白底 -> alpha。只吃与边缘连通的浅色，人物内部的白（卫衣/眼白）保留。"""
    g = im.convert('L')
    bw = g.point(lambda v: 255 if v >= 200 else 0)
    for xy in [(0, 0), (bw.width - 1, 0), (0, bw.height - 1), (bw.width - 1, bw.height - 1)]:
        if bw.getpixel(xy) == 255:
            ImageDraw.floodfill(bw, xy, 128, thresh=0)
    a = bw.point(lambda v: 0 if v == 128 else 255)
    return a.filter(ImageFilter.GaussianBlur(0.8))


def split_columns(alpha, n):
    """按「脚」切格：鞋子在画面最下方，各人之间离得最远，是唯一不会被剪刀干扰的锚点。

    一开始按列找空白竖缝，结果 AI 把人物画得很满，四格之间只有十几像素缝隙，
    剪刀一横过来就贴到邻居身上 —— 等分切会把隔壁的刀刃切进这一帧。
    脚不会横着伸出去，所以「用脚的中心当中轴，取相邻中心的中点为界线」是稳的。
    """
    w, h = alpha.size
    band = alpha.crop((0, int(h * 0.90), w, int(h * 0.985)))   # 只留鞋子那一条
    col = band.resize((w, 1), Image.BOX)
    vals = [col.getpixel((x, 0)) for x in range(w)]
    on = [x for x, v in enumerate(vals) if v >= 8]

    # 连续前景列 → 若干「脚堆」；按宽度从大到小取 n 个（去掉投影残留的碎块）
    runs, cur = [], [on[0]] if on else []
    for x in on[1:]:
        if x == cur[-1] + 1:
            cur.append(x)
        else:
            runs.append(cur)
            cur = [x]
    if cur:
        runs.append(cur)
    runs.sort(key=len, reverse=True)
    runs = sorted(runs[:n], key=lambda r: r[0])
    if len(runs) < n:
        print('  ⚠ 只找到 %d 个脚堆，退回等分' % len(runs))
        return [(round(w * i / n), round(w * (i + 1) / n)) for i in range(n)]

    centers = [(r[0] + r[-1]) // 2 for r in runs]
    print('  脚中心', centers)
    seams = [(centers[i] + centers[i + 1]) // 2 for i in range(n - 1)]
    edges = [0] + seams + [w]
    return [(edges[i], edges[i + 1]) for i in range(n)]


def drop_mark(im):
    """去掉原图右侧那个「七」字标。

    它是画的角标，不是人物身上的东西 —— 跟着人一起上场，像背后飘了个字。
    但它压在卫衣右边缘上，和身体是像素级连着的，flood fill 分不开；
    按位置切矩形又会连卫衣一起切掉。

    靠形状分辨：这个字是**很粗的纯黑笔画**，人物描边只有 3~4px。
    先圈定「头部以下、身体右半侧」这块区域（排掉头发和短裤这两个同为大黑块的东西），
    在里面做一次腐蚀 —— 细描边直接消失，剩下的粗块就是那个字，再膨胀回去当遮罩。
    """
    w, h = im.size
    # 窗口卡得很死：上边界必须在耳后那绺头发下面（不然头发是粗黑块，会被当成字一起抹），
    # 下边界到卫衣下摆（字最下面那根横探得比较低），左边从身体右侧起。
    x0, y0 = int(w * 0.72), int(h * 0.47)
    if x0 >= w or y0 >= h:
        return im
    box = im.crop((x0, y0, w, int(h * 0.72)))
    black = box.convert('L').point(lambda v: 255 if v < 55 else 0)
    core = black.filter(ImageFilter.MinFilter(5))      # 腐蚀：细线没了，粗块还在
    core = core.filter(ImageFilter.MaxFilter(9))       # 膨胀回来，盖住整个字
    if core.getbbox() is None:
        return im
    # 注意：split() 出来的是副本，改像素不会写回原图 —— 必须 putalpha。
    mask = core.point(lambda v: 0 if v > 40 else 255)
    box.putalpha(ImageChops.multiply(box.split()[3], mask))
    im.paste(box, (x0, y0))
    return im


def keep_island(body, seed_x):
    """只留和「本人」连通的那一坨。

    两个用途：
      1. 相邻人物的零件可能越界跑进这一格，换帧时会凭空多一块黑；
      2. 原图右侧那个「七」字标是独立的一块，不该跟着人一起上场。
    从鞋底 flood fill 一次，不连通的全部清掉（剪刀在手上，一定连通）。

    种子不能直接用「中轴那列」：站着两脚分开时，正中间是一条透明缝，
    那列从下往上一个像素都没有，会直接返回原图（「七」字就是这么留下来的）。
    所以先在最低那几行里找离中轴最近的前景像素当种子。
    """
    m = body.split()[3].point(lambda v: 255 if v >= 8 else 0)
    sx = max(0, min(seed_x, body.width - 1))
    seed = None
    for y in range(body.height - 1, int(body.height * 0.80), -1):
        row = [x for x in range(body.width) if m.getpixel((x, y)) == 255]
        if row:
            seed = (min(row, key=lambda x: abs(x - sx)), y)
            break
    if seed is None:
        print('  ⚠ 找不到鞋底种子，不过滤')
        return body
    ImageDraw.floodfill(m, seed, 200, thresh=0)
    a = body.split()[3].point(lambda v: 0)
    src = body.split()[3]
    px_a, px_s, px_m = a.load(), src.load(), m.load()
    for y in range(body.height):
        for x in range(body.width):
            if px_m[x, y] == 200:
                px_a[x, y] = px_s[x, y]
    body.putalpha(a)
    return body


def main():
    if len(sys.argv) < 4:
        print(__doc__ or 'usage: cut-strip.py <name> <png> <n>')
        return
    name, src, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
    im = Image.open(src).convert('RGBA')
    alpha = alpha_of(im)
    im.putalpha(alpha)

    cols = split_columns(alpha, n)
    frames = []
    for i, (x0, x1) in enumerate(cols):
        box = im.crop((x0, 0, x1, im.height))
        bb = box.split()[3].getbbox()
        if not bb:
            print('  格 %d 是空的，跳过' % (i + 1))
            continue
        # 这一格脚堆的中心（box 内坐标）—— 贴图时拿它对齐，不是拿 bbox 中心。
        # bbox 中心会随剪刀甩动左右漂，人就会一帧一帧地横着跳。
        band = box.crop((0, int(box.height * 0.90), box.width, int(box.height * 0.985)))
        bc = band.split()[3].resize((box.width, 1), Image.BOX)
        xs = [x for x in range(box.width) if bc.getpixel((x, 0)) >= 8]
        foot = (xs[0] + xs[-1]) // 2 if xs else box.width // 2
        body = keep_island(box.crop(bb), foot - bb[0])
        bb2 = body.split()[3].getbbox()
        if bb2:
            body = body.crop(bb2)
            foot = foot - bb[0] - bb2[0]
        else:
            foot = foot - bb[0]
        frames.append((body, bb2 or bb, foot))
        print('  帧 %d 列 %d-%d bbox %s 脚中心 %d' % (i + 1, x0, x1, bb2 or bb, foot))

    # 统一缩放：取身高中位数，剪刀撑宽的那几帧也一起塞进画布
    heights = sorted(f[0].height for f in frames)
    hs = heights[len(heights) // 2]
    k = H / hs
    for body, _, _ in frames:
        k = min(k, (W * 0.99) / body.width)

    AXIS = round(W * 0.54)        # 身体中轴在画布里的位置：左边留给剪刀
    os.makedirs(BASE, exist_ok=True)
    for i, (body, _, footrel) in enumerate(frames):
        nw, nh = max(1, round(body.width * k)), max(1, round(body.height * k))
        body = body.resize((nw, nh), Image.LANCZOS)
        canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        px = AXIS - round(footrel * k)
        px = max(-(nw - W), min(px, W - 1))       # 别把整张图推出画布
        # 脚底贴画布底 —— 站立姿势的锚点在脚，不在头顶
        canvas.paste(body, (px, H - nh), body)
        dst = '%sa7-%s-%d.webp' % (BASE, name, i + 1)
        canvas.save(dst, 'WEBP', quality=90, method=6)
        print('  ->', dst, 'k=%.3f px=%d' % (k, px))


if __name__ == '__main__':
    main()
