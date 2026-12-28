"""Считает монохромы (цвет модели совпадает с фоном) и пишет public/monochrome.json."""
import io
import json
import math
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import median

API = "https://api.changes.tg"
DELTA_E_LIMIT = 22
MODEL_CLUSTER_RADIUS = 18
q = lambda s: urllib.parse.quote(s, safe="")


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) notigift"})
    return urllib.request.urlopen(req, timeout=30).read()


def rgb_to_lab(rgb):
    def linear(channel):
        channel /= 255
        return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4

    r, g, b = (linear(c) for c in rgb)
    x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
    y = (0.2126729 * r + 0.7151522 * g + 0.0721750 * b)
    z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883

    def lab_f(value):
        return value ** (1 / 3) if value > 0.008856451679 else 7.787037037 * value + 16 / 116

    fx, fy, fz = lab_f(x), lab_f(y), lab_f(z)
    return 116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)


def delta_e(first, second):
    return math.sqrt(sum((a - b) ** 2 for a, b in zip(first, second)))


def saturation(rgb):
    high, low = max(rgb), min(rgb)
    return (high - low) / high if high else 0


def median_lab(pixels):
    ordered = [sorted(pixel[i] for pixel in pixels) for i in range(3)]
    mid = len(pixels) // 2
    return tuple(values[mid] for values in ordered)


def dominant_model_tone(pixels):
    if not pixels:
        return None

    step = 4
    bins = {}
    for pixel in pixels:
        key = tuple(round(channel / step) for channel in pixel)
        bins[key] = bins.get(key, 0) + 1

    radius_bins = math.ceil(MODEL_CLUSTER_RADIUS / step)
    best_key, best_count = None, 0
    for key in bins:
        count = 0
        for dl in range(-radius_bins, radius_bins + 1):
            for da in range(-radius_bins, radius_bins + 1):
                for db in range(-radius_bins, radius_bins + 1):
                    neighbor = (key[0] + dl, key[1] + da, key[2] + db)
                    if neighbor not in bins:
                        continue
                    center = tuple(part * step for part in neighbor)
                    if delta_e(tuple(part * step for part in key), center) <= MODEL_CLUSTER_RADIUS:
                        count += bins[neighbor]
        if count > best_count:
            best_key, best_count = key, count
    center = tuple(part * step for part in best_key)
    cluster = [pixel for pixel in pixels if delta_e(pixel, center) <= MODEL_CLUSTER_RADIUS]
    share = len(cluster) / len(pixels)
    if share < 0.30:
        return None
    return median_lab(cluster), share


def override_matches(overrides, collection, model, backdrop):
    values = (collection.casefold(), model.casefold(), backdrop.casefold())
    return any(
        len(parts := entry.split("|")) == 3
        and all(part == "*" or part == value for part, value in zip(parts, values))
        for entry in overrides
    )


def backdrop_lab(backdrop):
    colors = backdrop.get("hex") or backdrop.get("colors") or backdrop
    center = colors.get("centerColor", colors.get("center_color", colors.get("center")))
    if center is None:
        return None
    center_rgb = center if isinstance(center, int) else int(str(center).lstrip("#"), 16)
    center_rgb = ((center_rgb >> 16) & 255, (center_rgb >> 8) & 255, center_rgb & 255)
    center_lab = rgb_to_lab(center_rgb)
    center_saturation = saturation(center_rgb)
    edge = colors.get("edgeColor", colors.get("edge_color", colors.get("edge")))
    if edge is None:
        return center_lab, center_saturation
    edge_rgb = edge if isinstance(edge, int) else int(str(edge).lstrip("#"), 16)
    edge_rgb = ((edge_rgb >> 16) & 255, (edge_rgb >> 8) & 255, edge_rgb & 255)
    edge_lab = rgb_to_lab(edge_rgb)
    return (
        tuple(0.7 * c + 0.3 * e for c, e in zip(center_lab, edge_lab)),
        0.7 * center_saturation + 0.3 * saturation(edge_rgb),
    )


def match(model, backdrop):
    if not model or not backdrop:
        return False
    if model[2] < 0.20 and backdrop[1] >= 0.16:
        return False
    return delta_e(model[0], backdrop[0]) <= DELTA_E_LIMIT


def pair_key(collection, model, backdrop):
    return f"{collection}|{model}|{backdrop}".strip().casefold()


def load_overrides():
    path = Path(__file__).with_name("monochrome_overrides.json")
    if not path.exists():
        return set(), set()
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{path} must contain an object with allow and deny arrays")

    def parse(name):
        values = data.get(name, [])
        if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
            raise ValueError(f"{path}: {name} must be an array of strings")
        return {value.strip().casefold() for value in values if value.strip()}

    return parse("allow"), parse("deny")


def model_tone(gift, name):
    try:
        from PIL import Image
        image = Image.open(io.BytesIO(get(f"/model/{q(gift)}/{q(name)}.png?size=128"))).convert("RGBA")
        image = image.resize((32, 32))
        pixels, saturations = [], []
        for r, g, b, alpha in image.getdata():
            value = max(r, g, b) / 255
            if alpha <= 200 or value > 0.95 or value < 0.10:
                continue
            pixels.append(rgb_to_lab((r, g, b)))
            saturations.append(saturation((r, g, b)))
        tone = dominant_model_tone(pixels)
        if tone:
            return name, (tone[0], tone[1], median(saturations))
        return name, None
    except Exception as error:
        print("skip", gift, name, error)
        return name, None


def main():
    allow, deny = load_overrides()
    out, colors_seen = {}, 0
    examples = {
        ("Peridot", "Jade Green"),
        ("Goldizzle", "Caramel"),
    }
    checked_examples = {pair: [] for pair in examples}
    nonmono_examples = []

    for entry in json.loads(get("/gifts")):
        gift = entry if isinstance(entry, str) else entry["name"]
        try:
            backs = []
            for backdrop in json.loads(get(f"/backdrops/{q(gift)}")):
                lab = backdrop_lab(backdrop)
                if lab is not None:
                    backs.append((backdrop["name"], lab))
            colors_seen += len(backs)
            models = [model["name"] for model in json.loads(get(f"/models/{q(gift)}"))]
            with ThreadPoolExecutor(8) as pool:
                for name, tone in pool.map(lambda model: model_tone(gift, model), models):
                    hits = []
                    for backdrop_name, backdrop in backs:
                        key = pair_key(gift, name, backdrop_name)
                        denied = override_matches(deny, gift, name, backdrop_name)
                        if denied:
                            continue
                        allowed = override_matches(allow, gift, name, backdrop_name)
                        is_match = allowed or match(tone, backdrop)
                        if is_match:
                            hits.append(backdrop_name)
                        if (name, backdrop_name) in examples:
                            checked_examples[(name, backdrop_name)].append({
                                "collection": gift,
                                "match": is_match,
                                "override": allowed,
                                "delta_e": round(delta_e(tone[0], backdrop[0]), 2) if tone else None,
                                "dominant_share": round(tone[1], 3) if tone else 0,
                            })
                    if hits:
                        out.setdefault(gift, {})[name] = hits
                    elif tone and len(nonmono_examples) < 6:
                        nonmono_examples.append((gift, name))
            print(gift, len(out.get(gift, {})))
        except Exception as error:
            print("skip", gift, error)

    if not colors_seen:
        print("Пример фона:", get("/backdrops/Plush%20Pepe")[:600])
        raise SystemExit("Не нашёл цвета фонов: проверьте формат /backdrops")
    with open("public/monochrome.json", "w", encoding="utf-8") as file:
        json.dump(out, file, ensure_ascii=False, separators=(",", ":"))

    count = sum(len(backdrops) for models in out.values() for backdrops in models.values())
    print("Всего найдено монохромов:", count)
    for (model, backdrop), results in sorted(checked_examples.items()):
        state = "true" if any(result["match"] for result in results) else "false" if results else "не найдено"
        print(f"Проверка {model} + {backdrop}: {state}")
        for result in results:
            print(
                f"  {result['collection']}: ΔE={result['delta_e']} "
                f"основной кластер={result['dominant_share']:.1%}"
                f"{' (allow override)' if result['override'] else ''}"
            )
    failed_examples = [
        pair for pair, results in checked_examples.items()
        if results and not any(result["match"] for result in results)
    ]
    if failed_examples:
        raise SystemExit(f"Ожидаемые монохромы не прошли ΔE-порог: {failed_examples}")
    for collection, model in nonmono_examples[:2]:
        print(f"Контрольная модель без совпадений: {collection} | {model}: false")
    for entry in sorted(deny):
        print(f"Запрет монохрома (override): {entry}")


if __name__ == "__main__":
    main()
