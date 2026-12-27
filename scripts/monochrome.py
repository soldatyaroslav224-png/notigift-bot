"""Считает монохромы (цвет модели совпадает с фоном) и пишет public/monochrome.json."""
import colorsys, io, json, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

API = "https://api.changes.tg"
q = lambda s: urllib.parse.quote(s, safe="")


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) notigift"})
    return urllib.request.urlopen(req, timeout=30).read()


FAMILIES = {
    "green": ("green", "jade", "peridot", "emerald"),
    "gold": ("gold", "yellow", "amber", "caramel", "orange"),
    "blue": ("blue", "cobalt", "cyan", "sapphire"),
    "purple": ("purple", "violet", "lavender"),
    "pink": ("pink", "rose", "magenta"),
    "red": ("red", "crimson", "ruby"),
    "gray": ("gray", "grey", "silver", "black", "white"),
}


def family(name):
    value = name.lower().replace("-", " ").replace("_", " ")
    for group, words in FAMILIES.items():
        if any(word in value for word in words):
            return group
    return None


def tone(pixels, ignore_extremes=False):
    hsv = [colorsys.rgb_to_hsv(r / 255, g / 255, b / 255) for r, g, b in pixels]
    if not hsv:
        return None
    visible = [(h, s, v) for h, s, v in hsv if not ignore_extremes or 0.15 < v < 0.95]
    colored = [(h, s, v) for h, s, v in visible if s > 0.16]
    if colored and len(colored) > len(visible) * 0.45:
        bins = [0] * 36
        for h, _, _ in colored:
            bins[int(h * 36) % 36] += 1
        near = lambda i: bins[i - 1] + bins[i] + bins[(i + 1) % 36]
        best = max(range(36), key=near)
        if near(best) < len(visible) * 0.4:
            return None  # разноцветная модель
        values = sorted(v for _, _, v in colored)
        saturations = sorted(s for _, s, _ in colored)
        return "hue", best * 10 + 5, values[len(values) // 2], saturations[len(saturations) // 2]
    neutral = sorted(v for _, s, v in visible if s <= 0.16)
    if not neutral:
        return None
    return "gray", 0, neutral[len(neutral) // 2], 0


def match(a, b, model_name="", backdrop_name=""):
    if not a or not b or a[0] != b[0]:
        return False
    if a[0] == "gray":
        return abs(a[2] - b[2]) <= 0.25
    hue_diff = abs(a[1] - b[1])
    hue_diff = min(hue_diff, 360 - hue_diff)
    value_close = abs(a[2] - b[2]) <= 0.48
    if family(model_name) and family(model_name) == family(backdrop_name):
        return value_close and abs(a[3] - b[3]) <= 0.3
    in_green_or_gold_range = lambda hue: 10 <= hue <= 170
    hue_limit = 42 if (
        family(model_name) in ("green", "gold") and family(model_name) == family(backdrop_name)
    ) or (in_green_or_gold_range(a[1]) and in_green_or_gold_range(b[1])) else 36
    return hue_diff <= hue_limit and value_close


def center_rgb(backdrop):
    h = backdrop.get("hex") or backdrop.get("colors") or backdrop
    v = h.get("centerColor", h.get("center_color", h.get("center")))
    if v is None:
        return None
    n = v if isinstance(v, int) else int(v.lstrip("#"), 16)
    return (n >> 16) & 255, (n >> 8) & 255, n & 255


def model_tone(gift, name):
    try:
        from PIL import Image
        img = Image.open(io.BytesIO(get(f"/model/{q(gift)}/{q(name)}.png?size=128"))).convert("RGBA").resize((64, 64))
        return name, tone([(r, g, b) for r, g, b, a in img.getdata() if a > 200], ignore_extremes=True)
    except Exception as error:
        print("skip", gift, name, error)
        return name, None


def main():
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
                    hits = [n for n, bt in backs if match(t, bt, name, n)]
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


if __name__ == "__main__":
    main()
