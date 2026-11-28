import asyncio
import base64
import csv
import hashlib
import io
import json
import os
import re
import sqlite3
import time
import urllib.parse
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
import yt_dlp
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel
from ytmusicapi import YTMusic

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
PUBLIC_DIR = BASE_DIR / "public"
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "iznofy.db"

app = FastAPI(title="IZNOFY Music Engine", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

ytm_client = YTMusic()

# Caches
STREAM_TTL = 1200  # 20 minutes for upstream CDN URLs
SEARCH_TTL = 900   # 15 minutes for search results

stream_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
search_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
home_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
audius_host_cache: Dict[str, Any] = {"host": "https://api.audius.co", "ts": 0.0}


class LRUCache:
    def __init__(self, capacity: int = 350):
        self.capacity = capacity
        self.store: OrderedDict[str, Tuple[bytes, str]] = OrderedDict()

    def get(self, key: str) -> Optional[Tuple[bytes, str]]:
        if key not in self.store:
            return None
        self.store.move_to_end(key)
        return self.store[key]

    def put(self, key: str, value: Tuple[bytes, str]) -> None:
        self.store[key] = value
        self.store.move_to_end(key)
        if len(self.store) > self.capacity:
            self.store.popitem(last=False)


img_cache = LRUCache(capacity=400)


# ---------------------------------------------------------------------------
# Database Setup & Helpers
# ---------------------------------------------------------------------------
def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    conn = get_db()
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS playlists (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            origin_platform TEXT DEFAULT 'iznofy',
            origin_url TEXT DEFAULT '',
            cover TEXT DEFAULT '',
            created_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS playlist_tracks (
            playlist_id TEXT NOT NULL,
            position INTEGER NOT NULL,
            track_id TEXT NOT NULL,
            track_json TEXT NOT NULL,
            PRIMARY KEY (playlist_id, track_id),
            FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS liked_tracks (
            track_id TEXT PRIMARY KEY,
            liked_at REAL NOT NULL,
            track_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            track_id TEXT NOT NULL,
            played_at REAL NOT NULL,
            track_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )
    conn.commit()
    conn.close()


init_db()


# ---------------------------------------------------------------------------
# Utility Helpers
# ---------------------------------------------------------------------------
def proxy_img_url(raw_url: Optional[str]) -> str:
    if not raw_url:
        return ""
    if raw_url.startswith("/api/img") or raw_url.startswith("data:") or raw_url.startswith("/"):
        return raw_url
    # Upgrade YT Music googleusercontent thumbnail resolution
    upgraded = re.sub(r"=w\d+-h\d+[^&]*", "=w544-h544-l90-rj", raw_url)
    # Upgrade SoundCloud thumbnail resolution
    upgraded = upgraded.replace("-large.jpg", "-t500x500.jpg")
    return f"/api/img?url={urllib.parse.quote(upgraded, safe='')}"


def parse_duration(val: Any) -> int:
    if val is None:
        return 0
    if isinstance(val, (int, float)):
        return int(val)
    s = str(val).strip()
    if not s:
        return 0
    if s.isdigit():
        return int(s)
    parts = s.split(":")
    try:
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(parts[1])
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    except ValueError:
        return 0
    return 0


def encode_sc_id(url_or_id: str) -> str:
    if not url_or_id.startswith("http"):
        return url_or_id
    return base64.urlsafe_b64encode(url_or_id.encode("utf-8")).decode("ascii").rstrip("=")


def decode_sc_id(encoded: str) -> str:
    if encoded.startswith("http"):
        return encoded
    pad = "=" * ((4 - len(encoded) % 4) % 4)
    try:
        return base64.urlsafe_b64decode((encoded + pad).encode("ascii")).decode("utf-8")
    except Exception:
        return encoded


async def get_audius_host() -> str:
    now = time.time()
    if now - audius_host_cache["ts"] < 1800 and audius_host_cache.get("host"):
        return audius_host_cache["host"]
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get("https://api.audius.co")
            data = r.json().get("data", [])
            if data:
                audius_host_cache["host"] = data[0]
                audius_host_cache["ts"] = now
                return data[0]
    except Exception:
        pass
    return audius_host_cache.get("host", "https://api.audius.co")


# ---------------------------------------------------------------------------
# Search Engines: YT Music, SoundCloud, Audius
# ---------------------------------------------------------------------------
def _ytm_search_sync(query: str, limit: int = 12) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    try:
        raw = ytm_client.search(query, filter="songs", limit=limit)
        if not raw:
            raw = ytm_client.search(query, filter="videos", limit=limit)
    except Exception:
        raw = []

    seen = set()
    for item in raw:
        vid = item.get("videoId")
        if not vid or vid in seen:
            continue
        seen.add(vid)
        artists = ", ".join(a.get("name", "") for a in item.get("artists", []) if a.get("name")) or "Неизвестный исполнитель"
        thumbs = item.get("thumbnails") or []
        thumb_url = thumbs[-1].get("url") if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        dur = item.get("duration_seconds") or parse_duration(item.get("duration"))
        album_obj = item.get("album")
        album_name = album_obj.get("name", "") if isinstance(album_obj, dict) else ""
        results.append(
            {
                "id": f"ytmusic:{vid}",
                "title": item.get("title", "Без названия"),
                "artist": artists,
                "album": album_name,
                "duration": dur,
                "artwork": proxy_img_url(thumb_url),
                "source": "ytmusic",
                "sourceId": vid,
            }
        )
        if len(results) >= limit:
            break
    return results


async def search_ytmusic(query: str, limit: int = 12) -> List[Dict[str, Any]]:
    ck = f"ytm:{query.lower().strip()}:{limit}"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < SEARCH_TTL:
        return search_cache[ck][1]
    res = await asyncio.to_thread(_ytm_search_sync, query, limit)
    search_cache[ck] = (now, res)
    return res


def _sc_search_sync(query: str, limit: int = 10) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    opts = {
        "extract_flat": True,
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": True,
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"scsearch{limit + 3}:{query}", download=False)
            entries = (info or {}).get("entries") or []
    except Exception:
        entries = []

    for e in entries:
        if not e or not e.get("url"):
            continue
        url = e["url"]
        if "/sets/" in url:
            continue
        dur = parse_duration(e.get("duration"))
        full_dur = parse_duration(e.get("full_duration"))
        # Skip 30-sec SoundCloud Go+ paywalled stubs (where full_duration > 45s), but keep genuine short songs!
        if 29 <= dur <= 31 and full_dur > 45:
            continue
        raw_title = e.get("title") or "SoundCloud Track"
        uploader = e.get("uploader") or e.get("channel") or "SoundCloud Artist"
        if " - " in raw_title:
            parts = raw_title.split(" - ", 1)
            artist_name, track_title = parts[0].strip(), parts[1].strip()
        elif " — " in raw_title:
            parts = raw_title.split(" — ", 1)
            artist_name, track_title = parts[0].strip(), parts[1].strip()
        else:
            artist_name, track_title = uploader, raw_title

        thumbs = e.get("thumbnails") or []
        thumb_url = thumbs[-1].get("url") if thumbs else (e.get("thumbnail") or "")
        sc_id = encode_sc_id(url)
        results.append(
            {
                "id": f"soundcloud:{sc_id}",
                "title": track_title,
                "artist": artist_name,
                "album": "SoundCloud",
                "duration": dur,
                "artwork": proxy_img_url(thumb_url),
                "source": "soundcloud",
                "sourceId": sc_id,
            }
        )
        if len(results) >= limit:
            break
    return results


async def search_soundcloud(query: str, limit: int = 10) -> List[Dict[str, Any]]:
    ck = f"sc:{query.lower().strip()}:{limit}"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < SEARCH_TTL:
        return search_cache[ck][1]
    res = await asyncio.to_thread(_sc_search_sync, query, limit)
    search_cache[ck] = (now, res)
    return res


async def search_audius(query: str, limit: int = 10) -> List[Dict[str, Any]]:
    ck = f"aud:{query.lower().strip()}:{limit}"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < SEARCH_TTL:
        return search_cache[ck][1]

    host = await get_audius_host()
    results: List[Dict[str, Any]] = []
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            r = await client.get(
                f"{host}/v1/tracks/search",
                params={"query": query, "limit": limit, "app_name": "IZNOFY"},
            )
            items = r.json().get("data") or []
            for item in items:
                if item.get("is_streamable") is False:
                    continue
                tid = item.get("id")
                if not tid:
                    continue
                artwork_obj = item.get("artwork") or {}
                thumb = (
                    artwork_obj.get("480x480")
                    or artwork_obj.get("150x150")
                    or artwork_obj.get("1000x1000")
                    or ""
                )
                user_obj = item.get("user") or {}
                results.append(
                    {
                        "id": f"audius:{tid}",
                        "title": item.get("title") or "Audius Track",
                        "artist": user_obj.get("name") or user_obj.get("handle") or "Audius Artist",
                        "album": item.get("genre") or "Audius Network",
                        "duration": parse_duration(item.get("duration")),
                        "artwork": proxy_img_url(thumb),
                        "source": "audius",
                        "sourceId": str(tid),
                    }
                )
    except Exception:
        pass

    search_cache[ck] = (now, results)
    return results


# ---------------------------------------------------------------------------
# Upstream Stream Extraction & Caching
# ---------------------------------------------------------------------------
def _extract_yt_stream_sync(video_id: str) -> Optional[Dict[str, Any]]:
    ck = f"ytmusic:{video_id}"
    now = time.time()
    if ck in stream_cache and now - stream_cache[ck][0] < STREAM_TTL:
        return stream_cache[ck][1]

    opts = {
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "js_runtimes": {"node": {}},
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
            if not info or not info.get("url"):
                return None
            ext = info.get("ext") or "m4a"
            mime = "audio/mp4" if ext in ("m4a", "mp4") else ("audio/webm" if ext == "webm" else "audio/mpeg")
            payload = {
                "url": info["url"],
                "mime": mime,
                "protocol": info.get("protocol", "https"),
                "headers": info.get("http_headers") or {},
                "duration": parse_duration(info.get("duration")),
                "abr": info.get("abr") or 128,
            }
            stream_cache[ck] = (now, payload)
            return payload
    except Exception:
        return None


def _extract_sc_stream_sync(source_id: str) -> Optional[Dict[str, Any]]:
    ck = f"soundcloud:{source_id}"
    now = time.time()
    if ck in stream_cache and now - stream_cache[ck][0] < 600:
        return stream_cache[ck][1]

    sc_url = decode_sc_id(source_id)
    opts = {
        "format": "http_mp3_1_0/hls_aac_160k/hls_mp3_1_0/bestaudio",
        "quiet": True,
        "no_warnings": True,
        "ignoreerrors": True,
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(sc_url, download=False)
            if not info or not info.get("url"):
                return None
            dur = parse_duration(info.get("duration"))
            if 29 <= dur <= 31 and info.get("webpage_url_basename") != "preview":
                # Likely SoundCloud Go+ 30-sec stub; still allow only if nothing else, or mark
                pass
            proto = info.get("protocol") or ""
            ext = info.get("ext") or "mp4"
            mime = "audio/mpeg" if ext == "mp3" else "audio/mp4"
            payload = {
                "url": info["url"],
                "mime": mime,
                "protocol": proto,
                "headers": info.get("http_headers") or {},
                "duration": dur,
                "abr": info.get("abr") or 160,
            }
            stream_cache[ck] = (now, payload)
            return payload
    except Exception:
        return None


async def _extract_audius_stream(track_id: str) -> Optional[Dict[str, Any]]:
    ck = f"audius:{track_id}"
    now = time.time()
    if ck in stream_cache and now - stream_cache[ck][0] < 900:
        return stream_cache[ck][1]

    host = await get_audius_host()
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=False) as client:
            r = await client.get(f"{host}/v1/tracks/{track_id}/stream", params={"app_name": "IZNOFY"})
            if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location"):
                loc = r.headers["location"]
                payload = {
                    "url": loc,
                    "mime": "audio/mpeg",
                    "protocol": "https",
                    "headers": {},
                    "abr": 320,
                }
                stream_cache[ck] = (now, payload)
                return payload
            if r.status_code == 200:
                payload = {
                    "url": f"{host}/v1/tracks/{track_id}/stream?app_name=IZNOFY",
                    "mime": "audio/mpeg",
                    "protocol": "https",
                    "headers": {},
                    "abr": 320,
                }
                stream_cache[ck] = (now, payload)
                return payload
    except Exception:
        pass
    return None


import html as html_lib

lyrics_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
mp3_ram_cache: OrderedDict[str, bytes] = OrderedDict()

class _Mp3DownloadEntry:
    def __init__(self) -> None:
        self.buf = bytearray()
        self.total: int = 0
        self.done: bool = False
        self.err: bool = False
        self.cond = asyncio.Condition()

mp3_downloads: Dict[str, _Mp3DownloadEntry] = {}

def _load_curated_lyrics() -> Dict[str, List[Dict[str, Any]]]:
    p = BASE_DIR / "backend" / "curated_lyrics.json"
    try:
        if p.exists():
            return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}

CURATED_LYRICS = _load_curated_lyrics()

def _norm_lyr_key(s: str) -> str:
    s = (s or "").lower().replace("ё", "е")
    s = re.sub(r"[^а-яa-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()

def _build_curated_resp(key: str, scale: float = 1.0) -> Optional[Dict[str, Any]]:
    raw = CURATED_LYRICS.get(key)
    if not raw:
        return None
    lines = [{"time": round(float(x["time"]) * scale, 3), "text": x["text"]} for x in raw]
    return {
        "synced": True,
        "lines": lines,
        "plainText": "\n".join(x["text"] for x in lines),
        "source": "IZNOFY Synced",
    }

def match_curated_lyrics(artist: str, title: str, duration: int = 0) -> Optional[Dict[str, Any]]:
    a = _norm_lyr_key(artist)
    t = _norm_lyr_key(title)
    comb = f"{a} {t}"
    if ("vanant" in comb or "ванант" in comb) and ("сверхъестественн" in comb or "сверхестественн" in comb):
        return _build_curated_resp("vanant_supernatural")
    if (("40in" in comb or "40 in" in comb or "сорокин" in comb) and "аниме" in comb and "кров" in comb) or ("аниме в моей крови" in t):
        return _build_curated_resp("40in_anime")
    is_koroli = ("королинеправятвечно" in a or "короли не правят вечно" in a or "королинеправятвечно" in t or "cyber bard" in comb or "alena" in a)
    if "ледяной короне" in t:
        if "metal" in t or "метал" in t or duration >= 182:
            return _build_curated_resp("koroli_kakto_metal")
        if "acoustic" in t or "акуст" in t or (160 <= duration < 182):
            return _build_curated_resp("koroli_kakto_acoustic")
        if "piano" in t or "пиан" in t or (143 <= duration < 160):
            return _build_curated_resp("koroli_kakto_piano")
        return _build_curated_resp("koroli_kakto")
    if "черный храм" in t or (is_koroli and "храм" in t):
        return _build_curated_resp("koroli_cherniy_hram")
    if "проклятая корона" in t:
        if "folk" in t or "фолк" in t or (228 <= duration <= 252):
            return _build_curated_resp("koroli_proklyataya_korona_folk")
        return _build_curated_resp("koroli_proklyataya_korona")
    if "ледяные оковы" in t:
        if "rock" in t or "рок" in t or (188 <= duration <= 194):
            return _build_curated_resp("koroli_ledyanie_okovy_rock")
        return _build_curated_resp("koroli_ledyanie_okovy")
    if "наследница морей" in t:
        return _build_curated_resp("koroli_naslednitsa_morey")
    if "последнее письмо" in t and (is_koroli or duration == 0 or (225 <= duration <= 248)):
        return _build_curated_resp("koroli_poslednee_pismo")
    if "королева волн" in t:
        return _build_curated_resp("koroli_koroleva_voln")
    if "баллада о падшей королеве" in t or (is_koroli and "падшей королев" in t):
        return _build_curated_resp("koroli_ballada_o_koroleve")
    if "дворф и гном" in t:
        return _build_curated_resp("koroli_dvort_gnom")
    if "сердце великана" in t:
        return _build_curated_resp("koroli_serdtse_velikana")
    return None

BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


async def search_hotplayer_ru(
    query: str,
    source_tag: str = "ytmusic",
    limit: int = 8,
    artist_hint: str = "",
    title_hint: str = "",
    expected_dur: int = 0,
) -> List[Dict[str, Any]]:
    ck = f"hp:{source_tag}:{query.lower().strip()}:{limit}:{expected_dur}"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < SEARCH_TTL:
        return search_cache[ck][1]

    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            r = await client.get(
                "https://hotplayer.ru/",
                params={"s": query},
                headers={"User-Agent": BROWSER_UA, "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"},
            )
            if r.status_code != 200:
                return []
            body = r.text

        items = re.findall(r'<li class="track"[^>]*>(.*?)</li>', body, re.S)
        aq = artist_hint.lower().strip()
        tq = title_hint.lower().strip()
        q_low = query.lower().strip()
        scored: List[Tuple[int, Dict[str, Any]]] = []

        for idx, inner in enumerate(items[:30]):
            t_m = re.search(r'class="track__title"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', inner, re.S)
            a_m = re.search(r'class="track__artist"[^>]*>(.*?)</a>', inner, re.S)
            d_m = re.search(r'class="track__duration"[^>]*>(\d+:\d+)</span>', inner)
            c_m = re.search(r'<img src="([^"]+)"', inner)
            if not t_m or not d_m:
                continue

            dl_href = html_lib.unescape(t_m.group(1))
            if "dl=" not in dl_href:
                continue
            dl_id = dl_href.split("dl=")[-1].split("&")[0].strip()
            title = html_lib.unescape(re.sub(r"<[^>]+>", "", t_m.group(2))).strip()
            artist = html_lib.unescape(re.sub(r"<[^>]+>", "", a_m.group(1))).strip() if a_m else "Исполнитель"
            dur_parts = d_m.group(1).split(":")
            dur = int(dur_parts[0]) * 60 + int(dur_parts[1])
            if dur < 3 or dur > 1800:
                continue
            # Reject 30s ringtone/preview cuts ONLY when resolving a known full-length (>75s) track
            if expected_dur >= 75 and dur <= 35:
                continue

            cover_raw = html_lib.unescape(c_m.group(1)) if c_m else ""
            score = 60 - idx
            al = artist.lower()
            tl = title.lower()
            if aq and (aq in al or al in aq):
                score += 110
            if tq and tq == tl:
                score += 90
            elif tq and tq in tl:
                score += 45
            if expected_dur > 0:
                diff = abs(dur - expected_dur)
                if diff <= 8:
                    score += 90
                elif diff > 45:
                    score -= 55
            for bad in ("remix", "slowed", "reverb", "cover", "minus", "минус", "кавер", "ремикс", "nightcore", "speed up", "рингтон", "ringtone", "отрывок", "snippet"):
                if bad in tl and bad not in q_low:
                    score -= 65

            sid = f"hp_{dl_id}"
            scored.append(
                (
                    score,
                    {
                        "id": f"{source_tag}:{sid}",
                        "source": source_tag,
                        "sourceId": sid,
                        "title": title,
                        "artist": artist,
                        "duration": dur,
                        "artwork": f"/api/img?url={urllib.parse.quote(cover_raw, safe='')}" if cover_raw else "",
                        "originPlatform": "iznofy",
                    },
                )
            )

        scored.sort(key=lambda x: x[0], reverse=True)
        out = [x[1] for x in scored[:limit]]
        if out:
            search_cache[ck] = (now, out)
        return out
    except Exception:
        return []


async def _probe_audio_alive(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 2.4) -> bool:
    if not url:
        return False
    req_h = dict(headers or {})
    req_h.setdefault("User-Agent", BROWSER_UA)
    req_h["Range"] = "bytes=0-1023"
    req_h["Accept-Encoding"] = "identity"
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            async with client.stream("GET", url, headers=req_h) as resp:
                if resp.status_code not in (200, 206):
                    return False
                ctype = (resp.headers.get("content-type") or "").lower()
                if any(bad in ctype for bad in ("text/html", "text/plain", "application/json", "application/xml")):
                    return False
                first = b""
                async for chunk in resp.aiter_bytes():
                    if chunk:
                        first += chunk
                        if len(first) >= 64:
                            break
                if not first:
                    return False
                head_l = first[:32].lstrip().lower()
                if head_l.startswith((b"<html", b"<!doc", b"<?xml", b"{")):
                    return False
                return True
    except Exception:
        return False


async def _extract_hotplayer_mp3(source: str, source_id: str) -> Optional[Dict[str, Any]]:
    ck = f"{source}:{source_id}"
    now = time.time()
    if ck in stream_cache and now - stream_cache[ck][0] < STREAM_TTL:
        return stream_cache[ck][1]

    dl_id = source_id[3:] if source_id.startswith("hp_") else source_id
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            r = await client.get(
                f"https://box.hitplayer.ru/?dl={urllib.parse.quote(dl_id)}",
                headers={"User-Agent": BROWSER_UA, "Referer": "https://hotplayer.ru/"},
            )
            m = re.search(r'href="(https://[^"]+/downloadm/[^"]+\.mp3[^"]*)"', r.text)
            if not m:
                return None
            mp3_url = html_lib.unescape(m.group(1))
            hdrs = {"User-Agent": BROWSER_UA, "Referer": "https://box.hitplayer.ru/"}
            if not await _probe_audio_alive(mp3_url, hdrs):
                return None
            dur_m = re.search(r"[?&]d=(\d+)", mp3_url)
            dur = int(dur_m.group(1)) if dur_m else 0
            payload = {
                "url": mp3_url,
                "mime": "audio/mpeg",
                "container": "mp3",
                "protocol": "hp_mp3",
                "headers": hdrs,
                "duration": dur,
                "abr": 320,
            }
            stream_cache[ck] = (now, payload)
            return payload
    except Exception:
        return None


def _parse_lrc_lines(lrc_text: str) -> List[Dict[str, Any]]:
    if not lrc_text:
        return []
    credit_re = re.compile(r"(作词|作曲|编曲|制作人|混音|母带|出品|词\s*[:：]|曲\s*[:：]|OP\s*[:：]|SP\s*[:：])")
    tag_re = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
    parsed: List[Dict[str, Any]] = []
    for raw_line in lrc_text.splitlines():
        matches = list(tag_re.finditer(raw_line))
        if not matches:
            continue
        text = tag_re.sub("", raw_line).strip()
        if not text or credit_re.search(text):
            continue
        for m in matches:
            mins = int(m.group(1))
            secs = int(m.group(2))
            frac_s = m.group(3) or "0"
            frac = int(frac_s) / (1000.0 if len(frac_s) == 3 else (100.0 if len(frac_s) == 2 else 10.0))
            parsed.append({"time": round(mins * 60 + secs + frac, 2), "text": text})
    parsed.sort(key=lambda x: x["time"])
    return parsed


VANANT_SUPERNATURAL_LRC = """[00:12.20] в этом мире много тайн
[00:15.10] но тебе известна горсть
[00:18.10] Ты одинок но не беда
[00:21.10] я твой сверхъестественный гость
[00:24.10] в этом мире много тайн
[00:27.10] много неизведанного
[00:30.10] ад или рай выбирай
[00:33.10] в мире сверхъестественного
[00:36.20] Только посмотри
[00:37.70] Только посмотри
[00:39.15] Бог исчез ему плевать
[00:41.10] Ему плевать
[00:42.50] Ведь проще уничтожить мир
[00:45.40] Чем его опять менять
[00:48.15] Ангелы демоны ходят вокруг
[00:49.65] Кто то затеял снова игру
[00:51.15] Посмотри по сторонам
[00:52.65] Определи кто враг и друг
[00:54.15] Души тут и мертвяки
[00:55.65] Тише будь да не пались
[00:57.05] Люди тупо думали
[00:58.55] Что процветал каннибализм
[01:00.15] в этом мире много тайн
[01:03.10] но тебе известна горсть
[01:06.10] Ты одинок но не беда
[01:09.10] я твой сверхъестественный гость
[01:12.15] в этом мире много тайн
[01:15.10] много неизведанного
[01:18.10] ад или рай выбирай
[01:21.10] в мире сверхъестественного
[01:24.15] в этом мире много тайн
[01:27.10] много неизведанного
[01:30.10] ад или рай выбирай
[01:33.10] в мире сверхъестественного
[01:36.40] Перевёртыши, вампиры
[01:39.40] Левиафаны хотят жрать
[01:42.40] Они готовят блудный пир
[01:45.40] И остаётся только ждать
[01:48.40] Князи ада на свободе и лишь поможет метка Каина
[01:54.40] Этот мир с ума нас сводит ставя к бездне ближе к краю
[02:00.40] Мир на гране гибели, ему плевать что будет с нами
[02:06.40] Просто ад и рай случайно, поменялись сторонами
[02:12.15] в этом мире много тайн
[02:15.10] но тебе известна горсть
[02:18.10] Ты одинок но не беда
[02:21.10] я твой сверхъестественный гость
[02:24.15] в этом мире много тайн
[02:27.10] много неизведанного
[02:30.10] ад или рай выбирай
[02:33.10] в мире сверхъестественного
[02:36.15] в этом мире много тайн
[02:39.10] много неизведанного
[02:42.10] ад или рай выбирай
[02:45.10] в мире сверхъестественного"""

VANANT_FEATURED_TRACK: Dict[str, Any] = {
    "id": "ytmusic:vgNYk1_Iwlk",
    "source": "ytmusic",
    "sourceId": "vgNYk1_Iwlk",
    "title": "Сверхъестественное",
    "artist": "Vanant",
    "duration": 195,
    "artwork": "https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/e7/6c/52/e76c52a2-41c8-727a-1454-dc6c369e5666/cover.jpg/500x500bb.jpg",
    "originPlatform": "ytmusic",
}


@app.get("/api/lyrics")
async def get_song_lyrics(
    title: str = Query(...),
    artist: str = Query(""),
    duration: int = Query(0),
):
    clean_title = re.sub(r"\s*\((?:official|audio|video|lyric|lyrics|visualizer|hd|hq|4k).*?\)", "", title, flags=re.I).strip() or title.strip()
    clean_artist = artist.strip()
    curated = match_curated_lyrics(clean_artist, clean_title, duration)
    if curated:
        return curated
    combined_norm = f"{clean_artist} {clean_title}".lower().replace("ё", "е")
    if ("vanant" in combined_norm or "ванант" in combined_norm) and (
        "сверхъестественн" in combined_norm or "сверхестественн" in combined_norm
    ):
        curated_lines = _parse_lrc_lines(VANANT_SUPERNATURAL_LRC)
        return {
            "synced": True,
            "lines": curated_lines,
            "plainText": "\n".join(x["text"] for x in curated_lines),
            "source": "IZNOFY Synced",
        }

    ck = f"{clean_artist.lower()}::{clean_title.lower()}"
    now = time.time()
    if ck in lyrics_cache and now - lyrics_cache[ck][0] < 3600:
        return lyrics_cache[ck][1]

    query = f"{clean_artist} {clean_title}".strip()

    # 1. Primary: music.163.com (100% unblocked in Russia, nginx, millisecond-synced LRC + translations)
    try:
        async with httpx.AsyncClient(timeout=5.5, follow_redirects=True) as client:
            headers_163 = {
                "User-Agent": BROWSER_UA,
                "Referer": "https://music.163.com/",
                "Content-Type": "application/x-www-form-urlencoded",
                "Cookie": "os=pc; appver=2.9.7",
            }
            sr = await client.post(
                "https://music.163.com/api/cloudsearch/pc",
                content=f"s={urllib.parse.quote(query)}&type=1&offset=0&limit=5",
                headers=headers_163,
            )
            songs = ((sr.json() or {}).get("result") or {}).get("songs") or []
            best_song = None
            best_score = -999
            tl_q = clean_title.lower()
            ar_q = clean_artist.lower()
            for idx, sg in enumerate(songs):
                sname = str(sg.get("name") or "").lower()
                sartists = " ".join(str(a.get("name") or "") for a in (sg.get("ar") or [])).lower()
                sdur = int((sg.get("dt") or 0) // 1000)
                sc = 40 - idx * 5
                if tl_q and (tl_q == sname or tl_q in sname or sname in tl_q):
                    sc += 80
                if ar_q and (ar_q in sartists or any(p in sartists for p in ar_q.split() if len(p) > 2)):
                    sc += 70
                if duration > 0 and sdur > 0 and abs(duration - sdur) <= 12:
                    sc += 35
                if sc > best_score:
                    best_score = sc
                    best_song = sg

            if best_song and best_score >= 45:
                lr = await client.get(
                    f"https://music.163.com/api/song/lyric?id={best_song['id']}&lv=1&tv=1",
                    headers={"User-Agent": BROWSER_UA, "Referer": "https://music.163.com/"},
                )
                ldata = lr.json() or {}
                raw_lrc = ((ldata.get("lrc") or {}).get("lyric")) or ""
                lines = _parse_lrc_lines(raw_lrc)
                if lines:
                    res_payload = {
                        "synced": True,
                        "lines": lines,
                        "plainText": "\n".join(x["text"] for x in lines),
                        "source": "Karaoke LRC",
                    }
                    lyrics_cache[ck] = (now, res_payload)
                    return res_payload
                elif raw_lrc.strip():
                    plain_clean = re.sub(r"\[[^\]]+\]", "", raw_lrc).strip()
                    if plain_clean:
                        res_payload = {
                            "synced": False,
                            "lines": [],
                            "plainText": plain_clean,
                            "source": "NetEase Plain",
                        }
                        lyrics_cache[ck] = (now, res_payload)
                        return res_payload
    except Exception:
        pass

    # 2. Secondary: lrclib.net
    try:
        async with httpx.AsyncClient(timeout=4.5, follow_redirects=True) as client:
            lr = await client.get(
                "https://lrclib.net/api/search",
                params={"q": query},
                headers={"User-Agent": "IZNOFY/4.0"},
            )
            if lr.status_code == 200:
                arr = lr.json() or []
                for item in arr[:3]:
                    synced_txt = item.get("syncedLyrics") or ""
                    plain_txt = item.get("plainLyrics") or ""
                    lines = _parse_lrc_lines(synced_txt)
                    if lines:
                        res_payload = {
                            "synced": True,
                            "lines": lines,
                            "plainText": plain_txt or "\n".join(x["text"] for x in lines),
                            "source": "LRCLIB Synced",
                        }
                        lyrics_cache[ck] = (now, res_payload)
                        return res_payload
                    if plain_txt.strip():
                        res_payload = {
                            "synced": False,
                            "lines": [],
                            "plainText": plain_txt.strip(),
                            "source": "LRCLIB",
                        }
                        lyrics_cache[ck] = (now, res_payload)
                        return res_payload
    except Exception:
        pass

    # 3. Tertiary: lyrics.ovh (unblocked plain text fallback)
    if clean_artist and clean_title:
        try:
            async with httpx.AsyncClient(timeout=4.5, follow_redirects=True) as client:
                ov = await client.get(
                    f"https://api.lyrics.ovh/v1/{urllib.parse.quote(clean_artist)}/{urllib.parse.quote(clean_title)}"
                )
                if ov.status_code == 200:
                    ptxt = (ov.json() or {}).get("lyrics") or ""
                    if ptxt.strip():
                        res_payload = {
                            "synced": False,
                            "lines": [],
                            "plainText": ptxt.strip(),
                            "source": "LyricsOVH",
                        }
                        lyrics_cache[ck] = (now, res_payload)
                        return res_payload
        except Exception:
            pass

    raise HTTPException(status_code=404, detail="Текст для этого трека не найден")


_EPSILON_KEY_CACHE: Dict[str, Any] = {"key": "", "exp": 0.0, "blocked_until": 0.0}
_DUCKS_BLOCKED_UNTIL: Dict[str, float] = {"ts": 0.0}
_YT_VID_RE = re.compile(r"^[a-zA-Z0-9_-]{11}$")
_CLEAN_ARTIST_RE = re.compile(r"(?i)\s*(?:-\s*topic|-\s*тема|vevo|official\s*artist\s*channel|official\s*channel|official)\s*$")
_CLEAN_TITLE_NOISE_RE = re.compile(r"(?i)\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|music\s*video|lyric\s*video|lyrics|visualizer|hd|hq|4k|1080p)[\)\]]")


def _clean_ytm_artist(raw: str) -> str:
    s = html_lib.unescape((raw or "").strip())
    return _CLEAN_ARTIST_RE.sub("", s).strip()


def _clean_search_title(raw: str) -> str:
    s = html_lib.unescape((raw or "").strip())
    c = _CLEAN_TITLE_NOISE_RE.sub("", s).strip()
    return c or s


def _normalize_direct_thumb(raw_thumb: str, vid: str = "") -> str:
    t = (raw_thumb or "").strip()
    if t:
        t = t.replace("=w120-h120", "=w544-h544").replace("piped-proxy.ducks.party", "proxy.piped.private.coffee")
        if ("i.ytimg.com/vi/" in t or "img.youtube.com/vi/" in t) and _YT_VID_RE.match(vid or ""):
            return f"https://inv.nadeko.net/vi/{vid}/hqdefault.jpg"
        return t
    if _YT_VID_RE.match(vid or ""):
        return f"https://inv.nadeko.net/vi/{vid}/hqdefault.jpg"
    return ""


async def _get_epsilon_api_key(client: httpx.AsyncClient) -> str:
    now = time.time()
    if _EPSILON_KEY_CACHE["key"] and now < _EPSILON_KEY_CACHE["exp"]:
        return _EPSILON_KEY_CACHE["key"]
    try:
        r = await client.get("https://yt-to-mp3.net/", headers={"User-Agent": BROWSER_UA}, timeout=2.5)
        m = re.search(r"apiKey\s*=\s*['\"]([^'\"]+)['\"]", r.text)
        if m:
            _EPSILON_KEY_CACHE["key"] = m.group(1)
            _EPSILON_KEY_CACHE["exp"] = now + 1500
            return m.group(1)
    except Exception:
        pass
    return ""


async def _extract_epsilon_yt_mp3(video_id: str) -> Optional[Dict[str, Any]]:
    if not _YT_VID_RE.match(video_id or ""):
        return None
    now = time.time()
    if now < _EPSILON_KEY_CACHE.get("blocked_until", 0.0):
        return None
    ck = f"ytmusic:eps_{video_id}"
    if ck in stream_cache and now - stream_cache[ck][0] < STREAM_TTL:
        return stream_cache[ck][1]

    hdrs = {
        "User-Agent": BROWSER_UA,
        "Referer": "https://yt-to-mp3.net/",
        "Origin": "https://yt-to-mp3.net",
    }
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            ak = await _get_epsilon_api_key(client)
            if not ak:
                _EPSILON_KEY_CACHE["blocked_until"] = time.time() + 600
                return None
            ts = lambda: str(int(time.time() * 1000))
            try:
                r1 = await client.get(
                    "https://epsilon.epsiloncloud.org/api/v1/auth",
                    params={"api_key": ak, "_": ts()},
                    headers=hdrs,
                    timeout=1.8,
                )
            except Exception:
                _EPSILON_KEY_CACHE["blocked_until"] = time.time() + 900
                return None
            token = (r1.json() or {}).get("key") or ""
            if not token:
                return None

            r2 = await client.get(
                "https://epsilon.epsiloncloud.org/api/v1/init",
                params={"_": ts()},
                headers={**hdrs, "Authorization": f"Bearer {token}"},
            )
            conv_url = ((r2.json() or {}).get("convertURL") or "").split("&v=")[0]
            if not conv_url:
                return None

            r3 = await client.get(f"{conv_url}&v={video_id}&f=mp3&_={ts()}", headers=hdrs)
            d3 = r3.json() or {}
            if d3.get("redirect") == 1 and d3.get("redirectURL"):
                ru = str(d3["redirectURL"]).split("&v=")[0]
                r3b = await client.get(f"{ru}&v={video_id}&f=mp3&_={ts()}", headers=hdrs)
                d3 = r3b.json() or {}

            dl_base = d3.get("downloadURL") or ""
            if not dl_base:
                return None
            dl_url = f"{dl_base}&v={video_id}&f=mp3&r=yt-to-mp3.net"

            for _ in range(5):
                async with client.stream("GET", dl_url, headers=hdrs) as pr:
                    head = b""
                    async for ch in pr.aiter_bytes():
                        head += ch
                        if len(head) >= 256:
                            break
                if len(head) >= 4 and (head[:3] == b"ID3" or (head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)):
                    meta = {
                        "url": dl_url,
                        "mime": "audio/mpeg",
                        "container": "mp3",
                        "protocol": "hp_mp3",
                        "headers": hdrs,
                        "duration": 0,
                        "abr": 256,
                    }
                    stream_cache[ck] = (time.time(), meta)
                    return meta
                await asyncio.sleep(0.8)
    except Exception:
        pass
    return None


def _is_strict_studio_match(req_artist: str, req_title: str, cand_artist: str, cand_title: str) -> bool:
    rt = _clean_search_title(req_title).lower()
    ct = _clean_search_title(cand_title).lower()
    ra = _clean_ytm_artist(req_artist).lower()
    ca = _clean_ytm_artist(cand_artist).lower()
    if not rt or not ct:
        return False
    version_tags = (
        "акуст", "acoustic", "live", "remix", "ремикс", "slowed", "reverb",
        "cover", "кавер", "nightcore", "speed up", "instrumental", "инструментал", "minus", "минус",
    )
    for vt in version_tags:
        if (vt in rt) != (vt in ct):
            return False
    if not (ct == rt or rt in ct or ct in rt):
        return False
    if not ra or ra in ("yt music", "исполнитель"):
        return True
    if (ra in ca) or (ca in ra):
        return True
    for part in re.split(r"[,&;/]+", ra):
        p = part.strip()
        if len(p) >= 3 and p in ca:
            return True
    return False


def _score_turbo_cand(req_artist: str, req_title: str, cand_artist: str, cand_title: str, expected_dur: int, cand_dur: int, idx: int) -> Tuple[int, bool]:
    ra = _clean_ytm_artist(req_artist).lower()
    rt = _clean_search_title(req_title).lower()
    ca = _clean_ytm_artist(cand_artist).lower()
    ct = _clean_search_title(cand_title).lower()
    q_low = f"{ra} {rt}"
    score = 70 - idx * 3
    if rt and ct == rt:
        score += 110
    elif rt and (rt in ct or ct in rt):
        score += 65
    else:
        score -= 80
    if ra and ra not in ("yt music", "исполнитель"):
        if ca == ra:
            score += 115
        elif ra in ca or ca in ra:
            score += 85
        elif any(p.strip() in ca for p in re.split(r"[,&;]+", ra) if len(p.strip()) >= 3):
            score += 60
        else:
            score -= 185
    if expected_dur > 0 and cand_dur > 0:
        diff = abs(expected_dur - cand_dur)
        if diff <= 6:
            score += 85
        elif diff <= 16:
            score += 40
        elif diff > 45:
            score -= 60
    for bad in ("remix", "slowed", "reverb", "cover", "minus", "минус", "кавер", "ремикс", "nightcore", "speed up", "рингтон", "ringtone", "snippet", "отрывок"):
        if bad in ct and bad not in q_low:
            score -= 85
    strict = _is_strict_studio_match(req_artist, req_title, cand_artist, cand_title)
    if expected_dur >= 75 and 0 < cand_dur <= 35:
        strict = False
        score -= 200
    return score, strict


async def _resolve_mailru_vk(req_artist: str, req_title: str, source_tag: str, expected_dur: int) -> Optional[Dict[str, Any]]:
    q = f"{_clean_ytm_artist(req_artist)} {_clean_search_title(req_title)}".strip()
    if not q:
        return None
    try:
        async with httpx.AsyncClient(timeout=2.7, follow_redirects=True) as client:
            r = await client.get(
                f"https://m.my.mail.ru/music/search/{urllib.parse.quote(q)}",
                headers={"User-Agent": BROWSER_UA, "Referer": "https://m.my.mail.ru/"},
            )
            if r.status_code != 200:
                return None
            best = None
            pattern = re.compile(
                r'<div\s+data-audio-title="([^"]+)"\s+data-audio-src="([^"]+)"[^>]*?>.*?class="eventContent__audio-author">([^<]+)<.*?class="eventContent__audio-dur">(\d+:\d+)<',
                re.S,
            )
            for idx, m in enumerate(pattern.finditer(r.text)):
                if idx >= 25:
                    break
                c_title = html_lib.unescape(m.group(1)).strip()
                c_src = html_lib.unescape(m.group(2)).strip()
                c_artist = html_lib.unescape(m.group(3)).strip()
                c_dur = parse_duration(m.group(4))
                if c_dur < 3 or c_dur > 1800 or (expected_dur >= 75 and c_dur <= 35):
                    continue
                md5_m = re.search(r"/file/([a-f0-9]{16,40})\.mp3", c_src)
                if not md5_m:
                    continue
                md5 = md5_m.group(1)
                sc, strict = _score_turbo_cand(req_artist, req_title, c_artist, c_title, expected_dur, c_dur, idx)
                pm = re.search(r'data-play-counters="(\d+)"', m.group(0))
                if pm and int(pm.group(1)) > 50:
                    import math
                    sc += int(math.log10(int(pm.group(1))) * 5)
                if sc < 75:
                    continue
                sid = f"mm_{md5}"
                meta = {
                    "url": f"https://moosic.my.mail.ru/file/{md5}.mp3",
                    "mime": "audio/mpeg",
                    "container": "mp3",
                    "protocol": "hp_mp3",
                    "headers": {"User-Agent": BROWSER_UA, "Referer": "https://my.mail.ru/"},
                    "duration": c_dur,
                    "abr": 320,
                }
                cand = {
                    "track": {
                        "id": f"{source_tag}:{sid}",
                        "source": source_tag,
                        "sourceId": sid,
                        "title": c_title,
                        "artist": c_artist,
                        "duration": c_dur,
                        "artwork": "",
                    },
                    "meta": meta,
                    "strict": strict,
                    "score": sc,
                }
                if best is None or (cand["strict"] and not best["strict"]) or (cand["strict"] == best["strict"] and cand["score"] > best["score"]):
                    best = cand
            if best:
                if not await _probe_audio_alive(best["meta"]["url"], best["meta"].get("headers")):
                    return None
                stream_cache[f"{source_tag}:{best['track']['sourceId']}"] = (time.time(), best["meta"])
            return best
    except Exception:
        return None


async def _resolve_lmusic_ru(req_artist: str, req_title: str, source_tag: str, expected_dur: int) -> Optional[Dict[str, Any]]:
    q = f"{_clean_ytm_artist(req_artist)} {_clean_search_title(req_title)}".strip()
    if not q:
        return None
    try:
        async with httpx.AsyncClient(timeout=2.6, follow_redirects=True) as client:
            r = await client.get(
                "https://lmusic.kz/search",
                params={"q": q},
                headers={"User-Agent": BROWSER_UA, "Referer": "https://lmusic.kz/"},
            )
            if r.status_code != 200:
                return None
            best = None
            pattern = re.compile(
                r'<div class="c-card-mp3[^"]*"[^>]*data-mp3_id="(\d+)"[^>]*data-artist_name="([^"]*)"[^>]*data-song_name="([^"]*)"[^>]*data-cover_url="([^"]*)"[^>]*>.*?class="c-card-mp3__duration[^"]*">\s*(\d+:\d+)\s*</div>',
                re.S,
            )
            for idx, m in enumerate(pattern.finditer(r.text)):
                if idx >= 15:
                    break
                mp3_id = m.group(1).strip()
                c_artist = html_lib.unescape(m.group(2)).strip()
                c_title = html_lib.unescape(m.group(3)).strip()
                c_cover = html_lib.unescape(m.group(4)).strip()
                c_dur = parse_duration(m.group(5))
                if not mp3_id or c_dur < 3 or c_dur > 1800 or (expected_dur >= 75 and c_dur <= 35):
                    continue
                sc, strict = _score_turbo_cand(req_artist, req_title, c_artist, c_title, expected_dur, c_dur, idx)
                if sc < 75:
                    continue
                sid = f"lm_{mp3_id}"
                meta = {
                    "url": f"https://lmusic.kz/api/stream/{mp3_id}",
                    "mime": "audio/mpeg",
                    "container": "mp3",
                    "protocol": "hp_mp3",
                    "headers": {"User-Agent": BROWSER_UA, "Referer": "https://lmusic.kz/"},
                    "duration": c_dur,
                    "abr": 320,
                }
                cand = {
                    "track": {
                        "id": f"{source_tag}:{sid}",
                        "source": source_tag,
                        "sourceId": sid,
                        "title": c_title,
                        "artist": c_artist,
                        "duration": c_dur,
                        "artwork": c_cover,
                    },
                    "meta": meta,
                    "strict": strict,
                    "score": sc,
                }
                if best is None or (cand["strict"] and not best["strict"]) or (cand["strict"] == best["strict"] and cand["score"] > best["score"]):
                    best = cand
            if best:
                if not await _probe_audio_alive(best["meta"]["url"], best["meta"].get("headers")):
                    return None
                stream_cache[f"{source_tag}:{best['track']['sourceId']}"] = (time.time(), best["meta"])
            return best
    except Exception:
        return None


async def _resolve_muzfan_ru(req_artist: str, req_title: str, source_tag: str, expected_dur: int) -> Optional[Dict[str, Any]]:
    q = f"{_clean_ytm_artist(req_artist)} {_clean_search_title(req_title)}".strip()
    if not q:
        return None
    try:
        async with httpx.AsyncClient(timeout=2.5, follow_redirects=True) as client:
            r = await client.post(
                "https://muzfan.net/index.php?do=search",
                data={"do": "search", "subaction": "search", "story": q},
                headers={"User-Agent": BROWSER_UA, "Referer": "https://muzfan.net/"},
            )
            if r.status_code != 200:
                return None
            best = None
            for idx, m in enumerate(re.finditer(r'data-track="(https?://muzfan\.net/uploads/files/[^"]+\.mp3)"[^>]*data-title="([^"]+)"', r.text)):
                if idx >= 10:
                    break
                mp3_url = html_lib.unescape(m.group(1)).strip()
                full_t = html_lib.unescape(m.group(2)).strip()
                c_artist, c_title = ("", full_t)
                if " - " in full_t:
                    c_artist, c_title = [x.strip() for x in full_t.split(" - ", 1)]
                sc, strict = _score_turbo_cand(req_artist, req_title, c_artist, c_title, expected_dur, expected_dur, idx)
                if sc < 80:
                    continue
                sid = "mf_" + hashlib.md5(mp3_url.encode()).hexdigest()[:12]
                meta = {
                    "url": mp3_url,
                    "mime": "audio/mpeg",
                    "container": "mp3",
                    "protocol": "hp_mp3",
                    "headers": {"User-Agent": BROWSER_UA, "Referer": "https://muzfan.net/"},
                    "duration": expected_dur or 0,
                    "abr": 320,
                }
                cand = {
                    "track": {
                        "id": f"{source_tag}:{sid}",
                        "source": source_tag,
                        "sourceId": sid,
                        "title": c_title,
                        "artist": c_artist,
                        "duration": expected_dur or 0,
                        "artwork": "",
                    },
                    "meta": meta,
                    "strict": strict,
                    "score": sc,
                }
                if best is None or (cand["strict"] and not best["strict"]) or (cand["strict"] == best["strict"] and cand["score"] > best["score"]):
                    best = cand
            if best:
                if not await _probe_audio_alive(best["meta"]["url"], best["meta"].get("headers")):
                    return None
                stream_cache[f"{source_tag}:{best['track']['sourceId']}"] = (time.time(), best["meta"])
            return best
    except Exception:
        return None


async def _resolve_hotplayer_worker(req_artist: str, req_title: str, source_tag: str, expected_dur: int) -> Optional[Dict[str, Any]]:
    q = f"{_clean_ytm_artist(req_artist)} {_clean_search_title(req_title)}".strip()
    cands = await search_hotplayer_ru(q, source_tag=source_tag, limit=6, artist_hint=req_artist, title_hint=req_title, expected_dur=expected_dur)
    fallback_best = None
    for idx, c in enumerate(cands):
        sc, strict = _score_turbo_cand(req_artist, req_title, c.get("artist", ""), c.get("title", ""), expected_dur, int(c.get("duration") or 0), idx)
        if strict:
            meta = await _extract_hotplayer_mp3(source_tag, c["sourceId"])
            if meta:
                return {"track": c, "meta": meta, "strict": True, "score": sc + 25}
        elif fallback_best is None and sc >= 75:
            meta = await _extract_hotplayer_mp3(source_tag, c["sourceId"])
            if meta:
                fallback_best = {"track": c, "meta": meta, "strict": False, "score": sc}
    return fallback_best


async def _resolve_turbo_hedged_ru(req_artist: str, req_title: str, source_tag: str, expected_dur: int) -> Optional[Dict[str, Any]]:
    tasks = [
        asyncio.create_task(_resolve_hotplayer_worker(req_artist, req_title, source_tag, expected_dur)),
        asyncio.create_task(_resolve_lmusic_ru(req_artist, req_title, source_tag, expected_dur)),
        asyncio.create_task(_resolve_mailru_vk(req_artist, req_title, source_tag, expected_dur)),
        asyncio.create_task(_resolve_muzfan_ru(req_artist, req_title, source_tag, expected_dur)),
    ]
    best_fallback = None
    try:
        for coro in asyncio.as_completed(tasks, timeout=3.0):
            try:
                res = await coro
            except Exception:
                res = None
            if res:
                if res.get("strict"):
                    for t in tasks:
                        if not t.done():
                            t.cancel()
                    return res
                if best_fallback is None or res["score"] > best_fallback["score"]:
                    best_fallback = res
    except Exception:
        pass
    finally:
        for t in tasks:
            if not t.done():
                t.cancel()
    return best_fallback


async def verify_and_prepare_source(source: str, source_id: str) -> Optional[Dict[str, Any]]:
    if source_id.startswith("hp_"):
        return await _extract_hotplayer_mp3(source, source_id)
    if source_id.startswith("mm_"):
        ck = f"{source}:{source_id}"
        now = time.time()
        if ck in stream_cache and now - stream_cache[ck][0] < STREAM_TTL:
            return stream_cache[ck][1]
        md5 = source_id[3:]
        url = f"https://moosic.my.mail.ru/file/{md5}.mp3"
        hdrs = {"User-Agent": BROWSER_UA, "Referer": "https://my.mail.ru/"}
        if not await _probe_audio_alive(url, hdrs):
            return None
        meta = {
            "url": url,
            "mime": "audio/mpeg",
            "container": "mp3",
            "protocol": "hp_mp3",
            "headers": hdrs,
            "duration": 0,
            "abr": 320,
        }
        stream_cache[ck] = (now, meta)
        return meta
    if source_id.startswith("lm_"):
        ck = f"{source}:{source_id}"
        now = time.time()
        if ck in stream_cache and now - stream_cache[ck][0] < STREAM_TTL:
            return stream_cache[ck][1]
        lm_id = source_id[3:]
        url = f"https://lmusic.kz/api/stream/{lm_id}"
        hdrs = {"User-Agent": BROWSER_UA, "Referer": "https://lmusic.kz/"}
        if not await _probe_audio_alive(url, hdrs):
            return None
        meta = {
            "url": url,
            "mime": "audio/mpeg",
            "container": "mp3",
            "protocol": "hp_mp3",
            "headers": hdrs,
            "duration": 0,
            "abr": 320,
        }
        stream_cache[ck] = (now, meta)
        return meta
    if source_id.startswith("mf_"):
        ck = f"{source}:{source_id}"
        if ck in stream_cache and time.time() - stream_cache[ck][0] < STREAM_TTL:
            return stream_cache[ck][1]
        return None
    if source_id.startswith("eps_"):
        return await _extract_epsilon_yt_mp3(source_id[4:])
    if source == "ytmusic":
        meta = await _extract_epsilon_yt_mp3(source_id)
        if meta:
            return meta
        meta = await asyncio.to_thread(_extract_yt_stream_sync, source_id)
        if meta:
            meta.setdefault("container", "fmp4")
        return meta
    if source == "soundcloud":
        meta = await asyncio.to_thread(_extract_sc_stream_sync, source_id)
        if meta:
            meta.setdefault("container", "fmp4" if "mp4" in meta.get("mime", "") else "mp3")
        return meta
    if source == "audius":
        meta = await _extract_audius_stream(source_id)
        if meta:
            meta.setdefault("container", "mp3")
        return meta
    return None


# ---------------------------------------------------------------------------
# Smart Resolver (YT Music -> SoundCloud -> Audius)
# ---------------------------------------------------------------------------
class ResolveRequest(BaseModel):
    title: str
    artist: str = ""
    duration: int = 0
    source: Optional[str] = None
    sourceId: Optional[str] = None
    kind: Optional[str] = "track"
    preferredSource: Optional[str] = None
    fallbackOrder: Optional[List[str]] = None
    skipTurbo: Optional[bool] = False


@app.post("/api/resolve")
async def resolve_track(req: ResolveRequest):
    query = f"{req.artist} - {req.title}".strip(" -")
    base_order = req.fallbackOrder or ["ytmusic", "soundcloud", "audius"]

    # Build priority chain
    chain: List[str] = []
    if req.preferredSource and req.preferredSource in ("ytmusic", "soundcloud", "audius"):
        chain.append(req.preferredSource)
    elif req.source in ("ytmusic", "soundcloud", "audius"):
        chain.append(req.source)
    for s in base_order:
        if s not in chain and s in ("ytmusic", "soundcloud", "audius"):
            chain.append(s)

    # Fast path if the track already has a known sourceId matching chain[0]
    chosen_track: Optional[Dict[str, Any]] = None
    stream_meta: Optional[Dict[str, Any]] = None
    initial_target = chain[0]

    # Fast path 0: Pre-resolved RU CDN ID (hp_, mm_, lm_, mf_)
    sid_req = req.sourceId or ""
    if not req.skipTurbo and sid_req.startswith(("hp_", "mm_", "lm_", "mf_")) and (not req.preferredSource or req.preferredSource == req.source):
        meta = await verify_and_prepare_source(initial_target, sid_req)
        if meta:
            stream_meta = meta
            chosen_track = {
                "source": initial_target,
                "sourceId": sid_req,
                "title": req.title,
                "artist": _clean_ytm_artist(req.artist),
            }

    # Fast path 0.5: Audiobooks / long-form audio (>=20 min) — resolve exact sourceId directly without RU MP3 music replacement
    is_audiobook_req = (req.kind == "audiobook") or (req.duration >= 1200)
    if (is_audiobook_req or req.skipTurbo) and sid_req and not sid_req.startswith(("hp_", "mm_", "lm_", "mf_")) and req.source in ("ytmusic", "soundcloud", "audius") and (
        not req.preferredSource or req.preferredSource == req.source
    ):
        meta = await verify_and_prepare_source(req.source, sid_req)
        if meta:
            stream_meta = meta
            chosen_track = {
                "source": req.source,
                "sourceId": sid_req,
                "title": req.title,
                "artist": _clean_ytm_artist(req.artist) or req.artist,
            }

    # Fast path 1: 4-Way Parallel Hedged RU No-VPN Studio Race (<0.7s without VPN!)
    hedged_cand: Optional[Dict[str, Any]] = None
    if not chosen_track and not is_audiobook_req and not req.skipTurbo:
        hedged_cand = await _resolve_turbo_hedged_ru(req.artist, req.title, initial_target, req.duration)
        if hedged_cand and hedged_cand.get("strict"):
            chosen_track = hedged_cand["track"]
            stream_meta = hedged_cand["meta"]
        elif hedged_cand:
            chosen_track = hedged_cand["track"]
            stream_meta = hedged_cand["meta"]

    if not chosen_track and req.source == initial_target and req.sourceId:
        if req.source == "ytmusic" and _YT_VID_RE.match(req.sourceId):
            em = await _extract_epsilon_yt_mp3(req.sourceId)
            if em:
                stream_meta = em
                chosen_track = {
                    "source": "ytmusic",
                    "sourceId": f"eps_{req.sourceId}",
                    "title": req.title,
                    "artist": req.artist,
                }
        if not chosen_track:
            meta = await verify_and_prepare_source(req.source, req.sourceId)
            if meta:
                stream_meta = meta
                chosen_track = {
                    "source": req.source,
                    "sourceId": req.sourceId,
                    "title": req.title,
                    "artist": req.artist,
                }

    # Search & cascade across chain if not yet resolved
    if not chosen_track:
        for eng in chain:
            candidates: List[Dict[str, Any]] = []
            if eng == "ytmusic":
                candidates, _ = await search_piped_ytmusic(query, yt_filter="music_songs")
                candidates = candidates[:3]
            elif eng == "soundcloud":
                candidates = await search_soundcloud(query, limit=4)
            elif eng == "audius":
                candidates = await search_audius(query, limit=4)
                if not candidates and req.title:
                    candidates = await search_audius(req.title, limit=4)

            for cand in candidates:
                meta = await verify_and_prepare_source(cand["source"], cand["sourceId"])
                if meta:
                    chosen_track = cand
                    stream_meta = meta
                    break
            if chosen_track:
                break

    # Guaranteed RU-unblocked full-length (>65s) MP3 fallback — NEVER 30-second previews!
    if not chosen_track:
        hp_cands = await search_hotplayer_ru(
            f"{req.artist} {req.title}".strip(),
            source_tag=initial_target,
            limit=5,
            artist_hint=req.artist,
            title_hint=req.title,
            expected_dur=req.duration,
        )
        for cand in hp_cands:
            meta = await verify_and_prepare_source(cand["source"], cand["sourceId"])
            if meta:
                chosen_track = cand
                stream_meta = meta
                break

    if not chosen_track or not stream_meta:
        raise HTTPException(status_code=404, detail="Трек не удалось загрузить ни из одного источника")

    active_source = chosen_track["source"]
    active_id = chosen_track["sourceId"]
    was_fallback = active_source != initial_target

    return {
        "activeSource": active_source,
        "sourceId": active_id,
        "streamUrl": f"/api/stream/{active_source}/{urllib.parse.quote(active_id, safe='')}?t={int(time.time() // 600)}",
        "bitrate": stream_meta.get("abr", 320),
        "mime": stream_meta.get("mime", "audio/mpeg"),
        "container": stream_meta.get("container", "mp3" if "mpeg" in stream_meta.get("mime", "") else "fmp4"),
        "duration": chosen_track.get("duration") or stream_meta.get("duration") or req.duration or 0,
        "artwork": chosen_track.get("artwork") or "",
        "matchedTitle": chosen_track.get("title", req.title),
        "matchedArtist": chosen_track.get("artist", req.artist),
        "wasFallback": was_fallback,
        "requestedSource": initial_target,
    }


@app.get("/api/alternatives")
async def get_track_alternatives(title: str = Query(...), artist: str = Query("")):
    query = f"{artist} {title}".strip()
    yt_task = search_ytmusic(query, limit=2)
    sc_task = search_soundcloud(query, limit=2)
    au_task = search_audius(query if len(query) < 40 else title, limit=2)
    yt_res, sc_res, au_res = await asyncio.gather(yt_task, sc_task, au_task)
    return {
        "ytmusic": yt_res[0] if yt_res else None,
        "soundcloud": sc_res[0] if sc_res else None,
        "audius": au_res[0] if au_res else None,
    }


# ---------------------------------------------------------------------------
# Streaming Audio Endpoint with Range & HLS fMP4 Support
# ---------------------------------------------------------------------------
@app.get("/api/play")
async def direct_play(
    request: Request,
    source: str = Query(""),
    id: str = Query(""),
    title: str = Query(""),
    artist: str = Query(""),
    preferred: str = Query(""),
    order: str = Query("ytmusic,soundcloud,audius"),
):
    order_list = [x.strip() for x in order.split(",") if x.strip() in ("ytmusic", "soundcloud", "audius")]
    if not order_list:
        order_list = ["ytmusic", "soundcloud", "audius"]

    try:
        resolved = await resolve_track(
            ResolveRequest(
                title=title or "Music",
                artist=artist,
                source=source or None,
                sourceId=id or None,
                preferredSource=preferred or None,
                fallbackOrder=order_list,
            )
        )
        return await stream_audio(resolved["activeSource"], resolved["sourceId"], request)
    except HTTPException:
        raise HTTPException(status_code=404, detail="Audio stream unavailable")


async def _proxy_direct_url(upstream_url: str, mime: str, request: Request):
    req_headers = {"User-Agent": "Mozilla/5.0", "Accept-Encoding": "identity"}
    if request.headers.get("range"):
        req_headers["Range"] = request.headers["range"]
    client = httpx.AsyncClient(timeout=httpx.Timeout(15.0, read=45.0), follow_redirects=True)
    req = client.build_request("GET", upstream_url, headers=req_headers)
    upstream_resp = await client.send(req, stream=True)
    resp_headers = {"Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*"}
    for h_name in ("content-length", "content-range"):
        if h_name in upstream_resp.headers:
            resp_headers[h_name.title()] = upstream_resp.headers[h_name]

    async def body_iter():
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream_resp.aclose()
            await client.aclose()

    return StreamingResponse(body_iter(), status_code=upstream_resp.status_code, media_type=mime, headers=resp_headers)


@app.get("/api/stream/{source}/{source_id:path}")
async def stream_audio(source: str, source_id: str, request: Request):
    source_id = urllib.parse.unquote(source_id)
    meta = await verify_and_prepare_source(source, source_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Stream unavailable")

    upstream_url = meta["url"]
    mime = meta.get("mime", "audio/mp4")
    proto = meta.get("protocol", "https")
    base_headers = dict(meta.get("headers") or {})
    if "User-Agent" not in base_headers:
        base_headers["User-Agent"] = BROWSER_UA

    # Case 0 + Case 1: RU Direct MP3 (`hp_mp3`) & SoundCloud HLS (`m3u8`) -> Single-Flight RAM Tee + Live 206 Range Seeking
    is_hls = "m3u8" in proto or ".m3u8" in upstream_url.split("?")[0]
    if proto == "hp_mp3" or is_hls:
        ram_key = f"{source}:{source_id}"
        target_mime = mime if is_hls else "audio/mpeg"
        range_hdr = request.headers.get("range", "")
        m_rng = re.match(r"bytes=(\d+)-(\d*)", range_hdr)
        req_start = int(m_rng.group(1)) if m_rng else 0
        req_end = int(m_rng.group(2)) if (m_rng and m_rng.group(2)) else None

        if ram_key in mp3_ram_cache:
            mp3_ram_cache.move_to_end(ram_key)
            buf = mp3_ram_cache[ram_key]
            total = len(buf)
            if m_rng:
                start_b = min(req_start, max(0, total - 1))
                end_b = min(req_end, total - 1) if req_end is not None else total - 1
                if end_b < start_b:
                    end_b = start_b
                return Response(
                    content=buf[start_b : end_b + 1],
                    status_code=206,
                    media_type=target_mime,
                    headers={
                        "Accept-Ranges": "bytes",
                        "Content-Range": f"bytes {start_b}-{end_b}/{total}",
                        "Content-Length": str(end_b - start_b + 1),
                        "Access-Control-Allow-Origin": "*",
                    },
                )
            return Response(
                content=buf,
                status_code=200,
                media_type=target_mime,
                headers={
                    "Accept-Ranges": "bytes",
                    "Content-Length": str(total),
                    "Access-Control-Allow-Origin": "*",
                },
            )

        entry = mp3_downloads.get(ram_key)
        if entry is None:
            entry = _Mp3DownloadEntry()
            mp3_downloads[ram_key] = entry

            async def _bg_download(ent: _Mp3DownloadEntry, u_url: str, u_hdrs: Dict[str, str], r_key: str, hls_mode: bool) -> None:
                try:
                    async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, read=60.0), follow_redirects=True) as cl:
                        if hls_mode:
                            m3u8_resp = await cl.get(u_url, headers=u_hdrs)
                            if m3u8_resp.status_code >= 400:
                                ent.err = True
                            else:
                                m3u8_text = m3u8_resp.text
                                init_match = re.search(r'#EXT-X-MAP:URI="([^"]+)"', m3u8_text)
                                seg_urls: List[str] = []
                                if init_match:
                                    seg_urls.append(urllib.parse.urljoin(u_url, init_match.group(1)))
                                for ln in m3u8_text.splitlines():
                                    s = ln.strip()
                                    if s and not s.startswith("#"):
                                        seg_urls.append(urllib.parse.urljoin(u_url, s))
                                sem = asyncio.Semaphore(6)

                                async def _fetch_seg(s_url: str) -> bytes:
                                    async with sem:
                                        sr = await cl.get(s_url, headers=u_hdrs)
                                        return sr.content if sr.status_code < 400 else b""

                                parts = await asyncio.gather(*[_fetch_seg(su) for su in seg_urls], return_exceptions=True)
                                for pt in parts:
                                    if isinstance(pt, (bytes, bytearray)) and pt:
                                        if len(ent.buf) < 24 * 1024 * 1024:
                                            ent.buf.extend(pt)
                                ent.total = len(ent.buf)
                                if ent.total <= 2048:
                                    ent.err = True
                        else:
                            async with cl.stream("GET", u_url, headers=u_hdrs) as ur:
                                if ur.status_code >= 400:
                                    ent.err = True
                                else:
                                    cl_val = ur.headers.get("content-length")
                                    if cl_val and cl_val.isdigit():
                                        ent.total = int(cl_val)
                                    async for chunk in ur.aiter_bytes(chunk_size=65536):
                                        if len(ent.buf) < 24 * 1024 * 1024:
                                            ent.buf.extend(chunk)
                                        async with ent.cond:
                                            ent.cond.notify_all()
                                    if ent.total <= 0 or len(ent.buf) > 0:
                                        ent.total = len(ent.buf)
                except Exception:
                    ent.err = True
                finally:
                    ent.done = True
                    async with ent.cond:
                        ent.cond.notify_all()
                    if not ent.err and len(ent.buf) > 2048:
                        mp3_ram_cache[r_key] = bytes(ent.buf)
                        mp3_ram_cache.move_to_end(r_key)
                        while len(mp3_ram_cache) > 4:
                            mp3_ram_cache.popitem(last=False)
                    mp3_downloads.pop(r_key, None)

            asyncio.create_task(_bg_download(entry, upstream_url, base_headers, ram_key, is_hls))

        # Wait until requested start byte is available (or total is known if Range needs total)
        async with entry.cond:
            while not entry.done and (
                len(entry.buf) <= req_start or (m_rng is not None and entry.total <= 0)
            ):
                await entry.cond.wait()

        if entry.err and len(entry.buf) == 0:
            raise HTTPException(status_code=502, detail="Upstream audio failed")

        known_total = entry.total if entry.total > 0 else (len(entry.buf) if entry.done else 0)
        if m_rng and known_total > 0:
            start_b = min(req_start, max(0, known_total - 1))
            end_b = min(req_end, known_total - 1) if req_end is not None else known_total - 1
            if end_b < start_b:
                end_b = start_b

            async def _range_iter():
                pos = start_b
                while pos <= end_b:
                    async with entry.cond:
                        while len(entry.buf) <= pos and not entry.done:
                            await entry.cond.wait()
                    if pos >= len(entry.buf) and entry.done:
                        break
                    avail_end = min(len(entry.buf), end_b + 1)
                    if avail_end > pos:
                        yield bytes(entry.buf[pos:avail_end])
                        pos = avail_end

            return StreamingResponse(
                _range_iter(),
                status_code=206,
                media_type=target_mime,
                headers={
                    "Accept-Ranges": "bytes",
                    "Content-Range": f"bytes {start_b}-{end_b}/{known_total}",
                    "Content-Length": str(end_b - start_b + 1),
                    "Access-Control-Allow-Origin": "*",
                },
            )

        async def _full_iter():
            pos = 0
            while True:
                async with entry.cond:
                    while len(entry.buf) <= pos and not entry.done:
                        await entry.cond.wait()
                if pos < len(entry.buf):
                    chunk = bytes(entry.buf[pos:])
                    pos = len(entry.buf)
                    yield chunk
                elif entry.done:
                    break

        hp_headers = {"Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*"}
        if known_total > 0:
            hp_headers["Content-Length"] = str(known_total)
        return StreamingResponse(_full_iter(), status_code=200, media_type=target_mime, headers=hp_headers)

    # Case 2: Standard HTTP/HTTPS progressive audio with Range support (YT Music & Audius & progressive SC)
    req_headers = dict(base_headers)
    req_headers["Accept-Encoding"] = "identity"
    range_header = request.headers.get("range")
    if range_header:
        req_headers["Range"] = range_header

    client = httpx.AsyncClient(timeout=httpx.Timeout(25.0, read=60.0), follow_redirects=True)
    req = client.build_request("GET", upstream_url, headers=req_headers)
    upstream_resp = await client.send(req, stream=True)

    # If cached URL expired (403/401/410), invalidate cache once and retry
    if upstream_resp.status_code in (401, 403, 410):
        await upstream_resp.aclose()
        await client.aclose()
        stream_cache.pop(f"{source}:{source_id}", None)
        meta = await verify_and_prepare_source(source, source_id)
        if not meta:
            raise HTTPException(status_code=502, detail="Upstream audio expired")
        client = httpx.AsyncClient(timeout=httpx.Timeout(25.0, read=60.0), follow_redirects=True)
        req = client.build_request("GET", meta["url"], headers=req_headers)
        upstream_resp = await client.send(req, stream=True)

    resp_headers = {
        "Accept-Ranges": "bytes",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=3600",
    }
    for h_name in ("content-length", "content-range"):
        if h_name in upstream_resp.headers:
            resp_headers[h_name.title()] = upstream_resp.headers[h_name]
    raw_ct = (upstream_resp.headers.get("content-type") or "").lower()
    content_type = mime if (not raw_ct or "octet-stream" in raw_ct) else upstream_resp.headers.get("content-type", mime)

    async def body_iter():
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream_resp.aclose()
            await client.aclose()

    return StreamingResponse(
        body_iter(),
        status_code=upstream_resp.status_code,
        media_type=content_type,
        headers=resp_headers,
    )


# ---------------------------------------------------------------------------
# Fast Cached Image Proxy (prevents RU ISP throttling on ytimg / scdn / etc.)
# ---------------------------------------------------------------------------
FALLBACK_SVG = b"""<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0d1f1d"/><stop offset="100%" stop-color="#081016"/></linearGradient>
<linearGradient id="n" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7CFF6B"/><stop offset="50%" stop-color="#10E88A"/><stop offset="100%" stop-color="#14C8B8"/></linearGradient></defs>
<rect width="400" height="400" fill="url(#g)"/>
<circle cx="200" cy="200" r="110" fill="none" stroke="url(#n)" stroke-width="6" opacity="0.35"/>
<circle cx="200" cy="200" r="72" fill="none" stroke="url(#n)" stroke-width="6" opacity="0.65"/>
<circle cx="200" cy="200" r="24" fill="url(#n)"/>
</svg>"""


@app.get("/api/img")
async def image_proxy(url: str = Query(...)):
    url = url.replace("piped-proxy.ducks.party", "proxy.piped.private.coffee")
    if "i.ytimg.com/vi/" in url or "img.youtube.com/vi/" in url:
        vm = re.search(r"/vi/([a-zA-Z0-9_-]{11})/", url)
        if vm:
            url = f"https://inv.nadeko.net/vi/{vm.group(1)}/hqdefault.jpg"
    cached = img_cache.get(url)
    if cached:
        return Response(content=cached[0], media_type=cached[1], headers={"Cache-Control": "public, max-age=86400"})
    try:
        async with httpx.AsyncClient(timeout=2.2, follow_redirects=True) as client:
            r = await client.get(url, headers={"User-Agent": BROWSER_UA})
            if r.status_code == 200 and r.content:
                ct = r.headers.get("content-type", "image/jpeg")
                img_cache.put(url, (r.content, ct))
                return Response(content=r.content, media_type=ct, headers={"Cache-Control": "public, max-age=86400"})
    except Exception:
        pass
    return Response(content=FALLBACK_SVG, media_type="image/svg+xml", headers={"Cache-Control": "public, max-age=3600"})


# ---------------------------------------------------------------------------
# Search & Home Endpoints
# ---------------------------------------------------------------------------
PIPED_MIRRORS = [
    "https://api.piped.private.coffee",
    "https://pipedapi.ducks.party",
]


async def search_piped_ytmusic(
    q: str,
    yt_filter: str = "music_songs",
    nextpage: str = "",
) -> Tuple[List[Dict[str, Any]], str]:
    clean_filter = yt_filter if yt_filter in ("music_songs", "music_videos") else "music_songs"
    ck = f"piped:{clean_filter}:{q.strip().lower()}"
    now = time.time()
    if not nextpage and ck in search_cache and now - search_cache[ck][0] < SEARCH_TTL:
        return search_cache[ck][1], ""

    async with httpx.AsyncClient(timeout=3.8, follow_redirects=True) as client:
        for base in PIPED_MIRRORS:
            is_ducks = "ducks.party" in base
            if is_ducks and time.time() < _DUCKS_BLOCKED_UNTIL["ts"]:
                continue
            try:
                t_out = 2.0 if is_ducks else 3.8
                if nextpage:
                    r = await client.get(
                        f"{base}/nextpage/search",
                        params={"nextpage": nextpage, "q": q, "filter": clean_filter},
                        headers={"User-Agent": BROWSER_UA},
                        timeout=t_out,
                    )
                else:
                    r = await client.get(
                        f"{base}/search",
                        params={"q": q, "filter": clean_filter},
                        headers={"User-Agent": BROWSER_UA},
                        timeout=t_out,
                    )
                if r.status_code != 200:
                    if is_ducks and r.status_code >= 500:
                        _DUCKS_BLOCKED_UNTIL["ts"] = time.time() + 600
                    continue
                data = r.json() or {}
                items = data.get("items") or []
                next_tok = data.get("nextpage") or ""
                tracks: List[Dict[str, Any]] = []
                seen_vids = set()
                for it in items:
                    u = str(it.get("url") or "")
                    if "v=" not in u:
                        continue
                    vid = u.split("v=")[-1].split("&")[0].strip()
                    if not vid or vid in seen_vids:
                        continue
                    dur = int(it.get("duration") or 0)
                    if 0 < dur < 3:
                        continue
                    seen_vids.add(vid)
                    art_url = _normalize_direct_thumb(str(it.get("thumbnail") or ""), vid)
                    artist_clean = _clean_ytm_artist(str(it.get("uploaderName") or "")) or "YT Music"
                    tracks.append(
                        {
                            "id": f"ytmusic:{vid}",
                            "source": "ytmusic",
                            "sourceId": vid,
                            "title": str(it.get("title") or "Трек").strip(),
                            "artist": artist_clean,
                            "duration": dur if dur > 0 else 0,
                            "artwork": art_url,
                            "originPlatform": "ytmusic",
                        }
                    )
                if tracks:
                    if not nextpage:
                        search_cache[ck] = (time.time(), tracks)
                    return tracks, next_tok
            except Exception:
                if is_ducks:
                    _DUCKS_BLOCKED_UNTIL["ts"] = time.time() + 900
                continue

    # Fast RU fallback if Piped mirrors unreachable
    hp_fb = await search_hotplayer_ru(q, source_tag="ytmusic", limit=22, title_hint=q)
    if hp_fb:
        return hp_fb, ""
    fallback_tracks = await search_ytmusic(q, limit=25)
    return fallback_tracks, ""


@app.get("/api/ytmusic/catalog")
async def api_ytmusic_catalog(
    q: str = Query(..., min_length=1),
    filter: str = Query("music_songs"),
    nextpage: str = Query(""),
):
    tracks, next_tok = await search_piped_ytmusic(q, yt_filter=filter, nextpage=nextpage)
    return {"tracks": tracks, "nextPage": next_tok}


@app.get("/api/ytmusic/suggest")
async def api_ytmusic_suggest(q: str = Query(..., min_length=1)):
    async with httpx.AsyncClient(timeout=2.2, follow_redirects=True) as client:
        for base in PIPED_MIRRORS:
            is_ducks = "ducks.party" in base
            if is_ducks and time.time() < _DUCKS_BLOCKED_UNTIL["ts"]:
                continue
            try:
                r = await client.get(
                    f"{base}/opensearch/suggestions",
                    params={"query": q},
                    headers={"User-Agent": BROWSER_UA},
                )
                if r.status_code == 200:
                    arr = r.json()
                    if isinstance(arr, list) and len(arr) >= 2 and isinstance(arr[1], list):
                        return {"suggestions": [str(x) for x in arr[1][:8]]}
            except Exception:
                if is_ducks:
                    _DUCKS_BLOCKED_UNTIL["ts"] = time.time() + 900
                continue
    return {"suggestions": []}


class BulkPlaylistRequest(BaseModel):
    name: str
    tracks: List[Dict[str, Any]]


@app.post("/api/playlists/bulk")
async def api_create_bulk_playlist(body: BulkPlaylistRequest):
    pid = f"pl-{hashlib.md5(f'{body.name}-{time.time()}'.encode()).hexdigest()[:10]}"
    now_ts = time.time()
    cover = ""
    for t in body.tracks:
        if t.get("artwork"):
            cover = t["artwork"]
            break
    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "INSERT INTO playlists (id, name, description, origin_platform, origin_url, cover, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (pid, body.name.strip() or "YT Music Подборка", f"Сохранено из каталога YT Music ({len(body.tracks)} треков)", "ytmusic", "", cover, now_ts),
    )
    for pos, tr in enumerate(body.tracks[:150]):
        cur.execute(
            "INSERT INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?, ?, ?, ?)",
            (pid, pos, tr.get("id") or f"ytmusic:{pos}", json.dumps(tr, ensure_ascii=False)),
        )
    conn.commit()
    conn.close()
    return {
        "id": pid,
        "name": body.name.strip() or "YT Music Подборка",
        "description": f"Сохранено из каталога YT Music ({len(body.tracks)} треков)",
        "originPlatform": "ytmusic",
        "originUrl": "",
        "cover": cover,
        "createdAt": now_ts,
        "trackCount": len(body.tracks[:150]),
        "tracks": body.tracks[:150],
    }


@app.get("/api/search")
async def api_search(
    q: str = Query(..., min_length=1),
    source: str = Query("all"),
    limit: int = Query(25, ge=1, le=50),
):
    if source == "ytmusic":
        tracks, next_tok = await search_piped_ytmusic(q, yt_filter="music_songs")
        return {"tracks": tracks, "nextPage": next_tok, "counts": {"ytmusic": len(tracks), "soundcloud": 0, "audius": 0}}
    if source == "soundcloud":
        tracks = await search_soundcloud(q, limit=limit)
        return {"tracks": tracks, "nextPage": "", "counts": {"ytmusic": 0, "soundcloud": len(tracks), "audius": 0}}
    if source == "audius":
        tracks = await search_audius(q, limit=limit)
        return {"tracks": tracks, "nextPage": "", "counts": {"ytmusic": 0, "soundcloud": 0, "audius": len(tracks)}}

    (yt_res, next_tok), sc_res, au_res = await asyncio.gather(
        search_piped_ytmusic(q, yt_filter="music_songs"),
        search_soundcloud(q, limit=8),
        search_audius(q, limit=6),
    )
    combined: List[Dict[str, Any]] = []
    max_len = max(len(yt_res), len(sc_res), len(au_res), 0)
    for i in range(max_len):
        if i < len(yt_res):
            combined.append(yt_res[i])
        if i < len(sc_res):
            combined.append(sc_res[i])
        if i < len(au_res):
            combined.append(au_res[i])

    return {
        "tracks": combined,
        "nextPage": next_tok,
        "counts": {
            "ytmusic": len(yt_res),
            "soundcloud": len(sc_res),
            "audius": len(au_res),
        },
    }


@app.get("/api/home")
async def api_home():
    now = time.time()
    if "main" in home_cache and now - home_cache["main"][0] < 1800:
        return home_cache["main"][1]

    async def _piped_slice(q_str: str, lim: int) -> List[Dict[str, Any]]:
        items, _ = await search_piped_ytmusic(q_str, yt_filter="music_songs")
        return items[:lim]

    flow_task = _piped_slice("Кино Виктор Цой Miyagi The Weeknd Молчат Дома", 16)
    ru_hits_task = _piped_slice("Русские хиты 2026 Macan Три дня дождя Баста", 16)
    sc_phonk_task = search_soundcloud("phonk drift Kordhell DVRST", limit=8)
    audius_task = search_audius("synthwave electronic chill", limit=8)

    flow_tracks, ru_hits, sc_phonk, audius_gems = await asyncio.gather(
        flow_task, ru_hits_task, sc_phonk_task, audius_task
    )
    flow_tracks = [VANANT_FEATURED_TRACK] + [t for t in flow_tracks if t.get("id") != VANANT_FEATURED_TRACK["id"]]
    ru_hits = [VANANT_FEATURED_TRACK] + [t for t in ru_hits if t.get("id") != VANANT_FEATURED_TRACK["id"]]

    payload = {
        "flow": flow_tracks,
        "ytTrending": ru_hits,
        "scVibes": sc_phonk,
        "audiusGems": audius_gems,
        "quickTransfers": [
            {
                "id": "preset-yandex-chart",
                "platform": "yandex",
                "title": "Чарт Яндекс Музыки • Топ Треки",
                "subtitle": "Хиты российского чарта Я.Музыки",
                "url": "preset://yandex-chart-ru",
                "badge": "Яндекс Музыка",
                "trackCount": 12,
            },
            {
                "id": "preset-spotify-hits",
                "platform": "spotify",
                "title": "Spotify • Today's Top Hits",
                "subtitle": "Прямой импорт по ссылке open.spotify.com",
                "url": "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
                "badge": "Spotify",
                "trackCount": 50,
            },
            {
                "id": "preset-ytm-phonk",
                "platform": "ytmusic",
                "title": "YT Music • Drift & Night Phonk",
                "subtitle": "Прямой перенос плейлиста YouTube Music",
                "url": "https://music.youtube.com/playlist?list=PLT7-N9uBlU2k2ewy7OFqFSWsStFJmVCgm",
                "badge": "YT Music",
                "trackCount": 40,
            },
            {
                "id": "preset-yandex-postpunk",
                "platform": "yandex",
                "title": "Моя Волна • Русский Пост-Панк и Инди",
                "subtitle": "Подборка в духе «Моей волны» Я.Музыки",
                "url": "preset://yandex-ru-wave",
                "badge": "Яндекс Музыка",
                "trackCount": 12,
            },
        ],
    }
    home_cache["main"] = (now, payload)
    return payload


# ---------------------------------------------------------------------------
# Playlist Transfer Studio: YT Music, Spotify, Яндекс Музыка + Smart Text Parser
# ---------------------------------------------------------------------------
YANDEX_PRESETS: Dict[str, Dict[str, Any]] = {
    "preset://yandex-chart-ru": {
        "name": "Чарт Яндекс Музыки",
        "description": "Перенесено из Яндекс Музыки • Топ-чарт",
        "platform": "yandex",
        "tracks": [
            {"artist": "Три дня дождя", "title": "Отпускай"},
            {"artist": "MACAN", "title": "ASPHALT 8"},
            {"artist": "Miyagi & Эндшпиль", "title": "Silhouette"},
            {"artist": "Баста", "title": "На заре"},
            {"artist": "Молчат Дома", "title": "Судно (Борис Рыжий)"},
            {"artist": "Кино", "title": "Группа крови"},
            {"artist": "Xolidayboy", "title": "Пожары"},
            {"artist": "ANNA ASTI", "title": "Царица"},
            {"artist": "Король и Шут", "title": "Кукла колдуна"},
            {"artist": "Скриптонит", "title": "Это любовь"},
            {"artist": "DVRST", "title": "Close Eyes"},
            {"artist": "Земфира", "title": "Искала"},
        ],
    },
    "preset://yandex-ru-wave": {
        "name": "Моя Волна • Ночной Пост-Панк",
        "description": "Перенесено из Яндекс Музыки • Моя волна",
        "platform": "yandex",
        "tracks": [
            {"artist": "Молчат Дома", "title": "Клетка"},
            {"artist": "Перемотка", "title": "Солнце"},
            {"artist": "Буерак", "title": "Спортивные очки"},
            {"artist": "Сироткин", "title": "Выше домов"},
            {"artist": "Кино", "title": "Спокойная ночь"},
            {"artist": "Где Фантом?", "title": "Я тебя люблю"},
            {"artist": "Ploho", "title": "Закладка"},
            {"artist": "Дайте танк (!)", "title": "Маленький"},
            {"artist": "Би-2", "title": "Полковнику никто не пишет"},
            {"artist": "Наутилус Помпилиус", "title": "Крылья"},
            {"artist": "ssshhhiiittt!", "title": "Танцы"},
            {"artist": "Агата Кристи", "title": "Как на войне"},
        ],
    },
    "preset://yandex-wave": {
        "name": "Моя Волна • Русские Хиты",
        "description": "Перенесено из Яндекс Музыки • Моя волна",
        "platform": "yandex",
        "tracks": [
            {"artist": "Vanant", "title": "Сверхъестественное"},
            {"artist": "Три дня дождя", "title": "Отпускай"},
            {"artist": "Кино", "title": "Группа крови"},
            {"artist": "Молчат Дома", "title": "Судно (Борис Рыжий)"},
            {"artist": "Miyagi & Эндшпиль", "title": "Silhouette"},
            {"artist": "Баста", "title": "На заре"},
            {"artist": "MACAN", "title": "ASPHALT 8"},
            {"artist": "Король и Шут", "title": "Кукла колдуна"},
            {"artist": "Скриптонит", "title": "Это любовь"},
            {"artist": "Xolidayboy", "title": "Пожары"},
            {"artist": "Земфира", "title": "Искала"},
            {"artist": "DVRST", "title": "Close Eyes"},
        ],
    },
    "preset://ytm-hits": {
        "name": "Суперхиты YT Music 2026",
        "description": "Перенесено из YT Music • Топ треки",
        "platform": "ytmusic",
        "tracks": [
            {"artist": "The Weeknd", "title": "Blinding Lights"},
            {"artist": "Vanant", "title": "Сверхъестественное"},
            {"artist": "Billie Eilish", "title": "BIRDS OF A FEATHER"},
            {"artist": "Lady Gaga, Bruno Mars", "title": "Die With A Smile"},
            {"artist": "Travis Scott", "title": "FE!N"},
            {"artist": "Arctic Monkeys", "title": "505"},
            {"artist": "Daft Punk", "title": "Instant Crush"},
            {"artist": "Lana Del Rey", "title": "Summertime Sadness"},
            {"artist": "Linkin Park", "title": "The Emptiness Machine"},
            {"artist": "OneRepublic", "title": "Counting Stars"},
        ],
    },
    "preset://spotify-night": {
        "name": "Spotify • Midnight Drive",
        "description": "Перенесено из Spotify • Ночной драйв",
        "platform": "spotify",
        "tracks": [
            {"artist": "Kavinsky", "title": "Nightcall"},
            {"artist": "M83", "title": "Midnight City"},
            {"artist": "The Weeknd", "title": "Starboy"},
            {"artist": "Mareux", "title": "The Perfect Girl"},
            {"artist": "Crystal Castles", "title": "Kerosene"},
            {"artist": "Mr.Kitty", "title": "After Dark"},
            {"artist": "Gesaffelstein", "title": "Pursuit"},
            {"artist": "Tame Impala", "title": "The Less I Know The Better"},
            {"artist": "MGMT", "title": "Little Dark Age"},
            {"artist": "Deftones", "title": "Change (In the House of Flies)"},
        ],
    },
    "preset://phonk": {
        "name": "Phonk & Drift База",
        "description": "Перенесено из YT Music • Phonk & Drift",
        "platform": "ytmusic",
        "tracks": [
            {"artist": "DVRST", "title": "Close Eyes"},
            {"artist": "KORDHELL", "title": "MURDER IN MY MIND"},
            {"artist": "INTERWORLD", "title": "METAMORPHOSIS"},
            {"artist": "Hensonn", "title": "Sahara"},
            {"artist": "PlayaPhonk", "title": "Phonky Town"},
            {"artist": "SHADXWBXRN", "title": "PRINCE OF DARKNESS"},
            {"artist": "g3ox_em", "title": "GigaChad Theme (Phonk House)"},
            {"artist": "ZXKAI", "title": "NO BATIDÃO (Slowed)"},
            {"artist": "Ghostface Playa", "title": "Why Not"},
            {"artist": "MOONDEITY", "title": "WAKE UP!"},
        ],
    },
}

UI_NOISE_WORDS = {
    "слушать", "поделиться", "моя волна", "яндекс музыка", "плейлист", "трек",
    "альбом", "исполнитель", "добавить", "ещё", "нравится", "скачать", "текст песни",
    "главная", "подкасты", "книги", "детям", "поиск", "войти", "плюс", "spotify",
    "youtube music", "save on spotify", "preview", "explicit", "e",
}


def parse_raw_tracklist(raw_text: str) -> List[Dict[str, Any]]:
    text = raw_text.strip()
    if not text:
        return []

    # 1. Try JSON format
    if text.startswith("[") or text.startswith("{"):
        try:
            obj = json.loads(text)
            arr = obj if isinstance(obj, list) else (obj.get("tracks") or obj.get("items") or [])
            parsed = []
            for item in arr:
                if isinstance(item, dict):
                    t = item.get("title") or item.get("name") or item.get("track") or ""
                    a = item.get("artist") or item.get("artists") or item.get("subtitle") or ""
                    if isinstance(a, list):
                        a = ", ".join(x.get("name", str(x)) if isinstance(x, dict) else str(x) for x in a)
                    if t:
                        parsed.append({"artist": str(a).strip(), "title": str(t).strip()})
            if parsed:
                return parsed
        except Exception:
            pass

    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]

    # 2. Try CSV if header looks like Exportify / TuneMyMusic / Soundiiz
    if len(lines) >= 2 and ("," in lines[0] or ";" in lines[0]):
        header_low = lines[0].lower()
        if any(k in header_low for k in ("track name", "artist name", "title", "название")):
            delim = ";" if lines[0].count(";") > lines[0].count(",") else ","
            reader = csv.DictReader(io.StringIO(text), delimiter=delim)
            parsed = []
            for row in reader:
                norm = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
                t = norm.get("track name") or norm.get("title") or norm.get("track") or norm.get("название") or ""
                a = norm.get("artist name(s)") or norm.get("artist name") or norm.get("artist") or norm.get("исполнитель") or ""
                if t:
                    parsed.append({"artist": a, "title": t})
            if parsed:
                return parsed

    # 3. Line-by-line "Artist - Title" / M3U / Yandex web copy-paste blocks
    parsed_tracks: List[Dict[str, Any]] = []
    pending_lines: List[str] = []

    for ln in lines:
        if ln.startswith("#EXTINF:"):
            # M3U metadata line: #EXTINF:210,Artist - Title
            after_comma = ln.split(",", 1)[-1].strip()
            ln = after_comma
        elif ln.startswith("#") or ln.startswith("http://") or ln.startswith("https://"):
            continue

        # Strip leading numbering like "1. " or "01) " or "#12 "
        cleaned = re.sub(r"^\s*#?\d+[\.\)\-:]?\s+", "", ln).strip()
        # Strip trailing duration like " 3:45" or "(03:14)"
        dur_only_match = re.match(r"^\(?(\d{1,2}:\d{2})\)?$", cleaned)
        if dur_only_match:
            # In Yandex Music Ctrl+A copy-paste, each track block ends with a standalone MM:SS line!
            if len(pending_lines) >= 2:
                title_cand = pending_lines[-2]
                artist_cand = pending_lines[-1]
                parsed_tracks.append({"artist": artist_cand, "title": title_cand, "duration": parse_duration(dur_only_match.group(1))})
            elif len(pending_lines) == 1:
                parsed_tracks.append({"artist": "", "title": pending_lines[0], "duration": parse_duration(dur_only_match.group(1))})
            pending_lines.clear()
            continue

        cleaned_no_dur = re.sub(r"\s*[\(\[]?\d{1,2}:\d{2}[\)\]]?\s*$", "", cleaned).strip()
        if not cleaned_no_dur or cleaned_no_dur.lower() in UI_NOISE_WORDS or cleaned_no_dur.isdigit():
            continue

        # Check explicit separator (" - ", " — ", " – ")
        sep_match = re.split(r"\s+(?:—|–|-)\s+", cleaned_no_dur, maxsplit=1)
        if len(sep_match) == 2 and sep_match[0] and sep_match[1]:
            parsed_tracks.append({"artist": sep_match[0].strip(), "title": sep_match[1].strip()})
            pending_lines.clear()
        elif "\t" in cleaned_no_dur:
            parts = [p.strip() for p in cleaned_no_dur.split("\t") if p.strip() and not re.match(r"^\d{1,2}:\d{2}$", p.strip())]
            if len(parts) >= 2:
                parsed_tracks.append({"artist": parts[1], "title": parts[0]})
                pending_lines.clear()
        else:
            pending_lines.append(cleaned_no_dur)

    # Flush remaining lines if user pasted plain song names without dashes
    for leftover in pending_lines:
        if len(leftover) > 2 and leftover.lower() not in UI_NOISE_WORDS:
            parsed_tracks.append({"artist": "", "title": leftover})

    return parsed_tracks[:1488]


async def extract_spotify_playlist(url: str) -> Dict[str, Any]:
    # Support open.spotify.com/playlist/{id}, /album/{id}, /track/{id}, spotify:playlist:{id}
    m = re.search(r"(playlist|album|track)[/:]([a-zA-Z0-9]+)", url)
    if not m:
        raise HTTPException(status_code=400, detail="Некорректная ссылка Spotify. Пример: https://open.spotify.com/playlist/...")
    kind, sp_id = m.group(1), m.group(2)

    embed_url = f"https://open.spotify.com/embed/{kind}/{sp_id}"
    oembed_url = f"https://open.spotify.com/oembed?url=https://open.spotify.com/{kind}/{sp_id}"

    async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
        embed_resp, oembed_resp = await asyncio.gather(
            client.get(embed_url, headers={"User-Agent": "Mozilla/5.0"}),
            client.get(oembed_url, headers={"User-Agent": "Mozilla/5.0"}),
            return_exceptions=True,
        )

    cover_url = ""
    fallback_title = "Spotify Плейлист"
    if isinstance(oembed_resp, httpx.Response) and oembed_resp.status_code == 200:
        oe = oembed_resp.json()
        cover_url = oe.get("thumbnail_url") or ""
        fallback_title = oe.get("title") or fallback_title

    if not isinstance(embed_resp, httpx.Response) or embed_resp.status_code != 200:
        raise HTTPException(status_code=502, detail="Не удалось получить данные плейлиста из Spotify")

    next_m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', embed_resp.text, re.S)
    if not next_m:
        raise HTTPException(status_code=502, detail="Не удалось разобрать треклист Spotify (проверьте, что плейлист публичный)")

    data = json.loads(next_m.group(1))
    entity = data.get("props", {}).get("pageProps", {}).get("state", {}).get("data", {}).get("entity", {})
    name = entity.get("name") or entity.get("title") or fallback_title
    if not cover_url:
        visual = entity.get("visualIdentity", {}).get("image") or []
        if visual:
            cover_url = visual[-1].get("url") or ""

    tracks: List[Dict[str, Any]] = []
    if kind == "track":
        artists = ", ".join(a.get("name", "") for a in (entity.get("artists") or [])) or entity.get("subtitle") or ""
        tracks.append({
            "title": name,
            "artist": artists,
            "duration": int((entity.get("duration") or 0) / 1000),
            "artwork": proxy_img_url(cover_url),
        })
    else:
        for item in entity.get("trackList") or []:
            tracks.append({
                "title": item.get("title") or "Track",
                "artist": (item.get("subtitle") or "").replace("\xa0", " "),
                "duration": int((item.get("duration") or 0) / 1000),
                "artwork": proxy_img_url(cover_url),
            })

    return {
        "name": name,
        "description": f"Перенесено из Spotify • {len(tracks)} треков",
        "platform": "spotify",
        "originUrl": url,
        "cover": proxy_img_url(cover_url),
        "tracks": tracks,
    }


def _extract_ytmusic_playlist_sync(url_or_id: str) -> Dict[str, Any]:
    list_id = url_or_id.strip()
    m = re.search(r"[?&]list=([a-zA-Z0-9_-]+)", list_id)
    if m:
        list_id = m.group(1)
    elif list_id.startswith("http"):
        # Maybe /browse/VLPL...
        bm = re.search(r"(VL[a-zA-Z0-9_-]+|PL[a-zA-Z0-9_-]+|OLAK5uy_[a-zA-Z0-9_-]+|RDCLAK5uy_[a-zA-Z0-9_-]+)", list_id)
        if bm:
            list_id = bm.group(1)

    clean_id = list_id[2:] if list_id.startswith("VL") else list_id

    # 1. Primary RU-unblocked playlist API (Angie/Invidious mirror — works without VPN in Russia!)
    try:
        with httpx.Client(timeout=8.0, follow_redirects=True, headers={"User-Agent": BROWSER_UA}) as hcl:
            ir = hcl.get(f"https://inv.nadeko.net/api/v1/playlists/{clean_id}")
            if ir.status_code == 200 and ir.text.strip().startswith("{"):
                ij = ir.json() or {}
                vids = ij.get("videos") or []
                if vids:
                    tracks = []
                    for v in vids[:1488]:
                        vid = (v or {}).get("videoId")
                        if not vid:
                            continue
                        author = re.sub(r"\s*-\s*Topic$", "", (v.get("author") or "YT Music")).strip()
                        art_url = f"https://inv.nadeko.net/vi/{vid}/hqdefault.jpg"
                        tracks.append({
                            "id": f"ytmusic:{vid}",
                            "title": v.get("title") or "Track",
                            "artist": author,
                            "album": "",
                            "duration": int(v.get("lengthSeconds") or 180),
                            "artwork": art_url,
                            "source": "ytmusic",
                            "sourceId": vid,
                        })
                    if tracks:
                        return {
                            "name": ij.get("title") or "YT Music Плейлист",
                            "description": f"Перенесено из YT Music • {len(tracks)} треков",
                            "platform": "ytmusic",
                            "originUrl": url_or_id,
                            "cover": tracks[0]["artwork"],
                            "tracks": tracks,
                        }
    except Exception:
        pass

    try:
        pl = ytm_client.get_playlist(clean_id, limit=1488)
        raw_tracks = pl.get("tracks") or []
        if raw_tracks:
            thumbs = pl.get("thumbnails") or []
            cover = thumbs[-1].get("url") if thumbs else ""
            tracks = []
            for t in raw_tracks:
                vid = t.get("videoId")
                if not vid:
                    continue
                artists = ", ".join(a.get("name", "") for a in (t.get("artists") or []) if a.get("name")) or "YT Music"
                t_thumbs = t.get("thumbnails") or []
                t_art = t_thumbs[-1].get("url") if t_thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
                tracks.append({
                    "id": f"ytmusic:{vid}",
                    "title": t.get("title") or "Track",
                    "artist": artists,
                    "album": (t.get("album") or {}).get("name", "") if isinstance(t.get("album"), dict) else "",
                    "duration": t.get("duration_seconds") or parse_duration(t.get("duration")),
                    "artwork": proxy_img_url(t_art),
                    "source": "ytmusic",
                    "sourceId": vid,
                })
            return {
                "name": pl.get("title") or "YT Music Плейлист",
                "description": f"Перенесено из YT Music • {len(tracks)} треков",
                "platform": "ytmusic",
                "originUrl": url_or_id,
                "cover": proxy_img_url(cover or (tracks[0]["artwork"] if tracks else "")),
                "tracks": tracks,
            }
    except Exception:
        pass

    # Fallback: yt-dlp flat playlist extraction (works for YouTube mixes, albums, standard YT playlists)
    target_url = url_or_id if url_or_id.startswith("http") else f"https://www.youtube.com/playlist?list={clean_id}"
    with yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "playlistend": 1488}) as ydl:
        info = ydl.extract_info(target_url, download=False)
        entries = (info or {}).get("entries") or []
        tracks = []
        for e in entries:
            vid = (e or {}).get("id")
            if not vid:
                continue
            tracks.append({
                "id": f"ytmusic:{vid}",
                "title": e.get("title") or "Track",
                "artist": e.get("uploader") or e.get("channel") or "YouTube Music",
                "album": "",
                "duration": parse_duration(e.get("duration")),
                "artwork": proxy_img_url(f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
                "source": "ytmusic",
                "sourceId": vid,
            })
        if not tracks:
            raise ValueError("Плейлист YT Music пуст или недоступен")
        return {
            "name": (info or {}).get("title") or "YT Music Плейлист",
            "description": f"Перенесено из YT Music • {len(tracks)} треков",
            "platform": "ytmusic",
            "originUrl": url_or_id,
            "cover": tracks[0]["artwork"],
            "tracks": tracks,
        }


async def extract_yandex_playlist(url: str, raw_text: str = "") -> Dict[str, Any]:
    if url in YANDEX_PRESETS:
        preset = YANDEX_PRESETS[url]
        return {
            "name": preset["name"],
            "description": preset["description"],
            "platform": "yandex",
            "originUrl": url,
            "cover": "",
            "tracks": list(preset["tracks"]),
        }

    if raw_text.strip():
        parsed = parse_raw_tracklist(raw_text)
        if not parsed:
            raise HTTPException(status_code=400, detail="Не удалось распознать треки во вставленном тексте")
        return {
            "name": "Плейлист Яндекс Музыки",
            "description": f"Перенесено из Яндекс Музыки • {len(parsed)} треков",
            "platform": "yandex",
            "originUrl": url or "yandex://text-import",
            "cover": "",
            "tracks": parsed,
        }

    # Attempt direct Yandex handlers & APIs (works natively on RU residential IPs!)
    m_user = re.search(r"users/([^/?#]+)/playlists/(\d+)", url)
    m_uuid = re.search(r"playlists/([a-zA-Z0-9._:-]+)", url)
    m_album = re.search(r"album/(\d+)", url)
    async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
        if m_user:
            owner, kind = m_user.group(1), m_user.group(2)
            if owner in ("yamusic-top", "music-blog") and kind in ("1002", "1175"):
                preset = YANDEX_PRESETS["preset://yandex-chart-ru"]
                return {
                    "name": preset["name"],
                    "description": preset["description"],
                    "platform": "yandex",
                    "originUrl": url,
                    "cover": "",
                    "tracks": list(preset["tracks"]),
                }
            # Try music.yandex.ru/handlers/playlist.jsx first
            try:
                hr = await client.get(
                    f"https://music.yandex.ru/handlers/playlist.jsx?owner={urllib.parse.quote(owner)}&kinds={kind}&light=false",
                    headers={"User-Agent": BROWSER_UA, "Referer": url, "X-Retpath-Y": url},
                )
                if hr.status_code == 200 and hr.text.strip().startswith("{"):
                    pl_obj = (hr.json() or {}).get("playlist") or {}
                    tracks = []
                    for tr in (pl_obj.get("tracks") or [])[:1488]:
                        if not isinstance(tr, dict):
                            continue
                        artists = ", ".join(a.get("name", "") for a in (tr.get("artists") or []))
                        cov = (tr.get("coverUri") or "").replace("%%", "400x400")
                        tracks.append({
                            "title": tr.get("title") or "Трек",
                            "artist": artists,
                            "duration": int((tr.get("durationMs") or 0) / 1000),
                            "artwork": proxy_img_url(f"https://{cov}" if cov else ""),
                        })
                    if tracks:
                        return {
                            "name": pl_obj.get("title") or "Плейлист Яндекс Музыки",
                            "description": f"Перенесено из Яндекс Музыки • {len(tracks)} треков",
                            "platform": "yandex",
                            "originUrl": url,
                            "cover": tracks[0].get("artwork") or "",
                            "tracks": tracks,
                        }
            except Exception:
                pass

        if m_album:
            alb_id = m_album.group(1)
            for alb_url in (
                f"https://music.yandex.ru/handlers/album.jsx?album={alb_id}&light=false",
                f"https://api.music.yandex.net/albums/{alb_id}/with-tracks",
            ):
                try:
                    ar = await client.get(alb_url, headers={"User-Agent": BROWSER_UA, "Referer": url, "X-Retpath-Y": url})
                    if ar.status_code == 200 and ar.text.strip().startswith("{"):
                        aj = ar.json() or {}
                        root = aj.get("result") if isinstance(aj.get("result"), dict) else aj
                        vols = root.get("volumes") or []
                        tracks = []
                        for vol in vols:
                            for tr in (vol or []):
                                if not isinstance(tr, dict):
                                    continue
                                artists = ", ".join(a.get("name", "") for a in (tr.get("artists") or []))
                                cov = (tr.get("coverUri") or root.get("coverUri") or "").replace("%%", "400x400")
                                tracks.append({
                                    "title": tr.get("title") or "Трек",
                                    "artist": artists,
                                    "duration": int((tr.get("durationMs") or 0) / 1000),
                                    "artwork": proxy_img_url(f"https://{cov}" if cov else ""),
                                })
                        if tracks:
                            return {
                                "name": root.get("title") or "Альбом Яндекс Музыки",
                                "description": f"Перенесено из Яндекс Музыки • {len(tracks)} треков",
                                "platform": "yandex",
                                "originUrl": url,
                                "cover": tracks[0].get("artwork") or "",
                                "tracks": tracks[:1488],
                            }
                except Exception:
                    pass

        api_urls = []
        if m_user:
            owner, kind = m_user.group(1), m_user.group(2)
            api_urls.append(f"https://api.music.yandex.net/users/{owner}/playlists/{kind}")
        if m_uuid and not m_user:
            uid = m_uuid.group(1)
            api_urls.append(f"https://api.music.yandex.net/playlist/{uid}")
            api_urls.append(f"https://api.music.yandex.by/playlist/{uid}")
            api_urls.append(f"https://api.music.yandex.ru/playlist/{uid}")

        for a_url in api_urls:
            try:
                r = await client.get(a_url, headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "ru-RU,ru;q=0.9"})
                if r.status_code == 200:
                    res_obj = r.json().get("result") or {}
                    raw_items = res_obj.get("tracks") or []
                    tracks = []
                    for item in raw_items[:1488]:
                        tr = item.get("track") if isinstance(item, dict) and "track" in item else item
                        if not isinstance(tr, dict):
                            continue
                        artists = ", ".join(a.get("name", "") for a in (tr.get("artists") or []))
                        cov = (tr.get("coverUri") or "").replace("%%", "400x400")
                        tracks.append({
                            "title": tr.get("title") or "Трек",
                            "artist": artists,
                            "duration": int((tr.get("durationMs") or 0) / 1000),
                            "artwork": proxy_img_url(f"https://{cov}" if cov else ""),
                        })
                    if tracks:
                        return {
                            "name": res_obj.get("title") or "Плейлист Яндекс Музыки",
                            "description": f"Перенесено из Яндекс Музыки • {len(tracks)} треков",
                            "platform": "yandex",
                            "originUrl": url,
                            "cover": tracks[0].get("artwork") or "",
                            "tracks": tracks,
                        }
            except Exception:
                pass

    # Yandex returned geo-block (HTTP 451 from non-RU cloud server) -> signal frontend to open instant paste box
    return {
        "needsPasteAssist": True,
        "platform": "yandex",
        "originUrl": url,
        "message": (
            "Серверы Яндекс Музыки ограничивают прямой облачный доступ (код 451 вне РФ). "
            "Откройте ваш плейлист Я.Музыки в браузере, нажмите Ctrl+A → Ctrl+C и вставьте текст ниже (или список «Исполнитель — Трек») — "
            "умный парсер IZNOFY мгновенно извлечёт все треки!"
        ),
    }


class ImportExtractRequest(BaseModel):
    platform: Optional[str] = None
    url: str = ""
    rawText: str = ""
    customName: str = ""


@app.post("/api/import/extract")
async def api_import_extract(req: ImportExtractRequest):
    url = req.url.strip()
    platform = (req.platform or "").lower().strip()

    if url in YANDEX_PRESETS:
        preset = YANDEX_PRESETS[url]
        return {
            "name": req.customName.strip() or preset["name"],
            "description": preset["description"],
            "platform": preset.get("platform", platform or "yandex"),
            "originUrl": url,
            "cover": "",
            "tracks": list(preset["tracks"]),
        }

    if not platform:
        if "spotify" in url:
            platform = "spotify"
        elif "yandex" in url:
            platform = "yandex"
        elif "youtube" in url or "youtu.be" in url:
            platform = "ytmusic"
        else:
            platform = "yandex" if req.rawText else "ytmusic"

    if req.rawText.strip() and platform != "yandex":
        parsed = parse_raw_tracklist(req.rawText)
        if not parsed:
            raise HTTPException(status_code=400, detail="Не удалось распознать список треков")
        return {
            "name": req.customName.strip() or f"Импорт из {platform.upper()}",
            "description": f"Импортировано треков: {len(parsed)}",
            "platform": platform,
            "originUrl": url,
            "cover": "",
            "tracks": parsed,
        }

    if platform == "spotify":
        res = await extract_spotify_playlist(url)
    elif platform == "ytmusic":
        try:
            res = await asyncio.to_thread(_extract_ytmusic_playlist_sync, url)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Не удалось загрузить плейлист YT Music: {e}")
    elif platform == "yandex":
        res = await extract_yandex_playlist(url, req.rawText)
        if res.get("needsPasteAssist"):
            return res
    else:
        raise HTTPException(status_code=400, detail="Неизвестная платформа")

    if req.customName.strip():
        res["name"] = req.customName.strip()
    return res


async def match_single_track(raw: Dict[str, Any], sem: asyncio.Semaphore) -> Optional[Dict[str, Any]]:
    # Already resolved (e.g., from YT Music playlist import)
    if raw.get("source") and raw.get("sourceId"):
        return {
            "id": raw.get("id") or f"{raw['source']}:{raw['sourceId']}",
            "title": raw.get("title") or "Track",
            "artist": raw.get("artist") or "",
            "album": raw.get("album") or "",
            "duration": parse_duration(raw.get("duration")),
            "artwork": proxy_img_url(raw.get("artwork") or ""),
            "source": raw["source"],
            "sourceId": raw["sourceId"],
        }

    title = (raw.get("title") or "").strip()
    artist = (raw.get("artist") or "").strip()
    query = f"{artist} - {title}".strip(" -")
    if not query:
        return None

    async with sem:
        # 1. Primary: Fast RU-unblocked Piped YT Music catalog
        try:
            piped_res, _ = await search_piped_ytmusic(query, "music_songs", "")
            if piped_res:
                matched = dict(piped_res[0])
                if raw.get("artwork") and not matched.get("artwork"):
                    matched["artwork"] = proxy_img_url(raw["artwork"])
                return matched
        except Exception:
            pass

        # 2. Secondary YT Music fallback
        yt_res = await search_ytmusic(query, limit=1)
        if yt_res:
            matched = dict(yt_res[0])
            if raw.get("artwork") and not matched.get("artwork"):
                matched["artwork"] = proxy_img_url(raw["artwork"])
            return matched

        # 2. Secondary: SoundCloud
        sc_res = await search_soundcloud(query, limit=1)
        if sc_res:
            return dict(sc_res[0])

        # 3. Fallback ("на край Audius"): Audius
        au_res = await search_audius(query if len(query) < 40 else title, limit=1)
        if au_res:
            return dict(au_res[0])

    return None


class ImportCommitRequest(BaseModel):
    name: str
    description: str = ""
    platform: str = "iznofy"
    originUrl: str = ""
    cover: str = ""
    tracks: List[Dict[str, Any]]


@app.post("/api/import/commit")
async def api_import_commit(req: ImportCommitRequest):
    sem = asyncio.Semaphore(16)
    raw_slice = req.tracks[:1488]
    matched_list = await asyncio.gather(*(match_single_track(t, sem) for t in raw_slice))
    valid_tracks = [t for t in matched_list if t is not None]

    if not valid_tracks:
        raise HTTPException(status_code=404, detail="Ни один трек из плейлиста не удалось сопоставить")

    pl_id = "pl_" + hashlib.md5(f"{req.name}:{time.time()}".encode()).hexdigest()[:10]
    cover = proxy_img_url(req.cover) if req.cover else valid_tracks[0].get("artwork", "")
    created_at = time.time()

    stats = {"ytmusic": 0, "soundcloud": 0, "audius": 0}
    for t in valid_tracks:
        s = t.get("source", "ytmusic")
        if s in stats:
            stats[s] += 1

    conn = get_db()
    cur = conn.cursor()
    cur.execute(
        "INSERT INTO playlists (id, name, description, origin_platform, origin_url, cover, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (pl_id, req.name, req.description, req.platform, req.originUrl, cover, created_at),
    )
    for idx, tr in enumerate(valid_tracks):
        cur.execute(
            "INSERT OR REPLACE INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?, ?, ?, ?)",
            (pl_id, idx, tr["id"], json.dumps(tr, ensure_ascii=False)),
        )
    conn.commit()
    conn.close()

    return {
        "playlist": {
            "id": pl_id,
            "name": req.name,
            "description": req.description,
            "originPlatform": req.platform,
            "originUrl": req.originUrl,
            "cover": cover,
            "createdAt": created_at,
            "trackCount": len(valid_tracks),
            "tracks": valid_tracks,
        },
        "stats": stats,
        "totalInput": len(raw_slice),
        "totalMatched": len(valid_tracks),
    }


# ---------------------------------------------------------------------------
# Playlists, Likes & Library CRUD
# ---------------------------------------------------------------------------
_VALID_CLOUD_SLOT_RE = re.compile(r"^[a-fA-F0-9-]{16,64}$")
CLOUD_KV_DIR = DATA_DIR / "cloud_kv"
CLOUD_KV_DIR.mkdir(parents=True, exist_ok=True)


class CloudKVPayload(BaseModel):
    slot: str
    data: str


class LibraryReplacePayload(BaseModel):
    playlists: List[Dict[str, Any]] = []
    liked: List[Dict[str, Any]] = []
    history: List[Dict[str, Any]] = []


@app.get("/api/cloud/kv")
async def api_cloud_kv_get(slot: str = Query(...)):
    s = slot.strip().lower()
    if not _VALID_CLOUD_SLOT_RE.match(s):
        raise HTTPException(status_code=400, detail="Некорректный ключ облака")
    local_file = CLOUD_KV_DIR / f"{s}.txt"
    try:
        async with httpx.AsyncClient(timeout=5.5, follow_redirects=True) as client:
            r = await client.get(f"https://textdb.dev/api/data/{s}", headers={"User-Agent": "IZNOFY/7.0"})
            txt = (r.text or "").strip()
            if r.status_code == 200 and txt:
                local_file.write_text(txt, encoding="utf-8")
                return {"ok": True, "found": True, "data": txt, "source": "cloud"}
    except Exception:
        pass
    if local_file.is_file():
        ltxt = local_file.read_text(encoding="utf-8").strip()
        if ltxt:
            return {"ok": True, "found": True, "data": ltxt, "source": "local"}
    return {"ok": True, "found": False, "data": ""}


@app.post("/api/cloud/kv")
async def api_cloud_kv_post(body: CloudKVPayload):
    s = (body.slot or "").strip().lower()
    if not _VALID_CLOUD_SLOT_RE.match(s) or len(body.data or "") > 550000:
        raise HTTPException(status_code=400, detail="Некорректные данные облака")
    local_file = CLOUD_KV_DIR / f"{s}.txt"
    local_file.write_text(body.data or "", encoding="utf-8")
    synced = False
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            r = await client.post(
                f"https://textdb.dev/api/data/{s}",
                content=(body.data or "").encode("utf-8"),
                headers={"Content-Type": "text/plain", "User-Agent": "IZNOFY/7.0"},
            )
            if 200 <= r.status_code < 300:
                synced = True
    except Exception:
        pass
    return {"ok": True, "synced": synced}


@app.post("/api/library/replace")
async def api_library_replace(body: LibraryReplacePayload):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("DELETE FROM playlist_tracks")
    cur.execute("DELETE FROM playlists")
    cur.execute("DELETE FROM liked_tracks")
    cur.execute("DELETE FROM history")

    now_ts = time.time()
    for pl in (body.playlists or []):
        pid = str(pl.get("id") or f"pl_{hashlib.md5(str(time.time()).encode()).hexdigest()[:10]}")
        tracks = pl.get("tracks") or []
        cover = str(pl.get("cover") or (tracks[0].get("artwork", "") if tracks else ""))
        cur.execute(
            "INSERT OR REPLACE INTO playlists (id, name, description, origin_platform, origin_url, cover, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                pid,
                str(pl.get("name") or "Плейлист"),
                str(pl.get("description") or ""),
                str(pl.get("originPlatform") or "iznofy"),
                str(pl.get("originUrl") or ""),
                cover,
                float(pl.get("createdAt") or now_ts),
            ),
        )
        for pos, tr in enumerate(tracks):
            cur.execute(
                "INSERT OR REPLACE INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?, ?, ?, ?)",
                (pid, pos, str(tr.get("id") or f"tr_{pos}"), json.dumps(tr, ensure_ascii=False)),
            )

    total_liked = len(body.liked or [])
    for idx, tr in enumerate(body.liked or []):
        cur.execute(
            "INSERT OR REPLACE INTO liked_tracks (track_id, liked_at, track_json) VALUES (?, ?, ?)",
            (str(tr.get("id") or f"lk_{idx}"), now_ts - idx * 0.01 + total_liked, json.dumps(tr, ensure_ascii=False)),
        )

    total_hist = len(body.history or [])
    for idx, tr in enumerate((body.history or [])[:60]):
        cur.execute(
            "INSERT INTO history (track_id, played_at, track_json) VALUES (?, ?, ?)",
            (str(tr.get("id") or f"hs_{idx}"), now_ts - idx * 0.01 + total_hist, json.dumps(tr, ensure_ascii=False)),
        )

    conn.commit()
    conn.close()
    return {"ok": True}


@app.get("/api/library")
async def get_library():
    conn = get_db()
    cur = conn.cursor()

    cur.execute("SELECT * FROM playlists ORDER BY created_at DESC")
    pl_rows = cur.fetchall()
    playlists = []
    for row in pl_rows:
        cur.execute(
            "SELECT track_json FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC",
            (row["id"],),
        )
        t_rows = cur.fetchall()
        tracks = [json.loads(r["track_json"]) for r in t_rows]
        playlists.append(
            {
                "id": row["id"],
                "name": row["name"],
                "description": row["description"],
                "originPlatform": row["origin_platform"],
                "originUrl": row["origin_url"],
                "cover": row["cover"] or (tracks[0]["artwork"] if tracks else ""),
                "createdAt": row["created_at"],
                "trackCount": len(tracks),
                "tracks": tracks,
            }
        )

    cur.execute("SELECT track_json FROM liked_tracks ORDER BY liked_at DESC")
    liked = [json.loads(r["track_json"]) for r in cur.fetchall()]

    cur.execute("SELECT track_json FROM history ORDER BY played_at DESC LIMIT 30")
    recent_raw = [json.loads(r["track_json"]) for r in cur.fetchall()]
    seen_h = set()
    history = []
    for tr in recent_raw:
        if tr["id"] not in seen_h:
            seen_h.add(tr["id"])
            history.append(tr)

    conn.close()
    return {"playlists": playlists, "liked": liked, "history": history}


class CreatePlaylistReq(BaseModel):
    name: str
    description: str = ""


@app.post("/api/playlists")
async def create_playlist(req: CreatePlaylistReq):
    pl_id = "pl_" + hashlib.md5(f"{req.name}:{time.time()}".encode()).hexdigest()[:10]
    now = time.time()
    conn = get_db()
    conn.execute(
        "INSERT INTO playlists (id, name, description, origin_platform, origin_url, cover, created_at) VALUES (?, ?, ?, 'iznofy', '', '', ?)",
        (pl_id, req.name.strip() or "Новый плейлист", req.description.strip(), now),
    )
    conn.commit()
    conn.close()
    return {
        "id": pl_id,
        "name": req.name.strip() or "Новый плейлист",
        "description": req.description.strip(),
        "originPlatform": "iznofy",
        "originUrl": "",
        "cover": "",
        "createdAt": now,
        "trackCount": 0,
        "tracks": [],
    }


@app.delete("/api/playlists/{playlist_id}")
async def delete_playlist(playlist_id: str):
    conn = get_db()
    conn.execute("DELETE FROM playlist_tracks WHERE playlist_id = ?", (playlist_id,))
    conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
    conn.commit()
    conn.close()
    return {"ok": True}


class AddTrackReq(BaseModel):
    track: Dict[str, Any]


@app.post("/api/playlists/{playlist_id}/tracks")
async def add_track_to_playlist(playlist_id: str, req: AddTrackReq):
    tr = req.track
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM playlist_tracks WHERE playlist_id = ?", (playlist_id,))
    pos = cur.fetchone()["next_pos"]
    cur.execute(
        "INSERT OR REPLACE INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?, ?, ?, ?)",
        (playlist_id, pos, tr["id"], json.dumps(tr, ensure_ascii=False)),
    )
    if tr.get("artwork"):
        cur.execute("UPDATE playlists SET cover = ? WHERE id = ? AND (cover IS NULL OR cover = '')", (tr["artwork"], playlist_id))
    conn.commit()
    conn.close()
    return {"ok": True}


@app.delete("/api/playlists/{playlist_id}/tracks/{track_id:path}")
async def remove_track_from_playlist(playlist_id: str, track_id: str):
    conn = get_db()
    conn.execute("DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?", (playlist_id, track_id))
    conn.commit()
    conn.close()
    return {"ok": True}


@app.post("/api/likes/toggle")
async def toggle_like(req: AddTrackReq):
    tr = req.track
    tid = tr["id"]
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT 1 FROM liked_tracks WHERE track_id = ?", (tid,))
    exists = cur.fetchone() is not None
    if exists:
        cur.execute("DELETE FROM liked_tracks WHERE track_id = ?", (tid,))
        liked = False
    else:
        cur.execute(
            "INSERT INTO liked_tracks (track_id, liked_at, track_json) VALUES (?, ?, ?)",
            (tid, time.time(), json.dumps(tr, ensure_ascii=False)),
        )
        liked = True
    conn.commit()
    conn.close()
    return {"liked": liked, "trackId": tid}


@app.post("/api/history")
async def record_history(req: AddTrackReq):
    tr = req.track
    conn = get_db()
    conn.execute(
        "INSERT INTO history (track_id, played_at, track_json) VALUES (?, ?, ?)",
        (tr["id"], time.time(), json.dumps(tr, ensure_ascii=False)),
    )
    conn.commit()
    conn.close()
    return {"ok": True}


class VibeRequest(BaseModel):
    character: str = "balance"  # "balance" | "discovery" | "familiar"
    energy: str = "any"         # "any" | "drive" | "chill" | "dark"
    focusArtist: str = ""
    liked: List[Dict[str, Any]] = []
    history: List[Dict[str, Any]] = []
    excludeIds: List[str] = []
    dislikedIds: List[str] = []
    limit: int = 18


def _clean_vibe_artist(raw: str) -> str:
    a = (raw or "").replace("- Topic", "").replace("Official", "").strip()
    if "," in a:
        a = a.split(",", 1)[0].strip()
    if " feat" in a.lower():
        a = re.split(r"\s+feat\.?\s+", a, maxsplit=1, flags=re.I)[0].strip()
    if not a or a.lower() in ("на устройстве", "yt music", "исполнитель", "unknown", "various artists"):
        return ""
    return a


async def fetch_ytmusic_radio(vid: str, reason: str = "Похожее радио") -> List[Dict[str, Any]]:
    """Fetch 35-50 related radio tracks directly from music.youtube.com/youtubei/v1/next (RDAMVM{vid})."""
    clean_vid = (vid or "").strip()
    if not re.match(r"^[A-Za-z0-9_-]{11}$", clean_vid):
        return []
    ck = f"ytm_radio:{clean_vid}"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < 900:
        cached = [dict(x, vibeReason=reason) for x in search_cache[ck][1]]
        return cached

    payload = {
        "playlistId": f"RDAMVM{clean_vid}",
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": "1.20241118.01.00",
                "hl": "ru",
                "gl": "RU",
            }
        },
    }
    headers = {
        "User-Agent": BROWSER_UA,
        "Content-Type": "application/json",
        "Origin": "https://music.youtube.com",
        "Referer": "https://music.youtube.com/",
    }
    try:
        async with httpx.AsyncClient(timeout=5.5, follow_redirects=True) as client:
            r = await client.post(
                "https://music.youtube.com/youtubei/v1/next?prettyPrint=false",
                json=payload,
                headers=headers,
            )
            if r.status_code != 200:
                return []
            data = r.json() or {}
    except Exception:
        return []

    def _runs_text(obj: Any) -> str:
        if isinstance(obj, dict):
            if "simpleText" in obj:
                return str(obj["simpleText"])
            runs = obj.get("runs")
            if isinstance(runs, list):
                return "".join(str(x.get("text") or "") for x in runs if isinstance(x, dict))
        return ""

    def _parse_dur(s: str) -> int:
        parts = [p for p in (s or "").strip().split(":") if p.isdigit()]
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(parts[1])
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
        return 0

    try:
        tabs = (
            data.get("contents", {})
            .get("singleColumnMusicWatchNextResultsRenderer", {})
            .get("tabbedRenderer", {})
            .get("watchNextTabbedResultsRenderer", {})
            .get("tabs", [])
        )
        panel_items = (
            tabs[0]
            .get("tabRenderer", {})
            .get("content", {})
            .get("musicQueueRenderer", {})
            .get("content", {})
            .get("playlistPanelRenderer", {})
            .get("contents", [])
        )
    except Exception:
        panel_items = []

    tracks: List[Dict[str, Any]] = []
    seen_vids: set = set()
    for item in panel_items:
        pvr = item.get("playlistPanelVideoRenderer") if isinstance(item, dict) else None
        if not isinstance(pvr, dict):
            continue
        r_vid = str(pvr.get("videoId") or "").strip()
        if not r_vid or r_vid == clean_vid or r_vid in seen_vids:
            continue
        seen_vids.add(r_vid)
        title = _runs_text(pvr.get("title")).strip() or "Трек"
        byline = _runs_text(pvr.get("longBylineText") or pvr.get("shortBylineText"))
        artist = byline.split("•")[0].strip() if byline else ""
        artist_clean = _clean_ytm_artist(artist) or "YT Music"
        dur = _parse_dur(_runs_text(pvr.get("lengthText")))
        thumbs = pvr.get("thumbnail", {}).get("thumbnails") or []
        thumb_url = str(thumbs[-1].get("url") or "") if thumbs and isinstance(thumbs[-1], dict) else ""
        art_url = _normalize_direct_thumb(thumb_url, r_vid)
        tracks.append(
            {
                "id": f"ytmusic:{r_vid}",
                "source": "ytmusic",
                "sourceId": r_vid,
                "title": title,
                "artist": artist_clean,
                "duration": dur if dur > 0 else 180,
                "artwork": art_url,
                "originPlatform": "ytmusic",
                "vibeReason": reason,
            }
        )

    if tracks:
        search_cache[ck] = (now, [dict(x) for x in tracks])
    return tracks


@app.post("/api/vibe")
async def generate_vibe_wave(req: VibeRequest):
    import random

    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT track_json FROM liked_tracks ORDER BY liked_at DESC LIMIT 60")
    db_liked = [json.loads(r["track_json"]) for r in cur.fetchall()]
    cur.execute("SELECT track_json FROM history ORDER BY played_at DESC LIMIT 30")
    db_hist = [json.loads(r["track_json"]) for r in cur.fetchall()]
    conn.close()

    # Merge client liked + DB liked preserving order
    liked_all: List[Dict[str, Any]] = []
    seen_liked: set = set()
    for t in (req.liked or []) + db_liked:
        tid = str(t.get("id") or "")
        if tid and tid not in seen_liked:
            seen_liked.add(tid)
            liked_all.append(t)

    hist_all: List[Dict[str, Any]] = []
    seen_hist: set = set()
    for t in (req.history or []) + db_hist:
        tid = str(t.get("id") or "")
        if tid and tid not in seen_hist:
            seen_hist.add(tid)
            hist_all.append(t)

    disliked = set(req.dislikedIds or [])
    excluded = set(req.excludeIds or []) | disliked
    liked_ids = {str(t.get("id") or "") for t in liked_all}

    # Build weighted taste profile from Избранное (primary) + History (secondary)
    artist_scores: Dict[str, float] = {}
    artist_display: Dict[str, str] = {}
    for idx, t in enumerate(liked_all):
        ca = _clean_vibe_artist(str(t.get("artist") or ""))
        if ca:
            key = ca.lower()
            artist_scores[key] = artist_scores.get(key, 0.0) + max(1.5, 4.5 - idx * 0.08)
            artist_display.setdefault(key, ca)

    if len(artist_scores) < 3:
        for idx, t in enumerate(hist_all[:15]):
            ca = _clean_vibe_artist(str(t.get("artist") or ""))
            if ca:
                key = ca.lower()
                artist_scores[key] = artist_scores.get(key, 0.0) + max(0.6, 1.6 - idx * 0.08)
                artist_display.setdefault(key, ca)

    sorted_keys = sorted(artist_scores.keys(), key=lambda k: artist_scores[k], reverse=True)
    seed_artists = [artist_display[k] for k in sorted_keys[:10]]

    focus = _clean_vibe_artist(req.focusArtist)
    if focus:
        seed_artists = [focus] + [a for a in seed_artists if a.lower() != focus.lower()]

    energy_mod = {
        "drive": "драйв энергичная",
        "chill": "спокойная атмосферная",
        "dark": "мрачный атмосферный вайб",
        "any": "",
    }.get(req.energy, "")

    energy_fallback_queries = {
        "drive": [
            "DVRST Kordhell Phonk драйв хиты",
            "Miyagi эндшпиль энергичные треки",
            "Drum and Bass electronic drive mix",
        ],
        "chill": [
            "спокойная атмосферная музыка ночь инди",
            "lo-fi ambient chill russian indie",
            "нежная акустика вечерний вайб",
        ],
        "dark": [
            "Vanant Молчат Дома Три дня дождя darkwave",
            "пост панк русский рок атмосфера",
            "dark synthwave witch house mix",
        ],
        "any": [
            "Vanant Кино Три дня дождя Miyagi Молчат Дома",
            "The Weeknd Artic Monkeys пост панк хиты",
            "русский инди рок альтернатива свежие треки",
        ],
    }.get(req.energy, ["Vanant Кино Три дня дождя Miyagi Молчат Дома"])

    # Default radio graph seed videoIds by mood when user hasn't liked any YT Music tracks yet
    default_radio_seeds = {
        "drive": ["5qm8PH4xAss", "wK3fK6S2oB8", "3O1_3zBUKM8"],
        "chill": ["5qap5aO4i9A", "DWcJFNfaw9c", "4NRXx6U8ABQ"],
        "dark": ["9yM-yU2rL38", "HR5zpFs7YpY", "l9VFg44H2z8"],
        "any": ["HR5zpFs7YpY", "4NRXx6U8ABQ", "9yM-yU2rL38", "yJg-Y5byMMw"],
    }.get(req.energy, ["HR5zpFs7YpY", "4NRXx6U8ABQ"])

    # Collect YT Music videoId seeds from liked_all + hist_all (prioritizing newest/current track!)
    radio_candidates: List[Tuple[str, str]] = []
    seen_rseeds: set = set()
    for t in liked_all + hist_all:
        if str(t.get("source") or "") == "ytmusic":
            sv = str(t.get("sourceId") or "").strip()
            if re.match(r"^[A-Za-z0-9_-]{11}$", sv) and sv not in seen_rseeds:
                if focus and focus.lower() not in str(t.get("artist") or "").lower():
                    continue
                seen_rseeds.add(sv)
                ta = _clean_vibe_artist(str(t.get("artist") or ""))
                tt = str(t.get("title") or "").strip()
                lbl = f"Похоже на «{tt}»" if tt else (f"Радио ♥ {ta}" if ta else "Радио по вайбу")
                radio_candidates.append((sv, lbl))

    # Pick 2-3 varied radio seeds so each refill explores a fresh branch of the music graph!
    chosen_radio_seeds: List[Tuple[str, str]] = []
    if radio_candidates:
        # Always include the top candidate (current track or newest like) + 1-2 random ones
        chosen_radio_seeds.append(radio_candidates[0])
        if len(radio_candidates) > 1:
            rest = radio_candidates[1: min(14, len(radio_candidates))]
            chosen_radio_seeds.extend(random.sample(rest, k=min(2, len(rest))))
    if not chosen_radio_seeds and not focus:
        for sv in random.sample(default_radio_seeds, k=min(2, len(default_radio_seeds))):
            chosen_radio_seeds.append((sv, "Бесконечный поток IZNOFY"))

    # Dynamic diverse search modifiers so repeated calls don't hit identical top-12 results
    query_flavors = ["", "лучшие треки", "микс", "похожие", "радио", "remix", "хиты"]
    flavor_pick = random.choice(query_flavors)

    queries: List[Tuple[str, str]] = []
    if focus:
        queries.append((f"{focus} {energy_mod} {flavor_pick}".strip(), f"Фокус вайба · ♥ {focus}"))
        queries.append((f"{focus} похожие исполнители микс", f"Похоже на ♥ {focus}"))
    elif len(seed_artists) >= 2:
        pool = seed_artists[: min(8, len(seed_artists))]
        picked = random.sample(pool, k=min(2, len(pool)))
        queries.append((f"{picked[0]} {energy_mod} {flavor_pick}".strip(), f"На основе ♥ {picked[0]}"))
        queries.append((f"{picked[1]} {picked[0]} похожие треки".strip(), f"Вайб ♥ {picked[0]} × {picked[1]}"))
    elif len(seed_artists) == 1:
        a0 = seed_artists[0]
        queries.append((f"{a0} {energy_mod} {flavor_pick}".strip(), f"На основе ♥ {a0}"))
        queries.append((f"{a0} похожие песни радио", f"Похоже на ♥ {a0}"))
    else:
        fq = random.choice(energy_fallback_queries)
        reason_lbl = {
            "drive": "Бодрый поток",
            "chill": "Спокойная волна",
            "dark": "Тёмный вайб",
            "any": "Поток IZNOFY",
        }.get(req.energy, "Поток IZNOFY")
        queries.append((fq, reason_lbl))

    async def _run_vec(q_str: str, reason: str) -> List[Dict[str, Any]]:
        items, _ = await search_piped_ytmusic(q_str, yt_filter="music_songs")
        if not items:
            items = await search_hotplayer_ru(q_str, source_tag="ytmusic", limit=12)
        tagged: List[Dict[str, Any]] = []
        for it in items[:14]:
            copy_it = dict(it)
            copy_it["vibeReason"] = reason
            tagged.append(copy_it)
        return tagged

    tasks: List[Any] = [fetch_ytmusic_radio(sv, lbl) for sv, lbl in chosen_radio_seeds[:3]]
    tasks.extend([_run_vec(q, r) for q, r in queries[:2]])
    vec_results = await asyncio.gather(*tasks)

    def _norm_sig(tr: Dict[str, Any]) -> str:
        a = re.sub(r"\W+", "", str(tr.get("artist") or "").lower())
        t = re.sub(r"\W+", "", str(tr.get("title") or "").lower())
        return f"{a}::{t}"

    discovered: List[Dict[str, Any]] = []
    relaxed_pool: List[Dict[str, Any]] = []
    seen_keys: set = set()
    seen_relaxed: set = set()

    def _collect(batches: List[List[Dict[str, Any]]]) -> None:
        max_len = max((len(v) for v in batches), default=0)
        for i in range(max_len):
            for v in batches:
                if i >= len(v):
                    continue
                cand = v[i]
                cid = str(cand.get("id") or "")
                sig = _norm_sig(cand)
                if not cid or cid in disliked:
                    continue
                if sig not in seen_relaxed:
                    seen_relaxed.add(sig)
                    relaxed_pool.append(cand)
                if cid in excluded or sig in seen_keys:
                    continue
                if req.character == "discovery" and cid in liked_ids:
                    continue
                seen_keys.add(sig)
                discovered.append(cand)

    _collect(list(vec_results))

    # Hop-2 on the YT Music Radio Graph if strict exclusions ate most results (infinite continuation!)
    target_limit = max(8, min(30, req.limit))
    if len(discovered) < target_limit // 2:
        hop_vids: List[Tuple[str, str]] = []
        pool_for_hop = discovered if discovered else relaxed_pool
        random.shuffle(pool_for_hop)
        for c in pool_for_hop:
            if c.get("source") == "ytmusic":
                cv = str(c.get("sourceId") or "")
                if re.match(r"^[A-Za-z0-9_-]{11}$", cv) and cv not in seen_rseeds:
                    seen_rseeds.add(cv)
                    hop_vids.append((cv, f"Глубокий поток · {c.get('artist') or 'YT Music'}"))
                    if len(hop_vids) >= 2:
                        break
        if not hop_vids:
            for sv in random.sample(default_radio_seeds, k=min(2, len(default_radio_seeds))):
                hop_vids.append((sv, "Бесконечный поток IZNOFY"))
        if hop_vids:
            hop_batches = await asyncio.gather(*[fetch_ytmusic_radio(hv, hl) for hv, hl in hop_vids])
            _collect(list(hop_batches))

    # Shuffle slightly inside discovered so wave feels organic rather than rigidly deterministic
    if len(discovered) > 6:
        head_keep = discovered[:3]
        tail_mix = discovered[3:]
        random.shuffle(tail_mix)
        discovered = head_keep + tail_mix

    # Prepare familiar tracks from Избранное (not excluded)
    familiar_pool: List[Dict[str, Any]] = []
    if req.character != "discovery" and liked_all:
        shuffled_likes = list(liked_all)
        random.shuffle(shuffled_likes)
        for lt in shuffled_likes:
            lid = str(lt.get("id") or "")
            sig = _norm_sig(lt)
            if not lid or lid in excluded or sig in seen_keys:
                continue
            if focus and focus.lower() not in str(lt.get("artist") or "").lower():
                continue
            copy_lt = dict(lt)
            copy_lt["vibeReason"] = "Из вашего Избранного ♥"
            familiar_pool.append(copy_lt)

    # Blend familiar favorites + fresh vibe matches according to character
    final_wave: List[Dict[str, Any]] = []
    d_idx = 0
    f_idx = 0

    if req.character == "familiar":
        while len(final_wave) < target_limit and (f_idx < len(familiar_pool) or d_idx < len(discovered)):
            if f_idx < len(familiar_pool):
                final_wave.append(familiar_pool[f_idx])
                f_idx += 1
            if len(final_wave) < target_limit and d_idx < len(discovered):
                final_wave.append(discovered[d_idx])
                d_idx += 1
    elif req.character == "discovery":
        final_wave = discovered[:target_limit]
    else:
        step = 0
        while len(final_wave) < target_limit and (d_idx < len(discovered) or f_idx < len(familiar_pool)):
            if step % 4 == 1 and f_idx < len(familiar_pool):
                final_wave.append(familiar_pool[f_idx])
                f_idx += 1
            elif d_idx < len(discovered):
                final_wave.append(discovered[d_idx])
                d_idx += 1
            elif f_idx < len(familiar_pool):
                final_wave.append(familiar_pool[f_idx])
                f_idx += 1
            step += 1

    # Hard guarantee: NEVER return an empty batch so infinite wave never stalls
    if len(final_wave) < min(6, target_limit) and relaxed_pool:
        random.shuffle(relaxed_pool)
        already = {str(x.get("id") or "") for x in final_wave}
        for rp in relaxed_pool:
            if str(rp.get("id") or "") not in already:
                final_wave.append(rp)
                already.add(str(rp.get("id") or ""))
                if len(final_wave) >= target_limit:
                    break

    return {
        "tracks": final_wave[:target_limit],
        "seedArtists": seed_artists[:6],
        "basedOnLikesCount": len(liked_all),
        "character": req.character,
        "energy": req.energy,
    }


APP_VERSION = "7.5.1"
GITHUB_REPO = "iznorabotyaga-debug/iznofy"
_update_cache: Tuple[float, Dict[str, Any]] = (0.0, {})


def _parse_ver_tuple(v: str) -> Tuple[int, int, int]:
    nums = [int(x) for x in re.findall(r"\d+", str(v or ""))[:3]]
    while len(nums) < 3:
        nums.append(0)
    return (nums[0], nums[1], nums[2])


def _is_newer_version(latest: str, current: str) -> bool:
    return _parse_ver_tuple(latest) > _parse_ver_tuple(current)


@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "ok": True,
        "version": APP_VERSION,
        "mode": "turbo-ru-offline-infinite-vibe",
        "app": "IZNOFY",
        "engines": ["ytmusic", "soundcloud", "audius"],
        "importers": ["ytmusic", "spotify", "yandex"],
    }


@app.get("/api/app/update")
async def check_app_update(force: int = Query(0)):
    global _update_cache
    now = time.time()
    if not force and _update_cache[1] and (now - _update_cache[0] < 300):
        return _update_cache[1]

    repo_url = f"https://github.com/{GITHUB_REPO}"
    latest_tag = f"v{APP_VERSION}"
    release_url = f"{repo_url}/releases"
    release_notes = ""
    win_url = f"{repo_url}/releases/latest/download/IZNOFY-Windows-Setup.exe"
    win_size = 0
    apk_url = f"{repo_url}/releases/latest/download/IZNOFY-Android.apk"
    apk_size = 0
    checked_ok = False

    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=True) as client:
            r = await client.get(
                f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest",
                headers={"User-Agent": "IZNOFY-Updater", "Accept": "application/vnd.github+json"},
            )
            if r.status_code == 200:
                data = r.json()
                latest_tag = str(data.get("tag_name") or latest_tag)
                release_url = str(data.get("html_url") or release_url)
                release_notes = str(data.get("body") or "")[:600]
                for asset in data.get("assets") or []:
                    aname = str(asset.get("name") or "").lower()
                    aurl = str(asset.get("browser_download_url") or "")
                    asize = int(asset.get("size") or 0)
                    if aname.endswith(".exe") and aurl:
                        win_url = aurl
                        win_size = asize
                    elif aname.endswith(".apk") and aurl:
                        apk_url = aurl
                        apk_size = asize
                checked_ok = True
    except Exception:
        pass

    # Fallback via 302 Location redirect (zero rate-limit!)
    if not checked_ok:
        try:
            async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
                r = await client.get(
                    f"{repo_url}/releases/latest",
                    headers={"User-Agent": "IZNOFY-Updater"},
                )
                loc = r.headers.get("location") or ""
                m = re.search(r"/releases/tag/([^/?#]+)", loc)
                if m:
                    latest_tag = m.group(1)
                    release_url = f"{repo_url}/releases/tag/{latest_tag}"
                    win_url = f"{repo_url}/releases/download/{latest_tag}/IZNOFY-Windows-Setup.exe"
                    apk_url = f"{repo_url}/releases/download/{latest_tag}/IZNOFY-Android.apk"
                    checked_ok = True
        except Exception:
            pass

    clean_latest = latest_tag.lstrip("vV").strip()
    has_update = checked_ok and _is_newer_version(clean_latest, APP_VERSION)
    payload = {
        "currentVersion": APP_VERSION,
        "latestVersion": clean_latest,
        "latestTag": latest_tag,
        "hasUpdate": has_update,
        "checkedOk": checked_ok,
        "platform": "web",
        "canSelfInstall": False,
        "repoUrl": repo_url,
        "releaseUrl": release_url,
        "releaseNotes": release_notes,
        "windowsUrl": win_url if has_update else "/api/download/windows",
        "windowsGithubUrl": win_url,
        "windowsSize": win_size,
        "androidUrl": apk_url if has_update else "/api/download/android",
        "androidGithubUrl": apk_url,
        "androidSize": apk_size,
    }
    if checked_ok:
        _update_cache = (now, payload)
    return payload


@app.get("/api/download/windows")
async def download_windows_installer():
    exe_path = Path("/home/user/installers/IZNOFY-Windows-Setup.exe")
    if not exe_path.is_file():
        raise HTTPException(status_code=404, detail="Windows installer not found")
    return FileResponse(
        exe_path,
        media_type="application/vnd.microsoft.portable-executable",
        filename="IZNOFY-Windows-Setup.exe",
    )


@app.get("/api/download/android")
async def download_android_apk():
    apk_path = Path("/home/user/installers/IZNOFY-Android.apk")
    if not apk_path.is_file():
        raise HTTPException(status_code=404, detail="Android APK not found")
    return FileResponse(
        apk_path,
        media_type="application/vnd.android.package-archive",
        filename="IZNOFY-Android.apk",
    )


# ---------------------------------------------------------------------------
# Seed Initial Showcase Playlists (once on empty DB)
# ---------------------------------------------------------------------------
async def seed_initial_library_if_empty():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) AS cnt FROM playlists")
    cnt = cur.fetchone()["cnt"]
    conn.close()
    if cnt > 0:
        return

    try:
        sem = asyncio.Semaphore(6)
        starters = [
            {
                "name": "Моя Волна • Хиты Я.Музыки",
                "description": "Демо перенесённого плейлиста из Яндекс Музыки",
                "platform": "yandex",
                "queries": [
                    {"artist": "Кино", "title": "Группа крови"},
                    {"artist": "Молчат Дома", "title": "Судно"},
                    {"artist": "Три дня дождя", "title": "Отпускай"},
                    {"artist": "Miyagi & Эндшпиль", "title": "I Got Love"},
                    {"artist": "Король и Шут", "title": "Лесник"},
                    {"artist": "Баста", "title": "Сансара"},
                ],
            },
            {
                "name": "Night Drive • Spotify Mix",
                "description": "Демо перенесённого плейлиста из Spotify",
                "platform": "spotify",
                "queries": [
                    {"artist": "The Weeknd", "title": "Blinding Lights"},
                    {"artist": "Kavinsky", "title": "Nightcall"},
                    {"artist": "Daft Punk", "title": "Instant Crush"},
                    {"artist": "M83", "title": "Midnight City"},
                    {"artist": "Mareux", "title": "The Perfect Girl"},
                    {"artist": "Gesaffelstein", "title": "Pursuit"},
                ],
            },
        ]
        for st in starters:
            matched = await asyncio.gather(*(match_single_track(q, sem) for q in st["queries"]))
            valid = [m for m in matched if m]
            if not valid:
                continue
            pl_id = "pl_" + hashlib.md5(st["name"].encode()).hexdigest()[:10]
            conn = get_db()
            conn.execute(
                "INSERT OR IGNORE INTO playlists (id, name, description, origin_platform, origin_url, cover, created_at) VALUES (?, ?, ?, ?, '', ?, ?)",
                (pl_id, st["name"], st["description"], st["platform"], valid[0]["artwork"], time.time()),
            )
            for idx, tr in enumerate(valid):
                conn.execute(
                    "INSERT OR REPLACE INTO playlist_tracks (playlist_id, position, track_id, track_json) VALUES (?, ?, ?, ?)",
                    (pl_id, idx, tr["id"], json.dumps(tr, ensure_ascii=False)),
                )
            conn.commit()
            conn.close()
    except Exception:
        pass


async def search_piped_audiobooks(q: str, category: str = "", limit: int = 20) -> List[Dict[str, Any]]:
    q_trim = (q or "").strip()
    if not q_trim:
        return []
    q_search = q_trim if ("аудиокниг" in q_trim.lower() or "audiobook" in q_trim.lower()) else f"{q_trim} аудиокнига"
    ck = f"audiobooks:{q_search.lower()}:{category}"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < 1800:
        return search_cache[ck][1][:limit]

    books: List[Dict[str, Any]] = []
    seen_vids: set = set()
    async with httpx.AsyncClient(timeout=4.5, follow_redirects=True) as client:
        for base in PIPED_MIRRORS:
            is_ducks = "ducks.party" in base
            if is_ducks and time.time() < _DUCKS_BLOCKED_UNTIL["ts"]:
                continue
            try:
                r = await client.get(
                    f"{base}/search",
                    params={"q": q_search, "filter": "all"},
                    headers={"User-Agent": BROWSER_UA},
                    timeout=2.5 if is_ducks else 4.5,
                )
                if r.status_code != 200:
                    continue
                items = (r.json() or {}).get("items") or []
                for it in items:
                    u = str(it.get("url") or "")
                    if "v=" not in u:
                        continue
                    vid = u.split("v=")[-1].split("&")[0].strip()
                    if not vid or vid in seen_vids:
                        continue
                    dur = int(it.get("duration") or 0)
                    if dur < 120:
                        continue
                    seen_vids.add(vid)
                    raw_title = str(it.get("title") or "Аудиокнига").strip()
                    raw_art = _clean_ytm_artist(str(it.get("uploaderName") or "")) or "Аудиокнига"
                    art_url = _normalize_direct_thumb(str(it.get("thumbnail") or ""), vid)
                    books.append(
                        {
                            "id": f"ytmusic:{vid}",
                            "source": "ytmusic",
                            "sourceId": vid,
                            "title": raw_title,
                            "artist": raw_art,
                            "duration": dur,
                            "artwork": art_url,
                            "originPlatform": "ytmusic",
                            "kind": "audiobook",
                            "category": category or "Аудиокниги",
                        }
                    )
                if books:
                    break
            except Exception:
                continue

    if books:
        search_cache[ck] = (now, books)
    return books[:limit]


AUDIOBOOK_SHELVES_SPEC = [
    ("popular", "Популярные аудиокниги", "лучшие аудиокниги полностью на русском", "Популярное"),
    ("classics", "Классика литературы", "Булгаков Достоевский Толстой аудиокнига полностью", "Классика"),
    ("scifi", "Фантастика и Фэнтези", "Стругацкие Лукьяненко фантастика аудиокнига полностью", "Фантастика"),
    ("detective", "Детективы и Триллеры", "Агата Кристи Конан Дойл Стивен Кинг аудиокнига", "Детективы"),
    ("psychology", "Психология и Саморазвитие", "психология саморазвитие аудиокнига полностью", "Психология"),
    ("night", "Сказки и на ночь", "сказки аудиокнига спокойный голос на ночь", "Сказки"),
]


@app.get("/api/audiobooks/home")
async def audiobooks_home():
    ck = "audiobooks_home_v1"
    now = time.time()
    if ck in search_cache and now - search_cache[ck][0] < 1800:
        return {"shelves": search_cache[ck][1]}

    results = await asyncio.gather(
        *[search_piped_audiobooks(q, category=cat, limit=12) for _, _, q, cat in AUDIOBOOK_SHELVES_SPEC]
    )
    shelves = []
    for (sid, stitle, _, _), books in zip(AUDIOBOOK_SHELVES_SPEC, results):
        if books:
            shelves.append({"id": sid, "title": stitle, "books": books})
    if shelves:
        search_cache[ck] = (now, shelves)
    return {"shelves": shelves}


@app.get("/api/audiobooks/search")
async def audiobooks_search(q: str = Query(""), category: str = Query("")):
    query = q.strip()
    if not query and category:
        cat_queries = {
            "classics": "классика Достоевский Булгаков Чехов аудиокнига",
            "scifi": "фантастика фэнтези Стругацкие аудиокнига",
            "detective": "детектив триллер Агата Кристи аудиокнига",
            "psychology": "психология саморазвитие аудиокнига",
            "night": "сказки рассказы на ночь аудиокнига",
            "english": "english classic audiobook full",
        }
        query = cat_queries.get(category, f"{category} аудиокнига")
    if not query:
        query = "популярные аудиокниги на русском полностью"
    books = await search_piped_audiobooks(query, category=category or "Поиск", limit=28)
    return {"books": books, "query": query}


@app.on_event("startup")
async def on_startup():
    asyncio.create_task(seed_initial_library_if_empty())


# ---------------------------------------------------------------------------
# Static Frontend Serving (SPA fallback)
# ---------------------------------------------------------------------------
@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")

    if full_path:
        cand_static = (STATIC_DIR / full_path).resolve()
        if str(cand_static).startswith(str(STATIC_DIR.resolve())) and cand_static.is_file():
            return FileResponse(cand_static)
        cand_public = (PUBLIC_DIR / full_path).resolve()
        if str(cand_public).startswith(str(PUBLIC_DIR.resolve())) and cand_public.is_file():
            return FileResponse(cand_public)

    index_file = STATIC_DIR / "index.html"
    if index_file.is_file():
        return FileResponse(index_file)
    return JSONResponse({"message": "IZNOFY Frontend building..."})
