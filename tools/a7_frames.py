# 阿七的动作帧：多张单图 -> 同画布 webp
#
# 为什么不是「一张条图切 N 格」：试过，AI 把四格画得很满，人物互相叠着，
# 切开来每帧左边界都挂着隔壁的半张脸。改成「一个角度一张图」，
# 每张独立抠图、独立去杂，再统一缩放对齐 —— 干净得多。
#
# 对齐四件事（少一件就会看出「一帧一帧地跳」）：
#   1. 缩放尺子用**鞋宽**，不是全身高度 —— 刀尖朝上那一帧的 bbox 高过头顶，
#      按高度归一会把它缩得更小，于是人一帧大一帧小（实测差 40%）。
#   2. 水平锚点是**鞋中心**，不是 bbox 中心、也不是全身轮廓中心 ——
#      剪刀甩到哪边都会带偏后两者（实测第 1 帧偏 13px，等于整图横跳）。
#   3. 垂直锚点是**鞋底**，不是头顶（站姿重心在脚）。
#   4. 每帧的缩放系数各自算（跨图生成，模型给的人物大小本来就不一样），
#      但尺子必须是同一个部位 —— 拿鞋宽当尺子，四帧才落到同一尺度。
#
# 用法：python tools/a7_frames.py
import os
from PIL import Image
from cut_strip import alpha_of, keep_island, drop_mark, W, H, BASE

G = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), '.workbuddy/tmp/a7gen/')
# 序号 -> (源图, 备注)。四张是同一个动作的不同手腕角度：
#   1 刀刃朝上偏左  2 水平朝左  3 朝下  4 朝右下
# 前端按 1→2→3→4→3→2 来回播，就是手腕左右甩。
SRC = [
    ('spin-1', 'C:/Users/user/Desktop/柒.png', 'up'),
    ('spin-2', G + 'Keep_this_exact_character_and__2026-11-30T03-40-22.png', 'left'),
    ('spin-3', G + 'Keep_this_exact_character_and__2026-11-30T03-39-51.png', 'down'),
    ('spin-4', G + 'Keep_this_exact_character_and__2026-11-30T03-39-00.png', 'down-right'),
]
AXIS = round(W * 0.54)          # 身体中轴在画布里的位置：左边留给剪刀
# 鞋宽在输出画布上的目标像素。这个数决定「人有多大」：
# 460 宽的画布里，两只鞋占 150px 左右，和原来 stand.webp 的观感一致。
SHOE_W = 150


def shoe_band(im):
    """量鞋：返回 (中心x, 底边y, 宽)。只取最下面那一条，
    那里除了鞋子没有别的东西 —— 剪刀再怎么甩也落不到脚上。"""
    w, h = im.size
    y0, y1 = int(h * 0.93), h
    band = im.crop((0, y0, w, y1)).split()[3]
    col = band.resize((w, 1), Image.BOX)
    xs = [x for x in range(w) if col.getpixel((x, 0)) >= 8]
    if not xs:
        return w // 2, h, max(1, w // 4)
    # 底边：这一条里最下面那行还有前景的 y
    rows = [y for y in range(band.height) if any(band.getpixel((x, y)) > 8 for x in range(w))]
    bottom = y0 + (rows[-1] if rows else band.height - 1)
    return (xs[0] + xs[-1]) // 2, bottom, xs[-1] - xs[0] + 1


def head_top(im):
    """头顶的 y：取中间 50% 列的最高点。
    为什么只取中间：剪刀朝上时会高出头顶，全图最高点就变成刀尖了，
    拿它当「人高」量出来的每一帧都不一样（这正是上一版一帧大一小一帧的根因）。"""
    w, h = im.size
    mid = im.crop((int(w * 0.25), 0, int(w * 0.75), h)).split()[3]
    bb = mid.getbbox()
    return bb[1] if bb else 0


def prep(path):
    im = Image.open(path).convert('RGBA')
    a = alpha_of(im)
    im.putalpha(a)
    im = im.crop(a.getbbox())

    cx, _, _ = shoe_band(im)
    im = keep_island(im, cx)            # 去掉和本人不连通的杂块
    im = drop_mark(im)                  # 去掉右侧那个「七」字角标
    bb = im.split()[3].getbbox()
    if bb:
        im = im.crop(bb)
    cx, by, sw = shoe_band(im)
    return im, cx, by, sw, head_top(im)


def main():
    prepped = []
    for name, path, note in SRC:
        im, cx, by, sw, ht = prep(path)
        prepped.append((name, im, cx, by, sw, ht, note))
        print('%-8s %-10s %dx%d  鞋中心 %d 鞋底 %d 鞋宽 %d 身高 %d'
              % (name, note, im.width, im.height, cx, by, sw, by - ht))

    # 两把尺子一起用：鞋宽管「人有多胖」，鞋底到头顶管「人有多高」。
    # 只用鞋宽，模型把腿画长一点人就会高一截；只用身高，刀尖朝上那帧就缩错。
    # 取四帧身高的中位数当目标，缩放系数 = 两个约束里更小的那个。
    hs = sorted(p[3] - p[5] for p in prepped)   # by - ht
    target_h = hs[len(hs) // 2]
    print('目标身高 %d px' % target_h)

    os.makedirs(BASE, exist_ok=True)
    for name, im, cx, by, sw, ht, _ in prepped:
        k = min(SHOE_W / float(sw), target_h / float(max(1, by - ht)))
        nw, nh = max(1, round(im.width * k)), max(1, round(im.height * k))
        body = im.resize((nw, nh), Image.LANCZOS)
        canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        px = AXIS - round(cx * k)
        # 让「鞋底」落在画布底边：缩放后鞋底在 by*k 处，所以整图往上挪这么多
        py = (H - 1) - round(by * k)
        canvas.paste(body, (px, py), body)
        dst = '%sa7-%s.webp' % (BASE, name)
        canvas.save(dst, 'WEBP', quality=90, method=6)
        print('  -> %s k=%.3f px=%d py=%d (画面 %dx%d)' % (dst, k, px, py, nw, nh))


if __name__ == '__main__':
    main()
