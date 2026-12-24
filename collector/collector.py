"""Telegram Market + Portals + MRKT -> POST /api/ingest. Запуск на VPS или ПК:
pip install telethon curl_cffi
env: TG_API_ID TG_API_HASH TG_SESSION WORKER_URL INGEST_SECRET
Первый запуск без TG_SESSION: войти в аккаунт и напечатать строку сессии.
TG_SESSION = полный доступ к аккаунту: никому не показывать, не коммитить.
"""
import asyncio, os, time
from urllib.parse import unquote
from curl_cffi import requests
from telethon import TelegramClient, functions, types, utils
from telethon.sessions import StringSession

API_ID, API_HASH = int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]


async def init_data(tg, bot, short):
    peer = await tg.get_input_entity(bot)
    view = await tg(functions.messages.RequestAppWebViewRequest(
        peer=peer, app=types.InputBotAppShortName(bot_id=utils.get_input_user(peer), short_name=short),
        platform="android"))
    return unquote(view.url.split("tgWebAppData=", 1)[1].split("&tgWebAppVersion", 1)[0])


def lot(market, lot_id, name, num, model, backdrop, symbol, price, buy):
    return {"id": f"{market}-{lot_id}", "market": market, "collection": name, "gift_number": int(num),
            "model": model[0], "model_rarity": model[1], "backdrop": backdrop[0], "backdrop_rarity": backdrop[1],
            "pattern": symbol[0], "pattern_rarity": symbol[1], "price_gram": round(price, 2), "buy_url": buy}


async def portals(tg):
    auth = "tma " + await init_data(tg, "portals", "market")
    r = requests.get("https://portal-market.com/api/nfts/search?offset=0&limit=20&sort_by=listed_at+desc&status=listed",
                     headers={"Authorization": auth}, impersonate="chrome", timeout=20)
    r.raise_for_status()
    out = []
    for g in r.json()["results"]:
        a = {x["type"]: (x["value"], (x.get("rarity_per_mille") or 0) / 10) for x in g["attributes"]}
        out.append(lot("portals", g["id"], g["name"], g["external_collection_number"], a["model"], a["backdrop"],
                       a["symbol"], float(g["price"]), f"https://t.me/portals/market?startapp=gift_{g['id']}"))
    return out


async def mrkt(tg):
    token = requests.post("https://api.tgmrkt.io/api/v1/auth", json={"data": await init_data(tg, "mrkt", "app")},
                          impersonate="chrome", timeout=20).json()["token"]
    r = requests.post("https://api.tgmrkt.io/api/v1/feed", headers={"Authorization": token}, impersonate="chrome",
                      json={"count": 20, "cursor": "", "type": ["listing"], "ordering": "Latest", "lowToHigh": False,
                            "collectionNames": [], "modelNames": [], "backdropNames": []}, timeout=20)
    r.raise_for_status()
    out = []
    for e in r.json()["items"]:
        g = e["gift"]
        t = lambda k: (g[f"{k}Name"], (g.get(f"{k}RarityPerMille") or 0) / 10)
        out.append(lot("mrkt", g["id"], g.get("collectionTitle") or g["collectionName"], g["number"], t("model"),
                       t("backdrop"), t("symbol"), (e.get("amount") or g["salePrice"]) / 1e9,
                       f"https://t.me/mrkt/app?startapp={g['id'].replace('-', '')}"))
    return out


catalog, cursor = [], 0


async def telegram(tg):
    global catalog, cursor
    if not catalog:
        gifts = (await tg(functions.payments.GetStarGiftsRequest(hash=0))).gifts
        catalog = [g for g in gifts if getattr(g, "availability_resale", 0)]
    out = []
    for _ in range(min(5, len(catalog))):  # по 5 коллекций за круг, чтобы не ловить FloodWait
        gift = catalog[cursor % len(catalog)]
        cursor += 1
        res = await tg(functions.payments.GetResaleStarGiftsRequest(gift_id=gift.id, offset="", limit=5))
        for g in res.gifts:
            ton = [a for a in g.resell_amount or [] if isinstance(a, types.StarsTonAmount)]
            stars = [a for a in g.resell_amount or [] if isinstance(a, types.StarsAmount)]
            if not ton and not stars:
                continue
            price = ton[0].amount / 1e9 if ton else stars[0].amount / 48.3
            a = {type(x).__name__: (x.name, getattr(getattr(x, "rarity", None), "permille", 0) / 10)
                 for x in g.attributes if hasattr(x, "name")}
            out.append(lot("telegram", g.slug, g.title, g.num, a["StarGiftAttributeModel"],
                           a["StarGiftAttributeBackdrop"], a["StarGiftAttributePattern"], price,
                           f"https://t.me/nft/{g.slug}"))
        await asyncio.sleep(1)
    return out


async def main():
    session = os.environ.get("TG_SESSION", "")
    async with TelegramClient(StringSession(session), API_ID, API_HASH) as tg:
        if not session:
            print("TG_SESSION=" + tg.session.save())
            return
        url = os.environ["WORKER_URL"].rstrip("/") + "/api/ingest"
        while True:
            started = time.time()
            for source in (telegram, portals, mrkt):
                try:
                    items = await source(tg)
                    r = requests.post(url, json={"listings": items}, timeout=60,
                                      headers={"X-Ingest-Secret": os.environ["INGEST_SECRET"]})
                    print(source.__name__, len(items), r.status_code, r.text[:200], flush=True)
                except Exception as error:
                    print(source.__name__, "ERROR", type(error).__name__, str(error)[:200], flush=True)
            await asyncio.sleep(max(5, 30 - (time.time() - started)))


asyncio.run(main())
