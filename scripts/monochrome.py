"""Считает монохромы (цвет модели совпадает с фоном) и пишет public/monochrome.json."""
import colorsys, io, json, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

API = "https://api.changes.tg"
q = lambda s: urllib.parse.quote(s, safe="")


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) notigift"})
    return urllib.request.urlopen(req, timeout=30).read()


def tone(pixels):
    hsv = [colorsys.rgb_to_hsv(r / 255, g / 255, b / 255) for r, g, b in pixels]
    if not hsv:
        return None
    colored = [(h, v) for h, s, v in hsv if s > 0.25 and v > 0.2]
    if len(colored) > len(hsv) * 0.45:
        bins = [0] * 36
        for h, _ in colored:
            bins[int(h * 36) % 36] += 1
        near = lambda i: bins[i - 1] + bins[i] + bins[(i + 1) % 36]
        best = max(range(36), key=near)
        if near(best) < len(hsv) * 0.4:
            return None  # разноцветная модель
        values = sorted(v for _, v in colored)
        return "hue", best * 10 + 5, values[len(values) // 2]
    values = sorted(v for _, _, v in hsv)
    return "gray", 0, values[len(values) // 2]


def match(a, b):
    if not a or not b or a[0] != b[0]:
        return False
    if a[0] == "hue":
        d = abs(a[1] - b[1])
        return min(d, 360 - d) <= 18 and abs(a[2] - b[2]) <= 0.35
    return abs(a[2] - b[2]) <= 0.18


def center_rgb(backdrop):
    h = backdrop.get("hex") or backdrop.get("colors") or backdrop
    v = h.get("centerColor", h.get("center_color", h.get("center")))
    if v is None:
        return None
    n = v if isinstance(v, int) else int(v.lstrip("#"), 16)
    return (n >> 16) & 255, (n >> 8) & 255, n & 255


def model_tone(gift, name):
    try:
        img = Image.open(io.BytesIO(get(f"/model/{q(gift)}/{q(name)}.png?size=128"))).convert("RGBA").resize((64, 64))
        return name, tone([(r, g, b) for r, g, b, a in img.getdata() if a > 200])
    except Exception as error:
        print("skip", gift, name, error)
        return name, None


out, colors_seen = {}, 0
for entry in json.loads(get("/gifts")):
    gift = entry if isinstance(entry, str) else entry["name"]
    try:
        backs = []
        for b in json.loads(get(f"/backdrops/{q(gift)}")):
            rgb = center_rgb(b)
            if rgb:
                backs.append((b["name"], tone([rgb])))
        colors_seen += len(backs)
        models = [m["name"] for m in json.loads(get(f"/models/{q(gift)}"))]
        with ThreadPoolExecutor(8) as pool:
            for name, t in pool.map(lambda m: model_tone(gift, m), models):
                hits = [n for n, bt in backs if match(t, bt)]
                if hits:
                    out.setdefault(gift, {})[name] = hits
        print(gift, len(out.get(gift, {})))
    except Exception as error:
        print("skip", gift, error)

if not colors_seen or not out:
    print("Пример фона:", get("/backdrops/Plush%20Pepe")[:600])
    raise SystemExit("Не нашёл цвета фонов или совпадения: проверьте формат /backdrops")
with open("public/monochrome.json", "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
