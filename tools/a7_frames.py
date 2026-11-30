# 阿七的动作帧：多张单图 -> 同画布 webp
#
# 为什么不是「一张条图切 N 格」：试过，AI 把四格画得很满，人物互相叠着，
# 切开来每帧左边界都挂着隔壁的半张脸。改成「一个角度一张图」，
# 每张独立抠图、独立去杂，再统一缩放对齐 —— 干净得多。
#
# 对齐三件事（少一件就会看出「一帧一帧地跳」）：
#   1. 身高用同一个系数（取中位数），不能让每帧各自归一；
#   2. 锚点是脚底，不是头顶（站姿的重心在脚）；
#   3. 水平锚点是脚堆中心（身体中轴），不是 bbox 中心（bbox 会随剪刀甩动左右漂）。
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


def prep(path):
    im = Image.open(path).convert('RGBA')
    a = alpha_of(im)
    im.putalpha(a)
    bb = a.getbbox()
    im = im.crop(bb)

    # 脚堆中心：只取画面最下面那一条，那里除了鞋子没有别的东西
    band = im.crop((0, int(im.height * 0.90), im.width, int(im.height * 0.985)))
    bc = band.split()[3].resize((im.width, 1), Image.BOX)
    xs = [x for x in range(im.width) if bc.getpixel((x, 0)) >= 8]
    foot = (xs[0] + xs[-1]) // 2 if xs else im.width // 2

    im = keep_island(im, foot)          # 去掉和本人不连通的杂块
    im = drop_mark(im)                  # 去掉右侧那个「七」字角标
    bb = im.split()[3].getbbox()
    if bb:
        foot -= bb[0]
        im = im.crop(bb)
    return im, foot


def main():
    prepped = []
    for name, path, note in SRC:
        im, foot = prep(path)
        prepped.append((name, im, foot, note))
        print('%-8s %s  %dx%d  脚中心 %d' % (name, note, im.width, im.height, foot))

    heights = sorted(p[1].height for p in prepped)
    hs = heights[len(heights) // 2]

    os.makedirs(BASE, exist_ok=True)
    for name, im, foot, _ in prepped:
        # 每帧各自归一。跨图生成时模型给的人物大小不一样（1117~1507 都出现过），
        # 共用一个系数会让「人」在帧之间忽大忽小；比例是同一个角色，
        # 缩到同样高反而是最稳的。
        k = min(H / im.height, (W * 0.99) / im.width)
        print('  %-8s 体重比 %.2f' % (name, im.height / hs))
        nw, nh = max(1, round(im.width * k)), max(1, round(im.height * k))
        body = im.resize((nw, nh), Image.LANCZOS)
        canvas = Image.new('RGBA', (W, H), (0, 0, 0, 0))
        px = AXIS - round(foot * k)
        px = max(-(nw - W), min(px, W - 1))
        canvas.paste(body, (px, H - nh), body)
        dst = '%sa7-%s.webp' % (BASE, name)
        canvas.save(dst, 'WEBP', quality=90, method=6)
        print('  ->', dst, 'k=%.3f px=%d' % (k, px))


if __name__ == '__main__':
    main()
