# 阿七转剪刀：把剪刀切成一层，身体层把剪刀的位置**填平**
#
# ============ 前三版错在哪 ============
#   2.52/2.53  绕铰接点转剪刀层 —— 柄环跟着甩出去，手没握住，像贴纸在飘。
#   2.54       逐帧换 AI 图 —— 四张之间人物大小、手位置、刀刃开合都在变，
#              117px 下就是「手里的灰块忽大忽小」。而且第 3 帧柄环跑到了手指上方，
#              物理上不成立（手没握住）。
#   2.56       绕肘转整张图 —— 整个人在晃，剪刀相对手一动不动。
#              用户原话「不会转剪刀，跟丢剪刀了」。
#
# ============ 这一版的两个关键修正 ============
#   轴心：必须是**手指穿过的那个柄环的圆心**（放大 8 倍配网格量出来是右边那个环，
#         约 168,349）。柄环是圆的，绕自己转看不出来，扫出去的是刀刃和另一个环 ——
#         这就是真人「手指勾着转」的样子。绕铰接点转是错的，那会让柄环离开手指。
#
#   身体层：不能把剪刀挖成透明。挖空之后剪刀一转走就露出一个洞（背景被"挖穿"），
#         看起来像剪刀把身体戳破了。要把那一片**填成周围的颜色**（白背景填白、
#         压在衣服上的填衣服色），剪刀转开时露出的是干净的背景，才像"移开了"。
#         填充用最近邻扩散：从边缘一圈圈往内填，每圈取邻域非剪刀像素的平均色。
#
#   图层顺序：身体在下、剪刀在上。剪刀是拿在身体外面的，它应该挡住衣服，
#         而不是被衣服挡住（之前放在下面，转到 90° 就被身体吃掉了）。
#
# 用法：python tools/a7_snip.py
import os
from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'public/assets/chef/a7-stand.webp')
BASE = os.path.join(ROOT, 'public/assets/chef/')
DBG = os.path.join(ROOT, '.workbuddy/tmp/snip')

BOX = (50, 238, 204, 404)          # 找剪刀的窗口，避开头发和衣服阴影
PIVOT = (155.0, 345.0)             # 手指穿过的柄环圆心（放大 5 倍量的）


def scissor_mask(im):
    w, h = im.size
    px = im.load()
    m = Image.new('L', (w, h), 0)
    mp = m.load()
    for y in range(BOX[1], BOX[3]):
        for x in range(BOX[0], BOX[2]):
            r, g, b, a = px[x, y]
            if a < 140:
                continue
            mx, mn = max(r, g, b), min(r, g, b)
            if r - b >= 28 and r > 150:        # 皮肤：暖，不是剪刀
                continue
            if mx - mn <= 34 and mx <= 232:    # 金属灰：低饱和、不是纸白
                mp[x, y] = 255
    # 闭运算补掉高光造成的内部空洞（刀刃上 235+ 的亮面会被判成背景）
    m = m.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
    m = m.point(lambda v: 255 if v >= 128 else 0)
    # 只留和刀刃连通的那一块。注意：floodfill 从「种子所在颜色」往外扩，
    # 所以种子必须落在剪刀上(255)，不能落在背景(0)——否则会把整片背景翻成前景，
    # 之前那版就是这样把整个人物都卷进旋转层的。
    # 头发、脸轮廓、衣褶是独立块，不在这一块里，会被自动丢掉。
    Seeds = ((124, 323), (69, 274), (120, 300))   # 铆钉、刀尖、刀刃
    t = m.copy()
    for seed in Seeds:
        if t.getpixel(seed) == 255:
            ImageDraw.floodfill(t, seed, 128, thresh=0)
            break
    return t.point(lambda v: 255 if v == 128 else 0)


def fill_behind(im, mask):
    """身体层 = 原图挖掉剪刀像素。

    掩膜是精确的剪刀灰/黑像素，皮肤、衣服、白背景都没被选中（阈值已排除），
    所以直接把这些像素的 alpha 设为 0 即可：转开后露出的就是原本的透明背景，
    手指和袖子仍留在身体层里。
    之前用「邻域扩散填色」会算出脏色（邻域多是透明像素），转开后一大块黑斑，
    已经废弃。
    """
    out = im.copy()
    out.putalpha(ImageChops.subtract(im.split()[3], mask))
    return out


def main():
    im = Image.open(SRC).convert('RGBA')
    m = scissor_mask(im)
    print('剪刀像素 %d' % m.histogram()[255])

    scissor = im.copy()
    scissor.putalpha(ImageChops.multiply(im.split()[3], m))

    body = fill_behind(im, m)
    # 填色只动 RGB，alpha 沿用原图：画面外仍然透明，不会填出一块白底
    body.putalpha(im.split()[3])

    os.makedirs(DBG, exist_ok=True)
    scissor.save(os.path.join(BASE, 'a7-scissor.webp'), 'WEBP', quality=92, method=6)
    body.save(os.path.join(BASE, 'a7-body.webp'), 'WEBP', quality=92, method=6)
    scissor.save(os.path.join(DBG, '_sc.png'))
    body.save(os.path.join(DBG, '_bd.png'))

    # 静止帧（剪刀压回原位）应该和原图一致
    still = body.copy()
    still.alpha_composite(scissor)
    still.save(os.path.join(DBG, '_still.png'))

    degs = [0, -20, -40, -55, 20, 35]
    tiles = []
    for d in degs:
        rot = scissor.rotate(-d, resample=Image.BICUBIC, center=PIVOT) if d else scissor
        o = body.copy()
        o.alpha_composite(rot)
        hh = 144
        ww = round(o.width * hh / o.height)
        tiles.append(o.resize((ww, hh), Image.LANCZOS))
    TW = max(t.width for t in tiles)
    sheet = Image.new('RGBA', (TW * len(tiles) + 14 * (len(tiles) - 1), 144),
                      (250, 248, 244, 255))
    for i, t in enumerate(tiles):
        sheet.paste(t, (i * (TW + 14), 0), t)
    sheet = sheet.resize((sheet.width * 4, sheet.height * 4), Image.NEAREST)
    sheet.convert('RGB').save(os.path.join(DBG, '_preview.png'))
    print('预览', os.path.join(DBG, '_preview.png'))


if __name__ == '__main__':
    main()
