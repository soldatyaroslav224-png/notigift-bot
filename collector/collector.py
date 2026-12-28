"""Парсер NotiGift для ПК: Telegram Market, MRKT, Portals (лоты) + Tonnel (только цены).
Запуск:  pip install telethon==1.46.0 curl_cffi tonnelmp==1.2 pillow   затем   python collector/collector.py
При первом запуске спросит api_id, api_hash, INGEST_SECRET, телефон и код, и всё сохранит в collector/.env.
collector/.env даёт полный доступ к вашему Telegram: никому не отправляйте и не коммитьте.
Fragment по-прежнему собирает сам Worker."""
import asyncio, os, time
import base64, io
from pathlib import Path
from urllib.parse import unquote
from curl_cffi import requests
from telethon import TelegramClient, functions, types, utils
from telethon.sessions import StringSession
from tonnelmp import getGifts
try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    Image = ImageDraw = ImageFont = None

ENV = Path(__file__).with_name(".env")
cfg = dict(l.split("=", 1) for l in ENV.read_text().splitlines() if "=" in l) if ENV.exists() else {}


def ask(key, prompt, default=""):
    if not cfg.get(key):
        cfg[key] = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip() or default
    return cfg[key]


def save():
    ENV.write_text("".join(f"{k}={v}\n" for k, v in cfg.items()))


tg = None
auth, catalog, models, floor_cache, seen = {}, {}, {}, {}, set()
cursor = 0


class HttpError(Exception):
    def __init__(self, code):
        super().__init__(f"HTTP {code}")
        self.code = code


cooldown = {}


def pause(market, error):
    """403/410/429: площадка отдыхает, одна строка вместо спама."""
    code = getattr(error, "code", None) or next((c for c in (403, 410, 429) if str(c) in str(error)), None)
    if code in (403, 410, 429):
        cooldown[market] = time.time() + (120 if code == 429 else 1800)
    return code


def paused(market):
    return int(max(0, cooldown.get(market, 0) - time.time()))


def http(method, url, **kw):
    r = requests.request(method, url, impersonate="chrome", timeout=20, **kw)
    if r.status_code >= 400:
        raise HttpError(r.status_code)
    return r.json()


async def init_data(bot, short):
    peer = await tg.get_input_entity(bot)
    view = await tg(functions.messages.RequestAppWebViewRequest(
        peer=peer, app=types.InputBotAppShortName(bot_id=utils.get_input_user(peer), short_name=short),
        platform="android"))
    return unquote(view.url.split("tgWebAppData=", 1)[1].split("&tgWebAppVersion", 1)[0])


async def token(market):
    """Токены MRKT и Portals берутся сами и обновляются раз в 30 минут."""
    if market not in auth or time.time() - auth[market][1] > 1800:
        if market == "portals":
            value = "tma " + await init_data("portals", "market")
        else:
            data = await init_data("mrkt", "app")
            value = (await asyncio.to_thread(http, "POST", "https://api.tgmrkt.io/api/v1/auth", json={"data": data}))["token"]
        auth[market] = (value, time.time())
    return {"Authorization": auth[market][0]}


def lot(market, lot_id, name, num, model, backdrop, symbol, price, buy):
    return {"id": f"{market}-{lot_id}", "market": market, "collection": name, "gift_number": int(num),
            "model": model[0], "model_rarity": model[1], "backdrop": backdrop[0], "backdrop_rarity": backdrop[1],
            "pattern": symbol[0], "pattern_rarity": symbol[1], "price_gram": round(price, 2), "buy_url": buy}


async def portals_search(query):
    head = await token("portals")
    url = "https://portal-market.com/api/nfts/search"
    data = await asyncio.to_thread(http, "GET", url, params=query, headers=head)
    return data["results"]


async def portals():
    out = []
    for g in await portals_search({"offset": 0, "limit": 20, "sort_by": "listed_at desc", "status": "listed"}):
        a = {x["type"]: (x["value"], (x.get("rarity_per_mille") or 0) / 10) for x in g["attributes"]}
        out.append(lot("portals", g["id"], g["name"], g["external_collection_number"], a["model"], a["backdrop"],
                       a["symbol"], float(g["price"]), f"https://t.me/portals/market?startapp=gift_{g['id']}"))
    return out


async def mrkt_post(path, body):
    head = await token("mrkt")
    base = {"count": 20, "cursor": "", "collectionNames": [], "modelNames": [], "backdropNames": [], "symbolNames": []}
    endpoint = cfg.get("MRKT_SALE_ENDPOINT", "https://api.tgmrkt.io/api/v1/gifts/saling") if path == "gifts/saling" \
        else f"https://api.tgmrkt.io/api/v1/{path}"
    return await asyncio.to_thread(http, "POST", endpoint, json={**base, **body}, headers={**head, "Referer": "https://cdn.tgmrkt.io/"})


async def mrkt():
    await asyncio.sleep(0.8)
    out = []
    query = {"ordering": None, "lowToHigh": False}
    try:
        data = await mrkt_post("gifts/saling", query)
    except HttpError as error:
        if error.code != 400:
            raise
        data = await mrkt_post("gifts/saling", {"ordering": "Price", "lowToHigh": True})
    for g in data["gifts"]:
        t = lambda k: (g[f"{k}Name"], (g.get(f"{k}RarityPerMille") or 0) / 10)
        out.append(lot("mrkt", g["id"], g.get("collectionTitle") or g["collectionName"], g["number"], t("model"),
                       t("backdrop"), t("symbol"), g["salePrice"] / 1e9,
                       f"https://t.me/mrkt/app?startapp={g['id'].replace('-', '')}"))
    return out


def tg_price(gift):
    ton = [a for a in gift.resell_amount or [] if isinstance(a, types.StarsTonAmount)]
    stars = [a for a in gift.resell_amount or [] if isinstance(a, types.StarsAmount)]
    return ton[0].amount / 1e9 if ton else stars[0].amount / 48.3 if stars else None


async def resale(gift_id, **kw):
    return await tg(functions.payments.GetResaleStarGiftsRequest(gift_id=gift_id, offset="", **kw))


async def telegram():
    global cursor
    if not catalog:
        for g in (await tg(functions.payments.GetStarGiftsRequest(hash=0))).gifts:
            if getattr(g, "availability_resale", 0) and getattr(g, "title", None):
                catalog[g.title] = g.id
    out = []
    for _ in range(min(5, len(catalog))):
        gift_id = list(catalog.values())[cursor % len(catalog)]
        cursor += 1
        for g in (await resale(gift_id, limit=5)).gifts:
            a = {type(x).__name__: (x.name, getattr(getattr(x, "rarity", None), "permille", 0) / 10)
                 for x in g.attributes if hasattr(x, "name")}
            price = tg_price(g)
            if price:
                out.append(lot("telegram", g.slug, g.title, g.num, a["StarGiftAttributeModel"],
                               a["StarGiftAttributeBackdrop"], a["StarGiftAttributePattern"], price,
                               f"https://t.me/nft/{g.slug}"))
        await asyncio.sleep(1)
    return out


async def floor_portals(name, model, num):
    rows = await portals_search({"limit": 3, "sort_by": "price asc", "status": "listed",
                                 "filter_by_collections": name, "filter_by_models": model})
    return [float(g["price"]) for g in rows if int(g["external_collection_number"]) != num]


async def floor_mrkt(name, model, num):
    data = await mrkt_post("gifts/saling", {"count": 3, "collectionNames": [name], "modelNames": [model],
                                            "ordering": "Price", "lowToHigh": True})
    return [g["salePrice"] / 1e9 for g in data["gifts"] if g["number"] != num]


async def floor_telegram(name, model, num):
    gift_id = catalog.get(name)
    if not gift_id:
        return []
    if gift_id not in models:
        res = await resale(gift_id, limit=1, attributes_hash=0)
        models[gift_id] = {a.name: a.document.id for a in res.attributes or []
                           if isinstance(a, types.StarGiftAttributeModel)}
    doc = models[gift_id].get(model)
    if not doc:
        return []
    res = await resale(gift_id, limit=3, sort_by_price=True, attributes=[types.StarGiftAttributeIdModel(document_id=doc)])
    return [p for g in res.gifts if g.num != num and (p := tg_price(g))]


async def floor_tonnel(name, model, num):
    rows = await asyncio.to_thread(getGifts, gift_name=name, model=model, sort="price_asc", limit=3)
    return [float(g["price"]) for g in rows if g.get("gift_num") != num]


async def floors(item):
    key = (item["collection"], item["model"])
    if key in floor_cache and time.time() - floor_cache[key][1] < 600:
        return floor_cache[key][0]
    result = {}
    for market, source in (("portals", floor_portals), ("mrkt", floor_mrkt),
                           ("telegram", floor_telegram), ("tonnel", floor_tonnel)):
        if paused(market):
            continue
        try:
            await asyncio.sleep(0.8)
            prices = await source(*key, item["gift_number"])
            if prices:
                result[market] = round(min(prices), 2)
        except Exception as error:
            code = pause(market, error)
            print(f"  цены {market}: {'пауза ' + str(code) if code in (403, 410, 429) else str(error)[:80]}")
    floor_cache[key] = (result, time.time())
    return result


def notification_card(item):
    if Image is None:
        return None
    try:
        image_url = item.get("image_url") or (
            "https://nft.fragment.com/gift/"
            + "".join(c for c in item["collection"] if c.isalnum()).lower()
            + f"-{item['gift_number']}.medium.jpg"
        )
        response = requests.get(image_url, impersonate="chrome", timeout=12)
        if response.status_code >= 400:
            return None
        canvas = Image.new("RGB", (920, 360), "#11162d")
        draw = ImageDraw.Draw(canvas)
        gift = Image.open(io.BytesIO(response.content)).convert("RGB")
        gift.thumbnail((316, 316), Image.Resampling.LANCZOS)
        photo = Image.new("RGB", (316, 316), "#202746")
        photo.paste(gift, ((316 - gift.width) // 2, (316 - gift.height) // 2))
        mask = Image.new("L", (316, 316), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, 315, 315), radius=28, fill=255)
        canvas.paste(photo, (22, 22), mask)
        font_path = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
        bold_path = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
        def font(size, bold=False):
            try:
                return ImageFont.truetype(bold_path if bold else font_path, size)
            except OSError:
                return ImageFont.load_default()
        floors = [float(value) for value in (item.get("floors") or {}).values() if float(value) > 0]
        floor = min(floors) if floors else 0
        okup = floor > item["price_gram"]
        draw.text((366, 34), "NotiGift", font=font(20, True), fill="#6de2bd")
        draw.rounded_rectangle((366, 72, 524, 108), radius=15, fill="#7c5c25" if okup else "#273553")
        draw.text((380, 80), "ОКУП" if okup else "НОВЫЙ ЛОТ", font=font(17, True), fill="#ffe18b" if okup else "#d7e4ff")
        draw.text((366, 125), f"{item['collection']} #{item['gift_number']}", font=font(23, True), fill="#f3f5ff")
        traits = f"Модель {item['model']} · {item.get('model_rarity', 0)}%"
        draw.text((366, 165), traits[:62], font=font(15), fill="#c6ccdd")
        traits = f"Фон {item['backdrop']} · {item.get('backdrop_rarity', 0)}%"
        draw.text((366, 190), traits[:62], font=font(15), fill="#c6ccdd")
        traits = f"Узор {item['pattern']} · {item.get('pattern_rarity', 0)}%"
        draw.text((366, 215), traits[:62], font=font(15), fill="#c6ccdd")
        price = float(item["price_gram"])
        draw.text((366, 250), f"{price:,.2f} GRAM".replace(",", " "), font=font(29, True), fill="#f3c76a")
        usd = price * float(cfg.get("GRAM_TO_USD", "0.72"))
        stars = round(price * float(cfg.get("GRAM_TO_STARS", "48.3")))
        draw.text((366, 294), f"≈ ${usd:,.2f} · ★ {stars:,}".replace(",", " "), font=font(16), fill="#e1e5f1")
        draw.rounded_rectangle((705, 26, 892, 62), radius=16, fill="#273553")
        draw.text((719, 34), str(item["market"]).upper(), font=font(15, True), fill="#d7e4ff")
        if floor:
            draw.text((705, 82), f"Флор модели {floor:.2f}", font=font(14), fill="#9ea8c0")
        buffer = io.BytesIO()
        canvas.save(buffer, format="PNG", optimize=True)
        return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    except Exception as error:
        print("  PNG карточка:", type(error).__name__, str(error)[:100])
        return None


async def sales_info(item):
    """Средняя цена продажи коллекции по данным самого Telegram (Telegram + Fragment)."""
    slug = "".join(c for c in item["collection"] if c.isalnum()) + f"-{item['gift_number']}"
    try:
        v = await tg(functions.payments.GetUniqueStarGiftValueInfoRequest(slug=slug))
    except Exception as error:
        print("  sales", type(error).__name__, str(error)[:100])
        return None
    return {"avg": v.average_price / 100} if v.currency == "USD" and v.average_price else None


async def main():
    global tg
    api_id = ask("TG_API_ID", "api_id с my.telegram.org")
    api_hash = ask("TG_API_HASH", "api_hash")
    secret = ask("INGEST_SECRET", "INGEST_SECRET (тот же, что в Cloudflare)")
    url = ask("WORKER_URL", "Адрес Worker", "https://notigift-bot.xdezzzka.workers.dev").rstrip("/")
    tg = TelegramClient(StringSession(cfg.get("TG_SESSION", "")), int(api_id), api_hash)
    await tg.start()
    cfg["TG_SESSION"] = tg.session.save()
    save()
    while True:
        started = time.time()
        try:
            body = {m: (await token(m))["Authorization"] for m in ("mrkt", "portals")}
            requests.post(f"{url}/api/tokens", json=body, headers={"X-Ingest-Secret": secret}, timeout=30).raise_for_status()
        except Exception as error:
            print("tokens ОШИБКА", type(error).__name__, str(error)[:150])
        report = []
        for source in (telegram, portals, mrkt):
            name = source.__name__
            if paused(name):
                report.append(f"{name:<9} пауза {paused(name)} с")
                continue
            try:
                found = await source()
                new = [x for x in found if x["id"] not in seen]
                batch = new[:5]  # у каждой площадки свой лимит за круг
                for item in batch:
                    item["floors"] = await floors(item)
                    item["sales"] = await sales_info(item)
                    item["notification_image"] = await asyncio.to_thread(notification_card, item)
                if batch:
                    r = await asyncio.to_thread(requests.post, f"{url}/api/ingest", json={"listings": batch},
                                                headers={"X-Ingest-Secret": secret}, timeout=60)
                    if r.status_code >= 400:
                        raise RuntimeError(f"Worker ответил {r.status_code}")
                    seen.update(x["id"] for x in batch)
                report.append(f"{name:<9} найдено {len(found):>3} · новых {len(new):>3} · отправлено {len(batch)}")
            except Exception as error:
                pause(name, error)
                report.append(f"{name:<9} ОШИБКА {str(error)[:90]}")
        if paused("tonnel"):
            report.append(f"tonnel    пауза {paused('tonnel')} с (защита сайта)")
        print(time.strftime("\n[%H:%M:%S]"), *report, sep="\n  ", flush=True)
        await asyncio.sleep(max(5, 60 - (time.time() - started)))


asyncio.run(main())
