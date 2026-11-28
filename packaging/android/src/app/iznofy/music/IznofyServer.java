package app.iznofy.music;

import android.content.Context;
import android.content.res.AssetManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class IznofyServer implements Runnable {
    private static IznofyServer instance;
    private static final String APP_VERSION = "7.5.1";
    private static final String GITHUB_REPO = "iznorabotyaga-debug/iznofy";
    private static final String UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    private JSONObject updateCache = null;
    private long updateCacheAt = 0L;

    private final Context appCtx;
    private int port;
    private ServerSocket serverSocket;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private final Object libLock = new Object();
    private JSONObject libState = new JSONObject();

    private final Map<String, JSONObject> streamCache = Collections.synchronizedMap(new HashMap<String, JSONObject>());
    private final Map<String, JSONArray> searchCache = Collections.synchronizedMap(new HashMap<String, JSONArray>());
    private final Map<String, JSONObject> lyricsCache = Collections.synchronizedMap(new HashMap<String, JSONObject>());
    private final Map<String, byte[]> imgCache = Collections.synchronizedMap(new LinkedHashMap<String, byte[]>(128, 0.75f, true));
    private final Map<String, byte[]> ramAudio = Collections.synchronizedMap(new LinkedHashMap<String, byte[]>(4, 0.75f, true));
    private final Map<String, Mp3Download> mp3Dls = Collections.synchronizedMap(new HashMap<String, Mp3Download>());
    private JSONObject curatedLyricsJson = null;

    private static final Pattern RE_HP_ITEM = Pattern.compile("(?s)<li class=\"track\"[^>]*>(.*?)</li>");
    private static final Pattern RE_HP_TITLE = Pattern.compile("(?s)class=\"track__title\"[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>");
    private static final Pattern RE_HP_ARTIST = Pattern.compile("(?s)class=\"track__artist\"[^>]*>(.*?)</a>");
    private static final Pattern RE_HP_DUR = Pattern.compile("class=\"track__duration\"[^>]*>(\\d+:\\d+)</span>");
    private static final Pattern RE_HP_COVER = Pattern.compile("<img src=\"([^\"]+)\"");
    private static final Pattern RE_TAGS = Pattern.compile("<[^>]+>");
    private static final Pattern RE_DL_MP3 = Pattern.compile("href=\"(https://[^\"]+/downloadm/[^\"]+\\.mp3[^\"]*)\"");
    private static final Pattern RE_DL_DUR = Pattern.compile("[?&]d=(\\d+)");
    private static final Pattern RE_LRC = Pattern.compile("\\[(\\d{1,3}):(\\d{2})(?:[.:](\\d{1,3}))?\\]");
    private static final Pattern RE_CREDITS = Pattern.compile("(?i)(作词|作曲|编曲|制作人|混音|母带|出品|录音|OP\\s*[:：]|SP\\s*[:：])");
    private static final Pattern RE_YT_VID = Pattern.compile("^[a-zA-Z0-9_-]{11}$");
    private static final Pattern RE_EPS_AK = Pattern.compile("apiKey\\s*=\\s*['\"]([^'\"]+)['\"]");
    private static final Pattern RE_CLEAN_ARTIST = Pattern.compile("(?i)\\s*(?:-\\s*topic|-\\s*тема|vevo|official\\s*artist\\s*channel|official\\s*channel|official)\\s*$");
    private static final Pattern RE_CLEAN_TITLE = Pattern.compile("(?i)\\s*[\\(\\[](?:official\\s*(?:music\\s*)?(?:video|audio|lyric\\s*video|visualizer)|music\\s*video|lyric\\s*video|lyrics|visualizer|hd|hq|4k|1080p)[\\)\\]]");
    private static final Pattern RE_MAIL_AUDIO = Pattern.compile("(?s)<div\\s+data-audio-title=\"([^\"]+)\"\\s+data-audio-src=\"([^\"]+)\"[^>]*?>.*?class=\"eventContent__audio-author\">([^<]+)<.*?class=\"eventContent__audio-dur\">(\\d+:\\d+)<");
    private static final Pattern RE_MAIL_MD5 = Pattern.compile("/file/([a-f0-9]{16,40})\\.mp3");
    private static final Pattern RE_LMUSIC_CARD = Pattern.compile("(?s)<div class=\"c-card-mp3[^\"]*\"[^>]*data-mp3_id=\"(\\d+)\"[^>]*data-artist_name=\"([^\"]*)\"[^>]*data-song_name=\"([^\"]*)\"[^>]*data-cover_url=\"([^\"]*)\"[^>]*>.*?class=\"c-card-mp3__duration[^\"]*\">\\s*(\\d+:\\d+)\\s*</div>");
    private static final String[] PIPED_MIRRORS = new String[]{
            "https://api.piped.private.coffee",
            "https://pipedapi.ducks.party"
    };
    private volatile long ducksBlockedUntil = 0L;
    private volatile long epsilonBlockedUntil = 0L;
    private String cachedEpsilonKey = "";
    private long cachedEpsilonExp = 0L;

    public static synchronized IznofyServer ensureRunning(Context ctx, int preferredPort) {
        if (instance != null) {
            return instance;
        }
        instance = new IznofyServer(ctx, preferredPort);
        instance.startServer();
        return instance;
    }

    private IznofyServer(Context ctx, int preferredPort) {
        this.appCtx = ctx;
        this.port = preferredPort;
        loadLibrary();
    }

    public int getPort() {
        return port;
    }

    private void startServer() {
        try {
            serverSocket = new ServerSocket(port, 64, InetAddress.getByName("127.0.0.1"));
        } catch (Exception e) {
            try {
                serverSocket = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
                port = serverSocket.getLocalPort();
            } catch (Exception ignored) {
            }
        }
        Thread t = new Thread(this, "iznofy-http");
        t.setDaemon(true);
        t.start();
    }

    @Override
    public void run() {
        while (serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket client = serverSocket.accept();
                pool.execute(new ClientTask(this, client));
            } catch (Exception ignored) {
            }
        }
    }

    private File getLibFile() {
        return new File(appCtx.getFilesDir(), "library_v4.json");
    }

    private void loadLibrary() {
        synchronized (libLock) {
            try {
                File f = getLibFile();
                if (f.exists()) {
                    byte[] raw = readAll(new FileInputStream(f), 2097152);
                    libState = new JSONObject(new String(raw, StandardCharsets.UTF_8));
                    if (libState.optJSONArray("playlists") != null && libState.optJSONArray("playlists").length() > 0) {
                        return;
                    }
                }
            } catch (Exception ignored) {
            }
            try {
                libState = new JSONObject();
                libState.put("playlists", new JSONArray());
                libState.put("liked", new JSONArray());
                libState.put("history", new JSONArray());
            } catch (Exception ignored) {
            }
        }
    }

    private void saveLibraryLocked() {
        try {
            JSONArray pls = libState.optJSONArray("playlists");
            if (pls != null) {
                for (int i = 0; i < pls.length(); i++) {
                    JSONObject p = pls.optJSONObject(i);
                    if (p != null) {
                        JSONArray trs = p.optJSONArray("tracks");
                        p.put("trackCount", trs != null ? trs.length() : 0);
                    }
                }
            }
            FileOutputStream fos = new FileOutputStream(getLibFile());
            fos.write(libState.toString().getBytes(StandardCharsets.UTF_8));
            fos.close();
        } catch (Exception ignored) {
        }
    }

    private String httpFetchUtf8(String urlStr, String referer, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8");
            if (referer != null && !referer.isEmpty()) {
                conn.setRequestProperty("Referer", referer);
                conn.setRequestProperty("X-Retpath-Y", referer);
            }
            if (conn.getResponseCode() == 200) {
                return new String(readAll(conn.getInputStream(), 6291456), StandardCharsets.UTF_8);
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return "";
    }

    private JSONArray buildPresetTracks(String[][] pairs) throws Exception {
        JSONArray arr = new JSONArray();
        for (int i = 0; i < pairs.length; i++) {
            JSONObject o = new JSONObject();
            o.put("artist", pairs[i][0]);
            o.put("title", pairs[i][1]);
            arr.put(o);
        }
        return arr;
    }

    private JSONArray parseRawTracklistJava(String rawText) throws Exception {
        JSONArray out = new JSONArray();
        if (rawText == null || rawText.trim().isEmpty()) return out;
        List<String> pending = new ArrayList<String>();
        Pattern leadNum = Pattern.compile("^\\s*#?\\d+[\\.\\)\\-:]?\\s+");
        Pattern durOnly = Pattern.compile("^\\(?(\\d{1,2}):(\\d{2})\\)?$");
        Pattern durTrail = Pattern.compile("\\s*[\\(\\[]?\\d{1,2}:\\d{2}[\\)\\]]?\\s*$");
        String[] seps = new String[]{" — ", " – ", " - ", "\t"};

        String[] lines = rawText.split("\\r?\\n");
        for (int idx = 0; idx < lines.length; idx++) {
            String s = lines[idx].trim();
            if (s.isEmpty()) continue;
            if (s.startsWith("#EXTINF:")) {
                int cPos = s.indexOf(',');
                if (cPos >= 0) s = s.substring(cPos + 1).trim();
            } else if (s.startsWith("#") || s.startsWith("http://") || s.startsWith("https://")) {
                continue;
            }
            s = leadNum.matcher(s).replaceFirst("").trim();
            Matcher dm = durOnly.matcher(s);
            if (dm.matches()) {
                int dur = Integer.parseInt(dm.group(1)) * 60 + Integer.parseInt(dm.group(2));
                if (pending.size() >= 2) {
                    JSONObject item = new JSONObject();
                    item.put("title", pending.get(pending.size() - 2));
                    item.put("artist", pending.get(pending.size() - 1));
                    item.put("duration", dur);
                    out.put(item);
                } else if (pending.size() == 1) {
                    JSONObject item = new JSONObject();
                    item.put("title", pending.get(0));
                    item.put("artist", "");
                    item.put("duration", dur);
                    out.put(item);
                }
                pending.clear();
                continue;
            }
            s = durTrail.matcher(s).replaceFirst("").trim();
            String low = s.toLowerCase(Locale.ROOT);
            if (s.isEmpty() || low.equals("слушать") || low.equals("поделиться") || low.equals("яндекс музыка")
                    || low.equals("плейлист") || low.equals("моя волна") || low.equals("трек") || low.equals("e")) {
                continue;
            }
            boolean matched = false;
            for (int k = 0; k < seps.length; k++) {
                int p = s.indexOf(seps[k]);
                if (p > 0) {
                    JSONObject item = new JSONObject();
                    item.put("artist", s.substring(0, p).trim());
                    item.put("title", s.substring(p + seps[k].length()).trim());
                    out.put(item);
                    pending.clear();
                    matched = true;
                    break;
                }
            }
            if (!matched) pending.add(s);
            if (out.length() >= 1488) break;
        }
        for (int i = 0; i < pending.size() && out.length() < 1488; i++) {
            String lf = pending.get(i);
            if (lf.length() > 2) {
                JSONObject item = new JSONObject();
                item.put("artist", "");
                item.put("title", lf);
                out.put(item);
            }
        }
        return out;
    }

    private JSONObject extractImportPlaylist(JSONObject req, int[] statusOut) throws Exception {
        String uTrim = req.optString("url", "").trim();
        String p = req.optString("platform", "").trim().toLowerCase(Locale.ROOT);
        String rawText = req.optString("rawText", "");
        String custom = req.optString("customName", "").trim();
        statusOut[0] = 200;

        // Built-in quick presets
        if (uTrim.startsWith("preset://")) {
            String pName = "Подборка IZNOFY";
            String pPlat = "yandex";
            String[][] pairs;
            if (uTrim.contains("phonk")) {
                pName = "Phonk & Drift База";
                pPlat = "ytmusic";
                pairs = new String[][]{
                        {"DVRST", "Close Eyes"}, {"KORDHELL", "MURDER IN MY MIND"},
                        {"INTERWORLD", "METAMORPHOSIS"}, {"Hensonn", "Sahara"},
                        {"PlayaPhonk", "Phonky Town"}, {"SHADXWBXRN", "PRINCE OF DARKNESS"},
                        {"ZXKAI", "NO BATIDÃO (Slowed)"}, {"Ghostface Playa", "Why Not"}
                };
            } else if (uTrim.contains("spotify")) {
                pName = "Spotify • Midnight Drive";
                pPlat = "spotify";
                pairs = new String[][]{
                        {"Kavinsky", "Nightcall"}, {"M83", "Midnight City"},
                        {"The Weeknd", "Starboy"}, {"Mareux", "The Perfect Girl"},
                        {"Mr.Kitty", "After Dark"}, {"MGMT", "Little Dark Age"}
                };
            } else if (uTrim.contains("ytm")) {
                pName = "Суперхиты YT Music 2026";
                pPlat = "ytmusic";
                pairs = new String[][]{
                        {"The Weeknd", "Blinding Lights"}, {"Vanant", "Сверхъестественное"},
                        {"Billie Eilish", "BIRDS OF A FEATHER"}, {"Arctic Monkeys", "505"},
                        {"Daft Punk", "Instant Crush"}, {"Lana Del Rey", "Summertime Sadness"}
                };
            } else {
                pName = "Моя Волна • Русские Хиты";
                pPlat = "yandex";
                pairs = new String[][]{
                        {"Vanant", "Сверхъестественное"}, {"Три дня дождя", "Отпускай"},
                        {"Кино", "Группа крови"}, {"Молчат Дома", "Судно (Борис Рыжий)"},
                        {"Miyagi & Эндшпиль", "Silhouette"}, {"Баста", "На заре"},
                        {"Король и Шут", "Кукла колдуна"}, {"DVRST", "Close Eyes"}
                };
            }
            JSONArray trs = buildPresetTracks(pairs);
            JSONObject res = new JSONObject();
            res.put("name", custom.isEmpty() ? pName : custom);
            res.put("description", "Импортировано треков: " + trs.length());
            res.put("platform", pPlat);
            res.put("originUrl", uTrim);
            res.put("cover", "");
            res.put("tracks", trs);
            return res;
        }

        if (p.isEmpty()) {
            String uLow = uTrim.toLowerCase(Locale.ROOT);
            if (uLow.contains("spotify")) p = "spotify";
            else if (uLow.contains("yandex")) p = "yandex";
            else if (uLow.contains("youtube") || uLow.contains("youtu.be")) p = "ytmusic";
            else p = !rawText.trim().isEmpty() ? "yandex" : "ytmusic";
        }

        if (!rawText.trim().isEmpty()) {
            JSONArray parsed = parseRawTracklistJava(rawText);
            if (parsed.length() == 0) {
                statusOut[0] = 400;
                JSONObject err = new JSONObject();
                err.put("detail", "Не удалось распознать список треков во вставленном тексте");
                return err;
            }
            JSONObject res = new JSONObject();
            res.put("name", !custom.isEmpty() ? custom : (p.equals("yandex") ? "Плейлист Яндекс Музыки" : "Импортированный плейлист"));
            res.put("description", "Импортировано треков: " + parsed.length());
            res.put("platform", p);
            res.put("originUrl", uTrim);
            res.put("cover", "");
            res.put("tracks", parsed);
            return res;
        }

        // 1. Spotify via embed __NEXT_DATA__
        if (p.equals("spotify")) {
            Matcher sm = Pattern.compile("(playlist|album|track)[/:]([a-zA-Z0-9]+)").matcher(uTrim);
            if (!sm.find()) {
                statusOut[0] = 400;
                JSONObject err = new JSONObject();
                err.put("detail", "Некорректная ссылка Spotify. Пример: https://open.spotify.com/playlist/...");
                return err;
            }
            String kind = sm.group(1);
            String spId = sm.group(2);
            String plTitle = "Spotify Плейлист";
            String coverUrl = "";
            String oeTxt = httpFetchUtf8("https://open.spotify.com/oembed?url=https://open.spotify.com/" + kind + "/" + spId, "", 6000);
            if (!oeTxt.isEmpty() && oeTxt.trim().startsWith("{")) {
                JSONObject oe = new JSONObject(oeTxt);
                plTitle = oe.optString("title", plTitle);
                coverUrl = oe.optString("thumbnail_url", "");
            }
            JSONArray items = new JSONArray();
            String emHtml = httpFetchUtf8("https://open.spotify.com/embed/" + kind + "/" + spId, "", 8000);
            Matcher nm = Pattern.compile("<script id=\"__NEXT_DATA__\"[^>]*>(.*?)</script>", Pattern.DOTALL).matcher(emHtml);
            if (nm.find()) {
                JSONObject nd = new JSONObject(nm.group(1));
                JSONObject ent = nd.optJSONObject("props");
                if (ent != null) ent = ent.optJSONObject("pageProps");
                if (ent != null) ent = ent.optJSONObject("state");
                if (ent != null) ent = ent.optJSONObject("data");
                if (ent != null) ent = ent.optJSONObject("entity");
                if (ent != null) {
                    String eName = ent.optString("name", ent.optString("title", ""));
                    if (!eName.isEmpty()) plTitle = eName;
                    if (kind.equals("track")) {
                        JSONObject it = new JSONObject();
                        it.put("title", plTitle);
                        it.put("artist", ent.optString("subtitle", "").replace('\u00a0', ' '));
                        it.put("duration", ent.optInt("duration", 180000) / 1000);
                        it.put("artwork", coverUrl);
                        items.put(it);
                    } else {
                        JSONArray tl = ent.optJSONArray("trackList");
                        if (tl != null) {
                            for (int i = 0; i < tl.length() && i < 1488; i++) {
                                JSONObject t = tl.getJSONObject(i);
                                JSONObject it = new JSONObject();
                                it.put("title", t.optString("title", "Track"));
                                it.put("artist", t.optString("subtitle", "").replace('\u00a0', ' '));
                                it.put("duration", t.optInt("duration", 180000) / 1000);
                                it.put("artwork", coverUrl);
                                items.put(it);
                            }
                        }
                    }
                }
            }
            if (items.length() == 0) {
                statusOut[0] = 502;
                JSONObject err = new JSONObject();
                err.put("detail", "Не удалось загрузить треклист Spotify (проверьте публичность плейлиста)");
                return err;
            }
            JSONObject res = new JSONObject();
            res.put("name", custom.isEmpty() ? plTitle : custom);
            res.put("description", "Перенесено из Spotify • " + items.length() + " треков");
            res.put("platform", "spotify");
            res.put("originUrl", uTrim);
            res.put("cover", coverUrl);
            res.put("tracks", items);
            return res;
        }

        // 2. Яндекс Музыка
        if (p.equals("yandex")) {
            JSONArray items = new JSONArray();
            String plTitle = "Плейлист Яндекс Музыки";
            String coverUrl = "";
            Matcher mUser = Pattern.compile("users/([^/?#]+)/playlists/(\\d+)").matcher(uTrim);
            Matcher mUuid = Pattern.compile("playlists/([a-zA-Z0-9._:-]+)").matcher(uTrim);
            Matcher mAlb = Pattern.compile("album/(\\d+)").matcher(uTrim);

            if (mUser.find()) {
                String hTxt = httpFetchUtf8("https://music.yandex.ru/handlers/playlist.jsx?owner=" + URLEncoder.encode(mUser.group(1), "UTF-8") + "&kinds=" + mUser.group(2) + "&light=false", uTrim, 7000);
                if (!hTxt.isEmpty() && hTxt.trim().startsWith("{")) {
                    JSONObject plObj = new JSONObject(hTxt).optJSONObject("playlist");
                    if (plObj != null) {
                        plTitle = plObj.optString("title", plTitle);
                        JSONArray trs = plObj.optJSONArray("tracks");
                        if (trs != null) {
                            for (int i = 0; i < trs.length() && items.length() < 1488; i++) {
                                JSONObject tr = trs.optJSONObject(i);
                                if (tr == null) continue;
                                StringBuilder arts = new StringBuilder();
                                JSONArray aArr = tr.optJSONArray("artists");
                                if (aArr != null) {
                                    for (int j = 0; j < aArr.length(); j++) {
                                        if (arts.length() > 0) arts.append(", ");
                                        arts.append(aArr.getJSONObject(j).optString("name", ""));
                                    }
                                }
                                String cov = tr.optString("coverUri", "").replace("%%", "400x400");
                                if (!cov.isEmpty()) cov = "https://" + cov;
                                if (coverUrl.isEmpty() && !cov.isEmpty()) coverUrl = cov;
                                JSONObject it = new JSONObject();
                                it.put("title", tr.optString("title", "Трек"));
                                it.put("artist", arts.toString());
                                it.put("duration", tr.optInt("durationMs", 180000) / 1000);
                                it.put("artwork", cov);
                                items.put(it);
                            }
                        }
                    }
                }
            }
            if (items.length() == 0 && mAlb.find()) {
                String aTxt = httpFetchUtf8("https://music.yandex.ru/handlers/album.jsx?album=" + mAlb.group(1) + "&light=false", uTrim, 7000);
                if (!aTxt.isEmpty() && aTxt.trim().startsWith("{")) {
                    JSONObject aj = new JSONObject(aTxt);
                    plTitle = aj.optString("title", "Альбом Яндекс Музыки");
                    JSONArray vols = aj.optJSONArray("volumes");
                    if (vols != null) {
                        for (int v = 0; v < vols.length(); v++) {
                            JSONArray vol = vols.optJSONArray(v);
                            if (vol == null) continue;
                            for (int i = 0; i < vol.length() && items.length() < 1488; i++) {
                                JSONObject tr = vol.optJSONObject(i);
                                if (tr == null) continue;
                                StringBuilder arts = new StringBuilder();
                                JSONArray aArr = tr.optJSONArray("artists");
                                if (aArr != null) {
                                    for (int j = 0; j < aArr.length(); j++) {
                                        if (arts.length() > 0) arts.append(", ");
                                        arts.append(aArr.getJSONObject(j).optString("name", ""));
                                    }
                                }
                                JSONObject it = new JSONObject();
                                it.put("title", tr.optString("title", "Трек"));
                                it.put("artist", arts.toString());
                                it.put("duration", tr.optInt("durationMs", 180000) / 1000);
                                items.put(it);
                            }
                        }
                    }
                }
            }
            if (items.length() == 0 && mUuid.find()) {
                String uid = URLEncoder.encode(mUuid.group(1), "UTF-8");
                String[] apis = new String[]{
                        "https://api.music.yandex.net/playlist/" + uid,
                        "https://api.music.yandex.by/playlist/" + uid
                };
                for (int k = 0; k < apis.length && items.length() == 0; k++) {
                    String uTxt = httpFetchUtf8(apis[k], uTrim, 7000);
                    if (!uTxt.isEmpty() && uTxt.trim().startsWith("{")) {
                        JSONObject rObj = new JSONObject(uTxt).optJSONObject("result");
                        if (rObj != null) {
                            plTitle = rObj.optString("title", plTitle);
                            JSONArray trs = rObj.optJSONArray("tracks");
                            if (trs != null) {
                                for (int i = 0; i < trs.length() && items.length() < 1488; i++) {
                                    JSONObject rawItem = trs.optJSONObject(i);
                                    if (rawItem == null) continue;
                                    JSONObject tr = rawItem.optJSONObject("track") != null ? rawItem.optJSONObject("track") : rawItem;
                                    StringBuilder arts = new StringBuilder();
                                    JSONArray aArr = tr.optJSONArray("artists");
                                    if (aArr != null) {
                                        for (int j = 0; j < aArr.length(); j++) {
                                            if (arts.length() > 0) arts.append(", ");
                                            arts.append(aArr.getJSONObject(j).optString("name", ""));
                                        }
                                    }
                                    JSONObject it = new JSONObject();
                                    it.put("title", tr.optString("title", "Трек"));
                                    it.put("artist", arts.toString());
                                    it.put("duration", tr.optInt("durationMs", 180000) / 1000);
                                    items.put(it);
                                }
                            }
                        }
                    }
                }
            }
            if (items.length() == 0) {
                JSONObject assist = new JSONObject();
                assist.put("needsPasteAssist", true);
                assist.put("platform", "yandex");
                assist.put("originUrl", uTrim);
                assist.put("message", "Откройте плейлист Яндекс Музыки в браузере, выделите страницу (или список «Исполнитель — Трек») и вставьте текст ниже — парсер IZNOFY мгновенно извлечёт все треки!");
                return assist;
            }
            JSONObject res = new JSONObject();
            res.put("name", custom.isEmpty() ? plTitle : custom);
            res.put("description", "Перенесено из Яндекс Музыки • " + items.length() + " треков");
            res.put("platform", "yandex");
            res.put("originUrl", uTrim);
            res.put("cover", coverUrl);
            res.put("tracks", items);
            return res;
        }

        // 3. YouTube Music / YouTube via RU-unblocked inv.nadeko.net API
        String listId = uTrim;
        Matcher lm = Pattern.compile("[?&]list=([a-zA-Z0-9_-]+)").matcher(uTrim);
        if (lm.find()) listId = lm.group(1);
        else {
            Matcher bm = Pattern.compile("(VL[a-zA-Z0-9_-]+|PL[a-zA-Z0-9_-]+|OLAK5uy_[a-zA-Z0-9_-]+|RDCLAK5uy_[a-zA-Z0-9_-]+)").matcher(uTrim);
            if (bm.find()) listId = bm.group(1);
        }
        String cleanId = listId.startsWith("VL") ? listId.substring(2) : listId;
        JSONArray ytItems = new JSONArray();
        String plTitle = "YT Music Плейлист";
        if (!cleanId.isEmpty() && !cleanId.contains("/")) {
            String invTxt = httpFetchUtf8("https://inv.nadeko.net/api/v1/playlists/" + URLEncoder.encode(cleanId, "UTF-8"), "", 8000);
            if (!invTxt.isEmpty() && invTxt.trim().startsWith("{")) {
                JSONObject inv = new JSONObject(invTxt);
                plTitle = inv.optString("title", plTitle);
                JSONArray vids = inv.optJSONArray("videos");
                if (vids != null) {
                    for (int i = 0; i < vids.length() && ytItems.length() < 1488; i++) {
                        JSONObject v = vids.optJSONObject(i);
                        if (v == null) continue;
                        String vid = v.optString("videoId", "");
                        if (vid.isEmpty()) continue;
                        String author = v.optString("author", "YT Music").replaceAll("\\s*-\\s*Topic$", "").trim();
                        int dur = v.optInt("lengthSeconds", 180);
                        if (dur <= 0) dur = 180;
                        JSONObject it = new JSONObject();
                        it.put("id", "ytmusic:" + vid);
                        it.put("title", v.optString("title", "Track"));
                        it.put("artist", author);
                        it.put("duration", dur);
                        it.put("artwork", "https://inv.nadeko.net/vi/" + vid + "/hqdefault.jpg");
                        it.put("source", "ytmusic");
                        it.put("sourceId", vid);
                        ytItems.put(it);
                    }
                }
            }
        }
        if (ytItems.length() == 0) {
            statusOut[0] = 400;
            JSONObject err = new JSONObject();
            err.put("detail", "Не удалось загрузить плейлист YT Music — проверьте ссылку или вставьте текстовый список треков");
            return err;
        }
        JSONObject res = new JSONObject();
        res.put("name", custom.isEmpty() ? plTitle : custom);
        res.put("description", "Перенесено из YT Music • " + ytItems.length() + " треков");
        res.put("platform", "ytmusic");
        res.put("originUrl", uTrim);
        res.put("cover", ytItems.getJSONObject(0).optString("artwork", ""));
        res.put("tracks", ytItems);
        return res;
    }

    private JSONObject commitImportPlaylist(JSONObject req, int[] statusOut) throws Exception {
        String name = req.optString("name", "Импортированный плейлист").trim();
        if (name.isEmpty()) name = "Импортированный плейлист";
        String desc = req.optString("description", "");
        String platform = req.optString("platform", "iznofy");
        String originUrl = req.optString("originUrl", "");
        String cover = req.optString("cover", "");
        JSONArray inTracks = req.optJSONArray("tracks");
        if (inTracks == null || inTracks.length() == 0) {
            statusOut[0] = 400;
            JSONObject err = new JSONObject();
            err.put("detail", "Список треков пуст");
            return err;
        }
        final int totalInput = Math.min(inTracks.length(), 1488);
        final JSONObject[] resolvedArr = new JSONObject[totalInput];
        final String[] srcTagArr = new String[totalInput];
        final java.util.concurrent.Semaphore sem = new java.util.concurrent.Semaphore(12);
        final CountDownLatch latch = new CountDownLatch(totalInput);

        for (int i = 0; i < totalInput; i++) {
            final int idx = i;
            final JSONObject raw = inTracks.optJSONObject(i);
            pool.execute(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (raw == null) return;
                        String rSrc = raw.optString("source", "");
                        String rSid = raw.optString("sourceId", "");
                        if (!rSrc.isEmpty() && !rSid.isEmpty()) {
                            JSONObject tr = new JSONObject();
                            tr.put("id", !raw.optString("id", "").isEmpty() ? raw.optString("id") : (rSrc + ":" + rSid));
                            tr.put("source", rSrc);
                            tr.put("sourceId", rSid);
                            tr.put("title", raw.optString("title", "Track"));
                            tr.put("artist", raw.optString("artist", ""));
                            tr.put("duration", raw.optInt("duration", 180));
                            tr.put("artwork", raw.optString("artwork", ""));
                            resolvedArr[idx] = tr;
                            srcTagArr[idx] = "yt";
                            return;
                        }
                        String ti = raw.optString("title", "").trim();
                        String ar = raw.optString("artist", "").trim();
                        String q = (ar + " - " + ti).replaceAll("^\\s*-\\s*|\\s*-\\s*$", "").trim();
                        if (q.isEmpty()) return;

                        sem.acquire();
                        try {
                            JSONArray yf = searchPipedYTMusic(q, "music_songs", "").optJSONArray("tracks");
                            if (yf != null && yf.length() > 0) {
                                JSONObject tr = new JSONObject(yf.getJSONObject(0).toString());
                                if (tr.optString("artwork", "").isEmpty() && !raw.optString("artwork", "").isEmpty()) {
                                    tr.put("artwork", raw.optString("artwork"));
                                }
                                resolvedArr[idx] = tr;
                                srcTagArr[idx] = "yt";
                                return;
                            }
                            JSONArray hf = searchHotplayerRU((ar + " " + ti).trim(), "soundcloud", 1, ar, ti);
                            if (hf.length() > 0) {
                                JSONObject tr = new JSONObject(hf.getJSONObject(0).toString());
                                resolvedArr[idx] = tr;
                                srcTagArr[idx] = "sc";
                            }
                        } finally {
                            sem.release();
                        }
                    } catch (Exception ignored) {
                    } finally {
                        latch.countDown();
                    }
                }
            });
        }
        latch.await(180, TimeUnit.SECONDS);

        JSONArray valid = new JSONArray();
        int ytCnt = 0;
        int scCnt = 0;
        int auCnt = 0;
        for (int i = 0; i < totalInput; i++) {
            if (resolvedArr[i] != null) {
                valid.put(resolvedArr[i]);
                if ("sc".equals(srcTagArr[i])) scCnt++;
                else ytCnt++;
            }
        }

        if (valid.length() == 0) {
            statusOut[0] = 404;
            JSONObject err = new JSONObject();
            err.put("detail", "Ни один трек из плейлиста не удалось сопоставить");
            return err;
        }
        if (cover.isEmpty()) cover = valid.getJSONObject(0).optString("artwork", "");

        JSONObject pl = new JSONObject();
        pl.put("id", "pl_" + System.currentTimeMillis());
        pl.put("name", name);
        pl.put("description", desc);
        pl.put("originPlatform", platform);
        pl.put("originUrl", originUrl);
        pl.put("cover", cover);
        pl.put("createdAt", System.currentTimeMillis() / 1000.0);
        pl.put("trackCount", valid.length());
        pl.put("tracks", valid);

        synchronized (libLock) {
            JSONArray pls = libState.optJSONArray("playlists");
            JSONArray next = new JSONArray();
            next.put(pl);
            if (pls != null) {
                for (int i = 0; i < pls.length(); i++) next.put(pls.getJSONObject(i));
            }
            libState.put("playlists", next);
            saveLibraryLocked();
        }

        JSONObject stats = new JSONObject();
        stats.put("ytmusic", ytCnt);
        stats.put("soundcloud", scCnt);
        stats.put("audius", auCnt);

        statusOut[0] = 200;
        JSONObject out = new JSONObject();
        out.put("playlist", pl);
        out.put("stats", stats);
        out.put("totalInput", totalInput);
        out.put("totalMatched", valid.length());
        return out;
    }

    private static byte[] readAll(InputStream in, int maxBytes) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) != -1) {
            if (bos.size() + n > maxBytes) {
                bos.write(buf, 0, Math.max(0, maxBytes - bos.size()));
                break;
            }
            bos.write(buf, 0, n);
        }
        in.close();
        return bos.toByteArray();
    }

    private static String unescapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&#039;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&nbsp;", " ");
    }

    private Map<String, String> fetchITunesCovers(String query) {
        Map<String, String> out = new HashMap<String, String>();
        HttpURLConnection conn = null;
        try {
            String u = "https://itunes.apple.com/search?term=" + URLEncoder.encode(query, "UTF-8") + "&country=RU&entity=song&limit=12";
            conn = (HttpURLConnection) new URL(u).openConnection();
            conn.setConnectTimeout(2200);
            conn.setReadTimeout(2200);
            conn.setRequestProperty("User-Agent", UA);
            if (conn.getResponseCode() == 200) {
                String txt = new String(readAll(conn.getInputStream(), 262144), StandardCharsets.UTF_8);
                JSONArray arr = new JSONObject(txt).optJSONArray("results");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject it = arr.getJSONObject(i);
                        String art = it.optString("artworkUrl100", "");
                        if (!art.isEmpty()) {
                            String hd = art.replace("100x100bb", "500x500bb");
                            String k1 = it.optString("artistName", "").toLowerCase(Locale.ROOT).trim() + "::" + it.optString("trackName", "").toLowerCase(Locale.ROOT).trim();
                            String k2 = "::" + it.optString("trackName", "").toLowerCase(Locale.ROOT).trim();
                            if (!out.containsKey(k1)) out.put(k1, hd);
                            if (!out.containsKey(k2)) out.put(k2, hd);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return out;
    }

    private JSONArray searchHotplayerRU(String query, String sourceTag, int limit, String artistHint, String titleHint) {
        return searchHotplayerRUDur(query, sourceTag, limit, artistHint, titleHint, 0);
    }

    private JSONArray searchHotplayerRUDur(String query, String sourceTag, int limit, String artistHint, String titleHint, int expectedDur) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return new JSONArray();
        String ck = sourceTag + ":" + q.toLowerCase(Locale.ROOT) + ":" + limit + ":" + expectedDur;
        JSONArray cached = searchCache.get(ck);
        if (cached != null) return cached;

        Map<String, String> covers = fetchITunesCovers(q);
        HttpURLConnection conn = null;
        try {
            String u = "https://hotplayer.ru/?s=" + URLEncoder.encode(q, "UTF-8");
            conn = (HttpURLConnection) new URL(u).openConnection();
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Accept-Language", "ru-RU,ru;q=0.9");
            if (conn.getResponseCode() != 200) return new JSONArray();

            String html = new String(readAll(conn.getInputStream(), 786432), StandardCharsets.UTF_8);
            Matcher m = RE_HP_ITEM.matcher(html);
            List<JSONObject> list = new ArrayList<JSONObject>();
            String aq = artistHint == null ? "" : artistHint.toLowerCase(Locale.ROOT).trim();
            String tq = titleHint == null ? "" : titleHint.toLowerCase(Locale.ROOT).trim();
            String ql = q.toLowerCase(Locale.ROOT);
            String[] badWords = new String[]{"remix", "slowed", "reverb", "cover", "minus", "минус", "кавер", "ремикс", "рингтон", "ringtone", "отрывок", "snippet"};

            int idx = 0;
            while (m.find() && idx < 30) {
                idx++;
                String inner = m.group(1);
                Matcher tm = RE_HP_TITLE.matcher(inner);
                Matcher dm = RE_HP_DUR.matcher(inner);
                if (!tm.find() || !dm.find()) continue;

                String dlHref = unescapeHtml(tm.group(1));
                int dlPos = dlHref.indexOf("dl=");
                if (dlPos < 0) continue;
                String dlId = dlHref.substring(dlPos + 3);
                int amp = dlId.indexOf('&');
                if (amp >= 0) dlId = dlId.substring(0, amp);
                dlId = dlId.trim();
                if (dlId.isEmpty()) continue;

                String[] dp = dm.group(1).split(":");
                int dur = Integer.parseInt(dp[0]) * 60 + Integer.parseInt(dp[1]);
                if (dur < 3 || dur > 1800) continue;
                if (expectedDur >= 75 && dur <= 35) continue;

                String title = unescapeHtml(RE_TAGS.matcher(tm.group(2)).replaceAll("")).trim();
                String artist = "Исполнитель";
                Matcher am = RE_HP_ARTIST.matcher(inner);
                if (am.find()) {
                    String ac = unescapeHtml(RE_TAGS.matcher(am.group(1)).replaceAll("")).trim();
                    if (!ac.isEmpty()) artist = ac;
                }

                String al = artist.toLowerCase(Locale.ROOT);
                String tl = title.toLowerCase(Locale.ROOT);
                String coverRaw = covers.get(al + "::" + tl);
                if (coverRaw == null) coverRaw = covers.get("::" + tl);
                if (coverRaw == null) {
                    Matcher cm = RE_HP_COVER.matcher(inner);
                    if (cm.find()) coverRaw = unescapeHtml(cm.group(1));
                }

                int score = 65 - idx;
                if (!aq.isEmpty() && (al.contains(aq) || aq.contains(al))) score += 110;
                if (!tq.isEmpty() && tl.equals(tq)) score += 90;
                else if (!tq.isEmpty() && tl.contains(tq)) score += 45;
                if (expectedDur > 0) {
                    int diff = Math.abs(dur - expectedDur);
                    if (diff <= 8) score += 90;
                    else if (diff > 45) score -= 55;
                }
                for (String bw : badWords) {
                    if (tl.contains(bw) && !ql.contains(bw)) score -= 65;
                }

                String sid = "hp_" + dlId;
                JSONObject tr = new JSONObject();
                tr.put("id", sourceTag + ":" + sid);
                tr.put("source", sourceTag);
                tr.put("sourceId", sid);
                tr.put("title", title);
                tr.put("artist", artist);
                tr.put("duration", dur);
                tr.put("artwork", coverRaw != null && !coverRaw.isEmpty() ? "/api/img?url=" + URLEncoder.encode(coverRaw, "UTF-8") : "");
                tr.put("originPlatform", "iznofy");
                tr.put("_score", score);
                list.add(tr);
            }

            // Simple insertion sort by _score desc
            for (int i = 1; i < list.size(); i++) {
                JSONObject cur = list.get(i);
                int cs = cur.optInt("_score", 0);
                int j = i - 1;
                while (j >= 0 && list.get(j).optInt("_score", 0) < cs) {
                    list.set(j + 1, list.get(j));
                    j--;
                }
                list.set(j + 1, cur);
            }

            JSONArray out = new JSONArray();
            for (int i = 0; i < Math.min(limit, list.size()); i++) {
                JSONObject it = list.get(i);
                it.remove("_score");
                out.put(it);
            }
            if (out.length() > 0) searchCache.put(ck, out);
            return out;
        } catch (Exception e) {
            return new JSONArray();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String cleanYTMArtist(String raw) {
        if (raw == null) return "";
        String s = unescapeHtml(raw).trim();
        return RE_CLEAN_ARTIST.matcher(s).replaceAll("").trim();
    }

    private String cleanSearchTitle(String raw) {
        if (raw == null) return "";
        String s = unescapeHtml(raw).trim();
        String c = RE_CLEAN_TITLE.matcher(s).replaceAll("").trim();
        return c.isEmpty() ? s : c;
    }

    private String normalizeDirectThumb(String rawThumb, String vid) {
        String t = rawThumb == null ? "" : rawThumb.trim();
        if (!t.isEmpty()) {
            t = t.replace("=w120-h120", "=w544-h544").replace("piped-proxy.ducks.party", "proxy.piped.private.coffee");
            if ((t.contains("i.ytimg.com/vi/") || t.contains("img.youtube.com/vi/")) && vid != null && RE_YT_VID.matcher(vid).matches()) {
                return "https://inv.nadeko.net/vi/" + vid + "/hqdefault.jpg";
            }
            return t;
        }
        if (vid != null && RE_YT_VID.matcher(vid).matches()) {
            return "https://inv.nadeko.net/vi/" + vid + "/hqdefault.jpg";
        }
        return "";
    }

    private static String extractYtmRunsText(JSONObject obj) {
        if (obj == null) return "";
        if (obj.has("simpleText")) return obj.optString("simpleText", "");
        JSONArray runs = obj.optJSONArray("runs");
        if (runs == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < runs.length(); i++) {
            JSONObject r = runs.optJSONObject(i);
            if (r != null) sb.append(r.optString("text", ""));
        }
        return sb.toString();
    }

    private static int parseColonDuration(String s) {
        if (s == null || s.trim().isEmpty()) return 0;
        String[] parts = s.trim().split(":");
        try {
            if (parts.length == 2) {
                return Integer.parseInt(parts[0]) * 60 + Integer.parseInt(parts[1]);
            }
            if (parts.length == 3) {
                return Integer.parseInt(parts[0]) * 3600 + Integer.parseInt(parts[1]) * 60 + Integer.parseInt(parts[2]);
            }
        } catch (Exception ignored) {
        }
        return 0;
    }

    private JSONArray fetchYTMusicRadioJava(String vid, String reason) {
        JSONArray out = new JSONArray();
        if (vid == null) return out;
        String cleanVid = vid.trim();
        if (!RE_YT_VID.matcher(cleanVid).matches()) return out;

        String ck = "ytm_radio:" + cleanVid;
        JSONArray cached = searchCache.get(ck);
        if (cached != null && cached.length() > 0) {
            for (int i = 0; i < cached.length(); i++) {
                try {
                    JSONObject c = new JSONObject(cached.getJSONObject(i).toString());
                    c.put("vibeReason", reason);
                    out.put(c);
                } catch (Exception ignored) {
                }
            }
            return out;
        }

        HttpURLConnection conn = null;
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", "WEB_REMIX");
            client.put("clientVersion", "1.20241118.01.00");
            client.put("hl", "ru");
            client.put("gl", "RU");
            JSONObject ctx = new JSONObject();
            ctx.put("client", client);
            JSONObject payload = new JSONObject();
            payload.put("playlistId", "RDAMVM" + cleanVid);
            payload.put("context", ctx);

            conn = (HttpURLConnection) new URL("https://music.youtube.com/youtubei/v1/next?prettyPrint=false").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(5500);
            conn.setReadTimeout(5500);
            conn.setDoOutput(true);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Origin", "https://music.youtube.com");
            conn.setRequestProperty("Referer", "https://music.youtube.com/");

            byte[] bodyBytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bodyBytes);
            }
            if (conn.getResponseCode() != 200) return out;

            byte[] raw = readAll(conn.getInputStream(), 1500000);
            JSONObject doc = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            JSONArray tabs = doc.optJSONObject("contents")
                    .optJSONObject("singleColumnMusicWatchNextResultsRenderer")
                    .optJSONObject("tabbedRenderer")
                    .optJSONObject("watchNextTabbedResultsRenderer")
                    .optJSONArray("tabs");
            if (tabs == null || tabs.length() == 0) return out;
            JSONArray pcontents = tabs.getJSONObject(0)
                    .optJSONObject("tabRenderer")
                    .optJSONObject("content")
                    .optJSONObject("musicQueueRenderer")
                    .optJSONObject("content")
                    .optJSONObject("playlistPanelRenderer")
                    .optJSONArray("contents");
            if (pcontents == null) return out;

            List<String> seenVids = new ArrayList<String>();
            for (int i = 0; i < pcontents.length(); i++) {
                JSONObject it = pcontents.optJSONObject(i);
                if (it == null) continue;
                JSONObject pvr = it.optJSONObject("playlistPanelVideoRenderer");
                if (pvr == null) continue;
                String rVid = pvr.optString("videoId", "").trim();
                if (rVid.isEmpty() || rVid.equals(cleanVid) || seenVids.contains(rVid)) continue;
                seenVids.add(rVid);

                String title = extractYtmRunsText(pvr.optJSONObject("title")).trim();
                if (title.isEmpty()) title = "Трек";
                JSONObject byObj = pvr.optJSONObject("longBylineText");
                if (byObj == null) byObj = pvr.optJSONObject("shortBylineText");
                String byline = extractYtmRunsText(byObj);
                String artRaw = byline.contains("•") ? byline.split("•")[0].trim() : byline.trim();
                String artClean = cleanYTMArtist(artRaw);
                if (artClean.isEmpty()) artClean = "YT Music";

                int dur = parseColonDuration(extractYtmRunsText(pvr.optJSONObject("lengthText")));
                if (dur <= 0) dur = 180;

                String thumbUrl = "";
                JSONObject thObj = pvr.optJSONObject("thumbnail");
                if (thObj != null) {
                    JSONArray thList = thObj.optJSONArray("thumbnails");
                    if (thList != null && thList.length() > 0) {
                        JSONObject lastTh = thList.optJSONObject(thList.length() - 1);
                        if (lastTh != null) thumbUrl = lastTh.optString("url", "");
                    }
                }

                JSONObject tr = new JSONObject();
                tr.put("id", "ytmusic:" + rVid);
                tr.put("source", "ytmusic");
                tr.put("sourceId", rVid);
                tr.put("title", title);
                tr.put("artist", artClean);
                tr.put("duration", dur);
                tr.put("artwork", normalizeDirectThumb(thumbUrl, rVid));
                tr.put("originPlatform", "ytmusic");
                tr.put("vibeReason", reason);
                out.put(tr);
            }
            if (out.length() > 0) searchCache.put(ck, out);
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return out;
    }

    private JSONObject searchPipedYTMusic(String query, String ytFilter, String nextpage) {
        JSONObject empty = new JSONObject();
        try {
            empty.put("tracks", new JSONArray());
            empty.put("nextPage", "");
        } catch (Exception ignored) {
        }
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return empty;
        String flt = "music_videos".equals(ytFilter) ? "music_videos" : "music_songs";
        String np = nextpage == null ? "" : nextpage.trim();
        String ck = "piped:" + flt + ":" + q.toLowerCase(Locale.ROOT);
        if (np.isEmpty()) {
            JSONArray cached = searchCache.get(ck);
            if (cached != null && cached.length() > 0) {
                try {
                    JSONObject r = new JSONObject();
                    r.put("tracks", cached);
                    r.put("nextPage", "");
                    return r;
                } catch (Exception ignored) {
                }
            }
        }

        for (String base : PIPED_MIRRORS) {
            boolean isDucks = base.contains("ducks.party");
            if (isDucks && System.currentTimeMillis() < ducksBlockedUntil) continue;
            HttpURLConnection conn = null;
            try {
                String u;
                if (!np.isEmpty()) {
                    u = base + "/nextpage/search?nextpage=" + URLEncoder.encode(np, "UTF-8") +
                            "&q=" + URLEncoder.encode(q, "UTF-8") + "&filter=" + URLEncoder.encode(flt, "UTF-8");
                } else {
                    u = base + "/search?q=" + URLEncoder.encode(q, "UTF-8") + "&filter=" + URLEncoder.encode(flt, "UTF-8");
                }
                conn = (HttpURLConnection) new URL(u).openConnection();
                int tOut = isDucks ? 2100 : 3800;
                conn.setConnectTimeout(tOut);
                conn.setReadTimeout(tOut);
                conn.setRequestProperty("User-Agent", UA);
                if (conn.getResponseCode() != 200) {
                    if (isDucks && conn.getResponseCode() >= 500) ducksBlockedUntil = System.currentTimeMillis() + 600_000L;
                    continue;
                }

                String raw = new String(readAll(conn.getInputStream(), 1048576), StandardCharsets.UTF_8);
                JSONObject data = new JSONObject(raw);
                JSONArray items = data.optJSONArray("items");
                if (items == null || items.length() == 0) continue;

                JSONArray tracks = new JSONArray();
                List<String> seen = new ArrayList<String>();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.getJSONObject(i);
                    String watchUrl = it.optString("url", "");
                    int vIdx = watchUrl.indexOf("v=");
                    if (vIdx < 0) continue;
                    String vid = watchUrl.substring(vIdx + 2);
                    int amp = vid.indexOf('&');
                    if (amp >= 0) vid = vid.substring(0, amp);
                    vid = vid.trim();
                    if (vid.isEmpty() || seen.contains(vid)) continue;
                    int dur = it.optInt("duration", 0);
                    if (dur > 0 && dur < 3) continue;
                    seen.add(vid);

                    String artUrl = normalizeDirectThumb(it.optString("thumbnail", ""), vid);
                    JSONObject tr = new JSONObject();
                    tr.put("id", "ytmusic:" + vid);
                    tr.put("source", "ytmusic");
                    tr.put("sourceId", vid);
                    tr.put("title", it.optString("title", "Трек").trim());
                    String up = cleanYTMArtist(it.optString("uploaderName", ""));
                    tr.put("artist", up.isEmpty() ? "YT Music" : up);
                    tr.put("duration", Math.max(0, dur));
                    tr.put("artwork", artUrl);
                    tr.put("originPlatform", "ytmusic");
                    tracks.put(tr);
                }
                if (tracks.length() > 0) {
                    if (np.isEmpty()) searchCache.put(ck, tracks);
                    JSONObject res = new JSONObject();
                    res.put("tracks", tracks);
                    res.put("nextPage", data.optString("nextpage", ""));
                    return res;
                }
            } catch (Exception e) {
                if (isDucks) ducksBlockedUntil = System.currentTimeMillis() + 900_000L;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }

        try {
            JSONObject fb = new JSONObject();
            fb.put("tracks", searchHotplayerRU(q, "ytmusic", 20, "", q));
            fb.put("nextPage", "");
            return fb;
        } catch (Exception e) {
            return empty;
        }
    }

    private JSONArray suggestPipedYTMusic(String query) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return new JSONArray();
        for (String base : PIPED_MIRRORS) {
            boolean isDucks = base.contains("ducks.party");
            if (isDucks && System.currentTimeMillis() < ducksBlockedUntil) continue;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(base + "/opensearch/suggestions?query=" + URLEncoder.encode(q, "UTF-8")).openConnection();
                conn.setConnectTimeout(2000);
                conn.setReadTimeout(2000);
                conn.setRequestProperty("User-Agent", UA);
                if (conn.getResponseCode() == 200) {
                    String raw = new String(readAll(conn.getInputStream(), 65536), StandardCharsets.UTF_8);
                    JSONArray arr = new JSONArray(raw);
                    if (arr.length() >= 2) {
                        JSONArray sugs = arr.optJSONArray(1);
                        if (sugs != null) {
                            JSONArray out = new JSONArray();
                            for (int i = 0; i < Math.min(8, sugs.length()); i++) out.put(sugs.optString(i));
                            return out;
                        }
                    }
                }
            } catch (Exception e) {
                if (isDucks) ducksBlockedUntil = System.currentTimeMillis() + 900_000L;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return new JSONArray();
    }

    private synchronized String getEpsilonApiKey() {
        long now = System.currentTimeMillis();
        if (!cachedEpsilonKey.isEmpty() && now < cachedEpsilonExp) return cachedEpsilonKey;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://yt-to-mp3.net/").openConnection();
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setRequestProperty("User-Agent", UA);
            String html = new String(readAll(conn.getInputStream(), 65536), StandardCharsets.UTF_8);
            Matcher m = RE_EPS_AK.matcher(html);
            if (m.find()) {
                cachedEpsilonKey = m.group(1);
                cachedEpsilonExp = now + 1500_000L;
                return cachedEpsilonKey;
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return "";
    }

    private JSONObject extractEpsilonYTMP3(String videoId) {
        if (videoId == null || !RE_YT_VID.matcher(videoId).matches()) return null;
        if (System.currentTimeMillis() < epsilonBlockedUntil) return null;
        String ck = "ytmusic:eps_" + videoId;
        JSONObject hit = streamCache.get(ck);
        if (hit != null && System.currentTimeMillis() < hit.optLong("exp", 0)) return hit;

        String ak = getEpsilonApiKey();
        if (ak.isEmpty()) {
            epsilonBlockedUntil = System.currentTimeMillis() + 600_000L;
            return null;
        }

        try {
            HttpURLConnection c1 = (HttpURLConnection) new URL("https://epsilon.epsiloncloud.org/api/v1/auth?api_key=" + URLEncoder.encode(ak, "UTF-8") + "&_=" + System.currentTimeMillis()).openConnection();
            c1.setConnectTimeout(1800);
            c1.setReadTimeout(2200);
            c1.setRequestProperty("User-Agent", UA);
            c1.setRequestProperty("Referer", "https://yt-to-mp3.net/");
            c1.setRequestProperty("Origin", "https://yt-to-mp3.net");
            String r1Txt;
            try {
                r1Txt = new String(readAll(c1.getInputStream(), 16384), StandardCharsets.UTF_8);
            } catch (Exception connectErr) {
                c1.disconnect();
                epsilonBlockedUntil = System.currentTimeMillis() + 900_000L;
                return null;
            }
            c1.disconnect();
            JSONObject d1 = new JSONObject(r1Txt);
            String token = d1.optString("key", "");
            if (token.isEmpty()) return null;

            HttpURLConnection c2 = (HttpURLConnection) new URL("https://epsilon.epsiloncloud.org/api/v1/init?_=" + System.currentTimeMillis()).openConnection();
            c2.setConnectTimeout(5000);
            c2.setReadTimeout(5000);
            c2.setRequestProperty("User-Agent", UA);
            c2.setRequestProperty("Referer", "https://yt-to-mp3.net/");
            c2.setRequestProperty("Origin", "https://yt-to-mp3.net");
            c2.setRequestProperty("Authorization", "Bearer " + token);
            JSONObject d2 = new JSONObject(new String(readAll(c2.getInputStream(), 16384), StandardCharsets.UTF_8));
            c2.disconnect();
            String convUrl = d2.optString("convertURL", "");
            int vSplit = convUrl.indexOf("&v=");
            if (vSplit > 0) convUrl = convUrl.substring(0, vSplit);
            if (convUrl.isEmpty()) return null;

            HttpURLConnection c3 = (HttpURLConnection) new URL(convUrl + "&v=" + videoId + "&f=mp3&_=" + System.currentTimeMillis()).openConnection();
            c3.setConnectTimeout(7000);
            c3.setReadTimeout(7000);
            c3.setRequestProperty("User-Agent", UA);
            c3.setRequestProperty("Referer", "https://yt-to-mp3.net/");
            c3.setRequestProperty("Origin", "https://yt-to-mp3.net");
            JSONObject d3 = new JSONObject(new String(readAll(c3.getInputStream(), 32768), StandardCharsets.UTF_8));
            c3.disconnect();
            if (d3.optInt("redirect", 0) == 1 && !d3.optString("redirectURL").isEmpty()) {
                String ru = d3.optString("redirectURL");
                int rv = ru.indexOf("&v=");
                if (rv > 0) ru = ru.substring(0, rv);
                HttpURLConnection c3b = (HttpURLConnection) new URL(ru + "&v=" + videoId + "&f=mp3&_=" + System.currentTimeMillis()).openConnection();
                c3b.setConnectTimeout(7000);
                c3b.setReadTimeout(7000);
                c3b.setRequestProperty("User-Agent", UA);
                c3b.setRequestProperty("Referer", "https://yt-to-mp3.net/");
                c3b.setRequestProperty("Origin", "https://yt-to-mp3.net");
                d3 = new JSONObject(new String(readAll(c3b.getInputStream(), 32768), StandardCharsets.UTF_8));
                c3b.disconnect();
            }

            String dlBase = d3.optString("downloadURL", "");
            if (dlBase.isEmpty()) return null;
            String dlUrl = dlBase + "&v=" + videoId + "&f=mp3&r=yt-to-mp3.net";

            for (int attempt = 0; attempt < 8; attempt++) {
                HttpURLConnection pc = (HttpURLConnection) new URL(dlUrl).openConnection();
                pc.setConnectTimeout(5000);
                pc.setReadTimeout(5000);
                pc.setRequestProperty("User-Agent", UA);
                pc.setRequestProperty("Referer", "https://yt-to-mp3.net/");
                pc.setRequestProperty("Origin", "https://yt-to-mp3.net");
                InputStream pin = pc.getInputStream();
                byte[] head = new byte[128];
                int n = pin.read(head);
                pin.close();
                pc.disconnect();
                if (n >= 4 && ((head[0] == 'I' && head[1] == 'D' && head[2] == '3') || ((head[0] & 0xFF) == 0xFF && (head[1] & 0xE0) == 0xE0))) {
                    JSONObject meta = new JSONObject();
                    meta.put("url", dlUrl);
                    meta.put("mime", "audio/mpeg");
                    meta.put("container", "mp3");
                    meta.put("referer", "https://yt-to-mp3.net/");
                    meta.put("origin", "https://yt-to-mp3.net");
                    meta.put("duration", 0);
                    meta.put("abr", 256);
                    meta.put("exp", System.currentTimeMillis() + 1200_000L);
                    streamCache.put(ck, meta);
                    return meta;
                }
                Thread.sleep(950);
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private boolean isStrictStudioMatch(String reqArtist, String reqTitle, String candArtist, String candTitle) {
        String rt = cleanSearchTitle(reqTitle).toLowerCase(Locale.ROOT);
        String ct = cleanSearchTitle(candTitle).toLowerCase(Locale.ROOT);
        String ra = cleanYTMArtist(reqArtist).toLowerCase(Locale.ROOT);
        String ca = cleanYTMArtist(candArtist).toLowerCase(Locale.ROOT);
        if (rt.isEmpty() || ct.isEmpty()) return false;
        String[] vtags = new String[]{"акуст", "acoustic", "live", "remix", "ремикс", "slowed", "reverb", "cover", "кавер", "nightcore", "speed up", "instrumental", "инструментал", "minus", "минус"};
        for (String vt : vtags) {
            if (rt.contains(vt) != ct.contains(vt)) return false;
        }
        if (!(ct.equals(rt) || ct.contains(rt) || rt.contains(ct))) return false;
        if (ra.isEmpty() || ra.equals("yt music") || ra.equals("исполнитель")) return true;
        if (ca.contains(ra) || ra.contains(ca)) return true;
        String[] parts = ra.split("[,&;/]+");
        for (int i = 0; i < parts.length; i++) {
            String p = parts[i].trim();
            if (p.length() >= 3 && ca.contains(p)) return true;
        }
        return false;
    }

    private int parseMMSS(String s) {
        if (s == null) return 0;
        String[] p = s.trim().split(":");
        try {
            if (p.length == 2) return Integer.parseInt(p[0]) * 60 + Integer.parseInt(p[1]);
            if (p.length == 3) return Integer.parseInt(p[0]) * 3600 + Integer.parseInt(p[1]) * 60 + Integer.parseInt(p[2]);
        } catch (Exception ignored) {
        }
        return 0;
    }

    public JSONObject runResolveWorker(int mode, String reqArtist, String reqTitle, String sourceTag, int expectedDur) {
        String cleanA = cleanYTMArtist(reqArtist);
        String cleanT = cleanSearchTitle(reqTitle);
        String q = (cleanA + " " + cleanT).trim();
        if (q.isEmpty()) return null;

        if (mode == 0) {
            // Worker 0: Hotplayer Selectel RU
            try {
                JSONArray cands = searchHotplayerRUDur(q, sourceTag, 6, cleanA, cleanT, expectedDur);
                JSONObject fallback = null;
                for (int i = 0; i < cands.length(); i++) {
                    JSONObject c = cands.getJSONObject(i);
                    String cSid = c.optString("sourceId", "");
                    boolean strict = isStrictStudioMatch(cleanA, cleanT, c.optString("artist", ""), c.optString("title", ""));
                    if (strict) {
                        JSONObject m = extractHotplayerMP3(sourceTag, cSid);
                        if (m != null) {
                            JSONObject out = new JSONObject();
                            out.put("sid", cSid);
                            out.put("meta", m);
                            out.put("dur", c.optInt("duration", m.optInt("duration", expectedDur)));
                            out.put("artwork", c.optString("artwork", ""));
                            out.put("title", c.optString("title", cleanT));
                            out.put("artist", c.optString("artist", cleanA));
                            out.put("strict", true);
                            out.put("score", 260 - i * 4);
                            return out;
                        }
                    } else if (fallback == null && i == 0) {
                        JSONObject m = extractHotplayerMP3(sourceTag, cSid);
                        if (m != null) {
                            fallback = new JSONObject();
                            fallback.put("sid", cSid);
                            fallback.put("meta", m);
                            fallback.put("dur", c.optInt("duration", m.optInt("duration", expectedDur)));
                            fallback.put("artwork", c.optString("artwork", ""));
                            fallback.put("title", c.optString("title", cleanT));
                            fallback.put("artist", c.optString("artist", cleanA));
                            fallback.put("strict", false);
                            fallback.put("score", 110);
                        }
                    }
                }
                return fallback;
            } catch (Exception e) {
                return null;
            }
        } else if (mode == 1) {
            // Worker 1: LMusic Selectel RU (AS49505)
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL("https://lmusic.kz/search?q=" + URLEncoder.encode(q, "UTF-8")).openConnection();
                conn.setConnectTimeout(2600);
                conn.setReadTimeout(2600);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Referer", "https://lmusic.kz/");
                if (conn.getResponseCode() != 200) return null;
                String html = new String(readAll(conn.getInputStream(), 262144), StandardCharsets.UTF_8);
                Matcher m = RE_LMUSIC_CARD.matcher(html);
                JSONObject best = null;
                int idx = 0;
                while (m.find() && idx < 12) {
                    String mp3Id = m.group(1).trim();
                    String cArtist = unescapeHtml(m.group(2)).trim();
                    String cTitle = unescapeHtml(m.group(3)).trim();
                    String cCover = unescapeHtml(m.group(4)).trim();
                    int cDur = parseMMSS(m.group(5));
                    idx++;
                    if (mp3Id.isEmpty() || cDur < 3 || cDur > 1800) continue;
                    if (expectedDur >= 75 && cDur <= 35) continue;
                    boolean strict = isStrictStudioMatch(cleanA, cleanT, cArtist, cTitle);
                    int sc = strict ? (250 - idx * 3) : (100 - idx * 4);
                    if (!strict && !cTitle.toLowerCase(Locale.ROOT).contains(cleanT.toLowerCase(Locale.ROOT))) continue;
                    String sid = "lm_" + mp3Id;
                    JSONObject meta = new JSONObject();
                    meta.put("url", "https://lmusic.kz/api/stream/" + mp3Id);
                    meta.put("mime", "audio/mpeg");
                    meta.put("container", "mp3");
                    meta.put("referer", "https://lmusic.kz/");
                    meta.put("duration", cDur);
                    meta.put("abr", 320);
                    meta.put("exp", System.currentTimeMillis() + 1500_000L);
                    JSONObject cand = new JSONObject();
                    cand.put("sid", sid);
                    cand.put("meta", meta);
                    cand.put("dur", cDur);
                    cand.put("artwork", cCover);
                    cand.put("title", cTitle);
                    cand.put("artist", cArtist);
                    cand.put("strict", strict);
                    cand.put("score", sc);
                    if (best == null || (strict && !best.optBoolean("strict")) || sc > best.optInt("score")) {
                        best = cand;
                    }
                    if (strict) break;
                }
                if (best != null) {
                    JSONObject mObj = best.getJSONObject("meta");
                    if (!probeAudioAliveJava(mObj.optString("url"), mObj.optString("referer", "https://lmusic.kz/"))) {
                        return null;
                    }
                    streamCache.put(sourceTag + ":" + best.optString("sid"), mObj);
                }
                return best;
            } catch (Exception e) {
                return null;
            } finally {
                if (conn != null) conn.disconnect();
            }
        } else {
            // Worker 2: Mail.ru / VK Music Moscow (AS47764 LLC VK)
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL("https://m.my.mail.ru/music/search/" + URLEncoder.encode(q, "UTF-8").replace("+", "%20")).openConnection();
                conn.setConnectTimeout(2700);
                conn.setReadTimeout(2700);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Referer", "https://m.my.mail.ru/");
                if (conn.getResponseCode() != 200) return null;
                String html = new String(readAll(conn.getInputStream(), 262144), StandardCharsets.UTF_8);
                Matcher m = RE_MAIL_AUDIO.matcher(html);
                JSONObject best = null;
                int idx = 0;
                while (m.find() && idx < 20) {
                    String cTitle = unescapeHtml(m.group(1)).trim();
                    String cSrc = unescapeHtml(m.group(2)).trim();
                    String cArtist = unescapeHtml(m.group(3)).trim();
                    int cDur = parseMMSS(m.group(4));
                    idx++;
                    if (cDur < 3 || cDur > 1800 || (expectedDur >= 75 && cDur <= 35)) continue;
                    Matcher md5m = RE_MAIL_MD5.matcher(cSrc);
                    if (!md5m.find()) continue;
                    String md5 = md5m.group(1);
                    boolean strict = isStrictStudioMatch(cleanA, cleanT, cArtist, cTitle);
                    if (!strict) {
                        String raLow = cleanA.toLowerCase(Locale.ROOT);
                        String caLow = cArtist.toLowerCase(Locale.ROOT);
                        boolean artOk = raLow.isEmpty() || raLow.equals("yt music") || raLow.equals("исполнитель") || caLow.contains(raLow) || raLow.contains(caLow);
                        if (!artOk || !cTitle.toLowerCase(Locale.ROOT).contains(cleanT.toLowerCase(Locale.ROOT))) continue;
                    }
                    int sc = strict ? (245 - idx * 3) : (95 - idx * 3);
                    String sid = "mm_" + md5;
                    JSONObject meta = new JSONObject();
                    meta.put("url", "https://moosic.my.mail.ru/file/" + md5 + ".mp3");
                    meta.put("mime", "audio/mpeg");
                    meta.put("container", "mp3");
                    meta.put("referer", "https://my.mail.ru/");
                    meta.put("duration", cDur);
                    meta.put("abr", 320);
                    meta.put("exp", System.currentTimeMillis() + 1500_000L);
                    JSONObject cand = new JSONObject();
                    cand.put("sid", sid);
                    cand.put("meta", meta);
                    cand.put("dur", cDur);
                    cand.put("artwork", "");
                    cand.put("title", cTitle);
                    cand.put("artist", cArtist);
                    cand.put("strict", strict);
                    cand.put("score", sc);
                    if (best == null || (strict && !best.optBoolean("strict")) || sc > best.optInt("score")) {
                        best = cand;
                    }
                    if (strict) break;
                }
                if (best != null) {
                    JSONObject mObj = best.getJSONObject("meta");
                    if (!probeAudioAliveJava(mObj.optString("url"), mObj.optString("referer", "https://my.mail.ru/"))) {
                        return null;
                    }
                    streamCache.put(sourceTag + ":" + best.optString("sid"), mObj);
                }
                return best;
            } catch (Exception e) {
                return null;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
    }

    private JSONObject resolveTurboHedgedJava(String artist, String title, String sourceTag, int expectedDur) {
        JSONObject[] results = new JSONObject[3];
        CountDownLatch strictLatch = new CountDownLatch(1);
        CountDownLatch allLatch = new CountDownLatch(3);
        for (int m = 0; m < 3; m++) {
            pool.execute(new ResolveWorkerTask(this, m, artist, title, sourceTag, expectedDur, results, strictLatch, allLatch));
        }
        try {
            strictLatch.await(3000, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        }
        JSONObject best = null;
        for (int i = 0; i < 3; i++) {
            JSONObject r = results[i];
            if (r != null && r.optBoolean("strict", false)) return r;
        }
        try {
            allLatch.await(800, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        }
        for (int i = 0; i < 3; i++) {
            JSONObject r = results[i];
            if (r == null) continue;
            if (r.optBoolean("strict", false)) return r;
            if (best == null || r.optInt("score", 0) > best.optInt("score", 0)) best = r;
        }
        return best;
    }

    private JSONObject extractYoutubeIosStreamJava(String vid) {
        if (vid == null || !RE_YT_VID.matcher(vid).matches()) return null;
        String ck = "yt_ios:" + vid;
        JSONObject hit = streamCache.get(ck);
        if (hit != null && System.currentTimeMillis() < hit.optLong("exp", 0)) return hit;
        HttpURLConnection conn = null;
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", "IOS");
            client.put("clientVersion", "20.03.02");
            client.put("deviceMake", "Apple");
            client.put("deviceModel", "iPhone16,2");
            client.put("osName", "iPhone");
            client.put("osVersion", "18.2");
            client.put("hl", "ru");
            client.put("gl", "RU");
            JSONObject ctx = new JSONObject();
            ctx.put("client", client);
            JSONObject payload = new JSONObject();
            payload.put("videoId", vid);
            payload.put("context", ctx);
            payload.put("contentCheckOk", true);
            payload.put("racyCheckOk", true);

            conn = (HttpURLConnection) new URL("https://www.youtube.com/youtubei/v1/player?prettyPrint=false").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(7000);
            conn.setDoOutput(true);
            conn.setRequestProperty("User-Agent", "com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X)");
            conn.setRequestProperty("Content-Type", "application/json");
            byte[] b = payload.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(b);
            }
            if (conn.getResponseCode() != 200) return null;
            JSONObject doc = new JSONObject(new String(readAll(conn.getInputStream(), 2000000), StandardCharsets.UTF_8));
            JSONObject sd = doc.optJSONObject("streamingData");
            if (sd == null) return null;
            JSONArray af = sd.optJSONArray("adaptiveFormats");
            if (af == null) return null;

            JSONObject chosen = null;
            for (int i = 0; i < af.length(); i++) {
                JSONObject f = af.optJSONObject(i);
                if (f == null) continue;
                int itag = f.optInt("itag", 0);
                String mime = f.optString("mimeType", "");
                String url = f.optString("url", "");
                if (url.isEmpty()) continue;
                if (itag == 140) {
                    chosen = f;
                    break;
                }
                if (mime.contains("audio/mp4") && chosen == null) {
                    chosen = f;
                }
            }
            if (chosen == null) return null;

            int dur = 0;
            JSONObject vd = doc.optJSONObject("videoDetails");
            if (vd != null) {
                try {
                    dur = Integer.parseInt(vd.optString("lengthSeconds", "0"));
                } catch (Exception ignored) {
                }
            }
            if (dur <= 0) {
                dur = (int) (chosen.optLong("approxDurationMs", 0L) / 1000L);
            }

            JSONObject m = new JSONObject();
            m.put("url", chosen.getString("url"));
            m.put("mime", "audio/mp4");
            m.put("container", "fmp4");
            m.put("referer", "https://www.youtube.com/");
            m.put("abr", Math.max(96, chosen.optInt("averageBitrate", 128000) / 1000));
            m.put("duration", dur);
            m.put("exp", System.currentTimeMillis() + 1800_000L);
            streamCache.put(ck, m);
            return m;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONArray searchPipedAudiobooksJava(String query, String category, int limit) {
        JSONArray books = new JSONArray();
        if (query == null || query.trim().isEmpty()) return books;
        String qt = query.trim();
        String ql = qt.toLowerCase(Locale.ROOT);
        String qSearch = (ql.contains("аудиокниг") || ql.contains("audiobook")) ? qt : (qt + " аудиокнига");
        String ck = "audiobooks:" + qSearch.toLowerCase(Locale.ROOT) + ":" + category;
        JSONArray cached = searchCache.get(ck);
        if (cached != null && cached.length() > 0) return cached;

        List<String> seenVids = new ArrayList<String>();
        for (String base : PIPED_MIRRORS) {
            boolean isDucks = base.contains("ducks.party");
            if (isDucks && System.currentTimeMillis() < ducksBlockedUntil) continue;
            HttpURLConnection conn = null;
            try {
                String u = base + "/search?q=" + URLEncoder.encode(qSearch, "UTF-8") + "&filter=all";
                conn = (HttpURLConnection) new URL(u).openConnection();
                int tOut = isDucks ? 2400 : 4500;
                conn.setConnectTimeout(tOut);
                conn.setReadTimeout(tOut);
                conn.setRequestProperty("User-Agent", UA);
                if (conn.getResponseCode() != 200) continue;

                JSONObject doc = new JSONObject(new String(readAll(conn.getInputStream(), 1500000), StandardCharsets.UTF_8));
                JSONArray items = doc.optJSONArray("items");
                if (items == null) continue;

                for (int i = 0; i < items.length() && books.length() < limit; i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it == null) continue;
                    String urlStr = it.optString("url", "");
                    if (!urlStr.contains("v=")) continue;
                    String vid = urlStr.substring(urlStr.indexOf("v=") + 2);
                    int amp = vid.indexOf('&');
                    if (amp >= 0) vid = vid.substring(0, amp);
                    vid = vid.trim();
                    int dur = it.optInt("duration", 0);
                    if (vid.isEmpty() || seenVids.contains(vid) || dur < 120) continue;
                    seenVids.add(vid);

                    String art = cleanYTMArtist(it.optString("uploaderName", ""));
                    if (art.isEmpty()) art = "Аудиокнига";

                    JSONObject b = new JSONObject();
                    b.put("id", "ytmusic:" + vid);
                    b.put("source", "ytmusic");
                    b.put("sourceId", vid);
                    b.put("title", it.optString("title", "Аудиокнига").trim());
                    b.put("artist", art);
                    b.put("duration", dur);
                    b.put("artwork", normalizeDirectThumb(it.optString("thumbnail", ""), vid));
                    b.put("originPlatform", "ytmusic");
                    b.put("kind", "audiobook");
                    b.put("category", (category == null || category.isEmpty()) ? "Аудиокниги" : category);
                    books.put(b);
                }
                if (books.length() > 0) break;
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        if (books.length() > 0) searchCache.put(ck, books);
        return books;
    }

    private boolean probeAudioAliveJava(String urlStr, String referer) {
        if (urlStr == null || urlStr.isEmpty()) return false;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(2300);
            conn.setReadTimeout(2300);
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", UA);
            if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
            conn.setRequestProperty("Range", "bytes=0-1023");
            conn.setRequestProperty("Accept-Encoding", "identity");
            int code = conn.getResponseCode();
            if (code != 200 && code != 206) return false;
            String ct = conn.getContentType();
            if (ct != null) {
                String ctl = ct.toLowerCase(Locale.ROOT);
                if (ctl.contains("text/html") || ctl.contains("text/plain") || ctl.contains("application/json") || ctl.contains("application/xml")) {
                    return false;
                }
            }
            InputStream is = conn.getInputStream();
            byte[] buf = new byte[64];
            int n = is.read(buf);
            if (n <= 0) return false;
            String head = new String(buf, 0, n, StandardCharsets.UTF_8).trim().toLowerCase(Locale.ROOT);
            if (head.startsWith("<html") || head.startsWith("<!doc") || head.startsWith("<?xml") || head.startsWith("{")) {
                return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONObject resolveStreamMetaBySid(String source, String sid) {
        if (sid == null) return null;
        if (sid.startsWith("hp_")) return extractHotplayerMP3(source, sid);
        if (sid.startsWith("eps_")) return extractEpsilonYTMP3(sid.substring(4));
        if ("ytmusic".equals(source) && RE_YT_VID.matcher(sid).matches()) {
            return extractYoutubeIosStreamJava(sid);
        }
        JSONObject hit = streamCache.get(source + ":" + sid);
        if (hit != null && System.currentTimeMillis() < hit.optLong("exp", 0)) return hit;
        try {
            if (sid.startsWith("lm_")) {
                String id = sid.substring(3);
                String u = "https://lmusic.kz/api/stream/" + id;
                if (!probeAudioAliveJava(u, "https://lmusic.kz/")) return null;
                JSONObject m = new JSONObject();
                m.put("url", u);
                m.put("mime", "audio/mpeg");
                m.put("container", "mp3");
                m.put("referer", "https://lmusic.kz/");
                m.put("abr", 320);
                m.put("exp", System.currentTimeMillis() + 1500_000L);
                streamCache.put(source + ":" + sid, m);
                return m;
            }
            if (sid.startsWith("mm_")) {
                String md5 = sid.substring(3);
                String u = "https://moosic.my.mail.ru/file/" + md5 + ".mp3";
                if (!probeAudioAliveJava(u, "https://my.mail.ru/")) return null;
                JSONObject m = new JSONObject();
                m.put("url", u);
                m.put("mime", "audio/mpeg");
                m.put("container", "mp3");
                m.put("referer", "https://my.mail.ru/");
                m.put("abr", 320);
                m.put("exp", System.currentTimeMillis() + 1500_000L);
                streamCache.put(source + ":" + sid, m);
                return m;
            }
        } catch (Exception ignored) {
        }
        return extractHotplayerMP3(source, sid);
    }

    private JSONObject extractHotplayerMP3(String source, String sourceId) {
        String ck = source + ":" + sourceId;
        JSONObject hit = streamCache.get(ck);
        if (hit != null && System.currentTimeMillis() < hit.optLong("exp", 0)) {
            return hit;
        }
        String dlId = sourceId.startsWith("hp_") ? sourceId.substring(3) : sourceId;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://box.hitplayer.ru/?dl=" + URLEncoder.encode(dlId, "UTF-8")).openConnection();
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setRequestProperty("User-Agent", UA);
            conn.setRequestProperty("Referer", "https://hotplayer.ru/");
            String html = new String(readAll(conn.getInputStream(), 262144), StandardCharsets.UTF_8);
            Matcher m = RE_DL_MP3.matcher(html);
            if (!m.find()) return null;

            String mp3Url = unescapeHtml(m.group(1));
            if (!probeAudioAliveJava(mp3Url, "https://box.hitplayer.ru/")) return null;
            int dur = 0;
            Matcher dm = RE_DL_DUR.matcher(mp3Url);
            if (dm.find()) dur = Integer.parseInt(dm.group(1));

            JSONObject meta = new JSONObject();
            meta.put("url", mp3Url);
            meta.put("mime", "audio/mpeg");
            meta.put("container", "mp3");
            meta.put("duration", dur);
            meta.put("abr", 320);
            meta.put("exp", System.currentTimeMillis() + 1200_000L);
            streamCache.put(ck, meta);
            return meta;
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private JSONArray parseLrcLines(String raw) {
        JSONArray out = new JSONArray();
        if (raw == null || raw.trim().isEmpty()) return out;
        List<JSONObject> items = new ArrayList<JSONObject>();
        String[] lines = raw.split("\n");
        for (String ln : lines) {
            Matcher m = RE_LRC.matcher(ln);
            List<Double> times = new ArrayList<Double>();
            while (m.find()) {
                int mins = Integer.parseInt(m.group(1));
                int secs = Integer.parseInt(m.group(2));
                double frac = 0.0;
                String fs = m.group(3);
                if (fs != null && !fs.isEmpty()) {
                    double fv = Integer.parseInt(fs);
                    frac = fs.length() == 3 ? fv / 1000.0 : (fs.length() == 2 ? fv / 100.0 : fv / 10.0);
                }
                times.add(Math.round((mins * 60.0 + secs + frac) * 100.0) / 100.0);
            }
            if (times.isEmpty()) continue;
            String txt = RE_LRC.matcher(ln).replaceAll("").trim();
            if (txt.isEmpty() || RE_CREDITS.matcher(txt).find()) continue;
            for (Double t : times) {
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("time", t);
                    obj.put("text", txt);
                    items.add(obj);
                } catch (Exception ignored) {
                }
            }
        }
        for (int i = 1; i < items.size(); i++) {
            JSONObject cur = items.get(i);
            double ct = cur.optDouble("time", 0);
            int j = i - 1;
            while (j >= 0 && items.get(j).optDouble("time", 0) > ct) {
                items.set(j + 1, items.get(j));
                j--;
            }
            items.set(j + 1, cur);
        }
        for (JSONObject it : items) out.put(it);
        return out;
    }

    private static final String VANANT_SUPERNATURAL_LRC =
            "[00:12.20] в этом мире много тайн\n" +
            "[00:15.10] но тебе известна горсть\n" +
            "[00:18.10] Ты одинок но не беда\n" +
            "[00:21.10] я твой сверхъестественный гость\n" +
            "[00:24.10] в этом мире много тайн\n" +
            "[00:27.10] много неизведанного\n" +
            "[00:30.10] ад или рай выбирай\n" +
            "[00:33.10] в мире сверхъестественного\n" +
            "[00:36.20] Только посмотри\n" +
            "[00:37.70] Только посмотри\n" +
            "[00:39.15] Бог исчез ему плевать\n" +
            "[00:41.10] Ему плевать\n" +
            "[00:42.50] Ведь проще уничтожить мир\n" +
            "[00:45.40] Чем его опять менять\n" +
            "[00:48.15] Ангелы демоны ходят вокруг\n" +
            "[00:49.65] Кто то затеял снова игру\n" +
            "[00:51.15] Посмотри по сторонам\n" +
            "[00:52.65] Определи кто враг и друг\n" +
            "[00:54.15] Души тут и мертвяки\n" +
            "[00:55.65] Тише будь да не пались\n" +
            "[00:57.05] Люди тупо думали\n" +
            "[00:58.55] Что процветал каннибализм\n" +
            "[01:00.15] в этом мире много тайн\n" +
            "[01:03.10] но тебе известна горсть\n" +
            "[01:06.10] Ты одинок но не беда\n" +
            "[01:09.10] я твой сверхъестественный гость\n" +
            "[01:12.15] в этом мире много тайн\n" +
            "[01:15.10] много неизведанного\n" +
            "[01:18.10] ад или рай выбирай\n" +
            "[01:21.10] в мире сверхъестественного\n" +
            "[01:24.15] в этом мире много тайн\n" +
            "[01:27.10] много неизведанного\n" +
            "[01:30.10] ад или рай выбирай\n" +
            "[01:33.10] в мире сверхъестественного\n" +
            "[01:36.40] Перевёртыши, вампиры\n" +
            "[01:39.40] Левиафаны хотят жрать\n" +
            "[01:42.40] Они готовят блудный пир\n" +
            "[01:45.40] И остаётся только ждать\n" +
            "[01:48.40] Князи ада на свободе и лишь поможет метка Каина\n" +
            "[01:54.40] Этот мир с ума нас сводит ставя к бездне ближе к краю\n" +
            "[02:00.40] Мир на гране гибели, ему плевать что будет с нами\n" +
            "[02:06.40] Просто ад и рай случайно, поменялись сторонами\n" +
            "[02:12.15] в этом мире много тайн\n" +
            "[02:15.10] но тебе известна горсть\n" +
            "[02:18.10] Ты одинок но не беда\n" +
            "[02:21.10] я твой сверхъестественный гость\n" +
            "[02:24.15] в этом мире много тайн\n" +
            "[02:27.10] много неизведанного\n" +
            "[02:30.10] ад или рай выбирай\n" +
            "[02:33.10] в мире сверхъестественного\n" +
            "[02:36.15] в этом мире много тайн\n" +
            "[02:39.10] много неизведанного\n" +
            "[02:42.10] ад или рай выбирай\n" +
            "[02:45.10] в мире сверхъестественного";

    private JSONObject makeVanantFeaturedTrack() {
        try {
            JSONObject t = new JSONObject();
            t.put("id", "ytmusic:vgNYk1_Iwlk");
            t.put("source", "ytmusic");
            t.put("sourceId", "vgNYk1_Iwlk");
            t.put("title", "Сверхъестественное");
            t.put("artist", "Vanant");
            t.put("duration", 195);
            t.put("artwork", "https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/e7/6c/52/e76c52a2-41c8-727a-1454-dc6c369e5666/cover.jpg/500x500bb.jpg");
            t.put("originPlatform", "ytmusic");
            return t;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private JSONObject getCuratedLyricsJson() {
        if (curatedLyricsJson != null) return curatedLyricsJson;
        try {
            byte[] raw = readAll(appCtx.getAssets().open("curated_lyrics.json"), 2097152);
            curatedLyricsJson = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        } catch (Exception e) {
            curatedLyricsJson = new JSONObject();
        }
        return curatedLyricsJson;
    }

    private String normLyrTextJava(String s) {
        if (s == null) return "";
        String lower = s.toLowerCase(Locale.ROOT).replace('ё', 'е');
        return lower.replaceAll("[^а-яa-z0-9\\s]", " ").replaceAll("\\s+", " ").trim();
    }

    private JSONObject buildCuratedPayloadJava(String key, double scale) {
        try {
            JSONObject db = getCuratedLyricsJson();
            JSONArray raw = db.optJSONArray(key);
            if (raw == null || raw.length() == 0) return null;
            JSONArray lines = new JSONArray();
            StringBuilder plain = new StringBuilder();
            for (int i = 0; i < raw.length(); i++) {
                JSONObject item = raw.getJSONObject(i);
                double tm = Math.round(item.optDouble("time", 0.0) * scale * 1000.0) / 1000.0;
                String txt = item.optString("text", "");
                JSONObject ln = new JSONObject();
                ln.put("time", tm);
                ln.put("text", txt);
                lines.put(ln);
                if (i > 0) plain.append("\n");
                plain.append(txt);
            }
            JSONObject payload = new JSONObject();
            payload.put("synced", true);
            payload.put("lines", lines);
            payload.put("plainText", plain.toString());
            payload.put("source", "IZNOFY Synced");
            return payload;
        } catch (Exception e) {
            return null;
        }
    }

    private JSONObject matchCuratedLyricsJava(String artist, String title, int duration) {
        String a = normLyrTextJava(artist);
        String t = normLyrTextJava(title);
        String comb = a + " " + t;
        if ((comb.contains("vanant") || comb.contains("ванант"))
                && (comb.contains("сверхъестественн") || comb.contains("сверхестественн"))) {
            return buildCuratedPayloadJava("vanant_supernatural", 1.0);
        }
        if (((comb.contains("40in") || comb.contains("40 in") || comb.contains("сорокин"))
                && comb.contains("аниме") && comb.contains("кров"))
                || t.contains("аниме в моей крови")) {
            return buildCuratedPayloadJava("40in_anime", 1.0);
        }
        boolean isKoroli = a.contains("королинеправятвечно")
                || a.contains("короли не правят вечно")
                || t.contains("королинеправятвечно")
                || comb.contains("cyber bard")
                || a.contains("alena");
        if (t.contains("ледяной короне")) {
            if (t.contains("metal") || t.contains("метал") || duration >= 182) {
                return buildCuratedPayloadJava("koroli_kakto_metal", 1.0);
            }
            if (t.contains("acoustic") || t.contains("акуст") || (duration >= 160 && duration < 182)) {
                return buildCuratedPayloadJava("koroli_kakto_acoustic", 1.0);
            }
            if (t.contains("piano") || t.contains("пиан") || (duration >= 143 && duration < 160)) {
                return buildCuratedPayloadJava("koroli_kakto_piano", 1.0);
            }
            return buildCuratedPayloadJava("koroli_kakto", 1.0);
        }
        if (t.contains("черный храм") || (isKoroli && t.contains("храм"))) {
            return buildCuratedPayloadJava("koroli_cherniy_hram", 1.0);
        }
        if (t.contains("проклятая корона")) {
            if (t.contains("folk") || t.contains("фолк") || (duration >= 228 && duration <= 252)) {
                return buildCuratedPayloadJava("koroli_proklyataya_korona_folk", 1.0);
            }
            return buildCuratedPayloadJava("koroli_proklyataya_korona", 1.0);
        }
        if (t.contains("ледяные оковы")) {
            if (t.contains("rock") || t.contains("рок") || (duration >= 188 && duration <= 194)) {
                return buildCuratedPayloadJava("koroli_ledyanie_okovy_rock", 1.0);
            }
            return buildCuratedPayloadJava("koroli_ledyanie_okovy", 1.0);
        }
        if (t.contains("наследница морей")) {
            return buildCuratedPayloadJava("koroli_naslednitsa_morey", 1.0);
        }
        if (t.contains("последнее письмо") && (isKoroli || duration == 0 || (duration >= 225 && duration <= 248))) {
            return buildCuratedPayloadJava("koroli_poslednee_pismo", 1.0);
        }
        if (t.contains("королева волн")) {
            return buildCuratedPayloadJava("koroli_koroleva_voln", 1.0);
        }
        if (t.contains("баллада о падшей королеве") || (isKoroli && t.contains("падшей королев"))) {
            return buildCuratedPayloadJava("koroli_ballada_o_koroleve", 1.0);
        }
        if (t.contains("дворф и гном")) {
            return buildCuratedPayloadJava("koroli_dvort_gnom", 1.0);
        }
        if (t.contains("сердце великана")) {
            return buildCuratedPayloadJava("koroli_serdtse_velikana", 1.0);
        }
        return null;
    }

    private JSONObject fetchKaraokeLyrics(String artist, String title, int duration) {
        JSONObject curated = matchCuratedLyricsJava(artist, title, duration);
        if (curated != null) return curated;
        String combinedNorm = ((artist == null ? "" : artist) + " " + (title == null ? "" : title))
                .toLowerCase(Locale.ROOT)
                .replace('ё', 'е');
        if ((combinedNorm.contains("vanant") || combinedNorm.contains("ванант"))
                && (combinedNorm.contains("сверхъестественн") || combinedNorm.contains("сверхестественн"))) {
            try {
                JSONArray lines = parseLrcLines(VANANT_SUPERNATURAL_LRC);
                StringBuilder plain = new StringBuilder();
                for (int i = 0; i < lines.length(); i++) {
                    if (i > 0) plain.append("\n");
                    plain.append(lines.getJSONObject(i).optString("text", ""));
                }
                JSONObject payload = new JSONObject();
                payload.put("synced", true);
                payload.put("lines", lines);
                payload.put("plainText", plain.toString());
                payload.put("source", "IZNOFY Synced");
                return payload;
            } catch (Exception ignored) {
            }
        }

        String ck = (artist + "::" + title).toLowerCase(Locale.ROOT).trim();
        JSONObject cached = lyricsCache.get(ck);
        if (cached != null) return cached;

        String q = (artist + " " + title).trim();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://music.163.com/api/cloudsearch/pc").openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(4500);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            conn.setRequestProperty("Referer", "https://music.163.com/");
            conn.setRequestProperty("Cookie", "os=pc; appver=2.9.7");
            conn.setRequestProperty("User-Agent", UA);
            byte[] body = ("s=" + URLEncoder.encode(q, "UTF-8") + "&type=1&offset=0&limit=4").getBytes(StandardCharsets.UTF_8);
            conn.getOutputStream().write(body);

            String resp = new String(readAll(conn.getInputStream(), 262144), StandardCharsets.UTF_8);
            JSONObject resObj = new JSONObject(resp).optJSONObject("result");
            JSONArray songs = resObj != null ? resObj.optJSONArray("songs") : null;
            if (songs != null && songs.length() > 0) {
                long songId = songs.getJSONObject(0).optLong("id", 0);
                if (songId > 0) {
                    HttpURLConnection lc = (HttpURLConnection) new URL("https://music.163.com/api/song/lyric?id=" + songId + "&lv=1").openConnection();
                    lc.setConnectTimeout(4500);
                    lc.setReadTimeout(4500);
                    lc.setRequestProperty("Referer", "https://music.163.com/");
                    lc.setRequestProperty("User-Agent", UA);
                    String ltxt = new String(readAll(lc.getInputStream(), 262144), StandardCharsets.UTF_8);
                    lc.disconnect();
                    JSONObject lrcObj = new JSONObject(ltxt).optJSONObject("lrc");
                    String rawLrc = lrcObj != null ? lrcObj.optString("lyric", "") : "";
                    JSONArray lines = parseLrcLines(rawLrc);
                    if (lines.length() > 0) {
                        StringBuilder plain = new StringBuilder();
                        for (int i = 0; i < lines.length(); i++) {
                            if (i > 0) plain.append("\n");
                            plain.append(lines.getJSONObject(i).optString("text", ""));
                        }
                        JSONObject payload = new JSONObject();
                        payload.put("synced", true);
                        payload.put("lines", lines);
                        payload.put("plainText", plain.toString());
                        payload.put("source", "Karaoke LRC");
                        lyricsCache.put(ck, payload);
                        return payload;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    private void sendJson(OutputStream out, int code, String json) throws Exception {
        byte[] b = json.getBytes(StandardCharsets.UTF_8);
        String hdr = "HTTP/1.1 " + code + " OK\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: " + b.length + "\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.UTF_8));
        out.write(b);
        out.flush();
    }

    private void sendBytes(OutputStream out, int code, String mime, byte[] b, String extraHeaders) throws Exception {
        String statusText = code == 206 ? "Partial Content" : "OK";
        String hdr = "HTTP/1.1 " + code + " " + statusText + "\r\n" +
                "Content-Type: " + mime + "\r\n" +
                "Content-Length: " + b.length + "\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                (extraHeaders != null ? extraHeaders : "") +
                "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.UTF_8));
        out.write(b);
        out.flush();
    }

    private static Map<String, String> parseQuery(String qs) {
        Map<String, String> map = new HashMap<String, String>();
        if (qs == null || qs.isEmpty()) return map;
        for (String pair : qs.split("&")) {
            int eq = pair.indexOf('=');
            try {
                if (eq > 0) {
                    map.put(URLDecoder.decode(pair.substring(0, eq), "UTF-8"), URLDecoder.decode(pair.substring(eq + 1), "UTF-8"));
                }
            } catch (Exception ignored) {
            }
        }
        return map;
    }

    private int[] parseVerTupleJava(String v) {
        int[] out = new int[]{0, 0, 0};
        if (v == null) return out;
        Matcher m = Pattern.compile("\\d+").matcher(v);
        int i = 0;
        while (m.find() && i < 3) {
            try {
                out[i++] = Integer.parseInt(m.group());
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private boolean isNewerVersionJava(String latest, String current) {
        int[] a = parseVerTupleJava(latest);
        int[] b = parseVerTupleJava(current);
        for (int i = 0; i < 3; i++) {
            if (a[i] > b[i]) return true;
            if (a[i] < b[i]) return false;
        }
        return false;
    }

    private JSONObject checkGithubUpdateJava(boolean force) {
        long now = System.currentTimeMillis();
        if (!force && updateCache != null && (now - updateCacheAt) < 300_000L) {
            return updateCache;
        }
        String repoUrl = "https://github.com/" + GITHUB_REPO;
        String latestTag = "v" + APP_VERSION;
        String releaseUrl = repoUrl + "/releases";
        String releaseNotes = "";
        String winUrl = repoUrl + "/releases/latest/download/IZNOFY-Windows-Setup.exe";
        long winSize = 0L;
        String apkUrl = repoUrl + "/releases/latest/download/IZNOFY-Android.apk";
        long apkSize = 0L;
        boolean checkedOk = false;

        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://api.github.com/repos/" + GITHUB_REPO + "/releases/latest").openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setRequestProperty("User-Agent", "IZNOFY-Updater");
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            if (conn.getResponseCode() == 200) {
                String raw = new String(readAll(conn.getInputStream(), 262144), StandardCharsets.UTF_8);
                JSONObject data = new JSONObject(raw);
                String t = data.optString("tag_name", "");
                if (!t.isEmpty()) {
                    latestTag = t;
                    releaseUrl = data.optString("html_url", releaseUrl);
                    releaseNotes = data.optString("body", "");
                    if (releaseNotes.length() > 600) releaseNotes = releaseNotes.substring(0, 600);
                    JSONArray assets = data.optJSONArray("assets");
                    if (assets != null) {
                        for (int i = 0; i < assets.length(); i++) {
                            JSONObject a = assets.getJSONObject(i);
                            String nm = a.optString("name", "").toLowerCase(Locale.ROOT);
                            String du = a.optString("browser_download_url", "");
                            long sz = a.optLong("size", 0L);
                            if (nm.endsWith(".exe") && !du.isEmpty()) {
                                winUrl = du;
                                winSize = sz;
                            } else if (nm.endsWith(".apk") && !du.isEmpty()) {
                                apkUrl = du;
                                apkSize = sz;
                            }
                        }
                    }
                    checkedOk = true;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }

        if (!checkedOk) {
            HttpURLConnection c2 = null;
            try {
                c2 = (HttpURLConnection) new URL(repoUrl + "/releases/latest").openConnection();
                c2.setInstanceFollowRedirects(false);
                c2.setConnectTimeout(5000);
                c2.setReadTimeout(5000);
                c2.setRequestProperty("User-Agent", "IZNOFY-Updater");
                String loc = c2.getHeaderField("Location");
                if (loc != null) {
                    int idx = loc.indexOf("/releases/tag/");
                    if (idx >= 0) {
                        String tag = loc.substring(idx + "/releases/tag/".length()).split("[?#]")[0].trim();
                        if (!tag.isEmpty()) {
                            latestTag = tag;
                            releaseUrl = repoUrl + "/releases/tag/" + tag;
                            winUrl = repoUrl + "/releases/download/" + tag + "/IZNOFY-Windows-Setup.exe";
                            apkUrl = repoUrl + "/releases/download/" + tag + "/IZNOFY-Android.apk";
                            checkedOk = true;
                        }
                    }
                }
            } catch (Exception ignored) {
            } finally {
                if (c2 != null) c2.disconnect();
            }
        }

        String cleanLatest = latestTag.replaceFirst("^[vV]+", "").trim();
        boolean hasUpdate = checkedOk && isNewerVersionJava(cleanLatest, APP_VERSION);
        JSONObject payload = new JSONObject();
        try {
            payload.put("currentVersion", APP_VERSION);
            payload.put("latestVersion", cleanLatest);
            payload.put("latestTag", latestTag);
            payload.put("hasUpdate", hasUpdate);
            payload.put("checkedOk", checkedOk);
            payload.put("platform", "android");
            payload.put("canSelfInstall", false);
            payload.put("repoUrl", repoUrl);
            payload.put("releaseUrl", releaseUrl);
            payload.put("releaseNotes", releaseNotes);
            payload.put("windowsUrl", winUrl);
            payload.put("windowsGithubUrl", winUrl);
            payload.put("windowsSize", winSize);
            payload.put("androidUrl", apkUrl);
            payload.put("androidGithubUrl", apkUrl);
            payload.put("androidSize", apkSize);
        } catch (Exception ignored) {
        }
        if (checkedOk) {
            updateCache = payload;
            updateCacheAt = now;
        }
        return payload;
    }

    public void handleClient(Socket socket) {
        try {
            socket.setSoTimeout(30000);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            BufferedOutputStream out = new BufferedOutputStream(socket.getOutputStream());

            // Read HTTP headers
            ByteArrayOutputStream hdrBuf = new ByteArrayOutputStream();
            int prev3 = 0, prev2 = 0, prev1 = 0, cur;
            int contentLen = 0;
            while ((cur = in.read()) != -1) {
                hdrBuf.write(cur);
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && cur == '\n') break;
                prev3 = prev2;
                prev2 = prev1;
                prev1 = cur;
                if (hdrBuf.size() > 32768) break;
            }
            String hdrStr = new String(hdrBuf.toByteArray(), StandardCharsets.UTF_8);
            String[] hdrLines = hdrStr.split("\r\n");
            if (hdrLines.length == 0 || hdrLines[0].isEmpty()) {
                socket.close();
                return;
            }

            String[] reqParts = hdrLines[0].split(" ");
            String method = reqParts[0];
            String fullUri = reqParts.length > 1 ? reqParts[1] : "/";
            String rangeHeader = "";
            for (int i = 1; i < hdrLines.length; i++) {
                String hl = hdrLines[i];
                int colon = hl.indexOf(':');
                if (colon > 0) {
                    String k = hl.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                    String v = hl.substring(colon + 1).trim();
                    if (k.equals("content-length")) contentLen = Math.max(0, Math.min(6291456, Integer.parseInt(v)));
                    if (k.equals("range")) rangeHeader = v;
                }
            }

            byte[] reqBody = new byte[contentLen];
            int readSoFar = 0;
            while (readSoFar < contentLen) {
                int r = in.read(reqBody, readSoFar, contentLen - readSoFar);
                if (r <= 0) break;
                readSoFar += r;
            }

            if (method.equals("OPTIONS")) {
                sendBytes(out, 204, "text/plain", new byte[0], "Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n");
                socket.close();
                return;
            }

            String path = fullUri;
            String queryStr = "";
            int qPos = fullUri.indexOf('?');
            if (qPos >= 0) {
                path = fullUri.substring(0, qPos);
                queryStr = fullUri.substring(qPos + 1);
            }
            Map<String, String> qs = parseQuery(queryStr);

            if (path.equals("/api/health")) {
                sendJson(out, 200, "{\"ok\":true,\"version\":\"" + APP_VERSION + "\",\"mode\":\"turbo-ru-offline-infinite-vibe-audiobooks\"}");
            } else if (path.equals("/api/app/update")) {
                boolean force = "1".equals(qs.get("force"));
                sendJson(out, 200, checkGithubUpdateJava(force).toString());
            } else if (path.equals("/api/audiobooks/home")) {
                String[][] specs = new String[][]{
                        {"popular", "Популярные аудиокниги", "лучшие аудиокниги полностью на русском", "Популярное"},
                        {"classics", "Классика литературы", "Булгаков Достоевский Толстой аудиокнига полностью", "Классика"},
                        {"scifi", "Фантастика и Фэнтези", "Стругацкие Лукьяненко фантастика аудиокнига полностью", "Фантастика"},
                        {"detective", "Детективы и Триллеры", "Агата Кристи Конан Дойл Стивен Кинг аудиокнига", "Детективы"},
                        {"psychology", "Психология и Саморазвитие", "психология саморазвитие аудиокнига полностью", "Психология"},
                        {"night", "Сказки и на ночь", "сказки аудиокнига спокойный голос на ночь", "Сказки"}
                };
                JSONArray shelves = new JSONArray();
                for (int i = 0; i < specs.length; i++) {
                    JSONArray books = searchPipedAudiobooksJava(specs[i][2], specs[i][3], 12);
                    if (books.length() > 0) {
                        JSONObject sh = new JSONObject();
                        sh.put("id", specs[i][0]);
                        sh.put("title", specs[i][1]);
                        sh.put("books", books);
                        shelves.put(sh);
                    }
                }
                JSONObject resp = new JSONObject();
                resp.put("shelves", shelves);
                sendJson(out, 200, resp.toString());
            } else if (path.equals("/api/audiobooks/search")) {
                String q = qs.containsKey("q") ? qs.get("q").trim() : "";
                String cat = qs.containsKey("category") ? qs.get("category").trim() : "";
                if (q.isEmpty() && !cat.isEmpty()) {
                    if ("classics".equals(cat)) q = "классика Достоевский Булгаков Чехов аудиокнига";
                    else if ("scifi".equals(cat)) q = "фантастика фэнтези Стругацкие аудиокнига";
                    else if ("detective".equals(cat)) q = "детектив триллер Агата Кристи аудиокнига";
                    else if ("psychology".equals(cat)) q = "психология саморазвитие аудиокнига";
                    else if ("night".equals(cat)) q = "сказки рассказы на ночь аудиокнига";
                    else if ("english".equals(cat)) q = "english classic audiobook full";
                    else q = cat + " аудиокнига";
                }
                if (q.isEmpty()) q = "популярные аудиокниги на русском полностью";
                JSONArray books = searchPipedAudiobooksJava(q, cat, 28);
                JSONObject resp = new JSONObject();
                resp.put("books", books);
                resp.put("query", q);
                sendJson(out, 200, resp.toString());
            } else if (path.equals("/api/cloud/kv")) {
                File kvDir = new File(appCtx.getFilesDir(), "cloud_kv");
                if (!kvDir.exists()) kvDir.mkdirs();
                if (method.equals("GET")) {
                    String slot = (qs.containsKey("slot") ? qs.get("slot") : "").trim().toLowerCase(Locale.ROOT);
                    if (!slot.matches("^[a-f0-9-]{16,64}$")) {
                        sendJson(out, 400, "{\"ok\":false,\"detail\":\"Некорректный ключ облака\"}");
                    } else {
                        File lf = new File(kvDir, slot + ".txt");
                        String cloudTxt = "";
                        HttpURLConnection kc = null;
                        try {
                            kc = (HttpURLConnection) new URL("https://textdb.dev/api/data/" + slot).openConnection();
                            kc.setConnectTimeout(5000);
                            kc.setReadTimeout(5500);
                            kc.setRequestProperty("User-Agent", "IZNOFY/7.0");
                            if (kc.getResponseCode() == 200) {
                                cloudTxt = new String(readAll(kc.getInputStream(), 550000), StandardCharsets.UTF_8).trim();
                            }
                        } catch (Exception ignored) {
                        } finally {
                            if (kc != null) kc.disconnect();
                        }
                        if (!cloudTxt.isEmpty()) {
                            try {
                                FileOutputStream fos = new FileOutputStream(lf);
                                fos.write(cloudTxt.getBytes(StandardCharsets.UTF_8));
                                fos.close();
                            } catch (Exception ignored) {
                            }
                            JSONObject r = new JSONObject();
                            r.put("ok", true);
                            r.put("found", true);
                            r.put("data", cloudTxt);
                            r.put("source", "cloud");
                            sendJson(out, 200, r.toString());
                        } else if (lf.exists()) {
                            String ltxt = new String(readAll(new FileInputStream(lf), 550000), StandardCharsets.UTF_8).trim();
                            JSONObject r = new JSONObject();
                            r.put("ok", true);
                            r.put("found", !ltxt.isEmpty());
                            r.put("data", ltxt);
                            r.put("source", "local");
                            sendJson(out, 200, r.toString());
                        } else {
                            sendJson(out, 200, "{\"ok\":true,\"found\":false,\"data\":\"\"}");
                        }
                    }
                } else {
                    JSONObject b = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                    String slot = b.optString("slot", "").trim().toLowerCase(Locale.ROOT);
                    String dataStr = b.optString("data", "");
                    if (!slot.matches("^[a-f0-9-]{16,64}$") || dataStr.length() > 550000) {
                        sendJson(out, 400, "{\"ok\":false,\"detail\":\"Некорректные данные облака\"}");
                    } else {
                        File lf = new File(kvDir, slot + ".txt");
                        try {
                            FileOutputStream fos = new FileOutputStream(lf);
                            fos.write(dataStr.getBytes(StandardCharsets.UTF_8));
                            fos.close();
                        } catch (Exception ignored) {
                        }
                        boolean synced = false;
                        HttpURLConnection kc = null;
                        try {
                            kc = (HttpURLConnection) new URL("https://textdb.dev/api/data/" + slot).openConnection();
                            kc.setRequestMethod("POST");
                            kc.setDoOutput(true);
                            kc.setConnectTimeout(5500);
                            kc.setReadTimeout(6000);
                            kc.setRequestProperty("Content-Type", "text/plain");
                            kc.setRequestProperty("User-Agent", "IZNOFY/7.0");
                            byte[] rawOut = dataStr.getBytes(StandardCharsets.UTF_8);
                            kc.getOutputStream().write(rawOut);
                            int rc = kc.getResponseCode();
                            synced = (rc >= 200 && rc < 300);
                        } catch (Exception ignored) {
                        } finally {
                            if (kc != null) kc.disconnect();
                        }
                        JSONObject r = new JSONObject();
                        r.put("ok", true);
                        r.put("synced", synced);
                        sendJson(out, 200, r.toString());
                    }
                }
            } else if (path.equals("/api/library/replace")) {
                JSONObject b = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                synchronized (libLock) {
                    JSONArray pls = b.optJSONArray("playlists");
                    JSONArray lks = b.optJSONArray("liked");
                    JSONArray hst = b.optJSONArray("history");
                    libState.put("playlists", pls != null ? pls : new JSONArray());
                    libState.put("liked", lks != null ? lks : new JSONArray());
                    libState.put("history", hst != null ? hst : new JSONArray());
                    saveLibraryLocked();
                }
                sendJson(out, 200, "{\"ok\":true}");
            } else if (path.equals("/api/ytmusic/catalog")) {
                String q = qs.containsKey("q") ? qs.get("q") : "";
                String flt = qs.containsKey("filter") ? qs.get("filter") : "music_songs";
                String np = qs.containsKey("nextpage") ? qs.get("nextpage") : "";
                sendJson(out, 200, searchPipedYTMusic(q, flt, np).toString());
            } else if (path.equals("/api/ytmusic/suggest")) {
                JSONObject r = new JSONObject();
                r.put("suggestions", suggestPipedYTMusic(qs.containsKey("q") ? qs.get("q") : ""));
                sendJson(out, 200, r.toString());
            } else if (path.equals("/api/playlists/bulk")) {
                JSONObject b = new JSONObject(new String(reqBody, StandardCharsets.UTF_8));
                String name = b.optString("name", "Подборка YT Music").trim();
                if (name.isEmpty()) name = "Подборка YT Music";
                JSONArray tracks = b.optJSONArray("tracks");
                if (tracks == null) tracks = new JSONArray();
                String cover = "";
                for (int i = 0; i < tracks.length(); i++) {
                    String a = tracks.getJSONObject(i).optString("artwork", "");
                    if (!a.isEmpty()) {
                        cover = a;
                        break;
                    }
                }
                JSONObject pl = new JSONObject();
                pl.put("id", "pl_" + System.currentTimeMillis());
                pl.put("name", name);
                pl.put("description", "Сохранено из каталога YT Music (" + tracks.length() + " треков)");
                pl.put("originPlatform", "ytmusic");
                pl.put("originUrl", "");
                pl.put("cover", cover);
                pl.put("createdAt", System.currentTimeMillis() / 1000.0);
                pl.put("tracks", tracks);
                synchronized (libLock) {
                    JSONArray pls = libState.optJSONArray("playlists");
                    JSONArray next = new JSONArray();
                    next.put(pl);
                    if (pls != null) {
                        for (int i = 0; i < pls.length(); i++) next.put(pls.getJSONObject(i));
                    }
                    libState.put("playlists", next);
                    saveLibraryLocked();
                }
                sendJson(out, 200, pl.toString());
            } else if (path.equals("/api/vibe")) {
                JSONObject req = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                String character = req.optString("character", "balance");
                String energy = req.optString("energy", "any");
                String focusRaw = req.optString("focusArtist", "").trim();
                int limit = Math.max(8, Math.min(28, req.optInt("limit", 18)));

                List<String> disliked = new ArrayList<String>();
                List<String> excluded = new ArrayList<String>();
                JSONArray exArr = req.optJSONArray("excludeIds");
                if (exArr != null) {
                    for (int i = 0; i < exArr.length(); i++) excluded.add(exArr.optString(i, ""));
                }
                JSONArray disArr = req.optJSONArray("dislikedIds");
                if (disArr != null) {
                    for (int i = 0; i < disArr.length(); i++) {
                        String did = disArr.optString(i, "");
                        disliked.add(did);
                        excluded.add(did);
                    }
                }

                List<JSONObject> likedAll = new ArrayList<JSONObject>();
                List<String> likedIds = new ArrayList<String>();
                JSONArray reqLiked = req.optJSONArray("liked");
                if (reqLiked != null) {
                    for (int i = 0; i < reqLiked.length(); i++) {
                        JSONObject t = reqLiked.optJSONObject(i);
                        if (t != null && !t.optString("id", "").isEmpty() && !likedIds.contains(t.optString("id"))) {
                            likedIds.add(t.optString("id"));
                            likedAll.add(t);
                        }
                    }
                }
                synchronized (libLock) {
                    JSONArray dbL = libState.optJSONArray("liked");
                    if (dbL != null) {
                        for (int i = 0; i < dbL.length(); i++) {
                            JSONObject t = dbL.optJSONObject(i);
                            if (t != null && !t.optString("id", "").isEmpty() && !likedIds.contains(t.optString("id"))) {
                                likedIds.add(t.optString("id"));
                                likedAll.add(t);
                            }
                        }
                    }
                }

                List<String> seedArtists = new ArrayList<String>();
                if (!focusRaw.isEmpty()) seedArtists.add(focusRaw);
                for (JSONObject t : likedAll) {
                    String a = t.optString("artist", "").replace("- Topic", "").replace("Official", "").trim();
                    int comma = a.indexOf(',');
                    if (comma > 0) a = a.substring(0, comma).trim();
                    String al = a.toLowerCase(Locale.ROOT);
                    if (a.isEmpty() || al.equals("на устройстве") || al.equals("yt music") || al.equals("исполнитель")) continue;
                    boolean dup = false;
                    for (String ex : seedArtists) {
                        if (ex.equalsIgnoreCase(a)) { dup = true; break; }
                    }
                    if (!dup && seedArtists.size() < 7) seedArtists.add(a);
                }

                String energyMod = "";
                String energyFallback = "Vanant Кино Три дня дождя Miyagi Молчат Дома The Weeknd";
                String reasonFallback = "Поток IZNOFY";
                if ("drive".equals(energy)) {
                    energyMod = "драйв энергичная";
                    energyFallback = "DVRST Kordhell Miyagi Phonk драйв хиты";
                    reasonFallback = "Бодрый поток";
                } else if ("chill".equals(energy)) {
                    energyMod = "спокойная атмосферная";
                    energyFallback = "спокойная атмосферная музыка ночь инди";
                    reasonFallback = "Спокойная волна";
                } else if ("dark".equals(energy)) {
                    energyMod = "мрачный атмосферный вайб";
                    energyFallback = "Vanant Молчат Дома Три дня дождя darkwave пост-панк";
                    reasonFallback = "Тёмный вайб";
                }

                String[] flavors = new String[]{"", "лучшие треки", "микс", "похожие", "радио", "remix", "хиты"};
                int shift = (int) ((System.currentTimeMillis() / 100L) % 97);
                String flavor = flavors[shift % flavors.length];

                // Collect YT Music radio graph seeds (RDAMVM{vid}) from likedAll
                List<String[]> radioSeeds = new ArrayList<String[]>();
                List<String> seenRVids = new ArrayList<String>();
                for (JSONObject t : likedAll) {
                    if ("ytmusic".equals(t.optString("source", ""))) {
                        String sv = t.optString("sourceId", "").trim();
                        if (RE_YT_VID.matcher(sv).matches() && !seenRVids.contains(sv)) {
                            if (!focusRaw.isEmpty() && !t.optString("artist", "").toLowerCase(Locale.ROOT).contains(focusRaw.toLowerCase(Locale.ROOT))) {
                                continue;
                            }
                            seenRVids.add(sv);
                            String tt = t.optString("title", "").trim();
                            radioSeeds.add(new String[]{sv, tt.isEmpty() ? "Радио по вайбу" : "Похоже на «" + tt + "»"});
                        }
                    }
                }
                List<String[]> chosenRadio = new ArrayList<String[]>();
                if (!radioSeeds.isEmpty()) {
                    chosenRadio.add(radioSeeds.get(0));
                    if (radioSeeds.size() > 1) {
                        chosenRadio.add(radioSeeds.get(1 + (shift % (radioSeeds.size() - 1))));
                    }
                } else if (focusRaw.isEmpty()) {
                    String[] defSeeds = new String[]{"HR5zpFs7YpY", "4NRXx6U8ABQ", "9yM-yU2rL38", "yJg-Y5byMMw"};
                    chosenRadio.add(new String[]{defSeeds[shift % defSeeds.length], "Бесконечный поток IZNOFY"});
                    chosenRadio.add(new String[]{defSeeds[(shift + 1) % defSeeds.length], "Бесконечный поток IZNOFY"});
                }

                List<String[]> queries = new ArrayList<String[]>();
                if (!focusRaw.isEmpty()) {
                    queries.add(new String[]{(focusRaw + " " + energyMod + " " + flavor).trim(), "Фокус вайба · ♥ " + focusRaw});
                    queries.add(new String[]{focusRaw + " похожие треки микс", "Похоже на ♥ " + focusRaw});
                } else if (seedArtists.size() >= 2) {
                    String a0 = seedArtists.get(shift % seedArtists.size());
                    String a1 = seedArtists.get((shift + 1) % seedArtists.size());
                    queries.add(new String[]{(a0 + " " + energyMod + " " + flavor).trim(), "На основе ♥ " + a0});
                    queries.add(new String[]{a0 + " " + a1 + " микс", "Вайб ♥ " + a0 + " × " + a1});
                } else if (seedArtists.size() == 1) {
                    String a0 = seedArtists.get(0);
                    queries.add(new String[]{(a0 + " " + energyMod + " " + flavor).trim(), "На основе ♥ " + a0});
                } else {
                    queries.add(new String[]{energyFallback, reasonFallback});
                }

                List<JSONObject> discovered = new ArrayList<JSONObject>();
                List<JSONObject> relaxedPool = new ArrayList<JSONObject>();
                List<String> seenSigs = new ArrayList<String>();
                List<String> seenRelaxed = new ArrayList<String>();

                List<JSONArray> rawBatches = new ArrayList<JSONArray>();
                for (int rIdx = 0; rIdx < chosenRadio.size(); rIdx++) {
                    String[] rs = chosenRadio.get(rIdx);
                    rawBatches.add(fetchYTMusicRadioJava(rs[0], rs[1]));
                }
                for (int qIdx = 0; qIdx < Math.min(2, queries.size()); qIdx++) {
                    String[] qr = queries.get(qIdx);
                    JSONArray found = searchPipedYTMusic(qr[0], "music_songs", "").optJSONArray("tracks");
                    if (found == null || found.length() == 0) {
                        found = searchHotplayerRU(qr[0], "ytmusic", 10, "", "");
                    }
                    JSONArray tagged = new JSONArray();
                    if (found != null) {
                        for (int i = 0; i < Math.min(12, found.length()); i++) {
                            JSONObject cand = new JSONObject(found.getJSONObject(i).toString());
                            cand.put("vibeReason", qr[1]);
                            tagged.put(cand);
                        }
                    }
                    rawBatches.add(tagged);
                }

                for (JSONArray batch : rawBatches) {
                    if (batch == null) continue;
                    for (int i = 0; i < batch.length(); i++) {
                        JSONObject cand = batch.optJSONObject(i);
                        if (cand == null) continue;
                        String cid = cand.optString("id", "");
                        String sig = (cand.optString("artist", "") + "::" + cand.optString("title", "")).toLowerCase(Locale.ROOT);
                        if (cid.isEmpty() || disliked.contains(cid)) continue;
                        if (!seenRelaxed.contains(sig)) {
                            seenRelaxed.add(sig);
                            relaxedPool.add(cand);
                        }
                        if (excluded.contains(cid) || seenSigs.contains(sig)) continue;
                        if ("discovery".equals(character) && likedIds.contains(cid)) continue;
                        seenSigs.add(sig);
                        discovered.add(cand);
                    }
                }

                // Hop-2 radio graph expansion when exclusions ate most tracks
                if (discovered.size() < limit / 2) {
                    List<JSONObject> hopSrc = discovered.isEmpty() ? relaxedPool : discovered;
                    for (int i = 0; i < hopSrc.size(); i++) {
                        JSONObject hc = hopSrc.get((i + shift) % hopSrc.size());
                        if ("ytmusic".equals(hc.optString("source", ""))) {
                            String hv = hc.optString("sourceId", "");
                            if (RE_YT_VID.matcher(hv).matches() && !seenRVids.contains(hv)) {
                                seenRVids.add(hv);
                                JSONArray hBatch = fetchYTMusicRadioJava(hv, "Глубокий поток · " + hc.optString("artist", "YT Music"));
                                for (int j = 0; j < hBatch.length(); j++) {
                                    JSONObject cand = hBatch.optJSONObject(j);
                                    if (cand == null) continue;
                                    String cid = cand.optString("id", "");
                                    String sig = (cand.optString("artist", "") + "::" + cand.optString("title", "")).toLowerCase(Locale.ROOT);
                                    if (cid.isEmpty() || disliked.contains(cid)) continue;
                                    if (!seenRelaxed.contains(sig)) {
                                        seenRelaxed.add(sig);
                                        relaxedPool.add(cand);
                                    }
                                    if (excluded.contains(cid) || seenSigs.contains(sig)) continue;
                                    if ("discovery".equals(character) && likedIds.contains(cid)) continue;
                                    seenSigs.add(sig);
                                    discovered.add(cand);
                                }
                                break;
                            }
                        }
                    }
                }
                Collections.shuffle(discovered);

                List<JSONObject> familiarPool = new ArrayList<JSONObject>();
                if (!"discovery".equals(character) && !likedAll.isEmpty()) {
                    for (int i = 0; i < likedAll.size(); i++) {
                        JSONObject lt = new JSONObject(likedAll.get((i + shift) % likedAll.size()).toString());
                        String lid = lt.optString("id", "");
                        if (lid.isEmpty() || excluded.contains(lid)) continue;
                        if (!focusRaw.isEmpty() && !lt.optString("artist", "").toLowerCase(Locale.ROOT).contains(focusRaw.toLowerCase(Locale.ROOT))) continue;
                        lt.put("vibeReason", "Из вашего Избранного ♥");
                        familiarPool.add(lt);
                    }
                }

                JSONArray finalWave = new JSONArray();
                int dIdx = 0, fIdx = 0, step = 0;
                while (finalWave.length() < limit && (dIdx < discovered.size() || fIdx < familiarPool.size())) {
                    if ("familiar".equals(character)) {
                        if (fIdx < familiarPool.size()) finalWave.put(familiarPool.get(fIdx++));
                        if (finalWave.length() < limit && dIdx < discovered.size()) finalWave.put(discovered.get(dIdx++));
                    } else if ("discovery".equals(character)) {
                        if (dIdx < discovered.size()) finalWave.put(discovered.get(dIdx++));
                        else break;
                    } else {
                        if (step % 4 == 1 && fIdx < familiarPool.size()) finalWave.put(familiarPool.get(fIdx++));
                        else if (dIdx < discovered.size()) finalWave.put(discovered.get(dIdx++));
                        else if (fIdx < familiarPool.size()) finalWave.put(familiarPool.get(fIdx++));
                    }
                    step++;
                }

                // Guarantee non-empty infinite wave batch
                if (finalWave.length() < Math.min(6, limit) && !relaxedPool.isEmpty()) {
                    Collections.shuffle(relaxedPool);
                    List<String> already = new ArrayList<String>();
                    for (int i = 0; i < finalWave.length(); i++) {
                        already.add(finalWave.getJSONObject(i).optString("id", ""));
                    }
                    for (JSONObject rp : relaxedPool) {
                        String rid = rp.optString("id", "");
                        if (!already.contains(rid)) {
                            finalWave.put(rp);
                            already.add(rid);
                            if (finalWave.length() >= limit) break;
                        }
                    }
                }

                JSONArray seedsJson = new JSONArray();
                for (int i = 0; i < Math.min(6, seedArtists.size()); i++) seedsJson.put(seedArtists.get(i));

                JSONObject vResp = new JSONObject();
                vResp.put("tracks", finalWave);
                vResp.put("seedArtists", seedsJson);
                vResp.put("basedOnLikesCount", likedAll.size());
                vResp.put("character", character);
                vResp.put("energy", energy);
                sendJson(out, 200, vResp.toString());
            } else if (path.equals("/api/home")) {
                JSONArray ytAll = searchPipedYTMusic("Русские хиты 2026 Кино Три дня дождя Miyagi", "music_songs", "").optJSONArray("tracks");
                JSONArray ytTrending = new JSONArray();
                JSONObject vanantFeatured = makeVanantFeaturedTrack();
                ytTrending.put(vanantFeatured);
                if (ytAll != null) {
                    for (int i = 0; i < Math.min(12, ytAll.length()); i++) {
                        JSONObject item = ytAll.getJSONObject(i);
                        if (!"ytmusic:vgNYk1_Iwlk".equals(item.optString("id", ""))) {
                            ytTrending.put(item);
                        }
                    }
                }
                JSONArray scVibes = searchHotplayerRU("DVRST Phonk", "soundcloud", 8, "", "");
                JSONArray audiusGems = searchHotplayerRU("Молчат Дома", "audius", 8, "", "");
                JSONArray flow = new JSONArray();
                for (int i = 0; i < ytTrending.length(); i++) flow.put(ytTrending.getJSONObject(i));
                for (int i = 0; i < Math.min(4, scVibes.length()); i++) flow.put(scVibes.getJSONObject(i));
                for (int i = 0; i < Math.min(4, audiusGems.length()); i++) flow.put(audiusGems.getJSONObject(i));

                JSONArray qt = new JSONArray();
                JSONObject q1 = new JSONObject();
                q1.put("id", "preset-ytm-all");
                q1.put("platform", "ytmusic");
                q1.put("title", "Суперхиты YT Music 2026");
                q1.put("subtitle", "Топ песен из глобального и российского YT Music");
                q1.put("url", "preset://ytm-hits");
                q1.put("badge", "YT Music");
                q1.put("trackCount", 12);
                qt.put(q1);

                JSONObject q2 = new JSONObject();
                q2.put("id", "preset-yandex-wave");
                q2.put("platform", "yandex");
                q2.put("title", "Моя Волна • Русские Хиты");
                q2.put("subtitle", "Лучшие треки Яндекс Музыки без VPN");
                q2.put("url", "preset://yandex-wave");
                q2.put("badge", "Яндекс Музыка");
                q2.put("trackCount", 12);
                qt.put(q2);

                JSONObject resp = new JSONObject();
                resp.put("flow", flow);
                resp.put("ytTrending", ytTrending);
                resp.put("scVibes", scVibes);
                resp.put("audiusGems", audiusGems);
                resp.put("quickTransfers", qt);
                sendJson(out, 200, resp.toString());
            } else if (path.equals("/api/search")) {
                String q = qs.get("q");
                String src = qs.containsKey("source") ? qs.get("source") : "all";
                JSONObject piped = searchPipedYTMusic(q, "music_songs", "");
                JSONArray ytTracks = piped.optJSONArray("tracks");
                if (ytTracks == null) ytTracks = new JSONArray();
                String nextTok = piped.optString("nextPage", "");

                JSONArray ru = searchHotplayerRU(q, "soundcloud", 10, "", q);
                JSONArray scTracks = new JSONArray();
                JSONArray auTracks = new JSONArray();
                for (int i = 0; i < ru.length(); i++) {
                    JSONObject t = new JSONObject(ru.getJSONObject(i).toString());
                    String assigned = i < 6 ? "soundcloud" : "audius";
                    t.put("source", assigned);
                    t.put("id", assigned + ":" + t.optString("sourceId"));
                    if (assigned.equals("soundcloud")) scTracks.put(t);
                    else auTracks.put(t);
                }

                JSONArray filtered = new JSONArray();
                if ("ytmusic".equals(src)) filtered = ytTracks;
                else if ("soundcloud".equals(src)) filtered = scTracks;
                else if ("audius".equals(src)) filtered = auTracks;
                else {
                    int maxL = Math.max(ytTracks.length(), scTracks.length());
                    for (int i = 0; i < maxL; i++) {
                        if (i < ytTracks.length()) filtered.put(ytTracks.getJSONObject(i));
                        if (i < scTracks.length()) filtered.put(scTracks.getJSONObject(i));
                        if (i < auTracks.length()) filtered.put(auTracks.getJSONObject(i));
                    }
                }

                JSONObject counts = new JSONObject();
                counts.put("ytmusic", ytTracks.length());
                counts.put("soundcloud", scTracks.length());
                counts.put("audius", auTracks.length());
                JSONObject resp = new JSONObject();
                resp.put("tracks", filtered);
                resp.put("nextPage", nextTok);
                resp.put("counts", counts);
                sendJson(out, 200, resp.toString());
            } else if (path.equals("/api/lyrics")) {
                int lyrDur = 0;
                try {
                    if (qs.containsKey("duration")) lyrDur = Integer.parseInt(qs.get("duration"));
                } catch (Exception ignored) {
                }
                JSONObject lyr = fetchKaraokeLyrics(qs.containsKey("artist") ? qs.get("artist") : "", qs.containsKey("title") ? qs.get("title") : "", lyrDur);
                if (lyr == null) {
                    sendJson(out, 404, "{\"detail\":\"Текст не найден\"}");
                } else {
                    sendJson(out, 200, lyr.toString());
                }
            } else if (path.equals("/api/resolve")) {
                JSONObject req = new JSONObject(new String(reqBody, StandardCharsets.UTF_8));
                String title = req.optString("title", "");
                String artist = req.optString("artist", "");
                int reqDur = req.optInt("duration", 0);
                String kind = req.optString("kind", "track");
                boolean skipTurbo = req.optBoolean("skipTurbo", false);
                String source = req.optString("preferredSource", req.optString("source", "ytmusic"));
                if (source.isEmpty()) source = "ytmusic";
                String sid = req.optString("sourceId", "");
                JSONObject meta = null;
                int dur = 0;
                String art = "";

                boolean isAudiobook = "audiobook".equals(kind) || reqDur >= 1200;
                if ((isAudiobook || skipTurbo) && "ytmusic".equals(source) && RE_YT_VID.matcher(sid).matches()) {
                    meta = extractYoutubeIosStreamJava(sid);
                }
                if (meta == null && !skipTurbo && (sid.startsWith("hp_") || sid.startsWith("lm_") || sid.startsWith("mm_"))) {
                    meta = resolveStreamMetaBySid(source, sid);
                }
                if (meta == null && !isAudiobook && !skipTurbo) {
                    JSONObject hedged = resolveTurboHedgedJava(artist, title, source, reqDur);
                    if (hedged != null) {
                        meta = hedged.optJSONObject("meta");
                        sid = hedged.optString("sid", sid);
                        dur = hedged.optInt("dur", reqDur);
                        art = hedged.optString("artwork", "");
                        title = hedged.optString("title", title);
                        artist = hedged.optString("artist", artist);
                    }
                }
                if (meta == null && !isAudiobook && !skipTurbo && System.currentTimeMillis() >= epsilonBlockedUntil) {
                    String ytVid = sid;
                    if (!RE_YT_VID.matcher(ytVid).matches()) {
                        JSONArray yf = searchPipedYTMusic((cleanYTMArtist(artist) + " " + cleanSearchTitle(title)).trim(), "music_songs", "").optJSONArray("tracks");
                        if (yf != null && yf.length() > 0) ytVid = yf.getJSONObject(0).optString("sourceId", "");
                    }
                    if (RE_YT_VID.matcher(ytVid).matches()) {
                        JSONObject em = extractEpsilonYTMP3(ytVid);
                        if (em != null) {
                            meta = em;
                            source = "ytmusic";
                            sid = "eps_" + ytVid;
                        }
                    }
                }
                if (meta == null && "ytmusic".equals(source)) {
                    String ytVid = sid;
                    if (!RE_YT_VID.matcher(ytVid).matches()) {
                        JSONArray yf = searchPipedYTMusic((cleanYTMArtist(artist) + " " + cleanSearchTitle(title)).trim(), "music_songs", "").optJSONArray("tracks");
                        if (yf != null && yf.length() > 0) ytVid = yf.getJSONObject(0).optString("sourceId", "");
                    }
                    if (RE_YT_VID.matcher(ytVid).matches()) {
                        JSONObject ym = extractYoutubeIosStreamJava(ytVid);
                        if (ym != null) {
                            meta = ym;
                            sid = ytVid;
                        }
                    }
                }
                if (meta == null) {
                    sendJson(out, 404, "{\"detail\":\"Трек не найден\"}");
                } else {
                    if (dur == 0) dur = meta.optInt("duration", reqDur);
                    JSONObject res = new JSONObject();
                    res.put("activeSource", source);
                    res.put("sourceId", sid);
                    res.put("streamUrl", "/api/stream/" + source + "/" + URLEncoder.encode(sid, "UTF-8"));
                    res.put("bitrate", meta.optInt("abr", 320));
                    res.put("mime", meta.optString("mime", "audio/mpeg"));
                    res.put("container", meta.optString("container", "mp3"));
                    res.put("duration", dur);
                    res.put("artwork", art);
                    res.put("matchedTitle", title);
                    res.put("matchedArtist", artist);
                    res.put("wasFallback", false);
                    res.put("requestedSource", source);
                    sendJson(out, 200, res.toString());
                }
            } else if (path.startsWith("/api/stream/")) {
                String rest = path.substring("/api/stream/".length());
                int slash = rest.indexOf('/');
                String source = rest.substring(0, slash);
                String sid = URLDecoder.decode(rest.substring(slash + 1), "UTF-8");
                String ramKey = source + ":" + sid;

                // Direct streaming proxy for large fMP4 YouTube audio (audiobooks / long tracks) — zero RAM buffering!
                if ("ytmusic".equals(source) && RE_YT_VID.matcher(sid).matches()) {
                    JSONObject ytMeta = resolveStreamMetaBySid(source, sid);
                    if (ytMeta == null) {
                        sendBytes(out, 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8), null);
                    } else {
                        HttpURLConnection uc = null;
                        try {
                            uc = (HttpURLConnection) new URL(ytMeta.getString("url")).openConnection();
                            uc.setConnectTimeout(8000);
                            uc.setReadTimeout(20000);
                            uc.setRequestProperty("User-Agent", "com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2 like Mac OS X)");
                            if (!rangeHeader.isEmpty()) uc.setRequestProperty("Range", rangeHeader);
                            int code = uc.getResponseCode();
                            String ct = uc.getContentType();
                            if (ct == null || ct.isEmpty()) ct = "audio/mp4";
                            int clen = uc.getContentLength();
                            String cr = uc.getHeaderField("Content-Range");
                            StringBuilder hdr = new StringBuilder();
                            hdr.append("HTTP/1.1 ").append(code == 206 ? "206 Partial Content" : "200 OK").append("\r\n");
                            hdr.append("Content-Type: ").append(ct).append("\r\n");
                            hdr.append("Accept-Ranges: bytes\r\n");
                            if (cr != null && !cr.isEmpty()) hdr.append("Content-Range: ").append(cr).append("\r\n");
                            if (clen > 0) hdr.append("Content-Length: ").append(clen).append("\r\n");
                            hdr.append("Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
                            out.write(hdr.toString().getBytes(StandardCharsets.UTF_8));
                            out.flush();
                            InputStream uin = uc.getInputStream();
                            byte[] buf = new byte[32768];
                            int n;
                            while ((n = uin.read(buf)) != -1) {
                                out.write(buf, 0, n);
                            }
                            out.flush();
                        } finally {
                            if (uc != null) uc.disconnect();
                        }
                    }
                    return;
                }

                boolean hasRange = rangeHeader.startsWith("bytes=");
                int reqStart = 0;
                int reqEnd = -1;
                if (hasRange) {
                    String[] se = rangeHeader.substring(6).split("-", 2);
                    if (se.length > 0 && !se[0].isEmpty()) {
                        try {
                            reqStart = Math.max(0, Integer.parseInt(se[0].trim()));
                        } catch (Exception ignored) {
                        }
                    }
                    if (se.length > 1 && !se[1].isEmpty()) {
                        try {
                            reqEnd = Integer.parseInt(se[1].trim());
                        } catch (Exception ignored) {
                        }
                    }
                }

                byte[] cachedMp3 = ramAudio.get(ramKey);
                if (cachedMp3 != null && cachedMp3.length > 0) {
                    int total = cachedMp3.length;
                    if (hasRange) {
                        int startB = Math.min(reqStart, Math.max(0, total - 1));
                        int endB = (reqEnd >= 0) ? Math.min(reqEnd, total - 1) : (total - 1);
                        if (endB < startB) endB = startB;
                        byte[] slice = new byte[endB - startB + 1];
                        System.arraycopy(cachedMp3, startB, slice, 0, slice.length);
                        sendBytes(out, 206, "audio/mpeg", slice, "Accept-Ranges: bytes\r\nContent-Range: bytes " + startB + "-" + endB + "/" + total + "\r\n");
                    } else {
                        sendBytes(out, 200, "audio/mpeg", cachedMp3, "Accept-Ranges: bytes\r\n");
                    }
                } else {
                    Mp3Download dl;
                    boolean startNew = false;
                    synchronized (mp3Dls) {
                        dl = mp3Dls.get(ramKey);
                        if (dl == null) {
                            dl = new Mp3Download();
                            mp3Dls.put(ramKey, dl);
                            startNew = true;
                        }
                    }
                    if (startNew) {
                        JSONObject meta = resolveStreamMetaBySid(source, sid);
                        if (meta == null) {
                            synchronized (dl.lock) {
                                dl.err = true;
                                dl.done = true;
                                dl.lock.notifyAll();
                            }
                            mp3Dls.remove(ramKey);
                        } else {
                            pool.execute(new Mp3DownloadTask(
                                    dl,
                                    meta.getString("url"),
                                    meta.optString("referer", "https://box.hitplayer.ru/"),
                                    meta.optString("origin", ""),
                                    ramKey,
                                    ramAudio,
                                    mp3Dls
                            ));
                        }
                    }

                    int curLen;
                    int knownTotal;
                    boolean isDone;
                    boolean isErr;
                    synchronized (dl.lock) {
                        while (!dl.done && (dl.buf.size() <= reqStart || (hasRange && dl.total <= 0))) {
                            try {
                                dl.lock.wait(250);
                            } catch (InterruptedException ignored) {
                                break;
                            }
                        }
                        curLen = dl.buf.size();
                        knownTotal = dl.total > 0 ? dl.total : (dl.done ? curLen : 0);
                        isDone = dl.done;
                        isErr = dl.err;
                    }

                    if (isErr && curLen == 0) {
                        sendBytes(out, 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8), null);
                    } else if (hasRange && knownTotal > 0) {
                        int startB = Math.min(reqStart, Math.max(0, knownTotal - 1));
                        int endB = (reqEnd >= 0) ? Math.min(reqEnd, knownTotal - 1) : (knownTotal - 1);
                        if (endB < startB) endB = startB;
                        int sliceLen = endB - startB + 1;
                        String hdr = "HTTP/1.1 206 Partial Content\r\nContent-Type: audio/mpeg\r\nAccept-Ranges: bytes\r\n" +
                                "Content-Range: bytes " + startB + "-" + endB + "/" + knownTotal + "\r\n" +
                                "Content-Length: " + sliceLen + "\r\n" +
                                "Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
                        out.write(hdr.getBytes(StandardCharsets.UTF_8));
                        out.flush();

                        int pos = startB;
                        while (pos <= endB) {
                            byte[] chunk = null;
                            synchronized (dl.lock) {
                                while (dl.buf.size() <= pos && !dl.done) {
                                    try {
                                        dl.lock.wait(250);
                                    } catch (InterruptedException ignored) {
                                        break;
                                    }
                                }
                                int availEnd = Math.min(dl.buf.size(), endB + 1);
                                if (availEnd > pos) {
                                    byte[] all = dl.buf.toByteArray();
                                    chunk = new byte[availEnd - pos];
                                    System.arraycopy(all, pos, chunk, 0, chunk.length);
                                } else if (dl.done) {
                                    break;
                                }
                            }
                            if (chunk != null && chunk.length > 0) {
                                out.write(chunk);
                                out.flush();
                                pos += chunk.length;
                            }
                        }
                    } else {
                        String hdr = "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\n" +
                                (knownTotal > 0 ? "Content-Length: " + knownTotal + "\r\n" : "") + "Connection: close\r\n\r\n";
                        out.write(hdr.getBytes(StandardCharsets.UTF_8));
                        out.flush();

                        int pos = 0;
                        while (true) {
                            byte[] chunk = null;
                            synchronized (dl.lock) {
                                while (dl.buf.size() <= pos && !dl.done) {
                                    try {
                                        dl.lock.wait(250);
                                    } catch (InterruptedException ignored) {
                                        break;
                                    }
                                }
                                if (dl.buf.size() > pos) {
                                    byte[] all = dl.buf.toByteArray();
                                    chunk = new byte[all.length - pos];
                                    System.arraycopy(all, pos, chunk, 0, chunk.length);
                                } else if (dl.done) {
                                    break;
                                }
                            }
                            if (chunk != null && chunk.length > 0) {
                                out.write(chunk);
                                out.flush();
                                pos += chunk.length;
                            }
                        }
                    }
                }
            } else if (path.equals("/api/img")) {
                String u = qs.get("url");
                if (u != null) {
                    u = u.replace("piped-proxy.ducks.party", "proxy.piped.private.coffee");
                }
                byte[] hit = u != null ? imgCache.get(u) : null;
                if (hit != null) {
                    sendBytes(out, 200, "image/jpeg", hit, "Cache-Control: public, max-age=86400\r\n");
                } else if (u != null && !u.isEmpty()) {
                    HttpURLConnection ic = (HttpURLConnection) new URL(u).openConnection();
                    ic.setConnectTimeout(2000);
                    ic.setReadTimeout(2000);
                    ic.setRequestProperty("User-Agent", UA);
                    byte[] data = readAll(ic.getInputStream(), 1572864);
                    ic.disconnect();
                    synchronized (imgCache) {
                        imgCache.put(u, data);
                        if (imgCache.size() > 120) {
                            imgCache.remove(imgCache.keySet().iterator().next());
                        }
                    }
                    sendBytes(out, 200, "image/jpeg", data, "Cache-Control: public, max-age=86400\r\n");
                }
            } else if (path.equals("/api/library")) {
                synchronized (libLock) {
                    sendJson(out, 200, libState.toString());
                }
            } else if (path.equals("/api/likes/toggle")) {
                JSONObject tr = new JSONObject(new String(reqBody, StandardCharsets.UTF_8)).getJSONObject("track");
                String tid = tr.optString("id");
                boolean liked = false;
                synchronized (libLock) {
                    JSONArray arr = libState.optJSONArray("liked");
                    JSONArray next = new JSONArray();
                    boolean removed = false;
                    for (int i = 0; i < arr.length(); i++) {
                        if (arr.getJSONObject(i).optString("id").equals(tid)) removed = true;
                        else next.put(arr.getJSONObject(i));
                    }
                    if (!removed) {
                        JSONArray withNew = new JSONArray();
                        withNew.put(tr);
                        for (int i = 0; i < next.length(); i++) withNew.put(next.getJSONObject(i));
                        libState.put("liked", withNew);
                        liked = true;
                    } else {
                        libState.put("liked", next);
                    }
                    saveLibraryLocked();
                }
                sendJson(out, 200, "{\"liked\":" + liked + "}");
            } else if (path.equals("/api/history")) {
                JSONObject tr = new JSONObject(new String(reqBody, StandardCharsets.UTF_8)).optJSONObject("track");
                if (tr != null) {
                    synchronized (libLock) {
                        JSONArray arr = libState.optJSONArray("history");
                        JSONArray next = new JSONArray();
                        next.put(tr);
                        for (int i = 0; i < arr.length() && next.length() < 35; i++) {
                            if (!arr.getJSONObject(i).optString("id").equals(tr.optString("id"))) {
                                next.put(arr.getJSONObject(i));
                            }
                        }
                        libState.put("history", next);
                        saveLibraryLocked();
                    }
                }
                sendJson(out, 200, "{\"ok\":true}");
            } else if (path.equals("/api/import/extract")) {
                JSONObject b = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                int[] st = new int[]{200};
                JSONObject res = extractImportPlaylist(b, st);
                sendJson(out, st[0], res.toString());
            } else if (path.equals("/api/import/commit")) {
                JSONObject b = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                int[] st = new int[]{200};
                JSONObject res = commitImportPlaylist(b, st);
                sendJson(out, st[0], res.toString());
            } else if (path.equals("/api/playlists")) {
                if (method.equals("POST")) {
                    JSONObject b = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                    String plName = b.optString("name", "Новый плейлист").trim();
                    if (plName.isEmpty()) plName = "Новый плейлист";
                    JSONObject pl = new JSONObject();
                    pl.put("id", "pl_" + System.currentTimeMillis());
                    pl.put("name", plName);
                    pl.put("description", b.optString("description", ""));
                    pl.put("originPlatform", "iznofy");
                    pl.put("originUrl", "");
                    pl.put("cover", "");
                    pl.put("createdAt", System.currentTimeMillis() / 1000.0);
                    pl.put("trackCount", 0);
                    pl.put("tracks", new JSONArray());
                    synchronized (libLock) {
                        JSONArray pls = libState.optJSONArray("playlists");
                        JSONArray next = new JSONArray();
                        next.put(pl);
                        if (pls != null) {
                            for (int i = 0; i < pls.length(); i++) next.put(pls.getJSONObject(i));
                        }
                        libState.put("playlists", next);
                        saveLibraryLocked();
                    }
                    sendJson(out, 200, pl.toString());
                } else {
                    synchronized (libLock) {
                        JSONArray pls = libState.optJSONArray("playlists");
                        sendJson(out, 200, (pls != null ? pls : new JSONArray()).toString());
                    }
                }
            } else if (path.startsWith("/api/playlists/")) {
                String rest = path.substring("/api/playlists/".length());
                String[] parts = rest.split("/");
                String plId = parts.length > 0 ? parts[0] : "";
                synchronized (libLock) {
                    JSONArray pls = libState.optJSONArray("playlists");
                    if (pls == null) pls = new JSONArray();
                    int foundIdx = -1;
                    for (int i = 0; i < pls.length(); i++) {
                        if (plId.equals(pls.getJSONObject(i).optString("id"))) {
                            foundIdx = i;
                            break;
                        }
                    }
                    if (foundIdx < 0) {
                        sendJson(out, 404, "{\"detail\":\"Плейлист не найден\"}");
                    } else if (method.equals("DELETE") && parts.length == 1) {
                        JSONArray next = new JSONArray();
                        for (int i = 0; i < pls.length(); i++) {
                            if (i != foundIdx) next.put(pls.getJSONObject(i));
                        }
                        libState.put("playlists", next);
                        saveLibraryLocked();
                        sendJson(out, 200, "{\"ok\":true}");
                    } else if (parts.length >= 2 && "tracks".equals(parts[1])) {
                        JSONObject targetPl = pls.getJSONObject(foundIdx);
                        JSONArray trs = targetPl.optJSONArray("tracks");
                        if (trs == null) trs = new JSONArray();
                        if (method.equals("POST")) {
                            JSONObject b = reqBody.length > 0 ? new JSONObject(new String(reqBody, StandardCharsets.UTF_8)) : new JSONObject();
                            JSONObject tr = b.optJSONObject("track");
                            if (tr != null) {
                                trs.put(tr);
                                targetPl.put("tracks", trs);
                                targetPl.put("trackCount", trs.length());
                                if (targetPl.optString("cover", "").isEmpty() && !tr.optString("artwork", "").isEmpty()) {
                                    targetPl.put("cover", tr.optString("artwork"));
                                }
                                saveLibraryLocked();
                            }
                            sendJson(out, 200, targetPl.toString());
                        } else if (method.equals("DELETE") && parts.length >= 3) {
                            String remId = URLDecoder.decode(parts[2], "UTF-8");
                            JSONArray kept = new JSONArray();
                            for (int i = 0; i < trs.length(); i++) {
                                JSONObject t = trs.getJSONObject(i);
                                if (!remId.equals(t.optString("id"))) kept.put(t);
                            }
                            targetPl.put("tracks", kept);
                            targetPl.put("trackCount", kept.length());
                            saveLibraryLocked();
                            sendJson(out, 200, targetPl.toString());
                        } else {
                            sendJson(out, 200, targetPl.toString());
                        }
                    } else {
                        sendJson(out, 200, pls.getJSONObject(foundIdx).toString());
                    }
                }
            } else if (path.equals("/api/transfer") || path.equals("/api/transfer/demo")) {
                String platform = qs.containsKey("platform") ? qs.get("platform") : "yandex";
                String rawText = "Кино - Группа крови\nТри дня дождя - Отпускай\nThe Weeknd - Blinding Lights\nDVRST - Close Eyes";
                String name = "Импортированный плейлист";
                if (path.equals("/api/transfer") && reqBody.length > 0) {
                    JSONObject b = new JSONObject(new String(reqBody, StandardCharsets.UTF_8));
                    platform = b.optString("platform", "iznofy");
                    rawText = b.optString("rawText", rawText);
                    if (!b.optString("customName").isEmpty()) name = b.optString("customName");
                }
                JSONArray tracks = new JSONArray();
                for (String ln : rawText.split("\n")) {
                    String s = ln.trim();
                    if (s.isEmpty() || s.startsWith("#")) continue;
                    JSONArray found = searchHotplayerRU(s, "ytmusic", 1, "", s);
                    if (found.length() > 0) tracks.put(found.getJSONObject(0));
                }
                JSONObject pl = new JSONObject();
                pl.put("id", "pl_" + System.currentTimeMillis());
                pl.put("name", name);
                pl.put("description", "Полные версии треков без VPN");
                pl.put("originPlatform", platform);
                pl.put("originUrl", "");
                pl.put("cover", tracks.length() > 0 ? tracks.getJSONObject(0).optString("artwork") : "");
                pl.put("createdAt", System.currentTimeMillis() / 1000.0);
                pl.put("tracks", tracks);
                synchronized (libLock) {
                    JSONArray pls = libState.optJSONArray("playlists");
                    JSONArray next = new JSONArray();
                    next.put(pl);
                    for (int i = 0; i < pls.length(); i++) next.put(pls.getJSONObject(i));
                    libState.put("playlists", next);
                    saveLibraryLocked();
                }
                sendJson(out, 200, pl.toString());
            } else if (path.equals("/api/alternatives")) {
                sendJson(out, 200, "{\"ytmusic\":null,\"soundcloud\":null,\"audius\":null}");
            } else if (path.startsWith("/api/")) {
                sendJson(out, 404, "{\"detail\":\"API маршрут не найден\"}");
            } else {
                // Serve embedded SPA from assets/www
                AssetManager am = appCtx.getAssets();
                String assetPath = path.equals("/") ? "www/index.html" : "www" + path;
                byte[] data;
                String mime = "text/html; charset=utf-8";
                try {
                    data = readAll(am.open(assetPath), 10485760);
                    if (assetPath.endsWith(".js")) mime = "application/javascript; charset=utf-8";
                    else if (assetPath.endsWith(".css")) mime = "text/css; charset=utf-8";
                    else if (assetPath.endsWith(".png")) mime = "image/png";
                    else if (assetPath.endsWith(".json")) mime = "application/json";
                } catch (Exception e) {
                    data = readAll(am.open("www/index.html"), 1048576);
                }
                sendBytes(out, 200, mime, data, null);
            }
            socket.close();
        } catch (Exception ignored) {
            try {
                socket.close();
            } catch (Exception ignored2) {
            }
        }
    }

    static class Mp3Download {
        final Object lock = new Object();
        final ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int total = 0;
        boolean done = false;
        boolean err = false;
    }

    static class Mp3DownloadTask implements Runnable {
        private final Mp3Download dl;
        private final String urlStr;
        private final String referer;
        private final String origin;
        private final String ramKey;
        private final Map<String, byte[]> ramAudio;
        private final Map<String, Mp3Download> mp3Dls;

        Mp3DownloadTask(
                Mp3Download dl,
                String urlStr,
                String referer,
                String origin,
                String ramKey,
                Map<String, byte[]> ramAudio,
                Map<String, Mp3Download> mp3Dls
        ) {
            this.dl = dl;
            this.urlStr = urlStr;
            this.referer = referer;
            this.origin = origin;
            this.ramKey = ramKey;
            this.ramAudio = ramAudio;
            this.mp3Dls = mp3Dls;
        }

        @Override
        public void run() {
            HttpURLConnection uc = null;
            boolean ok = false;
            try {
                uc = (HttpURLConnection) new URL(urlStr).openConnection();
                uc.setConnectTimeout(9000);
                uc.setReadTimeout(35000);
                uc.setRequestProperty("User-Agent", UA);
                uc.setRequestProperty("Referer", referer);
                if (origin != null && !origin.isEmpty()) {
                    uc.setRequestProperty("Origin", origin);
                }
                int cLen = uc.getContentLength();
                if (cLen > 0) {
                    synchronized (dl.lock) {
                        dl.total = cLen;
                        dl.lock.notifyAll();
                    }
                }
                InputStream uIn = uc.getInputStream();
                byte[] tmp = new byte[32768];
                int n;
                while ((n = uIn.read(tmp)) != -1) {
                    synchronized (dl.lock) {
                        if (dl.buf.size() < 18 * 1024 * 1024) {
                            dl.buf.write(tmp, 0, n);
                        }
                        dl.lock.notifyAll();
                    }
                }
                uIn.close();
                ok = dl.buf.size() > 2048;
            } catch (Exception ignored) {
                ok = false;
            } finally {
                if (uc != null) {
                    try {
                        uc.disconnect();
                    } catch (Exception ignored) {
                    }
                }
                byte[] saved = null;
                synchronized (dl.lock) {
                    if (ok) {
                        dl.total = dl.buf.size();
                        saved = dl.buf.toByteArray();
                    } else {
                        dl.err = true;
                    }
                    dl.done = true;
                    dl.lock.notifyAll();
                }
                if (saved != null) {
                    synchronized (ramAudio) {
                        ramAudio.put(ramKey, saved);
                        while (ramAudio.size() > 3) {
                            String oldest = ramAudio.keySet().iterator().next();
                            ramAudio.remove(oldest);
                        }
                    }
                }
                mp3Dls.remove(ramKey);
            }
        }
    }
}
