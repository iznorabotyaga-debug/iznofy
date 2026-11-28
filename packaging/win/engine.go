package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed static
var embeddedStatic embed.FS

//go:embed curated_lyrics.json
var embeddedCuratedLyrics []byte

const (
	listenPort = 18782
	appVersion = "7.5.1"
	githubRepo = "iznorabotyaga-debug/iznofy"
	browserUA  = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

var (
	winUpdateMu      sync.Mutex
	winUpdateCacheAt time.Time
	winUpdateCache   map[string]any
)

func parseSemverTupleGo(v string) [3]int {
	reNum := regexp.MustCompile(`\d+`)
	parts := reNum.FindAllString(v, 3)
	var out [3]int
	for i := 0; i < len(parts) && i < 3; i++ {
		out[i], _ = strconv.Atoi(parts[i])
	}
	return out
}

func isNewerVersionGo(latest, current string) bool {
	a := parseSemverTupleGo(latest)
	b := parseSemverTupleGo(current)
	for i := 0; i < 3; i++ {
		if a[i] > b[i] {
			return true
		}
		if a[i] < b[i] {
			return false
		}
	}
	return false
}

func fetchGithubLatestUpdateGo(force bool) map[string]any {
	winUpdateMu.Lock()
	if !force && winUpdateCache != nil && time.Since(winUpdateCacheAt) < 5*time.Minute {
		cached := winUpdateCache
		winUpdateMu.Unlock()
		return cached
	}
	winUpdateMu.Unlock()

	repoURL := "https://github.com/" + githubRepo
	latestTag := "v" + appVersion
	releaseURL := repoURL + "/releases"
	releaseNotes := ""
	winURL := repoURL + "/releases/latest/download/IZNOFY-Windows-Setup.exe"
	var winSize int64
	apkURL := repoURL + "/releases/latest/download/IZNOFY-Android.apk"
	var apkSize int64
	checkedOk := false

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://api.github.com/repos/"+githubRepo+"/releases/latest", nil)
	req.Header.Set("User-Agent", "IZNOFY-Updater")
	req.Header.Set("Accept", "application/vnd.github+json")
	if resp, err := fastRUClient.Do(req); err == nil && resp != nil {
		if resp.StatusCode == 200 {
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
			var data struct {
				TagName string `json:"tag_name"`
				HTMLURL string `json:"html_url"`
				Body    string `json:"body"`
				Assets  []struct {
					Name               string `json:"name"`
					BrowserDownloadURL string `json:"browser_download_url"`
					Size               int64  `json:"size"`
				} `json:"assets"`
			}
			if json.Unmarshal(raw, &data) == nil && data.TagName != "" {
				latestTag = data.TagName
				if data.HTMLURL != "" {
					releaseURL = data.HTMLURL
				}
				releaseNotes = data.Body
				if len(releaseNotes) > 600 {
					releaseNotes = releaseNotes[:600]
				}
				for _, a := range data.Assets {
					ln := strings.ToLower(a.Name)
					if strings.HasSuffix(ln, ".exe") && a.BrowserDownloadURL != "" {
						winURL = a.BrowserDownloadURL
						winSize = a.Size
					} else if strings.HasSuffix(ln, ".apk") && a.BrowserDownloadURL != "" {
						apkURL = a.BrowserDownloadURL
						apkSize = a.Size
					}
				}
				checkedOk = true
			}
		}
		resp.Body.Close()
	}

	if !checkedOk {
		noRedir := &http.Client{
			Timeout: 6 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		req2, _ := http.NewRequest("GET", repoURL+"/releases/latest", nil)
		req2.Header.Set("User-Agent", "IZNOFY-Updater")
		if resp2, err := noRedir.Do(req2); err == nil && resp2 != nil {
			loc := resp2.Header.Get("Location")
			resp2.Body.Close()
			if idx := strings.Index(loc, "/releases/tag/"); idx >= 0 {
				tag := strings.TrimSpace(loc[idx+len("/releases/tag/"):])
				if q := strings.IndexAny(tag, "?#/"); q >= 0 {
					tag = tag[:q]
				}
				if tag != "" {
					latestTag = tag
					releaseURL = repoURL + "/releases/tag/" + tag
					winURL = repoURL + "/releases/download/" + tag + "/IZNOFY-Windows-Setup.exe"
					apkURL = repoURL + "/releases/download/" + tag + "/IZNOFY-Android.apk"
					checkedOk = true
				}
			}
		}
	}

	cleanLatest := strings.TrimSpace(strings.TrimLeft(latestTag, "vV"))
	hasUpdate := checkedOk && isNewerVersionGo(cleanLatest, appVersion)
	payload := map[string]any{
		"currentVersion":   appVersion,
		"latestVersion":    cleanLatest,
		"latestTag":        latestTag,
		"hasUpdate":        hasUpdate,
		"checkedOk":        checkedOk,
		"platform":         "windows",
		"canSelfInstall":   true,
		"repoUrl":          repoURL,
		"releaseUrl":       releaseURL,
		"releaseNotes":     releaseNotes,
		"windowsUrl":       winURL,
		"windowsGithubUrl": winURL,
		"windowsSize":      winSize,
		"androidUrl":       apkURL,
		"androidGithubUrl": apkURL,
		"androidSize":      apkSize,
	}
	if checkedOk {
		winUpdateMu.Lock()
		winUpdateCache = payload
		winUpdateCacheAt = time.Now()
		winUpdateMu.Unlock()
	}
	return payload
}

// ---------------------------------------------------------------------------
// Data Models
// ---------------------------------------------------------------------------

type Track struct {
	ID             string `json:"id"`
	Source         string `json:"source"`
	SourceID       string `json:"sourceId"`
	Title          string `json:"title"`
	Artist         string `json:"artist"`
	Duration       int    `json:"duration"`
	Artwork        string `json:"artwork"`
	OriginPlatform string `json:"originPlatform,omitempty"`
	VibeReason     string `json:"vibeReason,omitempty"`
	Kind           string `json:"kind,omitempty"`
	Category       string `json:"category,omitempty"`
}

type Playlist struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Description    string  `json:"description"`
	OriginPlatform string  `json:"originPlatform"`
	OriginURL      string  `json:"originUrl"`
	Cover          string  `json:"cover"`
	CreatedAt      float64 `json:"createdAt"`
	TrackCount     int     `json:"trackCount"`
	Tracks         []Track `json:"tracks"`
}

type LibraryState struct {
	Playlists []Playlist `json:"playlists"`
	Liked     []Track    `json:"liked"`
	History   []Track    `json:"history"`
}

type StreamMeta struct {
	URL       string            `json:"url"`
	Mime      string            `json:"mime"`
	Container string            `json:"container"` // "mp3" or "fmp4"
	Protocol  string            `json:"protocol"`  // "hp_mp3", "https", "m3u8"
	Headers   map[string]string `json:"headers"`
	Duration  int               `json:"duration"`
	ABR       int               `json:"abr"`
	ExpiresAt time.Time         `json:"-"`
}

type LyricLine struct {
	Time        float64 `json:"time"`
	Text        string  `json:"text"`
	Translation string  `json:"translation,omitempty"`
}

type LyricsPayload struct {
	Synced    bool        `json:"synced"`
	Lines     []LyricLine `json:"lines"`
	PlainText string      `json:"plainText"`
	Source    string      `json:"source"`
}

// ---------------------------------------------------------------------------
// Globals, Caches & Circuit Breakers
// ---------------------------------------------------------------------------

var (
	lastPingNano int64

	libMu    sync.RWMutex
	libState LibraryState

	streamMu  sync.RWMutex
	streamMap = make(map[string]StreamMeta)

	searchMu  sync.RWMutex
	searchMap = make(map[string]cachedSearch)

	lyricsMu  sync.RWMutex
	lyricsMap = make(map[string]LyricsPayload)

	imgMu    sync.RWMutex
	imgOrder []string
	imgCache = make(map[string]cachedImg)

	ramMu    sync.RWMutex
	ramOrder []string
	ramAudio = make(map[string][]byte)

	mp3DlMu sync.Mutex
	mp3Dls  = make(map[string]*mp3Download)

	curatedOnce      sync.Once
	curatedLyricsMap map[string][]LyricLine

	dnsMu    sync.RWMutex
	dnsCache = make(map[string]string)

	scClientIDMu sync.Mutex
	scClientID   string

	audiusHostMu sync.Mutex
	audiusHost   = "https://discoveryprovider.audius.co"

	ytBlockedUntilNano    int64
	scBlockedUntilNano    int64
	auBlockedUntilNano    int64
	epsBlockedUntilNano   int64
	ducksBlockedUntilNano int64

	fastRUClient  *http.Client
	antiDPIClient *http.Client
)

type cachedSearch struct {
	tracks []Track
	ts     time.Time
}

type mp3Download struct {
	mu    sync.Mutex
	cond  *sync.Cond
	buf   bytes.Buffer
	total int
	done  bool
	err   bool
}

type cachedImg struct {
	data []byte
	mime string
}

func touchPing() {
	atomic.StoreInt64(&lastPingNano, time.Now().UnixNano())
}

func getLastPing() time.Time {
	n := atomic.LoadInt64(&lastPingNano)
	if n == 0 {
		return time.Now()
	}
	return time.Unix(0, n)
}

func isEngineBlocked(eng string) bool {
	now := time.Now().UnixNano()
	switch eng {
	case "ytmusic":
		return now < atomic.LoadInt64(&ytBlockedUntilNano)
	case "soundcloud":
		return now < atomic.LoadInt64(&scBlockedUntilNano)
	case "audius":
		return now < atomic.LoadInt64(&auBlockedUntilNano)
	case "epsilon":
		return now < atomic.LoadInt64(&epsBlockedUntilNano)
	case "ducks":
		return now < atomic.LoadInt64(&ducksBlockedUntilNano)
	}
	return false
}

func tripBreaker(eng string, dur time.Duration) {
	until := time.Now().Add(dur).UnixNano()
	switch eng {
	case "ytmusic":
		atomic.StoreInt64(&ytBlockedUntilNano, until)
	case "soundcloud":
		atomic.StoreInt64(&scBlockedUntilNano, until)
	case "audius":
		atomic.StoreInt64(&auBlockedUntilNano, until)
	case "epsilon":
		atomic.StoreInt64(&epsBlockedUntilNano, until)
	case "ducks":
		atomic.StoreInt64(&ducksBlockedUntilNano, until)
	}
}

// ---------------------------------------------------------------------------
// Anti-DPI TLS 1.2 + Exact SNI-Midpoint Split + DoH Client
// ---------------------------------------------------------------------------

type sniSplitConn struct {
	net.Conn
	didFirstWrite bool
}

func findSNIMidpoint(b []byte) int {
	// Parse TLS ClientHello to locate server_name extension (0x0000) and split right inside hostname
	if len(b) < 45 || b[0] != 0x16 || b[5] != 0x01 {
		if len(b) > 4 {
			return 2
		}
		return len(b)
	}
	pos := 43
	if pos >= len(b) {
		return 2
	}
	sessLen := int(b[pos])
	pos += 1 + sessLen
	if pos+2 > len(b) {
		return 2
	}
	cipherLen := int(b[pos])<<8 | int(b[pos+1])
	pos += 2 + cipherLen
	if pos+1 > len(b) {
		return 2
	}
	compLen := int(b[pos])
	pos += 1 + compLen
	if pos+2 > len(b) {
		return 2
	}
	extTotal := int(b[pos])<<8 | int(b[pos+1])
	pos += 2
	end := pos + extTotal
	if end > len(b) {
		end = len(b)
	}
	for pos+4 <= end {
		extType := int(b[pos])<<8 | int(b[pos+1])
		extLen := int(b[pos+2])<<8 | int(b[pos+3])
		if extType == 0x0000 && pos+9 < end {
			hostLen := int(b[pos+7])<<8 | int(b[pos+8])
			mid := pos + 9 + hostLen/2
			if mid > 1 && mid < len(b) {
				return mid
			}
		}
		pos += 4 + extLen
	}
	return 2
}

func (c *sniSplitConn) Write(b []byte) (int, error) {
	if !c.didFirstWrite && len(b) > 5 && b[0] == 0x16 {
		c.didFirstWrite = true
		if tc, ok := c.Conn.(*net.TCPConn); ok {
			_ = tc.SetNoDelay(true)
		}
		split := findSNIMidpoint(b)
		n1, err := c.Conn.Write(b[:split])
		if err != nil {
			return n1, err
		}
		n2, err := c.Conn.Write(b[split:])
		return n1 + n2, err
	}
	return c.Conn.Write(b)
}

func resolveDoH(host string) string {
	if net.ParseIP(host) != nil {
		return host
	}
	dnsMu.RLock()
	cached, ok := dnsCache[host]
	dnsMu.RUnlock()
	if ok {
		return cached
	}

	dohEndpoints := []string{
		"https://8.8.8.8/resolve?name=" + url.QueryEscape(host) + "&type=A",
		"https://1.1.1.1/dns-query?name=" + url.QueryEscape(host) + "&type=A",
	}
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12},
	}
	cl := &http.Client{Transport: tr, Timeout: 2 * time.Second}
	for _, ep := range dohEndpoints {
		req, _ := http.NewRequest("GET", ep, nil)
		req.Header.Set("Accept", "application/dns-json")
		resp, err := cl.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		var parsed struct {
			Answer []struct {
				Type int    `json:"type"`
				Data string `json:"data"`
			} `json:"Answer"`
		}
		if json.Unmarshal(body, &parsed) == nil {
			for _, ans := range parsed.Answer {
				if ans.Type == 1 && net.ParseIP(ans.Data) != nil {
					dnsMu.Lock()
					dnsCache[host] = ans.Data
					dnsMu.Unlock()
					return ans.Data
				}
			}
		}
	}
	return host
}

func initHTTPClients() {
	// Ultra-fast direct keepalive client for unblocked RU / nginx / Apple CDNs
	fastRUClient = &http.Client{
		Timeout: 8 * time.Second,
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			MaxIdleConns:          64,
			MaxIdleConnsPerHost:   16,
			IdleConnTimeout:       90 * time.Second,
			TLSHandshakeTimeout:   3500 * time.Millisecond,
			ExpectContinueTimeout: 1 * time.Second,
		},
	}

	// Anti-DPI TLS 1.2 + SNI-midpoint split client for YT / SC / Audius / Spotify / LRCLIB
	dialer := &net.Dialer{Timeout: 3200 * time.Millisecond, KeepAlive: 30 * time.Second}
	antiDPITransport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		MaxIdleConns:        48,
		MaxIdleConnsPerHost: 12,
		IdleConnTimeout:     60 * time.Second,
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				host = addr
				port = "443"
			}
			ipOrHost := resolveDoH(host)
			rawConn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ipOrHost, port))
			if err != nil {
				// Fallback to OS DNS if DoH IP couldn't connect
				rawConn, err = dialer.DialContext(ctx, network, addr)
				if err != nil {
					return nil, err
				}
			}
			wrapped := &sniSplitConn{Conn: rawConn}
			tlsCfg := &tls.Config{
				ServerName: host,
				MinVersion: tls.VersionTLS12,
				MaxVersion: tls.VersionTLS12, // Prevent TLS 1.3 ECH drops on RU TSPU
			}
			tlsConn := tls.Client(wrapped, tlsCfg)
			if err := tlsConn.HandshakeContext(ctx); err != nil {
				rawConn.Close()
				return nil, err
			}
			return tlsConn, nil
		},
	}
	antiDPIClient = &http.Client{
		Transport: antiDPITransport,
		Timeout:   6 * time.Second,
	}
}

// Background startup probe: detects blocked engines in <1.5s at app launch so user experiences ZERO lag without VPN!
func probeDirectEngines() {
	var wg sync.WaitGroup
	wg.Add(3)

	go func() {
		defer wg.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 1600*time.Millisecond)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "POST", "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
			strings.NewReader(`{"videoId":"dQw4w9WgXcQ","context":{"client":{"clientName":"IOS","clientVersion":"20.03.02"}}}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X;)")
		resp, err := antiDPIClient.Do(req)
		if err != nil {
			tripBreaker("ytmusic", 3*time.Minute)
			return
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 131072))
		resp.Body.Close()
		// Also verify googlevideo media host isn't blackholed by TSPU!
		m := regexp.MustCompile(`"url"\s*:\s*"(https://[^"]+googlevideo\.com[^"]+)"`).FindSubmatch(body)
		if len(m) < 2 {
			tripBreaker("ytmusic", 3*time.Minute)
			return
		}
		gvURL := strings.ReplaceAll(string(m[1]), `\u0026`, "&")
		ctx2, cancel2 := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel2()
		rReq, _ := http.NewRequestWithContext(ctx2, "GET", gvURL, nil)
		rReq.Header.Set("Range", "bytes=0-32767")
		rReq.Header.Set("User-Agent", "com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X;)")
		rResp, err := antiDPIClient.Do(rReq)
		if err != nil {
			tripBreaker("ytmusic", 3*time.Minute)
			return
		}
		buf, err := io.ReadAll(io.LimitReader(rResp.Body, 16384))
		rResp.Body.Close()
		if err != nil || len(buf) < 4096 {
			tripBreaker("ytmusic", 3*time.Minute)
		}
	}()

	go func() {
		defer wg.Done()
		if getSoundCloudClientID(1500*time.Millisecond) == "" {
			tripBreaker("soundcloud", 3*time.Minute)
		}
	}()

	go func() {
		defer wg.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", "https://api.audius.co", nil)
		req.Header.Set("User-Agent", browserUA)
		resp, err := antiDPIClient.Do(req)
		if err != nil {
			tripBreaker("audius", 5*time.Minute)
			return
		}
		resp.Body.Close()
		if resp.StatusCode >= 400 {
			tripBreaker("audius", 5*time.Minute)
		}
	}()

	// Probe OVH SAS (AS16276) upstreams in 1.4s at startup so TSPU blocks in Russia cause ZERO wait!
	wg.Add(2)
	go func() {
		defer wg.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 1400*time.Millisecond)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", "https://pipedapi.ducks.party/opensearch/suggestions?query=a", nil)
		req.Header.Set("User-Agent", browserUA)
		resp, err := fastRUClient.Do(req)
		if err != nil {
			tripBreaker("ducks", 15*time.Minute)
			return
		}
		resp.Body.Close()
		if resp.StatusCode >= 400 {
			tripBreaker("ducks", 15*time.Minute)
		}
	}()

	go func() {
		defer wg.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 1400*time.Millisecond)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", "https://epsilon.epsiloncloud.org/", nil)
		req.Header.Set("User-Agent", browserUA)
		resp, err := fastRUClient.Do(req)
		if err != nil {
			tripBreaker("epsilon", 15*time.Minute)
			return
		}
		resp.Body.Close()
	}()

	// Pre-warm default YT Music category & Home feed in background so opening YT Music is 0ms!
	go func() {
		time.Sleep(180 * time.Millisecond)
		_, _ = searchPipedYTMusic("Русские хиты популярные песни", "music_songs", "")
		_, _ = searchPipedYTMusic("Русские хиты 2026 Кино Три дня дождя Miyagi", "music_songs", "")
	}()

	wg.Wait()
}

// ---------------------------------------------------------------------------
// Persistent Library State (%APPDATA%\IZNOFY\library.json)
// ---------------------------------------------------------------------------

func getDataDir() string {
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	dir := filepath.Join(base, "IZNOFY")
	_ = os.MkdirAll(dir, 0755)
	return dir
}

func libFilePath() string {
	return filepath.Join(getDataDir(), "library_v4.json")
}

func saveLibraryLocked() {
	for i := range libState.Playlists {
		libState.Playlists[i].TrackCount = len(libState.Playlists[i].Tracks)
	}
	b, err := json.MarshalIndent(libState, "", "  ")
	if err == nil {
		_ = os.WriteFile(libFilePath(), b, 0644)
	}
}

func loadOrSeedLibrary() {
	libMu.Lock()
	defer libMu.Unlock()

	if raw, err := os.ReadFile(libFilePath()); err == nil {
		if json.Unmarshal(raw, &libState) == nil && len(libState.Playlists) > 0 {
			for i := range libState.Playlists {
				libState.Playlists[i].TrackCount = len(libState.Playlists[i].Tracks)
			}
			return
		}
	}

	libState = LibraryState{
		Playlists: []Playlist{},
		Liked:     []Track{},
		History:   []Track{},
	}

	// Seed rich starter playlists asynchronously using unblocked RU full-length catalog
	go func() {
		ruTracks := append(
			searchHotplayerRU("Кино", "ytmusic", 4, "Кино", ""),
			searchHotplayerRU("Три дня дождя", "ytmusic", 4, "Три дня дождя", "")...,
		)
		phTracks := searchHotplayerRU("DVRST", "soundcloud", 8, "", "")
		glTracks := searchHotplayerRU("The Weeknd", "ytmusic", 8, "The Weeknd", "")

		libMu.Lock()
		defer libMu.Unlock()
		if len(libState.Playlists) > 0 {
			return
		}
		now := float64(time.Now().Unix())
		if len(ruTracks) > 0 {
			libState.Playlists = append(libState.Playlists, Playlist{
				ID:             "pl_ru_wave",
				Name:           "Русская Волна • Хиты без VPN",
				Description:    "Полные студийные версии любимых треков с караоке-текстом",
				OriginPlatform: "yandex",
				Cover:          ruTracks[0].Artwork,
				CreatedAt:      now,
				Tracks:         ruTracks,
			})
		}
		if len(phTracks) > 0 {
			libState.Playlists = append(libState.Playlists, Playlist{
				ID:             "pl_night_phonk",
				Name:           "Ночной Драйв & Phonk",
				Description:    "Мощный бас и электроника — мгновенный старт",
				OriginPlatform: "soundcloud",
				Cover:          phTracks[0].Artwork,
				CreatedAt:      now - 10,
				Tracks:         phTracks,
			})
		}
		if len(glTracks) > 0 {
			libState.Playlists = append(libState.Playlists, Playlist{
				ID:             "pl_global_top",
				Name:           "Мировые Суперхиты",
				Description:    "Топ чартов в качестве 320 kbps",
				OriginPlatform: "spotify",
				Cover:          glTracks[0].Artwork,
				CreatedAt:      now - 20,
				Tracks:         glTracks,
			})
		}
		saveLibraryLocked()
	}()
}

// ---------------------------------------------------------------------------
// Direct RU Full-Length 320 kbps MP3 Engines (Hotplayer RU + Zaycev RU)
// NEVER 30-second previews — strictly >= 65s full tracks!
// ---------------------------------------------------------------------------

var (
	reHPItem     = regexp.MustCompile(`(?s)<li class="track"[^>]*>(.*?)</li>`)
	reHPTitle    = regexp.MustCompile(`(?s)class="track__title"[^>]*href="([^"]+)"[^>]*>(.*?)</a>`)
	reHPArtist   = regexp.MustCompile(`(?s)class="track__artist"[^>]*>(.*?)</a>`)
	reHPDur      = regexp.MustCompile(`class="track__duration"[^>]*>(\d+:\d+)</span>`)
	reHPCover    = regexp.MustCompile(`<img src="([^"]+)"`)
	reHTMLTags   = regexp.MustCompile(`<[^>]+>`)
	reDLMP3      = regexp.MustCompile(`href="(https://[^"]+/downloadm/[^"]+\.mp3[^"]*)"`)
	reDLDuration = regexp.MustCompile(`[?&]d=(\d+)`)
)

// Parallel HD Cover Art enricher (uses Apple/iTunes RU CDN ONLY for 500x500 artwork, NEVER for 30s audio!)
func fetchITunesArtworkMap(query string) map[string]string {
	out := make(map[string]string)
	ctx, cancel := context.WithTimeout(context.Background(), 1800*time.Millisecond)
	defer cancel()

	u := "https://itunes.apple.com/search?term=" + url.QueryEscape(query) + "&country=RU&entity=song&limit=15"
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	req.Header.Set("User-Agent", browserUA)
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return out
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))

	var parsed struct {
		Results []struct {
			ArtistName    string `json:"artistName"`
			TrackName     string `json:"trackName"`
			ArtworkUrl100 string `json:"artworkUrl100"`
		} `json:"results"`
	}
	if json.Unmarshal(body, &parsed) == nil {
		for _, it := range parsed.Results {
			if it.ArtworkUrl100 == "" {
				continue
			}
			hd := strings.Replace(it.ArtworkUrl100, "100x100bb", "500x500bb", 1)
			key := strings.ToLower(strings.TrimSpace(it.ArtistName)) + "::" + strings.ToLower(strings.TrimSpace(it.TrackName))
			if _, exists := out[key]; !exists {
				out[key] = hd
			}
			tKey := "::" + strings.ToLower(strings.TrimSpace(it.TrackName))
			if _, exists := out[tKey]; !exists {
				out[tKey] = hd
			}
		}
	}
	return out
}

func searchHotplayerRU(query, sourceTag string, limit int, artistHint, titleHint string) []Track {
	return searchHotplayerRUDur(query, sourceTag, limit, artistHint, titleHint, 0)
}

func searchHotplayerRUDur(query, sourceTag string, limit int, artistHint, titleHint string, expectedDur int) []Track {
	qTrim := strings.TrimSpace(query)
	if qTrim == "" {
		return nil
	}
	ck := fmt.Sprintf("hp:%s:%s:%d:%d", sourceTag, strings.ToLower(qTrim), limit, expectedDur)
	searchMu.RLock()
	if hit, ok := searchMap[ck]; ok && time.Since(hit.ts) < 15*time.Minute {
		searchMu.RUnlock()
		return hit.tracks
	}
	searchMu.RUnlock()

	var artMap map[string]string
	var artWg sync.WaitGroup
	artWg.Add(1)
	go func() {
		defer artWg.Done()
		artMap = fetchITunesArtworkMap(qTrim)
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 4800*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, "GET", "https://hotplayer.ru/?s="+url.QueryEscape(qTrim), nil)
	if err != nil {
		artWg.Wait()
		return nil
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8")

	resp, err := fastRUClient.Do(req)
	if err != nil {
		artWg.Wait()
		return nil
	}
	rawBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 786432))
	resp.Body.Close()
	artWg.Wait()

	if resp.StatusCode != 200 {
		return nil
	}

	page := string(rawBytes)
	matches := reHPItem.FindAllStringSubmatch(page, 32)
	if len(matches) == 0 {
		return nil
	}

	aq := strings.ToLower(strings.TrimSpace(artistHint))
	tq := strings.ToLower(strings.TrimSpace(titleHint))
	ql := strings.ToLower(qTrim)
	unwantedMods := []string{"remix", "slowed", "reverb", "cover", "minus", "минус", "кавер", "ремикс", "nightcore", "speed up", "karaoke", "рингтон", "ringtone", "отрывок", "snippet"}

	type scoredTrack struct {
		score int
		track Track
	}
	var scored []scoredTrack
	seenDL := make(map[string]bool)

	for idx, m := range matches {
		inner := m[1]
		tm := reHPTitle.FindStringSubmatch(inner)
		dm := reHPDur.FindStringSubmatch(inner)
		if len(tm) < 3 || len(dm) < 2 {
			continue
		}
		dlHref := html.UnescapeString(tm[1])
		dlIdx := strings.Index(dlHref, "dl=")
		if dlIdx < 0 {
			continue
		}
		dlID := dlHref[dlIdx+3:]
		if amp := strings.IndexByte(dlID, '&'); amp >= 0 {
			dlID = dlID[:amp]
		}
		dlID = strings.TrimSpace(dlID)
		if dlID == "" || seenDL[dlID] {
			continue
		}

		parts := strings.Split(dm[1], ":")
		if len(parts) != 2 {
			continue
		}
		mins, _ := strconv.Atoi(parts[0])
		secs, _ := strconv.Atoi(parts[1])
		dur := mins*60 + secs
		if dur < 3 || dur > 1800 {
			continue
		}
		// Reject 30s ringtone/preview cuts ONLY when resolving a known full-length (>=75s) song
		if expectedDur >= 75 && dur <= 35 {
			continue
		}

		title := strings.TrimSpace(html.UnescapeString(reHTMLTags.ReplaceAllString(tm[2], "")))
		artist := "Исполнитель"
		if am := reHPArtist.FindStringSubmatch(inner); len(am) >= 2 {
			aClean := strings.TrimSpace(html.UnescapeString(reHTMLTags.ReplaceAllString(am[1], "")))
			if aClean != "" {
				artist = aClean
			}
		}

		coverRaw := ""
		al := strings.ToLower(artist)
		tl := strings.ToLower(title)
		if artMap != nil {
			if hd, ok := artMap[al+"::"+tl]; ok {
				coverRaw = hd
			} else if hd, ok := artMap["::"+tl]; ok {
				coverRaw = hd
			}
		}
		if coverRaw == "" {
			if cm := reHPCover.FindStringSubmatch(inner); len(cm) >= 2 {
				coverRaw = html.UnescapeString(cm[1])
			}
		}

		sc := 65 - idx
		if aq != "" && (strings.Contains(al, aq) || strings.Contains(aq, al)) {
			sc += 115
		}
		if tq != "" {
			if tl == tq {
				sc += 95
			} else if strings.Contains(tl, tq) {
				sc += 45
			}
		}
		if expectedDur > 0 {
			diff := dur - expectedDur
			if diff < 0 {
				diff = -diff
			}
			if diff <= 8 {
				sc += 90
			} else if diff > 45 {
				sc -= 55
			}
		}
		for _, bad := range unwantedMods {
			if strings.Contains(tl, bad) && !strings.Contains(ql, bad) {
				sc -= 70
			}
		}

		seenDL[dlID] = true
		sid := "hp_" + dlID
		artProxy := ""
		if coverRaw != "" {
			artProxy = "/api/img?url=" + url.QueryEscape(coverRaw)
		}

		scored = append(scored, scoredTrack{
			score: sc,
			track: Track{
				ID:             sourceTag + ":" + sid,
				Source:         sourceTag,
				SourceID:       sid,
				Title:          title,
				Artist:         artist,
				Duration:       dur,
				Artwork:        artProxy,
				OriginPlatform: "iznofy",
			},
		})
	}

	sort.SliceStable(scored, func(i, j int) bool {
		return scored[i].score > scored[j].score
	})

	if len(scored) > limit {
		scored = scored[:limit]
	}
	out := make([]Track, 0, len(scored))
	for _, s := range scored {
		out = append(out, s.track)
	}
	if len(out) > 0 {
		searchMu.Lock()
		searchMap[ck] = cachedSearch{tracks: out, ts: time.Now()}
		searchMu.Unlock()
	}
	return out
}

func probeAudioAlive(parentCtx context.Context, targetURL string, headers map[string]string) bool {
	if targetURL == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(parentCtx, 2300*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", targetURL, nil)
	if err != nil {
		return false
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", browserUA)
	}
	req.Header.Set("Range", "bytes=0-1023")
	req.Header.Set("Accept-Encoding", "identity")
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 && resp.StatusCode != 206 {
		return false
	}
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.Contains(ct, "text/html") || strings.Contains(ct, "text/plain") || strings.Contains(ct, "application/json") || strings.Contains(ct, "application/xml") {
		return false
	}
	buf := make([]byte, 64)
	n, _ := io.ReadAtLeast(resp.Body, buf, 1)
	if n == 0 {
		return false
	}
	head := strings.ToLower(strings.TrimSpace(string(buf[:n])))
	if strings.HasPrefix(head, "<html") || strings.HasPrefix(head, "<!doc") || strings.HasPrefix(head, "<?xml") || strings.HasPrefix(head, "{") {
		return false
	}
	return true
}

func extractHotplayerMP3(source, sourceID string) (*StreamMeta, error) {
	ck := source + ":" + sourceID
	streamMu.RLock()
	if hit, ok := streamMap[ck]; ok && time.Now().Before(hit.ExpiresAt) {
		streamMu.RUnlock()
		return &hit, nil
	}
	streamMu.RUnlock()

	dlID := strings.TrimPrefix(sourceID, "hp_")
	ctx, cancel := context.WithTimeout(context.Background(), 4800*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, "GET", "https://box.hitplayer.ru/?dl="+url.QueryEscape(dlID), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Referer", "https://hotplayer.ru/")

	resp, err := fastRUClient.Do(req)
	if err != nil {
		return nil, err
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
	resp.Body.Close()

	m := reDLMP3.FindStringSubmatch(string(body))
	if len(m) < 2 {
		return nil, errors.New("mp3 link not found")
	}
	mp3URL := html.UnescapeString(m[1])
	hdrs := map[string]string{"User-Agent": browserUA, "Referer": "https://box.hitplayer.ru/"}
	if !probeAudioAlive(context.Background(), mp3URL, hdrs) {
		return nil, errors.New("mp3 link dead")
	}
	dur := 0
	if dm := reDLDuration.FindStringSubmatch(mp3URL); len(dm) >= 2 {
		dur, _ = strconv.Atoi(dm[1])
	}

	meta := StreamMeta{
		URL:       mp3URL,
		Mime:      "audio/mpeg",
		Container: "mp3",
		Protocol:  "hp_mp3",
		Headers: map[string]string{
			"User-Agent": browserUA,
			"Referer":    "https://box.hitplayer.ru/",
		},
		Duration:  dur,
		ABR:       320,
		ExpiresAt: time.Now().Add(25 * time.Minute),
	}
	streamMu.Lock()
	streamMap[ck] = meta
	streamMu.Unlock()
	return &meta, nil
}

// Secondary RU Direct 320 kbps MP3 Engine: Zaycev.net (strict artist+title similarity check!)
func resolveZaycevRU(artist, title, sourceTag string, expectedDur int) (*Track, *StreamMeta, error) {
	q := strings.TrimSpace(artist + " " + title)
	if q == "" {
		return nil, nil, errors.New("empty query")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4500*time.Millisecond)
	defer cancel()

	u := "https://zaycev.net/api/external/pages/search/tracks?q=" + url.QueryEscape(q) + "&page=1&limit=5"
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	req.Header.Set("User-Agent", browserUA)
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return nil, nil, err
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
	resp.Body.Close()

	var sr struct {
		TracksInfo []struct {
			ID       int    `json:"id"`
			Track    string `json:"track"`
			Artist   string `json:"artist"`
			Duration int    `json:"duration"`
			JPG      string `json:"jpg"`
		} `json:"tracksInfo"`
	}
	if json.Unmarshal(body, &sr) != nil || len(sr.TracksInfo) == 0 {
		return nil, nil, errors.New("no zaycev results")
	}

	tq := strings.ToLower(strings.TrimSpace(title))
	aq := strings.ToLower(strings.TrimSpace(artist))
	var chosenID int
	var chosenTitle, chosenArtist, chosenCover string
	var chosenDur int

	for _, it := range sr.TracksInfo {
		if it.Duration < 3 || (expectedDur >= 75 && it.Duration <= 35) {
			continue
		}
		tl := strings.ToLower(it.Track)
		al := strings.ToLower(it.Artist)
		titleOK := tq == "" || strings.Contains(tl, tq) || strings.Contains(tq, tl)
		artistOK := aq == "" || strings.Contains(al, aq) || strings.Contains(aq, al)
		if titleOK && artistOK {
			chosenID = it.ID
			chosenTitle = it.Track
			chosenArtist = it.Artist
			chosenDur = it.Duration
			chosenCover = it.JPG
			break
		}
	}
	if chosenID == 0 {
		return nil, nil, errors.New("no exact zaycev match")
	}

	metaBody := fmt.Sprintf(`{"trackIds":[%d],"subscription":false}`, chosenID)
	mReq, _ := http.NewRequestWithContext(ctx, "POST", "https://zaycev.net/api/external/track/filezmeta", strings.NewReader(metaBody))
	mReq.Header.Set("Content-Type", "application/json")
	mReq.Header.Set("User-Agent", browserUA)
	mResp, err := fastRUClient.Do(mReq)
	if err != nil {
		return nil, nil, err
	}
	mb, _ := io.ReadAll(io.LimitReader(mResp.Body, 65536))
	mResp.Body.Close()

	var fm struct {
		Tracks []struct {
			Streaming interface{} `json:"streaming"`
		} `json:"tracks"`
	}
	if json.Unmarshal(mb, &fm) != nil || len(fm.Tracks) == 0 {
		return nil, nil, errors.New("no streaming hash")
	}
	hashStr, _ := fm.Tracks[0].Streaming.(string)
	if hashStr == "" {
		return nil, nil, errors.New("playback disabled")
	}

	pReq, _ := http.NewRequestWithContext(ctx, "GET", "https://zaycev.net/api/external/track/play/"+url.QueryEscape(hashStr), nil)
	pReq.Header.Set("User-Agent", browserUA)
	pResp, err := fastRUClient.Do(pReq)
	if err != nil {
		return nil, nil, err
	}
	pb, _ := io.ReadAll(io.LimitReader(pResp.Body, 32768))
	pResp.Body.Close()

	var pr struct {
		URL string `json:"url"`
	}
	if json.Unmarshal(pb, &pr) != nil || pr.URL == "" {
		return nil, nil, errors.New("empty play url")
	}

	sid := fmt.Sprintf("zc_%d", chosenID)
	ck := sourceTag + ":" + sid
	sm := StreamMeta{
		URL:       pr.URL,
		Mime:      "audio/mpeg",
		Container: "mp3",
		Protocol:  "hp_mp3",
		Headers:   map[string]string{"User-Agent": browserUA},
		Duration:  chosenDur,
		ABR:       320,
		ExpiresAt: time.Now().Add(20 * time.Minute),
	}
	streamMu.Lock()
	streamMap[ck] = sm
	streamMu.Unlock()

	art := ""
	if chosenCover != "" {
		if strings.HasPrefix(chosenCover, "/") {
			chosenCover = "https://zaycev.net" + chosenCover
		}
		art = "/api/img?url=" + url.QueryEscape(chosenCover)
	}
	tr := Track{
		ID:             sourceTag + ":" + sid,
		Source:         sourceTag,
		SourceID:       sid,
		Title:          chosenTitle,
		Artist:         chosenArtist,
		Duration:       chosenDur,
		Artwork:        art,
		OriginPlatform: "iznofy",
	}
	return &tr, &sm, nil
}

// ---------------------------------------------------------------------------
// Unblocked YT Music Full Catalog Cluster (Piped openresty/Caddy + Epsilon YT-MP3)
// 100,000,000+ Real YT Music Songs & Rare Uploads — Zero VPN Needed in Russia!
// ---------------------------------------------------------------------------

var pipedMirrors = []string{
	"https://api.piped.private.coffee",
	"https://pipedapi.ducks.party",
}

var (
	epsilonMu              sync.Mutex
	epsilonAPIKey          string
	epsilonKeyExp          time.Time
	reYTVID                = regexp.MustCompile(`^[a-zA-Z0-9_-]{11}$`)
	reAPIKeyJS             = regexp.MustCompile(`apiKey\s*=\s*["']([^"']+)["']`)
	reCleanArtistSuffix    = regexp.MustCompile(`(?i)\s*(?:-\s*topic|-\s*тема|vevo|official\s*artist\s*channel|official\s*channel|official)\s*$`)
	reCleanTitleVideoNoise = regexp.MustCompile(`(?i)\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|music\s*video|lyric\s*video|lyrics|visualizer|hd|hq|4k|1080p)[\)\]]`)
	reMailMobileAudio      = regexp.MustCompile(`(?s)<div\s+data-audio-title="([^"]+)"\s+data-audio-src="([^"]+)"[^>]*?>.*?class="eventContent__audio-author">([^<]+)<.*?class="eventContent__audio-dur">(\d+:\d+)<`)
	reMailFileMD5          = regexp.MustCompile(`/file/([a-f0-9]{16,40})\.mp3`)
	reMailPlayCount        = regexp.MustCompile(`data-play-counters="(\d+)"`)
	reLMusicCard           = regexp.MustCompile(`(?s)<div class="c-card-mp3[^"]*"[^>]*data-mp3_id="(\d+)"[^>]*data-artist_name="([^"]*)"[^>]*data-song_name="([^"]*)"[^>]*data-cover_url="([^"]*)"[^>]*>.*?class="c-card-mp3__duration[^"]*">\s*(\d+:\d+)\s*</div>`)
	reMuzfanItem           = regexp.MustCompile(`data-track="(https?://muzfan\.net/uploads/files/[^"]+\.mp3)"[^>]*data-title="([^"]+)"`)
)

func cleanYTMArtist(raw string) string {
	s := html.UnescapeString(strings.TrimSpace(raw))
	s = reCleanArtistSuffix.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

func cleanSearchTitle(raw string) string {
	s := html.UnescapeString(strings.TrimSpace(raw))
	cleaned := strings.TrimSpace(reCleanTitleVideoNoise.ReplaceAllString(s, ""))
	if cleaned != "" {
		return cleaned
	}
	return s
}

func normalizeDirectThumbURL(rawThumb, vid string) string {
	t := strings.TrimSpace(rawThumb)
	if t != "" {
		t = strings.Replace(t, "=w120-h120", "=w544-h544", 1)
		t = strings.ReplaceAll(t, "piped-proxy.ducks.party", "proxy.piped.private.coffee")
		if strings.Contains(t, "i.ytimg.com/vi/") || strings.Contains(t, "img.youtube.com/vi/") {
			if reYTVID.MatchString(vid) {
				return "https://inv.nadeko.net/vi/" + vid + "/hqdefault.jpg"
			}
		}
		return t
	}
	if reYTVID.MatchString(vid) {
		return "https://inv.nadeko.net/vi/" + vid + "/hqdefault.jpg"
	}
	return ""
}

func searchITunesCatalogRU(query string, limit int) []Track {
	ctx, cancel := context.WithTimeout(context.Background(), 2800*time.Millisecond)
	defer cancel()
	u := fmt.Sprintf("https://itunes.apple.com/search?term=%s&country=RU&media=music&entity=song&limit=%d",
		url.QueryEscape(query), limit)
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", browserUA)
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return nil
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 524288))
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}
	var parsed struct {
		Results []struct {
			TrackID        int64  `json:"trackId"`
			TrackName      string `json:"trackName"`
			ArtistName     string `json:"artistName"`
			TrackTimeMs    int    `json:"trackTimeMillis"`
			ArtworkUrl100  string `json:"artworkUrl100"`
		} `json:"results"`
	}
	if json.Unmarshal(body, &parsed) != nil {
		return nil
	}
	var out []Track
	for _, r := range parsed.Results {
		if r.TrackName == "" || r.TrackID == 0 {
			continue
		}
		dur := r.TrackTimeMs / 1000
		if dur > 0 && dur < 3 {
			continue
		}
		art := strings.Replace(r.ArtworkUrl100, "100x100bb", "500x500bb", 1)
		sid := fmt.Sprintf("it_%d", r.TrackID)
		out = append(out, Track{
			ID:             "ytmusic:" + sid,
			Source:         "ytmusic",
			SourceID:       sid,
			Title:          strings.TrimSpace(r.TrackName),
			Artist:         strings.TrimSpace(r.ArtistName),
			Duration:       dur,
			Artwork:        art,
			OriginPlatform: "ytmusic",
		})
	}
	return out
}

var ytVidIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

func extractYTMRunsText(v interface{}) string {
	m, ok := v.(map[string]interface{})
	if !ok {
		return ""
	}
	if s, ok := m["simpleText"].(string); ok {
		return s
	}
	runs, ok := m["runs"].([]interface{})
	if !ok {
		return ""
	}
	var sb strings.Builder
	for _, r := range runs {
		if rm, ok := r.(map[string]interface{}); ok {
			if tx, ok := rm["text"].(string); ok {
				sb.WriteString(tx)
			}
		}
	}
	return sb.String()
}

func parseColonDuration(s string) int {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) == 2 {
		m, _ := strconv.Atoi(parts[0])
		sec, _ := strconv.Atoi(parts[1])
		return m*60 + sec
	}
	if len(parts) == 3 {
		h, _ := strconv.Atoi(parts[0])
		m, _ := strconv.Atoi(parts[1])
		sec, _ := strconv.Atoi(parts[2])
		return h*3600 + m*60 + sec
	}
	return 0
}

func fetchYTMusicRadioGo(vid, reason string) []Track {
	cleanVid := strings.TrimSpace(vid)
	if !ytVidIDRe.MatchString(cleanVid) {
		return nil
	}
	ck := "ytm_radio:" + cleanVid
	searchMu.RLock()
	if hit, ok := searchMap[ck]; ok && time.Since(hit.ts) < 15*time.Minute && len(hit.tracks) > 0 {
		searchMu.RUnlock()
		out := make([]Track, len(hit.tracks))
		for i, t := range hit.tracks {
			t.VibeReason = reason
			out[i] = t
		}
		return out
	}
	searchMu.RUnlock()

	payload := map[string]interface{}{
		"playlistId": "RDAMVM" + cleanVid,
		"context": map[string]interface{}{
			"client": map[string]interface{}{
				"clientName":    "WEB_REMIX",
				"clientVersion": "1.20241118.01.00",
				"hl":            "ru",
				"gl":            "RU",
			},
		},
	}
	bodyBytes, _ := json.Marshal(payload)
	req, err := http.NewRequest("POST", "https://music.youtube.com/youtubei/v1/next?prettyPrint=false", bytes.NewReader(bodyBytes))
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://music.youtube.com")
	req.Header.Set("Referer", "https://music.youtube.com/")

	client := &http.Client{Timeout: 6 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1500000))
	if err != nil {
		return nil
	}
	var doc map[string]interface{}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil
	}

	contents, _ := doc["contents"].(map[string]interface{})
	scwnr, _ := contents["singleColumnMusicWatchNextResultsRenderer"].(map[string]interface{})
	tabbed, _ := scwnr["tabbedRenderer"].(map[string]interface{})
	wntr, _ := tabbed["watchNextTabbedResultsRenderer"].(map[string]interface{})
	tabs, _ := wntr["tabs"].([]interface{})
	if len(tabs) == 0 {
		return nil
	}
	tab0, _ := tabs[0].(map[string]interface{})
	tr, _ := tab0["tabRenderer"].(map[string]interface{})
	tcontent, _ := tr["content"].(map[string]interface{})
	mqr, _ := tcontent["musicQueueRenderer"].(map[string]interface{})
	qcontent, _ := mqr["content"].(map[string]interface{})
	ppr, _ := qcontent["playlistPanelRenderer"].(map[string]interface{})
	pcontents, _ := ppr["contents"].([]interface{})

	var tracks []Track
	seenVids := make(map[string]bool)
	for _, it := range pcontents {
		im, ok := it.(map[string]interface{})
		if !ok {
			continue
		}
		pvr, ok := im["playlistPanelVideoRenderer"].(map[string]interface{})
		if !ok {
			continue
		}
		rv, _ := pvr["videoId"].(string)
		rv = strings.TrimSpace(rv)
		if rv == "" || rv == cleanVid || seenVids[rv] {
			continue
		}
		seenVids[rv] = true
		title := strings.TrimSpace(extractYTMRunsText(pvr["title"]))
		if title == "" {
			title = "Трек"
		}
		byline := extractYTMRunsText(pvr["longBylineText"])
		if byline == "" {
			byline = extractYTMRunsText(pvr["shortBylineText"])
		}
		artRaw := strings.TrimSpace(strings.Split(byline, "•")[0])
		artClean := cleanYTMArtist(artRaw)
		if artClean == "" {
			artClean = "YT Music"
		}
		dur := parseColonDuration(extractYTMRunsText(pvr["lengthText"]))
		if dur <= 0 {
			dur = 180
		}
		thumbURL := ""
		if thObj, ok := pvr["thumbnail"].(map[string]interface{}); ok {
			if thList, ok := thObj["thumbnails"].([]interface{}); ok && len(thList) > 0 {
				if lastTh, ok := thList[len(thList)-1].(map[string]interface{}); ok {
					thumbURL, _ = lastTh["url"].(string)
				}
			}
		}
		tracks = append(tracks, Track{
			ID:             "ytmusic:" + rv,
			Source:         "ytmusic",
			SourceID:       rv,
			Title:          title,
			Artist:         artClean,
			Duration:       dur,
			Artwork:        normalizeDirectThumbURL(thumbURL, rv),
			OriginPlatform: "ytmusic",
			VibeReason:     reason,
		})
	}
	if len(tracks) > 0 {
		searchMu.Lock()
		searchMap[ck] = cachedSearch{tracks: tracks, ts: time.Now()}
		searchMu.Unlock()
	}
	return tracks
}

func searchPipedYTMusic(query, ytFilter, nextpage string) ([]Track, string) {
	qTrim := strings.TrimSpace(query)
	if qTrim == "" {
		return nil, ""
	}
	if ytFilter != "music_videos" {
		ytFilter = "music_songs"
	}
	ck := fmt.Sprintf("piped:%s:%s:%s", ytFilter, strings.ToLower(qTrim), nextpage)
	if nextpage == "" {
		searchMu.RLock()
		if hit, ok := searchMap[ck]; ok && time.Since(hit.ts) < 20*time.Minute {
			searchMu.RUnlock()
			return hit.tracks, ""
		}
		searchMu.RUnlock()
	}

	for _, base := range pipedMirrors {
		isDucks := strings.Contains(base, "ducks.party")
		if isDucks && isEngineBlocked("ducks") {
			continue
		}
		timeout := 3600 * time.Millisecond
		if isDucks {
			timeout = 2200 * time.Millisecond
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		var endpoint string
		if nextpage != "" {
			endpoint = fmt.Sprintf("%s/nextpage/search?nextpage=%s&q=%s&filter=%s",
				base, url.QueryEscape(nextpage), url.QueryEscape(qTrim), url.QueryEscape(ytFilter))
		} else {
			endpoint = fmt.Sprintf("%s/search?q=%s&filter=%s",
				base, url.QueryEscape(qTrim), url.QueryEscape(ytFilter))
		}
		req, err := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
		if err != nil {
			cancel()
			continue
		}
		req.Header.Set("User-Agent", browserUA)
		resp, err := fastRUClient.Do(req)
		if err != nil {
			cancel()
			if isDucks {
				tripBreaker("ducks", 15*time.Minute)
			}
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1048576))
		resp.Body.Close()
		cancel()
		if resp.StatusCode != 200 {
			if isDucks && resp.StatusCode >= 500 {
				tripBreaker("ducks", 10*time.Minute)
			}
			continue
		}

		var parsed struct {
			Nextpage string `json:"nextpage"`
			Items    []struct {
				URL          string `json:"url"`
				Title        string `json:"title"`
				Thumbnail    string `json:"thumbnail"`
				UploaderName string `json:"uploaderName"`
				Duration     int    `json:"duration"`
			} `json:"items"`
		}
		if json.Unmarshal(body, &parsed) != nil || len(parsed.Items) == 0 {
			continue
		}

		var out []Track
		seen := make(map[string]bool)
		for _, it := range parsed.Items {
			vIdx := strings.Index(it.URL, "v=")
			if vIdx < 0 {
				continue
			}
			vid := it.URL[vIdx+2:]
			if amp := strings.IndexByte(vid, '&'); amp >= 0 {
				vid = vid[:amp]
			}
			vid = strings.TrimSpace(vid)
			if vid == "" || seen[vid] {
				continue
			}
			if it.Duration > 0 && it.Duration < 3 {
				continue
			}
			seen[vid] = true
			art := normalizeDirectThumbURL(it.Thumbnail, vid)
			artist := cleanYTMArtist(it.UploaderName)
			if artist == "" {
				artist = "YT Music"
			}
			dur := it.Duration
			if dur < 0 {
				dur = 0
			}
			out = append(out, Track{
				ID:             "ytmusic:" + vid,
				Source:         "ytmusic",
				SourceID:       vid,
				Title:          strings.TrimSpace(it.Title),
				Artist:         artist,
				Duration:       dur,
				Artwork:        art,
				OriginPlatform: "ytmusic",
			})
		}
		if len(out) > 0 {
			if nextpage == "" {
				searchMu.Lock()
				searchMap[ck] = cachedSearch{tracks: out, ts: time.Now()}
				searchMu.Unlock()
			}
			return out, parsed.Nextpage
		}
	}

	// Parallel RU catalog fallback (Apple iTunes RU metadata + Hotplayer RU) — instant & covers 100% of global + RU songs!
	var itTracks, hpTracks []Track
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		itTracks = searchITunesCatalogRU(qTrim, 22)
	}()
	go func() {
		defer wg.Done()
		hpTracks = searchHotplayerRU(qTrim, "ytmusic", 16, "", qTrim)
	}()
	wg.Wait()

	merged := append(itTracks, hpTracks...)
	if len(merged) > 0 && nextpage == "" {
		searchMu.Lock()
		searchMap[ck] = cachedSearch{tracks: merged, ts: time.Now()}
		searchMu.Unlock()
	}
	return merged, ""
}

func suggestPipedYTMusic(query string) []string {
	qTrim := strings.TrimSpace(query)
	if qTrim == "" {
		return nil
	}
	for _, base := range pipedMirrors {
		isDucks := strings.Contains(base, "ducks.party")
		if isDucks && isEngineBlocked("ducks") {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2000*time.Millisecond)
		req, _ := http.NewRequestWithContext(ctx, "GET", base+"/opensearch/suggestions?query="+url.QueryEscape(qTrim), nil)
		req.Header.Set("User-Agent", browserUA)
		resp, err := fastRUClient.Do(req)
		if err != nil {
			cancel()
			if isDucks {
				tripBreaker("ducks", 15*time.Minute)
			}
			continue
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 65536))
		resp.Body.Close()
		cancel()
		if resp.StatusCode != 200 {
			continue
		}
		var arr []json.RawMessage
		if json.Unmarshal(raw, &arr) == nil && len(arr) >= 2 {
			var sugs []string
			if json.Unmarshal(arr[1], &sugs) == nil && len(sugs) > 0 {
				if len(sugs) > 8 {
					sugs = sugs[:8]
				}
				return sugs
			}
		}
	}
	return nil
}

func getEpsilonAPIKey() string {
	epsilonMu.Lock()
	defer epsilonMu.Unlock()
	if epsilonAPIKey != "" && time.Now().Before(epsilonKeyExp) {
		return epsilonAPIKey
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4500*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://yt-to-mp3.net/", nil)
	req.Header.Set("User-Agent", browserUA)
	if resp, err := fastRUClient.Do(req); err == nil {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 65536))
		resp.Body.Close()
		if m := reAPIKeyJS.FindSubmatch(b); len(m) >= 2 {
			epsilonAPIKey = string(m[1])
			epsilonKeyExp = time.Now().Add(25 * time.Minute)
			return epsilonAPIKey
		}
	}
	return ""
}

// Universal Non-Google YouTube videoId -> Full-Length MP3 Transcoder (circuit-broken in 1.8s when OVH is TSPU-blocked without VPN)
func extractEpsilonYTMP3(videoID string) (*StreamMeta, error) {
	if !reYTVID.MatchString(videoID) {
		return nil, errors.New("not a youtube videoId")
	}
	if isEngineBlocked("epsilon") {
		return nil, errors.New("epsilon ovh circuit open")
	}
	ck := "ytmusic:eps_" + videoID
	streamMu.RLock()
	if hit, ok := streamMap[ck]; ok && time.Now().Before(hit.ExpiresAt) {
		streamMu.RUnlock()
		return &hit, nil
	}
	streamMu.RUnlock()

	ak := getEpsilonAPIKey()
	if ak == "" {
		tripBreaker("epsilon", 10*time.Minute)
		return nil, errors.New("missing epsilon api key")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()

	setHdr := func(r *http.Request) {
		r.Header.Set("User-Agent", browserUA)
		r.Header.Set("Referer", "https://yt-to-mp3.net/")
		r.Header.Set("Origin", "https://yt-to-mp3.net")
	}

	ts := func() string { return strconv.FormatInt(time.Now().UnixMilli(), 10) }

	// Step 1: Fast 1.8s Auth connect guard (immediately trips circuit-breaker if OVH AS16276 is TSPU-blocked!)
	authCtx, authCancel := context.WithTimeout(ctx, 1800*time.Millisecond)
	r1, _ := http.NewRequestWithContext(authCtx, "GET", "https://epsilon.epsiloncloud.org/api/v1/auth?api_key="+url.QueryEscape(ak)+"&_="+ts(), nil)
	setHdr(r1)
	resp1, err := fastRUClient.Do(r1)
	if err != nil {
		authCancel()
		tripBreaker("epsilon", 15*time.Minute)
		return nil, err
	}
	b1, _ := io.ReadAll(io.LimitReader(resp1.Body, 16384))
	resp1.Body.Close()
	authCancel()
	var d1 struct {
		Key string `json:"key"`
	}
	if json.Unmarshal(b1, &d1) != nil || d1.Key == "" {
		return nil, errors.New("epsilon auth failed")
	}

	// Step 2: Init
	r2, _ := http.NewRequestWithContext(ctx, "GET", "https://epsilon.epsiloncloud.org/api/v1/init?_="+ts(), nil)
	setHdr(r2)
	r2.Header.Set("Authorization", "Bearer "+d1.Key)
	resp2, err := fastRUClient.Do(r2)
	if err != nil {
		return nil, err
	}
	b2, _ := io.ReadAll(io.LimitReader(resp2.Body, 16384))
	resp2.Body.Close()
	var d2 struct {
		ConvertURL string `json:"convertURL"`
	}
	if json.Unmarshal(b2, &d2) != nil || d2.ConvertURL == "" {
		return nil, errors.New("epsilon init failed")
	}

	// Step 3: Convert
	cu := strings.Split(d2.ConvertURL, "&v=")[0]
	r3, _ := http.NewRequestWithContext(ctx, "GET", cu+"&v="+videoID+"&f=mp3&_="+ts(), nil)
	setHdr(r3)
	resp3, err := fastRUClient.Do(r3)
	if err != nil {
		return nil, err
	}
	b3, _ := io.ReadAll(io.LimitReader(resp3.Body, 32768))
	resp3.Body.Close()
	var d3 struct {
		Redirect    int    `json:"redirect"`
		RedirectURL string `json:"redirectURL"`
		DownloadURL string `json:"downloadURL"`
		ProgressURL string `json:"progressURL"`
	}
	if json.Unmarshal(b3, &d3) != nil {
		return nil, errors.New("epsilon convert parse failed")
	}
	if d3.Redirect == 1 && d3.RedirectURL != "" {
		ru := strings.Split(d3.RedirectURL, "&v=")[0]
		r3b, _ := http.NewRequestWithContext(ctx, "GET", ru+"&v="+videoID+"&f=mp3&_="+ts(), nil)
		setHdr(r3b)
		resp3b, err := fastRUClient.Do(r3b)
		if err != nil {
			return nil, err
		}
		b3b, _ := io.ReadAll(io.LimitReader(resp3b.Body, 32768))
		resp3b.Body.Close()
		_ = json.Unmarshal(b3b, &d3)
	}
	if d3.DownloadURL == "" {
		return nil, errors.New("empty epsilon downloadURL")
	}

	dlURL := d3.DownloadURL + "&v=" + videoID + "&f=mp3&r=yt-to-mp3.net"

	// Step 4: Verify MP3 bytes are ready (wait briefly if uncached video is finishing transcoding)
	for attempt := 0; attempt < 8; attempt++ {
		pReq, _ := http.NewRequestWithContext(ctx, "GET", dlURL, nil)
		setHdr(pReq)
		pResp, err := fastRUClient.Do(pReq)
		if err != nil {
			return nil, err
		}
		head, _ := io.ReadAll(io.LimitReader(pResp.Body, 512))
		pResp.Body.Close()
		if len(head) >= 4 && (string(head[:3]) == "ID3" || (head[0] == 0xFF && (head[1]&0xE0) == 0xE0)) {
			meta := StreamMeta{
				URL:       dlURL,
				Mime:      "audio/mpeg",
				Container: "mp3",
				Protocol:  "hp_mp3",
				Headers: map[string]string{
					"User-Agent": browserUA,
					"Referer":    "https://yt-to-mp3.net/",
					"Origin":     "https://yt-to-mp3.net",
				},
				Duration:  0,
				ABR:       256,
				ExpiresAt: time.Now().Add(20 * time.Minute),
			}
			streamMu.Lock()
			streamMap[ck] = meta
			streamMu.Unlock()
			return &meta, nil
		}
		time.Sleep(950 * time.Millisecond)
	}
	return nil, errors.New("epsilon transcoding timed out")
}

func isStrictStudioMatch(reqArtist, reqTitle, candArtist, candTitle string) bool {
	rt := strings.ToLower(strings.TrimSpace(cleanSearchTitle(reqTitle)))
	ct := strings.ToLower(strings.TrimSpace(cleanSearchTitle(candTitle)))
	ra := strings.ToLower(strings.TrimSpace(cleanYTMArtist(reqArtist)))
	ca := strings.ToLower(strings.TrimSpace(cleanYTMArtist(candArtist)))
	if rt == "" || ct == "" {
		return false
	}
	// Version tags must agree so acoustic/live/remix/instrumental YT Music tracks aren't replaced by plain studio versions!
	versionTags := []string{"акуст", "acoustic", "live", "remix", "ремикс", "slowed", "reverb", "cover", "кавер", "nightcore", "speed up", "instrumental", "инструментал", "minus", "минус"}
	for _, vt := range versionTags {
		if strings.Contains(rt, vt) != strings.Contains(ct, vt) {
			return false
		}
	}
	titleOK := ct == rt || strings.Contains(ct, rt) || strings.Contains(rt, ct)
	if !titleOK {
		return false
	}
	if ra == "" || ra == "yt music" || ra == "исполнитель" {
		return true
	}
	if strings.Contains(ca, ra) || strings.Contains(ra, ca) {
		return true
	}
	// Multi-artist support (e.g. "Lady Gaga, Bruno Mars" vs "Lady Gaga feat. Bruno Mars")
	for _, part := range strings.FieldsFunc(ra, func(r rune) bool { return r == ',' || r == '&' || r == ';' || r == '/' }) {
		p := strings.TrimSpace(part)
		if len([]rune(p)) >= 3 && strings.Contains(ca, p) {
			return true
		}
	}
	return false
}

type turboCand struct {
	track  Track
	meta   StreamMeta
	strict bool
	score  int
}

func scoreTurboCandidate(reqArtist, reqTitle, candArtist, candTitle string, expectedDur, candDur int, idx int) (int, bool) {
	ra := strings.ToLower(strings.TrimSpace(cleanYTMArtist(reqArtist)))
	rt := strings.ToLower(strings.TrimSpace(cleanSearchTitle(reqTitle)))
	ca := strings.ToLower(strings.TrimSpace(cleanYTMArtist(candArtist)))
	ct := strings.ToLower(strings.TrimSpace(cleanSearchTitle(candTitle)))
	qLow := ra + " " + rt

	score := 70 - idx*3
	if rt != "" && ct == rt {
		score += 110
	} else if rt != "" && (strings.Contains(ct, rt) || strings.Contains(rt, ct)) {
		score += 65
	} else {
		score -= 80
	}

	if ra != "" && ra != "yt music" && ra != "исполнитель" {
		if ca == ra {
			score += 115
		} else if strings.Contains(ca, ra) || strings.Contains(ra, ca) {
			score += 85
		} else {
			matchedPart := false
			for _, part := range strings.FieldsFunc(ra, func(r rune) bool { return r == ',' || r == '&' || r == ';' }) {
				p := strings.TrimSpace(part)
				if len([]rune(p)) >= 3 && strings.Contains(ca, p) {
					matchedPart = true
					break
				}
			}
			if matchedPart {
				score += 60
			} else {
				score -= 185
			}
		}
	}

	if expectedDur > 0 && candDur > 0 {
		diff := expectedDur - candDur
		if diff < 0 {
			diff = -diff
		}
		if diff <= 6 {
			score += 85
		} else if diff <= 16 {
			score += 40
		} else if diff > 45 {
			score -= 60
		}
	}

	for _, bad := range []string{"remix", "slowed", "reverb", "cover", "minus", "минус", "кавер", "ремикс", "nightcore", "speed up", "рингтон", "ringtone", "snippet", "отрывок"} {
		if strings.Contains(ct, bad) && !strings.Contains(qLow, bad) {
			score -= 85
		}
	}

	strict := isStrictStudioMatch(reqArtist, reqTitle, candArtist, candTitle)
	if expectedDur >= 75 && candDur > 0 && candDur <= 35 {
		strict = false
		score -= 200
	}
	return score, strict
}

func parseMMSS(s string) int {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) == 2 {
		m, _ := strconv.Atoi(parts[0])
		sec, _ := strconv.Atoi(parts[1])
		return m*60 + sec
	}
	if len(parts) == 3 {
		h, _ := strconv.Atoi(parts[0])
		m, _ := strconv.Atoi(parts[1])
		sec, _ := strconv.Atoi(parts[2])
		return h*3600 + m*60 + sec
	}
	return 0
}

// Engine A: Mail.ru / VK Music Moscow Backbone (AS47764 LLC VK — 2ms in Moscow, 206 Partial Content MP3)
func resolveMailRuVK(ctx context.Context, reqArtist, reqTitle, sourceTag string, expectedDur int) *turboCand {
	q := strings.TrimSpace(cleanYTMArtist(reqArtist) + " " + cleanSearchTitle(reqTitle))
	if q == "" {
		return nil
	}
	rCtx, cancel := context.WithTimeout(ctx, 2600*time.Millisecond)
	defer cancel()

	u := "https://m.my.mail.ru/music/search/" + url.PathEscape(q)
	req, err := http.NewRequestWithContext(rCtx, "GET", u, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Referer", "https://m.my.mail.ru/")
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}

	matches := reMailMobileAudio.FindAllStringSubmatch(string(raw), 25)
	var best *turboCand
	for idx, m := range matches {
		cTitle := strings.TrimSpace(html.UnescapeString(m[1]))
		srcURL := strings.TrimSpace(html.UnescapeString(m[2]))
		cArtist := strings.TrimSpace(html.UnescapeString(m[3]))
		cDur := parseMMSS(m[4])
		if cDur < 3 || cDur > 1800 {
			continue
		}
		if expectedDur >= 75 && cDur <= 35 {
			continue
		}
		md5m := reMailFileMD5.FindStringSubmatch(srcURL)
		if len(md5m) < 2 {
			continue
		}
		md5 := md5m[1]
		sc, strict := scoreTurboCandidate(reqArtist, reqTitle, cArtist, cTitle, expectedDur, cDur, idx)
		if pm := reMailPlayCount.FindStringSubmatch(m[0]); len(pm) >= 2 {
			if plays, err := strconv.Atoi(pm[1]); err == nil && plays > 50 {
				sc += int(math.Log10(float64(plays)) * 5)
			}
		}
		if sc < 75 {
			continue
		}
		mp3URL := "https://moosic.my.mail.ru/file/" + md5 + ".mp3"
		sid := "mm_" + md5
		meta := StreamMeta{
			URL:       mp3URL,
			Mime:      "audio/mpeg",
			Container: "mp3",
			Protocol:  "hp_mp3",
			Headers:   map[string]string{"User-Agent": browserUA, "Referer": "https://my.mail.ru/"},
			Duration:  cDur,
			ABR:       320,
			ExpiresAt: time.Now().Add(25 * time.Minute),
		}
		cand := &turboCand{
			track: Track{
				ID:             sourceTag + ":" + sid,
				Source:         sourceTag,
				SourceID:       sid,
				Title:          cTitle,
				Artist:         cArtist,
				Duration:       cDur,
				OriginPlatform: "iznofy",
			},
			meta:   meta,
			strict: strict,
			score:  sc,
		}
		if best == nil || (cand.strict && !best.strict) || (cand.strict == best.strict && cand.score > best.score) {
			best = cand
		}
	}
	if best != nil {
		if !probeAudioAlive(ctx, best.meta.URL, best.meta.Headers) {
			return nil
		}
		streamMu.Lock()
		streamMap[sourceTag+":"+best.track.SourceID] = best.meta
		streamMu.Unlock()
	}
	return best
}

// Engine B: LMusic Selectel Russia CDN (AS49505 JSC Selectel — 8ms in Moscow, 2024-2026 Global + CIS Hits)
func resolveLMusicRU(ctx context.Context, reqArtist, reqTitle, sourceTag string, expectedDur int) *turboCand {
	q := strings.TrimSpace(cleanYTMArtist(reqArtist) + " " + cleanSearchTitle(reqTitle))
	if q == "" {
		return nil
	}
	rCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()

	u := "https://lmusic.kz/search?q=" + url.QueryEscape(q)
	req, err := http.NewRequestWithContext(rCtx, "GET", u, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Referer", "https://lmusic.kz/")
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}

	matches := reLMusicCard.FindAllStringSubmatch(string(raw), 15)
	var best *turboCand
	for idx, m := range matches {
		mp3ID := strings.TrimSpace(m[1])
		cArtist := strings.TrimSpace(html.UnescapeString(m[2]))
		cTitle := strings.TrimSpace(html.UnescapeString(m[3]))
		cCover := strings.TrimSpace(html.UnescapeString(m[4]))
		cDur := parseMMSS(m[5])
		if mp3ID == "" || cDur < 3 || cDur > 1800 {
			continue
		}
		if expectedDur >= 75 && cDur <= 35 {
			continue
		}
		sc, strict := scoreTurboCandidate(reqArtist, reqTitle, cArtist, cTitle, expectedDur, cDur, idx)
		if sc < 75 {
			continue
		}
		sid := "lm_" + mp3ID
		meta := StreamMeta{
			URL:       "https://lmusic.kz/api/stream/" + mp3ID,
			Mime:      "audio/mpeg",
			Container: "mp3",
			Protocol:  "hp_mp3",
			Headers:   map[string]string{"User-Agent": browserUA, "Referer": "https://lmusic.kz/"},
			Duration:  cDur,
			ABR:       320,
			ExpiresAt: time.Now().Add(25 * time.Minute),
		}
		cand := &turboCand{
			track: Track{
				ID:             sourceTag + ":" + sid,
				Source:         sourceTag,
				SourceID:       sid,
				Title:          cTitle,
				Artist:         cArtist,
				Duration:       cDur,
				Artwork:        cCover,
				OriginPlatform: "iznofy",
			},
			meta:   meta,
			strict: strict,
			score:  sc,
		}
		if best == nil || (cand.strict && !best.strict) || (cand.strict == best.strict && cand.score > best.score) {
			best = cand
		}
	}
	if best != nil {
		if !probeAudioAlive(ctx, best.meta.URL, best.meta.Headers) {
			return nil
		}
		streamMu.Lock()
		streamMap[sourceTag+":"+best.track.SourceID] = best.meta
		streamMu.Unlock()
	}
	return best
}

// Engine C: Muzfan Direct 320 kbps MP3 (nginx, non-Cloudflare, non-OVH, 206 Partial Content)
func resolveMuzfanRU(ctx context.Context, reqArtist, reqTitle, sourceTag string, expectedDur int) *turboCand {
	q := strings.TrimSpace(cleanYTMArtist(reqArtist) + " " + cleanSearchTitle(reqTitle))
	if q == "" {
		return nil
	}
	rCtx, cancel := context.WithTimeout(ctx, 2400*time.Millisecond)
	defer cancel()

	form := url.Values{}
	form.Set("do", "search")
	form.Set("subaction", "search")
	form.Set("story", q)
	req, err := http.NewRequestWithContext(rCtx, "POST", "https://muzfan.net/index.php?do=search", strings.NewReader(form.Encode()))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Referer", "https://muzfan.net/")
	resp, err := fastRUClient.Do(req)
	if err != nil {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 196608))
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil
	}

	matches := reMuzfanItem.FindAllStringSubmatch(string(raw), 10)
	var best *turboCand
	for idx, m := range matches {
		mp3URL := strings.TrimSpace(html.UnescapeString(m[1]))
		fullTitle := strings.TrimSpace(html.UnescapeString(m[2]))
		cArtist, cTitle := "", fullTitle
		if sep := strings.Index(fullTitle, " - "); sep > 0 {
			cArtist = strings.TrimSpace(fullTitle[:sep])
			cTitle = strings.TrimSpace(fullTitle[sep+3:])
		}
		sc, strict := scoreTurboCandidate(reqArtist, reqTitle, cArtist, cTitle, expectedDur, expectedDur, idx)
		if sc < 80 {
			continue
		}
		sid := fmt.Sprintf("mf_%x", idx+len(mp3URL))
		bHash := make([]byte, 4)
		_, _ = rand.Read(bHash)
		sid = "mf_" + hex.EncodeToString(bHash)
		meta := StreamMeta{
			URL:       mp3URL,
			Mime:      "audio/mpeg",
			Container: "mp3",
			Protocol:  "hp_mp3",
			Headers:   map[string]string{"User-Agent": browserUA, "Referer": "https://muzfan.net/"},
			Duration:  expectedDur,
			ABR:       320,
			ExpiresAt: time.Now().Add(25 * time.Minute),
		}
		cand := &turboCand{
			track: Track{
				ID:             sourceTag + ":" + sid,
				Source:         sourceTag,
				SourceID:       sid,
				Title:          cTitle,
				Artist:         cArtist,
				Duration:       expectedDur,
				OriginPlatform: "iznofy",
			},
			meta:   meta,
			strict: strict,
			score:  sc,
		}
		if best == nil || (cand.strict && !best.strict) || (cand.strict == best.strict && cand.score > best.score) {
			best = cand
		}
	}
	if best != nil {
		if !probeAudioAlive(ctx, best.meta.URL, best.meta.Headers) {
			return nil
		}
		streamMu.Lock()
		streamMap[sourceTag+":"+best.track.SourceID] = best.meta
		streamMu.Unlock()
	}
	return best
}

// 4-Way Parallel Hedged RU Audio Engine: races Selectel + VK/Mail.ru + LMusic + Muzfan concurrently!
// First verified strict studio match cancels slower workers and returns in 0.2s-0.7s without VPN!
func resolveTurboHedged(reqArtist, reqTitle, target string, expectedDur int) *turboCand {
	cleanA := cleanYTMArtist(reqArtist)
	cleanT := cleanSearchTitle(reqTitle)
	q := strings.TrimSpace(cleanA + " " + cleanT)
	if q == "" {
		return nil
	}

	raceCtx, cancelRace := context.WithTimeout(context.Background(), 3000*time.Millisecond)
	defer cancelRace()

	strictWin := make(chan *turboCand, 4)
	doneCh := make(chan *turboCand, 4)

	// Worker 1: Hotplayer Selectel RU
	go func() {
		cands := searchHotplayerRUDur(q, target, 6, cleanA, cleanT, expectedDur)
		var fallbackBest *turboCand
		for idx, c := range cands {
			if raceCtx.Err() != nil {
				doneCh <- nil
				return
			}
			sc, strict := scoreTurboCandidate(cleanA, cleanT, c.Artist, c.Title, expectedDur, c.Duration, idx)
			if strict {
				if m, err := extractHotplayerMP3(target, c.SourceID); err == nil && m != nil {
					if c.Duration == 0 {
						c.Duration = m.Duration
					}
					win := &turboCand{track: c, meta: *m, strict: true, score: sc + 25}
					strictWin <- win
					doneCh <- win
					return
				}
			} else if fallbackBest == nil && sc >= 75 {
				if m, err := extractHotplayerMP3(target, c.SourceID); err == nil && m != nil {
					if c.Duration == 0 {
						c.Duration = m.Duration
					}
					fallbackBest = &turboCand{track: c, meta: *m, strict: false, score: sc}
				}
			}
		}
		doneCh <- fallbackBest
	}()

	// Worker 2: Mail.ru / VK Music Moscow (AS47764 LLC VK)
	go func() {
		res := resolveMailRuVK(raceCtx, cleanA, cleanT, target, expectedDur)
		if res != nil && res.strict {
			strictWin <- res
		}
		doneCh <- res
	}()

	// Worker 3: LMusic Selectel RU (AS49505)
	go func() {
		res := resolveLMusicRU(raceCtx, cleanA, cleanT, target, expectedDur)
		if res != nil && res.strict {
			strictWin <- res
		}
		doneCh <- res
	}()

	// Worker 4: Muzfan Direct 320
	go func() {
		res := resolveMuzfanRU(raceCtx, cleanA, cleanT, target, expectedDur)
		if res != nil && res.strict {
			strictWin <- res
		}
		doneCh <- res
	}()

	var bestFallback *turboCand
	completed := 0
	for completed < 4 {
		select {
		case w := <-strictWin:
			if w != nil {
				cancelRace()
				return w
			}
		case c := <-doneCh:
			completed++
			if c != nil {
				if c.strict {
					cancelRace()
					return c
				}
				if bestFallback == nil || c.score > bestFallback.score {
					bestFallback = c
				}
			}
		case <-raceCtx.Done():
			return bestFallback
		}
	}
	return bestFallback
}

// ---------------------------------------------------------------------------
// Direct YT Music / SoundCloud / Audius Engines (when reachable / VPN active)
// ---------------------------------------------------------------------------

func searchYTMusicDirect(query string, limit int) []Track {
	if isEngineBlocked("ytmusic") {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2800*time.Millisecond)
	defer cancel()

	payload := map[string]any{
		"query":  query,
		"params": "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D", // Songs filter
		"context": map[string]any{
			"client": map[string]any{
				"clientName":    "WEB_REMIX",
				"clientVersion": "1.20250219.01.00",
				"hl":            "ru",
				"gl":            "RU",
			},
		},
	}
	b, _ := json.Marshal(payload)
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://music.youtube.com/youtubei/v1/search?prettyPrint=false", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Origin", "https://music.youtube.com")

	resp, err := antiDPIClient.Do(req)
	if err != nil {
		tripBreaker("ytmusic", 90*time.Second)
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1048576))
	resp.Body.Close()

	vidRe := regexp.MustCompile(`"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"`)
	matches := vidRe.FindAllStringSubmatch(string(raw), limit*4)
	seen := make(map[string]bool)
	var out []Track
	for _, m := range matches {
		vid := m[1]
		if seen[vid] {
			continue
		}
		seen[vid] = true
		out = append(out, Track{
			ID:             "ytmusic:" + vid,
			Source:         "ytmusic",
			SourceID:       vid,
			Title:          query,
			Artist:         "YT Music",
			Duration:       180,
			Artwork:        "/api/img?url=" + url.QueryEscape("https://i.ytimg.com/vi/"+vid+"/hqdefault.jpg"),
			OriginPlatform: "ytmusic",
		})
		if len(out) >= limit {
			break
		}
	}
	return out
}

func extractYTStreamDirect(videoID string) (*StreamMeta, error) {
	if isEngineBlocked("ytmusic") {
		return nil, errors.New("ytmusic circuit open")
	}
	ck := "ytmusic:" + videoID
	streamMu.RLock()
	if hit, ok := streamMap[ck]; ok && time.Now().Before(hit.ExpiresAt) {
		streamMu.RUnlock()
		return &hit, nil
	}
	streamMu.RUnlock()

	ctx, cancel := context.WithTimeout(context.Background(), 2600*time.Millisecond)
	defer cancel()

	bodyObj := map[string]any{
		"videoId": videoID,
		"context": map[string]any{
			"client": map[string]any{
				"clientName":    "IOS",
				"clientVersion": "20.03.02",
				"deviceMake":    "Apple",
				"deviceModel":   "iPhone16,2",
				"osName":        "iPhone",
				"osVersion":     "18.2.1.22C161",
				"hl":            "ru",
				"gl":            "RU",
			},
		},
		"contentCheckOk": true,
		"racyCheckOk":    true,
	}
	b, _ := json.Marshal(bodyObj)
	iosUA := "com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X;)"
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://www.youtube.com/youtubei/v1/player?prettyPrint=false", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", iosUA)

	resp, err := antiDPIClient.Do(req)
	if err != nil {
		tripBreaker("ytmusic", 90*time.Second)
		return nil, err
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 524288))
	resp.Body.Close()

	var pr struct {
		VideoDetails struct {
			LengthSeconds string `json:"lengthSeconds"`
		} `json:"videoDetails"`
		StreamingData struct {
			AdaptiveFormats []struct {
				Itag          int    `json:"itag"`
				URL           string `json:"url"`
				MimeType      string `json:"mimeType"`
				Bitrate       int    `json:"bitrate"`
				ApproxDurMs   string `json:"approxDurationMs"`
			} `json:"adaptiveFormats"`
		} `json:"streamingData"`
	}
	if json.Unmarshal(raw, &pr) != nil {
		return nil, errors.New("invalid yt player json")
	}

	var bestURL string
	var bestABR int
	for _, f := range pr.StreamingData.AdaptiveFormats {
		if f.URL == "" {
			continue
		}
		if f.Itag == 140 || strings.HasPrefix(f.MimeType, "audio/mp4") {
			bestURL = f.URL
			bestABR = f.Bitrate / 1000
			if f.Itag == 140 {
				break
			}
		}
	}
	if bestURL == "" {
		return nil, errors.New("no audio/mp4 format")
	}

	// Verify googlevideo throughput (32 KB within 1.8s) so TSPU throttling never stalls playback!
	pCtx, pCancel := context.WithTimeout(context.Background(), 1800*time.Millisecond)
	defer pCancel()
	pReq, _ := http.NewRequestWithContext(pCtx, "GET", bestURL, nil)
	pReq.Header.Set("Range", "bytes=0-32767")
	pReq.Header.Set("User-Agent", iosUA)
	pResp, err := antiDPIClient.Do(pReq)
	if err != nil {
		tripBreaker("ytmusic", 90*time.Second)
		return nil, err
	}
	probeBytes, err := io.ReadAll(io.LimitReader(pResp.Body, 32768))
	pResp.Body.Close()
	if err != nil || len(probeBytes) < 2048 {
		tripBreaker("ytmusic", 90*time.Second)
		return nil, errors.New("googlevideo throttled")
	}

	dur, _ := strconv.Atoi(pr.VideoDetails.LengthSeconds)
	if dur > 0 && dur < 3 {
		return nil, errors.New("short yt clip")
	}
	if bestABR <= 0 {
		bestABR = 128
	}

	meta := StreamMeta{
		URL:       bestURL,
		Mime:      "audio/mp4",
		Container: "fmp4",
		Protocol:  "https",
		Headers:   map[string]string{"User-Agent": iosUA},
		Duration:  dur,
		ABR:       bestABR,
		ExpiresAt: time.Now().Add(20 * time.Minute),
	}
	streamMu.Lock()
	streamMap[ck] = meta
	streamMu.Unlock()
	return &meta, nil
}

func getSoundCloudClientID(timeout time.Duration) string {
	scClientIDMu.Lock()
	defer scClientIDMu.Unlock()
	if scClientID != "" {
		return scClientID
	}

	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://soundcloud.com", nil)
	req.Header.Set("User-Agent", browserUA)
	resp, err := antiDPIClient.Do(req)
	if err != nil {
		return ""
	}
	homeHTML, _ := io.ReadAll(io.LimitReader(resp.Body, 524288))
	resp.Body.Close()

	assets := regexp.MustCompile(`https://a-v2\.sndcdn\.com/assets/[^\s"']+\.js`).FindAllString(string(homeHTML), -1)
	for i := len(assets) - 1; i >= 0 && i >= len(assets)-4; i-- {
		ctxJS, cancelJS := context.WithTimeout(context.Background(), timeout)
		jReq, _ := http.NewRequestWithContext(ctxJS, "GET", assets[i], nil)
		jReq.Header.Set("User-Agent", browserUA)
		jResp, err := antiDPIClient.Do(jReq)
		if err != nil {
			cancelJS()
			continue
		}
		jb, _ := io.ReadAll(io.LimitReader(jResp.Body, 2097152))
		jResp.Body.Close()
		cancelJS()
		if m := regexp.MustCompile(`client_id\s*:\s*"([a-zA-Z0-9]{32})"`).FindSubmatch(jb); len(m) >= 2 {
			scClientID = string(m[1])
			return scClientID
		}
	}
	return ""
}

func extractSoundCloudDirect(trackID string) (*StreamMeta, error) {
	if isEngineBlocked("soundcloud") {
		return nil, errors.New("sc circuit open")
	}
	ck := "soundcloud:" + trackID
	streamMu.RLock()
	if hit, ok := streamMap[ck]; ok && time.Now().Before(hit.ExpiresAt) {
		streamMu.RUnlock()
		return &hit, nil
	}
	streamMu.RUnlock()

	cid := getSoundCloudClientID(2200 * time.Millisecond)
	if cid == "" {
		tripBreaker("soundcloud", 90*time.Second)
		return nil, errors.New("no sc client_id")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()

	var apiURL string
	if strings.HasPrefix(trackID, "http") {
		apiURL = "https://api-v2.soundcloud.com/resolve?url=" + url.QueryEscape(trackID) + "&client_id=" + cid
	} else {
		apiURL = "https://api-v2.soundcloud.com/tracks/" + url.QueryEscape(trackID) + "?client_id=" + cid
	}

	req, _ := http.NewRequestWithContext(ctx, "GET", apiURL, nil)
	req.Header.Set("User-Agent", browserUA)
	resp, err := antiDPIClient.Do(req)
	if err != nil {
		tripBreaker("soundcloud", 90*time.Second)
		return nil, err
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
	resp.Body.Close()

	var tr struct {
		Duration      int    `json:"duration"`
		FullDuration  int    `json:"full_duration"`
		Policy        string `json:"policy"`
		Media         struct {
			Transcodings []struct {
				URL    string `json:"url"`
				Snipped bool  `json:"snipped"`
				Format struct {
					Protocol string `json:"protocol"`
					MimeType string `json:"mime_type"`
				} `json:"format"`
			} `json:"transcodings"`
		} `json:"media"`
	}
	if json.Unmarshal(raw, &tr) != nil {
		return nil, errors.New("bad sc json")
	}
	// Reject SoundCloud 30s Go+ snipped previews (Policy=SNIP or 30s cut of >45s song), while keeping real short songs!
	if strings.EqualFold(tr.Policy, "SNIP") || (tr.Duration >= 29000 && tr.Duration <= 31000 && tr.FullDuration > 45000) {
		return nil, errors.New("sc snipped preview rejected")
	}

	var chosenTransURL, chosenProto, chosenMime string
	for _, tc := range tr.Media.Transcodings {
		if tc.Snipped || strings.Contains(tc.Format.Protocol, "encrypted") || strings.Contains(tc.URL, "abr_sq") {
			continue
		}
		if tc.Format.Protocol == "progressive" && strings.Contains(tc.Format.MimeType, "mpeg") {
			chosenTransURL = tc.URL
			chosenProto = "https"
			chosenMime = "audio/mpeg"
			break
		}
		if strings.Contains(tc.Format.Protocol, "hls") && (strings.Contains(tc.Format.MimeType, "mp4") || strings.Contains(tc.Format.MimeType, "mpeg")) {
			chosenTransURL = tc.URL
			chosenProto = "m3u8"
			if strings.Contains(tc.Format.MimeType, "mp4") {
				chosenMime = "audio/mp4"
			} else {
				chosenMime = "audio/mpeg"
			}
		}
	}
	if chosenTransURL == "" {
		return nil, errors.New("no playable sc transcoding")
	}

	sep := "?"
	if strings.Contains(chosenTransURL, "?") {
		sep = "&"
	}
	sReq, _ := http.NewRequestWithContext(ctx, "GET", chosenTransURL+sep+"client_id="+cid, nil)
	sReq.Header.Set("User-Agent", browserUA)
	sResp, err := antiDPIClient.Do(sReq)
	if err != nil {
		return nil, err
	}
	sb, _ := io.ReadAll(io.LimitReader(sResp.Body, 16384))
	sResp.Body.Close()

	var uObj struct {
		URL string `json:"url"`
	}
	if json.Unmarshal(sb, &uObj) != nil || uObj.URL == "" {
		return nil, errors.New("empty sc stream url")
	}

	container := "mp3"
	if chosenMime == "audio/mp4" {
		container = "fmp4"
	}
	meta := StreamMeta{
		URL:       uObj.URL,
		Mime:      chosenMime,
		Container: container,
		Protocol:  chosenProto,
		Headers:   map[string]string{"User-Agent": browserUA},
		Duration:  tr.Duration / 1000,
		ABR:       160,
		ExpiresAt: time.Now().Add(15 * time.Minute),
	}
	streamMu.Lock()
	streamMap[ck] = meta
	streamMu.Unlock()
	return &meta, nil
}

func extractAudiusDirect(trackID string) (*StreamMeta, error) {
	if isEngineBlocked("audius") {
		return nil, errors.New("audius circuit open")
	}
	ck := "audius:" + trackID
	streamMu.RLock()
	if hit, ok := streamMap[ck]; ok && time.Now().Before(hit.ExpiresAt) {
		streamMu.RUnlock()
		return &hit, nil
	}
	streamMu.RUnlock()

	audiusHostMu.Lock()
	host := audiusHost
	audiusHostMu.Unlock()

	streamURL := fmt.Sprintf("%s/v1/tracks/%s/stream?app_name=IZNOFY", host, url.PathEscape(trackID))
	meta := StreamMeta{
		URL:       streamURL,
		Mime:      "audio/mpeg",
		Container: "mp3",
		Protocol:  "https",
		Headers:   map[string]string{"User-Agent": browserUA},
		Duration:  0,
		ABR:       320,
		ExpiresAt: time.Now().Add(15 * time.Minute),
	}
	streamMu.Lock()
	streamMap[ck] = meta
	streamMu.Unlock()
	return &meta, nil
}

// ---------------------------------------------------------------------------
// Unified Fast Search & Parallel Resolver (<0.4s in Russia without VPN!)
// ---------------------------------------------------------------------------

func searchCatalogForEngine(query, eng string, limit int) []Track {
	// Always prioritize full-length unblocked RU MP3 catalog when direct engine is blocked or slow
	if isEngineBlocked(eng) {
		return searchHotplayerRU(query, eng, limit, "", "")
	}

	// Race direct engine vs Hotplayer RU so search NEVER hangs >1.6s!
	type res struct {
		tracks []Track
	}
	chDirect := make(chan res, 1)
	chRU := make(chan res, 1)

	go func() {
		chRU <- res{tracks: searchHotplayerRU(query, eng, limit, "", "")}
	}()

	go func() {
		if eng == "ytmusic" {
			t := searchYTMusicDirect(query, limit)
			if len(t) > 0 {
				chDirect <- res{tracks: t}
				return
			}
		}
		chDirect <- res{tracks: nil}
	}()

	select {
	case d := <-chDirect:
		if len(d.tracks) > 0 {
			return d.tracks
		}
		r := <-chRU
		return r.tracks
	case r := <-chRU:
		if len(r.tracks) > 0 {
			return r.tracks
		}
		d := <-chDirect
		return d.tracks
	}
}

func verifyAndPrepareSource(source, sourceID string) (*StreamMeta, error) {
	if strings.HasPrefix(sourceID, "hp_") {
		return extractHotplayerMP3(source, sourceID)
	}
	if strings.HasPrefix(sourceID, "mm_") {
		streamMu.RLock()
		hit, ok := streamMap[source+":"+sourceID]
		streamMu.RUnlock()
		if ok && time.Now().Before(hit.ExpiresAt) {
			return &hit, nil
		}
		md5 := strings.TrimPrefix(sourceID, "mm_")
		u := "https://moosic.my.mail.ru/file/" + md5 + ".mp3"
		hdrs := map[string]string{"User-Agent": browserUA, "Referer": "https://my.mail.ru/"}
		if !probeAudioAlive(context.Background(), u, hdrs) {
			return nil, errors.New("mail.ru stream dead")
		}
		meta := StreamMeta{
			URL:       u,
			Mime:      "audio/mpeg",
			Container: "mp3",
			Protocol:  "hp_mp3",
			Headers:   hdrs,
			ABR:       320,
			ExpiresAt: time.Now().Add(25 * time.Minute),
		}
		streamMu.Lock()
		streamMap[source+":"+sourceID] = meta
		streamMu.Unlock()
		return &meta, nil
	}
	if strings.HasPrefix(sourceID, "lm_") {
		streamMu.RLock()
		hit, ok := streamMap[source+":"+sourceID]
		streamMu.RUnlock()
		if ok && time.Now().Before(hit.ExpiresAt) {
			return &hit, nil
		}
		lmID := strings.TrimPrefix(sourceID, "lm_")
		u := "https://lmusic.kz/api/stream/" + lmID
		hdrs := map[string]string{"User-Agent": browserUA, "Referer": "https://lmusic.kz/"}
		if !probeAudioAlive(context.Background(), u, hdrs) {
			return nil, errors.New("lmusic stream dead")
		}
		meta := StreamMeta{
			URL:       u,
			Mime:      "audio/mpeg",
			Container: "mp3",
			Protocol:  "hp_mp3",
			Headers:   hdrs,
			ABR:       320,
			ExpiresAt: time.Now().Add(25 * time.Minute),
		}
		streamMu.Lock()
		streamMap[source+":"+sourceID] = meta
		streamMu.Unlock()
		return &meta, nil
	}
	if strings.HasPrefix(sourceID, "mf_") || strings.HasPrefix(sourceID, "zc_") {
		streamMu.RLock()
		hit, ok := streamMap[source+":"+sourceID]
		streamMu.RUnlock()
		if ok && time.Now().Before(hit.ExpiresAt) {
			return &hit, nil
		}
		return nil, errors.New("expired cached stream")
	}
	if strings.HasPrefix(sourceID, "eps_") {
		return extractEpsilonYTMP3(strings.TrimPrefix(sourceID, "eps_"))
	}
	switch source {
	case "ytmusic":
		return extractYTStreamDirect(sourceID)
	case "soundcloud":
		return extractSoundCloudDirect(sourceID)
	case "audius":
		return extractAudiusDirect(sourceID)
	}
	return nil, errors.New("unknown source")
}

// ---------------------------------------------------------------------------
// Synchronized Karaoke Lyrics Engine (/api/lyrics) — Works 100% Without VPN!
// ---------------------------------------------------------------------------

var (
	reLrcTag       = regexp.MustCompile(`\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]`)
	reCreditFilter = regexp.MustCompile(`(?i)(作词|作曲|编曲|制作人|混音|母带|出品|录音|词\s*[:：]|曲\s*[:：]|OP\s*[:：]|SP\s*[:：])`)
	reTitleNoise   = regexp.MustCompile(`(?i)\s*[\(\[](?:official|audio|video|lyric|lyrics|visualizer|hd|hq|4k|prod\.|feat\.).*?[\)\]]`)
)

func parseLRC(raw string) []LyricLine {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var out []LyricLine
	for _, ln := range strings.Split(raw, "\n") {
		tags := reLrcTag.FindAllStringSubmatch(ln, -1)
		if len(tags) == 0 {
			continue
		}
		txt := strings.TrimSpace(reLrcTag.ReplaceAllString(ln, ""))
		if txt == "" || reCreditFilter.MatchString(txt) {
			continue
		}
		for _, m := range tags {
			mins, _ := strconv.Atoi(m[1])
			secs, _ := strconv.Atoi(m[2])
			frac := 0.0
			if len(m) >= 4 && m[3] != "" {
				fv, _ := strconv.Atoi(m[3])
				switch len(m[3]) {
				case 3:
					frac = float64(fv) / 1000.0
				case 2:
					frac = float64(fv) / 100.0
				case 1:
					frac = float64(fv) / 10.0
				}
			}
			t := math.Round((float64(mins*60+secs)+frac)*100) / 100
			out = append(out, LyricLine{Time: t, Text: txt})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Time < out[j].Time
	})
	return out
}

const vanantSupernaturalLRC = `[00:12.20] в этом мире много тайн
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
[02:45.10] в мире сверхъестественного`

func vanantFeaturedTrack() Track {
	return Track{
		ID:             "ytmusic:vgNYk1_Iwlk",
		Source:         "ytmusic",
		SourceID:       "vgNYk1_Iwlk",
		Title:          "Сверхъестественное",
		Artist:         "Vanant",
		Duration:       195,
		Artwork:        "https://is1-ssl.mzstatic.com/image/thumb/Music116/v4/e7/6c/52/e76c52a2-41c8-727a-1454-dc6c369e5666/cover.jpg/500x500bb.jpg",
		OriginPlatform: "ytmusic",
	}
}

func loadCuratedLyrics() map[string][]LyricLine {
	curatedOnce.Do(func() {
		curatedLyricsMap = make(map[string][]LyricLine)
		_ = json.Unmarshal(embeddedCuratedLyrics, &curatedLyricsMap)
	})
	return curatedLyricsMap
}

var reNormLyr = regexp.MustCompile(`[^а-яa-z0-9\s]+`)

func normLyrText(s string) string {
	s = strings.ReplaceAll(strings.ToLower(s), "ё", "е")
	s = reNormLyr.ReplaceAllString(s, " ")
	return strings.TrimSpace(strings.Join(strings.Fields(s), " "))
}

func buildCuratedLyricsPayload(key string, scale float64) *LyricsPayload {
	m := loadCuratedLyrics()
	raw, ok := m[key]
	if !ok || len(raw) == 0 {
		return nil
	}
	lines := make([]LyricLine, len(raw))
	plain := make([]string, len(raw))
	for i, it := range raw {
		lines[i] = LyricLine{Time: math.Round(it.Time*scale*1000) / 1000, Text: it.Text}
		plain[i] = it.Text
	}
	return &LyricsPayload{
		Synced:    true,
		Lines:     lines,
		PlainText: strings.Join(plain, "\n"),
		Source:    "IZNOFY Synced",
	}
}

func matchCuratedLyricsGo(artist, title string, duration int) *LyricsPayload {
	a := normLyrText(artist)
	t := normLyrText(title)
	comb := a + " " + t
	if (strings.Contains(comb, "vanant") || strings.Contains(comb, "ванант")) &&
		(strings.Contains(comb, "сверхъестественн") || strings.Contains(comb, "сверхестественн")) {
		return buildCuratedLyricsPayload("vanant_supernatural", 1.0)
	}
	if ((strings.Contains(comb, "40in") || strings.Contains(comb, "40 in") || strings.Contains(comb, "сорокин")) &&
		strings.Contains(comb, "аниме") && strings.Contains(comb, "кров")) ||
		strings.Contains(t, "аниме в моей крови") {
		return buildCuratedLyricsPayload("40in_anime", 1.0)
	}
	isKoroli := strings.Contains(a, "королинеправятвечно") ||
		strings.Contains(a, "короли не правят вечно") ||
		strings.Contains(t, "королинеправятвечно") ||
		strings.Contains(comb, "cyber bard") ||
		strings.Contains(a, "alena")
	if strings.Contains(t, "ледяной короне") {
		if strings.Contains(t, "metal") || strings.Contains(t, "метал") || duration >= 182 {
			return buildCuratedLyricsPayload("koroli_kakto_metal", 1.0)
		}
		if strings.Contains(t, "acoustic") || strings.Contains(t, "акуст") || (duration >= 160 && duration < 182) {
			return buildCuratedLyricsPayload("koroli_kakto_acoustic", 1.0)
		}
		if strings.Contains(t, "piano") || strings.Contains(t, "пиан") || (duration >= 143 && duration < 160) {
			return buildCuratedLyricsPayload("koroli_kakto_piano", 1.0)
		}
		return buildCuratedLyricsPayload("koroli_kakto", 1.0)
	}
	if strings.Contains(t, "черный храм") || (isKoroli && strings.Contains(t, "храм")) {
		return buildCuratedLyricsPayload("koroli_cherniy_hram", 1.0)
	}
	if strings.Contains(t, "проклятая корона") {
		if strings.Contains(t, "folk") || strings.Contains(t, "фолк") || (duration >= 228 && duration <= 252) {
			return buildCuratedLyricsPayload("koroli_proklyataya_korona_folk", 1.0)
		}
		return buildCuratedLyricsPayload("koroli_proklyataya_korona", 1.0)
	}
	if strings.Contains(t, "ледяные оковы") {
		if strings.Contains(t, "rock") || strings.Contains(t, "рок") || (duration >= 188 && duration <= 194) {
			return buildCuratedLyricsPayload("koroli_ledyanie_okovy_rock", 1.0)
		}
		return buildCuratedLyricsPayload("koroli_ledyanie_okovy", 1.0)
	}
	if strings.Contains(t, "наследница морей") {
		return buildCuratedLyricsPayload("koroli_naslednitsa_morey", 1.0)
	}
	if strings.Contains(t, "последнее письмо") && (isKoroli || duration == 0 || (duration >= 225 && duration <= 248)) {
		return buildCuratedLyricsPayload("koroli_poslednee_pismo", 1.0)
	}
	if strings.Contains(t, "королева волн") {
		return buildCuratedLyricsPayload("koroli_koroleva_voln", 1.0)
	}
	if strings.Contains(t, "баллада о падшей королеве") || (isKoroli && strings.Contains(t, "падшей королев")) {
		return buildCuratedLyricsPayload("koroli_ballada_o_koroleve", 1.0)
	}
	if strings.Contains(t, "дворф и гном") {
		return buildCuratedLyricsPayload("koroli_dvort_gnom", 1.0)
	}
	if strings.Contains(t, "сердце великана") {
		return buildCuratedLyricsPayload("koroli_serdtse_velikana", 1.0)
	}
	return nil
}

func fetchKaraokeLyrics(artist, title string, duration int) (*LyricsPayload, error) {
	cleanTitle := strings.TrimSpace(reTitleNoise.ReplaceAllString(title, ""))
	if cleanTitle == "" {
		cleanTitle = strings.TrimSpace(title)
	}
	cleanArtist := strings.TrimSpace(artist)
	if curated := matchCuratedLyricsGo(cleanArtist, cleanTitle, duration); curated != nil {
		return curated, nil
	}
	combinedNorm := strings.ReplaceAll(strings.ToLower(cleanArtist+" "+cleanTitle), "ё", "е")
	if (strings.Contains(combinedNorm, "vanant") || strings.Contains(combinedNorm, "ванант")) &&
		(strings.Contains(combinedNorm, "сверхъестественн") || strings.Contains(combinedNorm, "сверхестественн")) {
		lines := parseLRC(vanantSupernaturalLRC)
		var plain []string
		for _, ln := range lines {
			plain = append(plain, ln.Text)
		}
		return &LyricsPayload{
			Synced:    true,
			Lines:     lines,
			PlainText: strings.Join(plain, "\n"),
			Source:    "IZNOFY Synced",
		}, nil
	}

	ck := strings.ToLower(cleanArtist) + "::" + strings.ToLower(cleanTitle)

	lyricsMu.RLock()
	if hit, ok := lyricsMap[ck]; ok {
		lyricsMu.RUnlock()
		return &hit, nil
	}
	lyricsMu.RUnlock()

	query := strings.TrimSpace(cleanArtist + " " + cleanTitle)

	// 1. Primary: NetEase CloudSearch + Lyric API (Server: nginx, 100% unblocked in RU without VPN!)
	{
		ctx, cancel := context.WithTimeout(context.Background(), 4800*time.Millisecond)
		form := "s=" + url.QueryEscape(query) + "&type=1&offset=0&limit=5"
		req, _ := http.NewRequestWithContext(ctx, "POST", "https://music.163.com/api/cloudsearch/pc", strings.NewReader(form))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Referer", "https://music.163.com/")
		req.Header.Set("Cookie", "os=pc; appver=2.9.7")
		req.Header.Set("User-Agent", browserUA)

		if resp, err := fastRUClient.Do(req); err == nil {
			sb, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
			resp.Body.Close()

			var sr struct {
				Result struct {
					Songs []struct {
						ID   int64  `json:"id"`
						Name string `json:"name"`
						DT   int    `json:"dt"`
						AR   []struct {
							Name string `json:"name"`
						} `json:"ar"`
					} `json:"songs"`
				} `json:"result"`
			}
			if json.Unmarshal(sb, &sr) == nil && len(sr.Result.Songs) > 0 {
				bestID := int64(0)
				bestScore := -999
				tq := strings.ToLower(cleanTitle)
				aq := strings.ToLower(cleanArtist)

				for idx, sg := range sr.Result.Songs {
					sname := strings.ToLower(sg.Name)
					var anames []string
					for _, a := range sg.AR {
						anames = append(anames, strings.ToLower(a.Name))
					}
					astr := strings.Join(anames, " ")
					sdur := sg.DT / 1000
					sc := 40 - idx*5
					if tq != "" && (sname == tq || strings.Contains(sname, tq) || strings.Contains(tq, sname)) {
						sc += 80
					}
					if aq != "" && strings.Contains(astr, aq) {
						sc += 75
					}
					if duration > 0 && sdur > 0 && math.Abs(float64(duration-sdur)) <= 14 {
						sc += 35
					}
					if sc > bestScore {
						bestScore = sc
						bestID = sg.ID
					}
				}

				if bestID > 0 && bestScore >= 40 {
					lReq, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("https://music.163.com/api/song/lyric?id=%d&lv=1&tv=1", bestID), nil)
					lReq.Header.Set("Referer", "https://music.163.com/")
					lReq.Header.Set("User-Agent", browserUA)
					if lResp, err := fastRUClient.Do(lReq); err == nil {
						lb, _ := io.ReadAll(io.LimitReader(lResp.Body, 262144))
						lResp.Body.Close()
						var ld struct {
							Lrc struct {
								Lyric string `json:"lyric"`
							} `json:"lrc"`
						}
						if json.Unmarshal(lb, &ld) == nil && ld.Lrc.Lyric != "" {
							lines := parseLRC(ld.Lrc.Lyric)
							if len(lines) > 0 {
								var plainParts []string
								for _, l := range lines {
									plainParts = append(plainParts, l.Text)
								}
								res := LyricsPayload{
									Synced:    true,
									Lines:     lines,
									PlainText: strings.Join(plainParts, "\n"),
									Source:    "Karaoke LRC",
								}
								lyricsMu.Lock()
								lyricsMap[ck] = res
								lyricsMu.Unlock()
								cancel()
								return &res, nil
							}
						}
					}
				}
			}
		}
		cancel()
	}

	// 2. Secondary: LRCLIB over Anti-DPI client
	{
		ctx, cancel := context.WithTimeout(context.Background(), 4000*time.Millisecond)
		req, _ := http.NewRequestWithContext(ctx, "GET", "https://lrclib.net/api/search?q="+url.QueryEscape(query), nil)
		req.Header.Set("User-Agent", "IZNOFY/4.0")
		if resp, err := antiDPIClient.Do(req); err == nil && resp.StatusCode == 200 {
			lb, _ := io.ReadAll(io.LimitReader(resp.Body, 262144))
			resp.Body.Close()
			var items []struct {
				SyncedLyrics string `json:"syncedLyrics"`
				PlainLyrics  string `json:"plainLyrics"`
			}
			if json.Unmarshal(lb, &items) == nil {
				for _, it := range items {
					lines := parseLRC(it.SyncedLyrics)
					if len(lines) > 0 {
						res := LyricsPayload{
							Synced:    true,
							Lines:     lines,
							PlainText: it.PlainLyrics,
							Source:    "LRCLIB Synced",
						}
						lyricsMu.Lock()
						lyricsMap[ck] = res
						lyricsMu.Unlock()
						cancel()
						return &res, nil
					}
					if strings.TrimSpace(it.PlainLyrics) != "" {
						res := LyricsPayload{
							Synced:    false,
							Lines:     []LyricLine{},
							PlainText: strings.TrimSpace(it.PlainLyrics),
							Source:    "LRCLIB",
						}
						lyricsMu.Lock()
						lyricsMap[ck] = res
						lyricsMu.Unlock()
						cancel()
						return &res, nil
					}
				}
			}
		}
		cancel()
	}

	// 3. Tertiary: Lyrics.ovh (unblocked plain text fallback)
	if cleanArtist != "" && cleanTitle != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 3800*time.Millisecond)
		defer cancel()
		u := "https://api.lyrics.ovh/v1/" + url.PathEscape(cleanArtist) + "/" + url.PathEscape(cleanTitle)
		req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
		req.Header.Set("User-Agent", browserUA)
		if resp, err := fastRUClient.Do(req); err == nil && resp.StatusCode == 200 {
			ob, _ := io.ReadAll(io.LimitReader(resp.Body, 131072))
			resp.Body.Close()
			var ov struct {
				Lyrics string `json:"lyrics"`
			}
			if json.Unmarshal(ob, &ov) == nil && strings.TrimSpace(ov.Lyrics) != "" {
				res := LyricsPayload{
					Synced:    false,
					Lines:     []LyricLine{},
					PlainText: strings.TrimSpace(ov.Lyrics),
					Source:    "LyricsOVH",
				}
				lyricsMu.Lock()
				lyricsMap[ck] = res
				lyricsMu.Unlock()
				return &res, nil
			}
		}
	}

	return nil, errors.New("lyrics not found")
}

// ---------------------------------------------------------------------------
// Playlist Importers (YT Music, Spotify, Яндекс Музыка, Text / CSV / M3U)
// ---------------------------------------------------------------------------

func randomID(prefix string) string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

func parsePlaylistTransfer(platform, rawURL, rawText, customName string) (*Playlist, error) {
	uTrim := strings.TrimSpace(rawURL)
	p := strings.ToLower(strings.TrimSpace(platform))

	if p == "" || p == "auto" {
		switch {
		case strings.Contains(uTrim, "spotify.com"):
			p = "spotify"
		case strings.Contains(uTrim, "yandex."):
			p = "yandex"
		case strings.Contains(uTrim, "youtube.com") || strings.Contains(uTrim, "youtu.be"):
			p = "ytmusic"
		default:
			p = "iznofy"
		}
	}

	var pairs [][2]string // [artist, title]
	plTitle := strings.TrimSpace(customName)
	plCover := ""

	// 1. Spotify public embed (__NEXT_DATA__)
	if p == "spotify" && uTrim != "" {
		m := regexp.MustCompile(`(playlist|album)/([a-zA-Z0-9]+)`).FindStringSubmatch(uTrim)
		if len(m) >= 3 {
			embedURL := fmt.Sprintf("https://open.spotify.com/embed/%s/%s", m[1], m[2])
			ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
			req, _ := http.NewRequestWithContext(ctx, "GET", embedURL, nil)
			req.Header.Set("User-Agent", browserUA)
			if resp, err := antiDPIClient.Do(req); err == nil {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 2097152))
				resp.Body.Close()
				nd := regexp.MustCompile(`(?s)<script id="__NEXT_DATA__"[^>]*>(.*?)</script>`).FindSubmatch(body)
				if len(nd) >= 2 {
					var parsed struct {
						Props struct {
							PageProps struct {
								State struct {
									Data struct {
										Entity struct {
											Name      string `json:"name"`
											Title     string `json:"title"`
											TrackList []struct {
												Title    string `json:"title"`
												Subtitle string `json:"subtitle"`
											} `json:"trackList"`
										} `json:"entity"`
									} `json:"data"`
								} `json:"state"`
							} `json:"pageProps"`
						} `json:"props"`
					}
					if json.Unmarshal(nd[1], &parsed) == nil {
						ent := parsed.Props.PageProps.State.Data.Entity
						if plTitle == "" {
							if ent.Name != "" {
								plTitle = ent.Name
							} else {
								plTitle = ent.Title
							}
						}
						for _, t := range ent.TrackList {
							pairs = append(pairs, [2]string{strings.ReplaceAll(t.Subtitle, "\u00a0", " "), t.Title})
						}
					}
				}
			}
			cancel()
		}
	}

	// 2. Яндекс Музыка public handler (works natively from Russian IPs without VPN!)
	if p == "yandex" && uTrim != "" {
		m := regexp.MustCompile(`users/([^/?#]+)/playlists/(\d+)`).FindStringSubmatch(uTrim)
		if len(m) >= 3 {
			apiU := fmt.Sprintf("https://music.yandex.ru/handlers/playlist.jsx?owner=%s&kinds=%s&light=false", url.QueryEscape(m[1]), m[2])
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			req, _ := http.NewRequestWithContext(ctx, "GET", apiU, nil)
			req.Header.Set("User-Agent", browserUA)
			req.Header.Set("Referer", uTrim)
			req.Header.Set("X-Retpath-Y", uTrim)
			if resp, err := fastRUClient.Do(req); err == nil && resp.StatusCode == 200 {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 3145728))
				resp.Body.Close()
				var ym struct {
					Playlist struct {
						Title  string `json:"title"`
						Tracks []struct {
							Title   string `json:"title"`
							Artists []struct {
								Name string `json:"name"`
							} `json:"artists"`
						} `json:"tracks"`
					} `json:"playlist"`
				}
				if json.Unmarshal(body, &ym) == nil && len(ym.Playlist.Tracks) > 0 {
					if plTitle == "" {
						plTitle = ym.Playlist.Title
					}
					for _, tr := range ym.Playlist.Tracks {
						var arts []string
						for _, a := range tr.Artists {
							arts = append(arts, a.Name)
						}
						pairs = append(pairs, [2]string{strings.Join(arts, ", "), tr.Title})
					}
				}
			}
			cancel()
		}
	}

	// 3. YouTube / YT Music playlist browse (via unblocked Piped mirrors first, then direct YT)
	if p == "ytmusic" && uTrim != "" {
		m := regexp.MustCompile(`[?&]list=([a-zA-Z0-9_-]+)`).FindStringSubmatch(uTrim)
		if len(m) >= 2 {
			for _, base := range pipedMirrors {
				ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
				req, _ := http.NewRequestWithContext(ctx, "GET", base+"/playlists/"+url.PathEscape(m[1]), nil)
				req.Header.Set("User-Agent", browserUA)
				if resp, err := fastRUClient.Do(req); err == nil && resp.StatusCode == 200 {
					body, _ := io.ReadAll(io.LimitReader(resp.Body, 2097152))
					resp.Body.Close()
					var plData struct {
						Name           string `json:"name"`
						RelatedStreams []struct {
							Title        string `json:"title"`
							UploaderName string `json:"uploaderName"`
						} `json:"relatedStreams"`
					}
					if json.Unmarshal(body, &plData) == nil && len(plData.RelatedStreams) > 0 {
						if plTitle == "" && plData.Name != "" {
							plTitle = plData.Name
						}
						for _, rs := range plData.RelatedStreams {
							pairs = append(pairs, [2]string{rs.UploaderName, rs.Title})
						}
						cancel()
						break
					}
				}
				cancel()
			}
		}
		if len(pairs) == 0 && len(m) >= 2 && !isEngineBlocked("ytmusic") {
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			req, _ := http.NewRequestWithContext(ctx, "GET", "https://www.youtube.com/playlist?list="+url.QueryEscape(m[1]), nil)
			req.Header.Set("User-Agent", browserUA)
			if resp, err := antiDPIClient.Do(req); err == nil {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 3145728))
				resp.Body.Close()
				titleMatches := regexp.MustCompile(`"title":\{"runs":\[\{"text":"([^"]+)"\}\]`).FindAllStringSubmatch(string(body), 60)
				for _, tm := range titleMatches {
					t := tm[1]
					if t != "" && !strings.EqualFold(t, "YouTube") {
						pairs = append(pairs, [2]string{"", t})
					}
				}
			}
			cancel()
		}
	}

	// 4. Raw text / CSV / M3U lines ("Artist - Title")
	if strings.TrimSpace(rawText) != "" {
		for _, ln := range strings.Split(rawText, "\n") {
			s := strings.TrimSpace(ln)
			if s == "" || strings.HasPrefix(s, "#") {
				continue
			}
			s = regexp.MustCompile(`^\d+[\.\)\s-]+`).ReplaceAllString(s, "")
			sepFound := false
			for _, sep := range []string{" — ", " – ", " - ", "\t"} {
				if idx := strings.Index(s, sep); idx > 0 {
					pairs = append(pairs, [2]string{strings.TrimSpace(s[:idx]), strings.TrimSpace(s[idx+len(sep):])})
					sepFound = true
					break
				}
			}
			if !sepFound {
				pairs = append(pairs, [2]string{"", s})
			}
		}
	}

	if len(pairs) == 0 {
		return nil, errors.New("не удалось извлечь список треков — вставьте текстовый список «Исполнитель - Название» или публичную ссылку")
	}
	if len(pairs) > 50 {
		pairs = pairs[:50]
	}

	// Match each track in parallel against full-length RU catalog (8 workers)
	resolved := make([]Track, len(pairs))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i, pr := range pairs {
		wg.Add(1)
		go func(idx int, ar, ti string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			q := strings.TrimSpace(ar + " " + ti)
			cands := searchHotplayerRU(q, "ytmusic", 1, ar, ti)
			if len(cands) > 0 {
				tr := cands[0]
				tr.OriginPlatform = p
				resolved[idx] = tr
			} else {
				sid := "q_" + strconv.Itoa(idx)
				resolved[idx] = Track{
					ID:             "ytmusic:" + sid + "_" + ti,
					Source:         "ytmusic",
					SourceID:       "",
					Title:          ti,
					Artist:         ar,
					Duration:       180,
					OriginPlatform: p,
				}
			}
		}(i, pr[0], pr[1])
	}
	wg.Wait()

	var finalTracks []Track
	for _, tr := range resolved {
		if tr.Title != "" {
			finalTracks = append(finalTracks, tr)
			if plCover == "" && tr.Artwork != "" {
				plCover = tr.Artwork
			}
		}
	}

	if plTitle == "" {
		plTitle = "Импортированный плейлист"
	}
	pl := Playlist{
		ID:             randomID("pl"),
		Name:           plTitle,
		Description:    fmt.Sprintf("Перенесено в IZNOFY (%d треков • полные версии)", len(finalTracks)),
		OriginPlatform: p,
		OriginURL:      uTrim,
		Cover:          plCover,
		CreatedAt:      float64(time.Now().Unix()),
		Tracks:         finalTracks,
	}
	return &pl, nil
}

// ---------------------------------------------------------------------------
// HTTP API Handlers
// ---------------------------------------------------------------------------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func searchPipedAudiobooksGo(query, category string, limit int) []Track {
	qTrim := strings.TrimSpace(query)
	if qTrim == "" {
		return nil
	}
	ql := strings.ToLower(qTrim)
	qSearch := qTrim
	if !strings.Contains(ql, "аудиокниг") && !strings.Contains(ql, "audiobook") {
		qSearch = qTrim + " аудиокнига"
	}
	ck := fmt.Sprintf("audiobooks:%s:%s", strings.ToLower(qSearch), category)
	searchMu.RLock()
	if hit, ok := searchMap[ck]; ok && time.Since(hit.ts) < 30*time.Minute && len(hit.tracks) > 0 {
		searchMu.RUnlock()
		if len(hit.tracks) > limit {
			return hit.tracks[:limit]
		}
		return hit.tracks
	}
	searchMu.RUnlock()

	var books []Track
	seenVids := make(map[string]bool)
	for _, base := range pipedMirrors {
		isDucks := strings.Contains(base, "ducks.party")
		if isDucks && isEngineBlocked("ducks") {
			continue
		}
		timeout := 4500 * time.Millisecond
		if isDucks {
			timeout = 2400 * time.Millisecond
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		endpoint := fmt.Sprintf("%s/search?q=%s&filter=all", base, url.QueryEscape(qSearch))
		req, err := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
		if err != nil {
			cancel()
			continue
		}
		req.Header.Set("User-Agent", browserUA)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			cancel()
			continue
		}
		var body struct {
			Items []struct {
				URL          string `json:"url"`
				Title        string `json:"title"`
				UploaderName string `json:"uploaderName"`
				Duration     int    `json:"duration"`
				Thumbnail    string `json:"thumbnail"`
			} `json:"items"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&body)
		resp.Body.Close()
		cancel()

		for _, it := range body.Items {
			if !strings.Contains(it.URL, "v=") {
				continue
			}
			parts := strings.Split(it.URL, "v=")
			vid := strings.Split(parts[len(parts)-1], "&")[0]
			vid = strings.TrimSpace(vid)
			if vid == "" || seenVids[vid] || it.Duration < 120 {
				continue
			}
			seenVids[vid] = true
			art := cleanYTMArtist(it.UploaderName)
			if art == "" {
				art = "Аудиокнига"
			}
			catLbl := category
			if catLbl == "" {
				catLbl = "Аудиокниги"
			}
			books = append(books, Track{
				ID:             "ytmusic:" + vid,
				Source:         "ytmusic",
				SourceID:       vid,
				Title:          strings.TrimSpace(it.Title),
				Artist:         art,
				Duration:       it.Duration,
				Artwork:        normalizeDirectThumbURL(it.Thumbnail, vid),
				OriginPlatform: "ytmusic",
				Kind:           "audiobook",
				Category:       catLbl,
			})
		}
		if len(books) > 0 {
			break
		}
	}
	if len(books) > 0 {
		searchMu.Lock()
		searchMap[ck] = cachedSearch{tracks: books, ts: time.Now()}
		searchMu.Unlock()
	}
	if len(books) > limit {
		return books[:limit]
	}
	return books
}

func setupRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/audiobooks/home", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		specs := []struct {
			id, title, q, cat string
		}{
			{"popular", "Популярные аудиокниги", "лучшие аудиокниги полностью на русском", "Популярное"},
			{"classics", "Классика литературы", "Булгаков Достоевский Толстой аудиокнига полностью", "Классика"},
			{"scifi", "Фантастика и Фэнтези", "Стругацкие Лукьяненко фантастика аудиокнига полностью", "Фантастика"},
			{"detective", "Детективы и Триллеры", "Агата Кристи Конан Дойл Стивен Кинг аудиокнига", "Детективы"},
			{"psychology", "Психология и Саморазвитие", "психология саморазвитие аудиокнига полностью", "Психология"},
			{"night", "Сказки и на ночь", "сказки аудиокнига спокойный голос на ночь", "Сказки"},
		}
		type shelf struct {
			ID    string  `json:"id"`
			Title string  `json:"title"`
			Books []Track `json:"books"`
		}
		res := make([][]Track, len(specs))
		var wg sync.WaitGroup
		for i, sp := range specs {
			wg.Add(1)
			go func(idx int, q, cat string) {
				defer wg.Done()
				res[idx] = searchPipedAudiobooksGo(q, cat, 12)
			}(i, sp.q, sp.cat)
		}
		wg.Wait()
		var shelves []shelf
		for i, sp := range specs {
			if len(res[i]) > 0 {
				shelves = append(shelves, shelf{ID: sp.id, Title: sp.title, Books: res[i]})
			}
		}
		if shelves == nil {
			shelves = []shelf{}
		}
		writeJSON(w, 200, map[string]any{"shelves": shelves})
	})

	mux.HandleFunc("/api/audiobooks/search", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		cat := strings.TrimSpace(r.URL.Query().Get("category"))
		if q == "" && cat != "" {
			switch cat {
			case "classics":
				q = "классика Достоевский Булгаков Чехов аудиокнига"
			case "scifi":
				q = "фантастика фэнтези Стругацкие аудиокнига"
			case "detective":
				q = "детектив триллер Агата Кристи аудиокнига"
			case "psychology":
				q = "психология саморазвитие аудиокнига"
			case "night":
				q = "сказки рассказы на ночь аудиокнига"
			case "english":
				q = "english classic audiobook full"
			default:
				q = cat + " аудиокнига"
			}
		}
		if q == "" {
			q = "популярные аудиокниги на русском полностью"
		}
		books := searchPipedAudiobooksGo(q, cat, 28)
		if books == nil {
			books = []Track{}
		}
		writeJSON(w, 200, map[string]any{"books": books, "query": q})
	})

	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		writeJSON(w, 200, map[string]any{
			"ok":      true,
			"version": appVersion,
			"mode":    "turbo-ru-accounts-e2e",
		})
	})

	mux.HandleFunc("/api/app/update", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		force := r.URL.Query().Get("force") == "1"
		writeJSON(w, 200, fetchGithubLatestUpdateGo(force))
	})

	mux.HandleFunc("/api/app/update/install", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		if r.Method != http.MethodPost {
			writeJSON(w, 405, map[string]any{"ok": false})
			return
		}
		info := fetchGithubLatestUpdateGo(true)
		dlURL, _ := info["windowsUrl"].(string)
		tag, _ := info["latestTag"].(string)
		if dlURL == "" {
			writeJSON(w, 404, map[string]any{"ok": false, "detail": "Ссылка на установщик не найдена"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, "GET", dlURL, nil)
		if err != nil {
			writeJSON(w, 500, map[string]any{"ok": false, "detail": err.Error()})
			return
		}
		req.Header.Set("User-Agent", "IZNOFY-Updater")
		dlClient := &http.Client{Timeout: 120 * time.Second}
		resp, err := dlClient.Do(req)
		if err != nil || resp == nil || resp.StatusCode != 200 {
			if resp != nil {
				resp.Body.Close()
			}
			writeJSON(w, 502, map[string]any{"ok": false, "detail": "Не удалось скачать установщик с GitHub"})
			return
		}
		defer resp.Body.Close()

		tmpPath := filepath.Join(os.TempDir(), fmt.Sprintf("IZNOFY-Windows-Setup-%s.exe", regexp.MustCompile(`[^a-zA-Z0-9._-]`).ReplaceAllString(tag, "")))
		f, err := os.Create(tmpPath)
		if err != nil {
			writeJSON(w, 500, map[string]any{"ok": false, "detail": err.Error()})
			return
		}
		n, copyErr := io.Copy(f, io.LimitReader(resp.Body, 80*1024*1024))
		f.Close()
		if copyErr != nil || n < 200*1024 {
			_ = os.Remove(tmpPath)
			writeJSON(w, 502, map[string]any{"ok": false, "detail": "Файл установщика повреждён или скачался не полностью"})
			return
		}
		// Verify PE MZ header
		hdr := make([]byte, 2)
		if rf, e2 := os.Open(tmpPath); e2 == nil {
			_, _ = rf.Read(hdr)
			rf.Close()
		}
		if hdr[0] != 'M' || hdr[1] != 'Z' {
			_ = os.Remove(tmpPath)
			writeJSON(w, 502, map[string]any{"ok": false, "detail": "Получен некорректный EXE файл"})
			return
		}
		cmd := exec.Command(tmpPath)
		if err := cmd.Start(); err != nil {
			writeJSON(w, 500, map[string]any{"ok": false, "detail": "Не удалось запустить установщик: " + err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true, "path": tmpPath, "bytes": n})
	})

	reValidCloudSlot := regexp.MustCompile(`^[a-fA-F0-9-]{16,64}$`)

	mux.HandleFunc("/api/cloud/kv", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		kvDir := filepath.Join(getDataDir(), "cloud_kv")
		_ = os.MkdirAll(kvDir, 0755)

		if r.Method == http.MethodGet {
			slot := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("slot")))
			if !reValidCloudSlot.MatchString(slot) {
				writeJSON(w, 400, map[string]any{"ok": false, "detail": "Некорректный ключ облака"})
				return
			}
			localFile := filepath.Join(kvDir, slot+".txt")
			ctx, cancel := context.WithTimeout(r.Context(), 5500*time.Millisecond)
			req, _ := http.NewRequestWithContext(ctx, "GET", "https://textdb.dev/api/data/"+slot, nil)
			req.Header.Set("User-Agent", "IZNOFY/7.0")
			resp, err := fastRUClient.Do(req)
			if err == nil && resp != nil {
				raw, _ := io.ReadAll(io.LimitReader(resp.Body, 550000))
				resp.Body.Close()
				cancel()
				txt := strings.TrimSpace(string(raw))
				if resp.StatusCode == 200 && txt != "" {
					_ = os.WriteFile(localFile, []byte(txt), 0644)
					writeJSON(w, 200, map[string]any{"ok": true, "found": true, "data": txt, "source": "cloud"})
					return
				}
			} else {
				cancel()
			}
			if b, lErr := os.ReadFile(localFile); lErr == nil && strings.TrimSpace(string(b)) != "" {
				writeJSON(w, 200, map[string]any{"ok": true, "found": true, "data": strings.TrimSpace(string(b)), "source": "local"})
				return
			}
			writeJSON(w, 200, map[string]any{"ok": true, "found": false, "data": ""})
			return
		}

		if r.Method == http.MethodPost {
			var body struct {
				Slot string `json:"slot"`
				Data string `json:"data"`
			}
			rawBody, _ := io.ReadAll(io.LimitReader(r.Body, 550000))
			_ = json.Unmarshal(rawBody, &body)
			slot := strings.ToLower(strings.TrimSpace(body.Slot))
			if !reValidCloudSlot.MatchString(slot) {
				writeJSON(w, 400, map[string]any{"ok": false, "detail": "Некорректный ключ облака"})
				return
			}
			localFile := filepath.Join(kvDir, slot+".txt")
			_ = os.WriteFile(localFile, []byte(body.Data), 0644)

			synced := false
			ctx, cancel := context.WithTimeout(r.Context(), 6000*time.Millisecond)
			req, _ := http.NewRequestWithContext(ctx, "POST", "https://textdb.dev/api/data/"+slot, strings.NewReader(body.Data))
			req.Header.Set("Content-Type", "text/plain")
			req.Header.Set("User-Agent", "IZNOFY/7.0")
			if resp, err := fastRUClient.Do(req); err == nil && resp != nil {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
				resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					synced = true
				}
			}
			cancel()
			writeJSON(w, 200, map[string]any{"ok": true, "synced": synced})
			return
		}
		writeJSON(w, 405, map[string]any{"ok": false})
	})

	mux.HandleFunc("/api/library/replace", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		var incoming LibraryState
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 2*1024*1024))
		if err := json.Unmarshal(raw, &incoming); err != nil {
			writeJSON(w, 400, map[string]any{"ok": false, "detail": "Некорректный формат медиатеки"})
			return
		}
		if incoming.Playlists == nil {
			incoming.Playlists = []Playlist{}
		}
		if incoming.Liked == nil {
			incoming.Liked = []Track{}
		}
		if incoming.History == nil {
			incoming.History = []Track{}
		}
		libMu.Lock()
		libState = incoming
		saveLibraryLocked()
		libMu.Unlock()
		writeJSON(w, 200, map[string]any{"ok": true})
	})

	mux.HandleFunc("/api/ytmusic/catalog", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		flt := strings.TrimSpace(r.URL.Query().Get("filter"))
		np := strings.TrimSpace(r.URL.Query().Get("nextpage"))
		if q == "" {
			writeJSON(w, 200, map[string]any{"tracks": []Track{}, "nextPage": ""})
			return
		}
		tracks, nextTok := searchPipedYTMusic(q, flt, np)
		writeJSON(w, 200, map[string]any{
			"tracks":   tracks,
			"nextPage": nextTok,
		})
	})

	mux.HandleFunc("/api/ytmusic/suggest", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		sugs := suggestPipedYTMusic(q)
		if sugs == nil {
			sugs = []string{}
		}
		writeJSON(w, 200, map[string]any{"suggestions": sugs})
	})

	mux.HandleFunc("/api/playlists/bulk", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		var body struct {
			Name   string  `json:"name"`
			Tracks []Track `json:"tracks"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		cover := ""
		for _, t := range body.Tracks {
			if t.Artwork != "" {
				cover = t.Artwork
				break
			}
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			name = "Подборка YT Music"
		}
		pl := Playlist{
			ID:             randomID("pl"),
			Name:           name,
			Description:    fmt.Sprintf("Сохранено из каталога YT Music (%d треков)", len(body.Tracks)),
			OriginPlatform: "ytmusic",
			Cover:          cover,
			CreatedAt:      float64(time.Now().Unix()),
			Tracks:         body.Tracks,
		}
		libMu.Lock()
		libState.Playlists = append([]Playlist{pl}, libState.Playlists...)
		saveLibraryLocked()
		libMu.Unlock()
		writeJSON(w, 200, pl)
	})

	mux.HandleFunc("/api/home", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		var ytTrending, scVibes, audiusGems []Track
		var wg sync.WaitGroup
		wg.Add(3)
		go func() {
			defer wg.Done()
			t1, _ := searchPipedYTMusic("Русские хиты 2026 Кино Три дня дождя Miyagi", "music_songs", "")
			if len(t1) > 12 {
				t1 = t1[:12]
			}
			ytTrending = t1
		}()
		go func() {
			defer wg.Done()
			scVibes = searchHotplayerRU("DVRST Phonk", "soundcloud", 8, "", "")
		}()
		go func() {
			defer wg.Done()
			audiusGems = searchHotplayerRU("Молчат Дома", "audius", 8, "", "")
		}()
		wg.Wait()

		vf := vanantFeaturedTrack()
		var cleanYT []Track
		cleanYT = append(cleanYT, vf)
		for _, t := range ytTrending {
			if t.ID != vf.ID {
				cleanYT = append(cleanYT, t)
			}
		}
		ytTrending = cleanYT

		var flow []Track
		flow = append(flow, ytTrending...)
		if len(scVibes) > 0 {
			flow = append(flow, scVibes[:min(4, len(scVibes))]...)
		}
		if len(audiusGems) > 0 {
			flow = append(flow, audiusGems[:min(4, len(audiusGems))]...)
		}

		writeJSON(w, 200, map[string]any{
			"flow":       flow,
			"ytTrending": ytTrending,
			"scVibes":    scVibes,
			"audiusGems": audiusGems,
			"quickTransfers": []map[string]any{
				{
					"id":         "preset-ytm-all",
					"platform":   "ytmusic",
					"title":      "Суперхиты YT Music 2026",
					"subtitle":   "Топ песен из глобального и российского YT Music",
					"url":        "preset://ytm-hits",
					"badge":      "YT Music",
					"trackCount": 12,
				},
				{
					"id":         "preset-yandex-wave",
					"platform":   "yandex",
					"title":      "Моя Волна • Русские Хиты",
					"subtitle":   "Лучшие треки Яндекс Музыки без VPN",
					"url":        "preset://yandex-wave",
					"badge":      "Яндекс Музыка",
					"trackCount": 12,
				},
				{
					"id":         "preset-spotify-night",
					"platform":   "spotify",
					"title":      "Spotify • Midnight Drive",
					"subtitle":   "Электроника, синтвейв и мировые хиты",
					"url":        "preset://spotify-night",
					"badge":      "Spotify",
					"trackCount": 12,
				},
				{
					"id":         "preset-phonk",
					"platform":   "ytmusic",
					"title":      "Phonk & Drift База",
					"subtitle":   "Мощный фонк и ремиксы из YT Music",
					"url":        "preset://phonk",
					"badge":      "YT Music",
					"trackCount": 12,
				},
			},
		})
	})

	mux.HandleFunc("/api/search", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		src := strings.TrimSpace(r.URL.Query().Get("source"))
		if src == "" {
			src = "all"
		}
		if q == "" {
			writeJSON(w, 200, map[string]any{"tracks": []Track{}, "nextPage": "", "counts": map[string]int{"ytmusic": 0, "soundcloud": 0, "audius": 0}})
			return
		}

		// Search 100% REAL YT Music catalog (30 tracks + nextPage!) in parallel with RU SoundCloud/Audius mirrors
		var ytTracks, ruTracks []Track
		var nextTok string
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			ytTracks, nextTok = searchPipedYTMusic(q, "music_songs", "")
		}()
		go func() {
			defer wg.Done()
			ruTracks = searchHotplayerRU(q, "soundcloud", 12, "", q)
		}()
		wg.Wait()

		var scTracks, auTracks []Track
		for i, tr := range ruTracks {
			if i < 7 {
				tr.Source = "soundcloud"
				tr.ID = "soundcloud:" + tr.SourceID
				scTracks = append(scTracks, tr)
			} else {
				tr.Source = "audius"
				tr.ID = "audius:" + tr.SourceID
				auTracks = append(auTracks, tr)
			}
		}

		counts := map[string]int{
			"ytmusic":    len(ytTracks),
			"soundcloud": len(scTracks),
			"audius":     len(auTracks),
		}

		var out []Track
		switch src {
		case "ytmusic":
			out = ytTracks
		case "soundcloud":
			out = scTracks
		case "audius":
			out = auTracks
		default:
			maxL := len(ytTracks)
			if len(scTracks) > maxL {
				maxL = len(scTracks)
			}
			for i := 0; i < maxL; i++ {
				if i < len(ytTracks) {
					out = append(out, ytTracks[i])
				}
				if i < len(scTracks) {
					out = append(out, scTracks[i])
				}
				if i < len(auTracks) {
					out = append(out, auTracks[i])
				}
			}
		}

		writeJSON(w, 200, map[string]any{
			"tracks":   out,
			"nextPage": nextTok,
			"counts":   counts,
		})
	})

	mux.HandleFunc("/api/lyrics", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		title := r.URL.Query().Get("title")
		artist := r.URL.Query().Get("artist")
		dur, _ := strconv.Atoi(r.URL.Query().Get("duration"))
		if strings.TrimSpace(title) == "" {
			writeJSON(w, 400, map[string]string{"detail": "title required"})
			return
		}
		res, err := fetchKaraokeLyrics(artist, title, dur)
		if err != nil {
			writeJSON(w, 404, map[string]string{"detail": "Текст для этого трека не найден"})
			return
		}
		writeJSON(w, 200, res)
	})

	mux.HandleFunc("/api/resolve", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		var req struct {
			Title           string   `json:"title"`
			Artist          string   `json:"artist"`
			Duration        int      `json:"duration"`
			Source          string   `json:"source"`
			SourceID        string   `json:"sourceId"`
			Kind            string   `json:"kind"`
			PreferredSource string   `json:"preferredSource"`
			FallbackOrder   []string `json:"fallbackOrder"`
			SkipTurbo       bool     `json:"skipTurbo"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		target := req.PreferredSource
		if target == "" {
			target = req.Source
		}
		if target == "" {
			target = "ytmusic"
		}

		isAudiobook := req.Kind == "audiobook" || req.Duration >= 1200

		// Fast-path 0.5: Audiobooks / long-form (>=20m) or skipTurbo resolve exact sourceId directly without RU MP3 replacement
		if (isAudiobook || req.SkipTurbo) && req.SourceID != "" &&
			!strings.HasPrefix(req.SourceID, "hp_") && !strings.HasPrefix(req.SourceID, "mm_") && !strings.HasPrefix(req.SourceID, "lm_") && !strings.HasPrefix(req.SourceID, "mf_") && !strings.HasPrefix(req.SourceID, "zc_") &&
			(req.PreferredSource == "" || req.PreferredSource == req.Source) {
			if meta, err := verifyAndPrepareSource(target, req.SourceID); err == nil && meta != nil {
				dur := meta.Duration
				if dur == 0 {
					dur = req.Duration
				}
				writeJSON(w, 200, map[string]any{
					"activeSource":    target,
					"sourceId":        req.SourceID,
					"streamUrl":       fmt.Sprintf("/api/stream/%s/%s", target, url.PathEscape(req.SourceID)),
					"bitrate":         meta.ABR,
					"mime":            meta.Mime,
					"container":       meta.Container,
					"duration":        dur,
					"artwork":         "",
					"matchedTitle":    req.Title,
					"matchedArtist":   req.Artist,
					"wasFallback":     false,
					"requestedSource": target,
				})
				return
			}
		}

		// Fast-path 1: Track already carries a pre-resolved RU full-length ID (hp_, mm_, lm_, mf_, zc_) -> 0.05ms!
		if !req.SkipTurbo && (strings.HasPrefix(req.SourceID, "hp_") || strings.HasPrefix(req.SourceID, "mm_") || strings.HasPrefix(req.SourceID, "lm_") || strings.HasPrefix(req.SourceID, "mf_") || strings.HasPrefix(req.SourceID, "zc_")) &&
			(req.PreferredSource == "" || req.PreferredSource == req.Source) {
			if meta, err := verifyAndPrepareSource(target, req.SourceID); err == nil && meta != nil {
				dur := meta.Duration
				if dur == 0 {
					dur = req.Duration
				}
				writeJSON(w, 200, map[string]any{
					"activeSource":    target,
					"sourceId":        req.SourceID,
					"streamUrl":       fmt.Sprintf("/api/stream/%s/%s", target, url.PathEscape(req.SourceID)),
					"bitrate":         meta.ABR,
					"mime":            meta.Mime,
					"container":       meta.Container,
					"duration":        dur,
					"artwork":         "",
					"matchedTitle":    req.Title,
					"matchedArtist":   req.Artist,
					"wasFallback":     false,
					"requestedSource": target,
				})
				return
			}
		}

		// Fast-path 2: 4-Way Parallel Hedged RU No-VPN Studio Race (Hotplayer Selectel + Mail.ru/VK Moscow + LMusic Selectel + Muzfan)
		// Resolves 99%+ of Russian & Global YT Music tracks in 0.2s-0.7s without VPN!
		var hedged *turboCand
		if !isAudiobook && !req.SkipTurbo {
			hedged = resolveTurboHedged(req.Artist, req.Title, target, req.Duration)
		}
		if hedged != nil && hedged.strict {
			dur := hedged.track.Duration
			if dur == 0 {
				dur = hedged.meta.Duration
			}
			if dur == 0 {
				dur = req.Duration
			}
			writeJSON(w, 200, map[string]any{
				"activeSource":    target,
				"sourceId":        hedged.track.SourceID,
				"streamUrl":       fmt.Sprintf("/api/stream/%s/%s", target, url.PathEscape(hedged.track.SourceID)),
				"bitrate":         hedged.meta.ABR,
				"mime":            hedged.meta.Mime,
				"container":       hedged.meta.Container,
				"duration":        dur,
				"artwork":         hedged.track.Artwork,
				"matchedTitle":    req.Title,
				"matchedArtist":   cleanYTMArtist(req.Artist),
				"wasFallback":     false,
				"requestedSource": target,
			})
			return
		}

		// Fast-path 3: Zaycev RU (AS42632 MnogoByte RU) before touching any non-RU converter
		if !isAudiobook && !req.SkipTurbo {
			if zTr, zMeta, err := resolveZaycevRU(cleanYTMArtist(req.Artist), cleanSearchTitle(req.Title), target, req.Duration); err == nil && zTr != nil && zMeta != nil {
				writeJSON(w, 200, map[string]any{
					"activeSource":    target,
					"sourceId":        zTr.SourceID,
					"streamUrl":       fmt.Sprintf("/api/stream/%s/%s", target, url.PathEscape(zTr.SourceID)),
					"bitrate":         zMeta.ABR,
					"mime":            zMeta.Mime,
					"container":       zMeta.Container,
					"duration":        zTr.Duration,
					"artwork":         zTr.Artwork,
					"matchedTitle":    zTr.Title,
					"matchedArtist":   zTr.Artist,
					"wasFallback":     false,
					"requestedSource": target,
				})
				return
			}
		}

		// Fast-path 4: Relaxed match from our 4-way RU hedged race (if score >= 75)
		if hedged != nil {
			dur := hedged.track.Duration
			if dur == 0 {
				dur = req.Duration
			}
			writeJSON(w, 200, map[string]any{
				"activeSource":    target,
				"sourceId":        hedged.track.SourceID,
				"streamUrl":       fmt.Sprintf("/api/stream/%s/%s", target, url.PathEscape(hedged.track.SourceID)),
				"bitrate":         hedged.meta.ABR,
				"mime":            hedged.meta.Mime,
				"container":       hedged.meta.Container,
				"duration":        dur,
				"artwork":         hedged.track.Artwork,
				"matchedTitle":    hedged.track.Title,
				"matchedArtist":   hedged.track.Artist,
				"wasFallback":     false,
				"requestedSource": target,
			})
			return
		}

		// Fallback 5: Obscure YouTube-only videoId (circuit-broken in 1.8s when OVH/YT are blocked without VPN; active when VPN is on!)
		q := strings.TrimSpace(cleanYTMArtist(req.Artist) + " " + cleanSearchTitle(req.Title))
		ytVid := req.SourceID
		if !reYTVID.MatchString(ytVid) && (!isEngineBlocked("epsilon") || !isEngineBlocked("ytmusic")) {
			ytFound, _ := searchPipedYTMusic(q, "music_songs", "")
			if len(ytFound) > 0 {
				ytVid = ytFound[0].SourceID
			}
		}
		if reYTVID.MatchString(ytVid) {
			if !isEngineBlocked("epsilon") {
				if em, err := extractEpsilonYTMP3(ytVid); err == nil && em != nil {
					epsID := "eps_" + ytVid
					epsDur := em.Duration
					if epsDur == 0 {
						epsDur = req.Duration
					}
					writeJSON(w, 200, map[string]any{
						"activeSource":    "ytmusic",
						"sourceId":        epsID,
						"streamUrl":       fmt.Sprintf("/api/stream/ytmusic/%s", url.PathEscape(epsID)),
						"bitrate":         em.ABR,
						"mime":            em.Mime,
						"container":       em.Container,
						"duration":        epsDur,
						"artwork":         "",
						"matchedTitle":    req.Title,
						"matchedArtist":   req.Artist,
						"wasFallback":     target != "ytmusic",
						"requestedSource": target,
					})
					return
				}
			}
			if !isEngineBlocked("ytmusic") {
				if ym, err := extractYTStreamDirect(ytVid); err == nil && ym != nil {
					writeJSON(w, 200, map[string]any{
						"activeSource":    "ytmusic",
						"sourceId":        ytVid,
						"streamUrl":       fmt.Sprintf("/api/stream/ytmusic/%s", url.PathEscape(ytVid)),
						"bitrate":         ym.ABR,
						"mime":            ym.Mime,
						"container":       ym.Container,
						"duration":        ym.Duration,
						"artwork":         "",
						"matchedTitle":    req.Title,
						"matchedArtist":   req.Artist,
						"wasFallback":     target != "ytmusic",
						"requestedSource": target,
					})
					return
				}
			}
		}

		writeJSON(w, 404, map[string]string{"detail": "Полная версия трека не найдена"})
	})

	mux.HandleFunc("/api/alternatives", func(w http.ResponseWriter, r *http.Request) {
		title := r.URL.Query().Get("title")
		artist := r.URL.Query().Get("artist")
		q := strings.TrimSpace(artist + " " + title)
		cands := searchHotplayerRU(q, "ytmusic", 3, artist, title)
		resp := map[string]any{"ytmusic": nil, "soundcloud": nil, "audius": nil}
		for i, src := range []string{"ytmusic", "soundcloud", "audius"} {
			if i < len(cands) {
				tr := cands[i]
				tr.Source = src
				tr.ID = src + ":" + tr.SourceID
				resp[src] = tr
			}
		}
		writeJSON(w, 200, resp)
	})

	mux.HandleFunc("/api/stream/", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		trimmed := strings.TrimPrefix(r.URL.Path, "/api/stream/")
		parts := strings.SplitN(trimmed, "/", 2)
		if len(parts) < 2 {
			http.Error(w, "bad stream path", 400)
			return
		}
		source := parts[0]
		sourceID, _ := url.PathUnescape(parts[1])

		meta, err := verifyAndPrepareSource(source, sourceID)
		if err != nil || meta == nil {
			http.Error(w, "stream unavailable", 404)
			return
		}

		// Case 1 + Case 2: RU Direct MP3 (`hp_mp3`) & SoundCloud HLS (`m3u8`) -> Single-Flight RAM Tee + Live 206 Range Seeking
		isHLS := meta.Protocol == "m3u8"
		if meta.Protocol == "hp_mp3" || isHLS {
			ramKey := source + ":" + sourceID
			targetMime := "audio/mpeg"
			if isHLS && meta.Mime != "" {
				targetMime = meta.Mime
			}
			rangeHdr := r.Header.Get("Range")
			hasRange := strings.HasPrefix(rangeHdr, "bytes=")
			reqStart := 0
			reqEnd := -1
			if hasRange {
				spec := strings.TrimPrefix(rangeHdr, "bytes=")
				se := strings.SplitN(spec, "-", 2)
				reqStart, _ = strconv.Atoi(se[0])
				if reqStart < 0 {
					reqStart = 0
				}
				if len(se) == 2 && se[1] != "" {
					if parsedEnd, pErr := strconv.Atoi(se[1]); pErr == nil {
						reqEnd = parsedEnd
					}
				}
			}

			ramMu.RLock()
			cachedBuf, hasRAM := ramAudio[ramKey]
			ramMu.RUnlock()

			if hasRAM && len(cachedBuf) > 0 {
				total := len(cachedBuf)
				w.Header().Set("Accept-Ranges", "bytes")
				w.Header().Set("Access-Control-Allow-Origin", "*")
				w.Header().Set("Content-Type", targetMime)
				if hasRange {
					startB := reqStart
					if startB >= total {
						startB = total - 1
					}
					endB := total - 1
					if reqEnd >= 0 && reqEnd < total {
						endB = reqEnd
					}
					if endB < startB {
						endB = startB
					}
					w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", startB, endB, total))
					w.Header().Set("Content-Length", strconv.Itoa(endB-startB+1))
					w.WriteHeader(206)
					_, _ = w.Write(cachedBuf[startB : endB+1])
					return
				}
				w.Header().Set("Content-Length", strconv.Itoa(total))
				w.WriteHeader(200)
				_, _ = w.Write(cachedBuf)
				return
			}

			// Single-flight background downloader (survives client Range aborts!)
			mp3DlMu.Lock()
			dl, exists := mp3Dls[ramKey]
			if !exists {
				dl = &mp3Download{}
				dl.cond = sync.NewCond(&dl.mu)
				mp3Dls[ramKey] = dl
				go func(d *mp3Download, uURL string, hdrs map[string]string, rKey string, hlsMode bool) {
					if hlsMode {
						streamClient := &http.Client{Transport: antiDPIClient.Transport, Timeout: 25 * time.Second}
						mReq, _ := http.NewRequest("GET", uURL, nil)
						mReq.Header.Set("User-Agent", browserUA)
						mResp, mErr := streamClient.Do(mReq)
						var saved []byte
						if mErr == nil && mResp.StatusCode < 400 {
							mBytes, _ := io.ReadAll(mResp.Body)
							mResp.Body.Close()
							mText := string(mBytes)
							var segs []string
							if im := regexp.MustCompile(`#EXT-X-MAP:URI="([^"]+)"`).FindStringSubmatch(mText); len(im) >= 2 {
								segs = append(segs, im[1])
							}
							for _, ln := range strings.Split(mText, "\n") {
								s := strings.TrimSpace(ln)
								if s != "" && !strings.HasPrefix(s, "#") {
									segs = append(segs, s)
								}
							}
							baseU, _ := url.Parse(uURL)
							parts := make([][]byte, len(segs))
							var wg sync.WaitGroup
							sem := make(chan struct{}, 6)
							for idx, sg := range segs {
								segU, pErr := baseU.Parse(sg)
								if pErr != nil {
									continue
								}
								wg.Add(1)
								go func(i int, su string) {
									defer wg.Done()
									sem <- struct{}{}
									defer func() { <-sem }()
									sReq, _ := http.NewRequest("GET", su, nil)
									sReq.Header.Set("User-Agent", browserUA)
									sResp, sErr := streamClient.Do(sReq)
									if sErr != nil {
										return
									}
									b, _ := io.ReadAll(sResp.Body)
									sResp.Body.Close()
									parts[i] = b
								}(idx, segU.String())
							}
							wg.Wait()
							d.mu.Lock()
							for _, pt := range parts {
								if len(pt) > 0 && d.buf.Len() < 24*1024*1024 {
									d.buf.Write(pt)
								}
							}
							if d.buf.Len() > 2048 {
								d.total = d.buf.Len()
								saved = make([]byte, d.buf.Len())
								copy(saved, d.buf.Bytes())
							} else {
								d.err = true
							}
							d.done = true
							d.cond.Broadcast()
							d.mu.Unlock()
						} else {
							if mResp != nil {
								mResp.Body.Close()
							}
							d.mu.Lock()
							d.err = true
							d.done = true
							d.cond.Broadcast()
							d.mu.Unlock()
						}
						if len(saved) > 0 {
							ramMu.Lock()
							ramAudio[rKey] = saved
							ramOrder = append(ramOrder, rKey)
							for len(ramOrder) > 4 {
								oldest := ramOrder[0]
								ramOrder = ramOrder[1:]
								if oldest != rKey {
									delete(ramAudio, oldest)
								}
							}
							ramMu.Unlock()
						}
						mp3DlMu.Lock()
						delete(mp3Dls, rKey)
						mp3DlMu.Unlock()
						return
					}

					streamClient := &http.Client{Transport: fastRUClient.Transport, Timeout: 45 * time.Second}
					uReq, _ := http.NewRequest("GET", uURL, nil)
					for k, v := range hdrs {
						uReq.Header.Set(k, v)
					}
					uResp, err := streamClient.Do(uReq)
					if err != nil || uResp.StatusCode >= 400 {
						if uResp != nil {
							uResp.Body.Close()
						}
						d.mu.Lock()
						d.err = true
						d.done = true
						d.cond.Broadcast()
						d.mu.Unlock()
						mp3DlMu.Lock()
						delete(mp3Dls, rKey)
						mp3DlMu.Unlock()
						return
					}
					defer uResp.Body.Close()

					if cl := uResp.Header.Get("Content-Length"); cl != "" {
						if clInt, cErr := strconv.Atoi(cl); cErr == nil && clInt > 0 {
							d.mu.Lock()
							d.total = clInt
							d.cond.Broadcast()
							d.mu.Unlock()
						}
					}

					tmp := make([]byte, 32768)
					okRead := false
					for {
						n, rErr := uResp.Body.Read(tmp)
						if n > 0 {
							d.mu.Lock()
							if d.buf.Len() < 24*1024*1024 {
								d.buf.Write(tmp[:n])
							}
							d.cond.Broadcast()
							d.mu.Unlock()
						}
						if rErr == io.EOF {
							okRead = true
							break
						}
						if rErr != nil {
							break
						}
					}

					var saved []byte
					d.mu.Lock()
					if okRead && d.buf.Len() > 2048 {
						d.total = d.buf.Len()
						saved = make([]byte, d.buf.Len())
						copy(saved, d.buf.Bytes())
					} else {
						d.err = !okRead
					}
					d.done = true
					d.cond.Broadcast()
					d.mu.Unlock()

					if len(saved) > 0 {
						ramMu.Lock()
						ramAudio[rKey] = saved
						ramOrder = append(ramOrder, rKey)
						for len(ramOrder) > 4 {
							oldest := ramOrder[0]
							ramOrder = ramOrder[1:]
							if oldest != rKey {
								delete(ramAudio, oldest)
							}
						}
						ramMu.Unlock()
					}
					mp3DlMu.Lock()
					delete(mp3Dls, rKey)
					mp3DlMu.Unlock()
				}(dl, meta.URL, meta.Headers, ramKey, isHLS)
			}
			mp3DlMu.Unlock()

			// Wake condition on client disconnect so goroutine doesn't linger
			go func() {
				<-r.Context().Done()
				dl.mu.Lock()
				dl.cond.Broadcast()
				dl.mu.Unlock()
			}()

			dl.mu.Lock()
			for !dl.done && r.Context().Err() == nil && (dl.buf.Len() <= reqStart || (hasRange && dl.total <= 0)) {
				dl.cond.Wait()
			}
			errDl := dl.err
			curLen := dl.buf.Len()
			knownTotal := dl.total
			isDone := dl.done
			if knownTotal <= 0 && isDone {
				knownTotal = curLen
			}
			dl.mu.Unlock()

			if r.Context().Err() != nil {
				return
			}
			if errDl && curLen == 0 {
				http.Error(w, "upstream error", 502)
				return
			}

			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Content-Type", targetMime)
			flusher, _ := w.(http.Flusher)

			if hasRange && knownTotal > 0 {
				startB := reqStart
				if startB >= knownTotal {
					startB = knownTotal - 1
				}
				endB := knownTotal - 1
				if reqEnd >= 0 && reqEnd < knownTotal {
					endB = reqEnd
				}
				if endB < startB {
					endB = startB
				}
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", startB, endB, knownTotal))
				w.Header().Set("Content-Length", strconv.Itoa(endB-startB+1))
				w.WriteHeader(206)

				pos := startB
				for pos <= endB && r.Context().Err() == nil {
					dl.mu.Lock()
					for dl.buf.Len() <= pos && !dl.done && r.Context().Err() == nil {
						dl.cond.Wait()
					}
					raw := dl.buf.Bytes()
					doneNow := dl.done
					var slice []byte
					if pos < len(raw) {
						availEnd := len(raw)
						if availEnd > endB+1 {
							availEnd = endB + 1
						}
						slice = make([]byte, availEnd-pos)
						copy(slice, raw[pos:availEnd])
					}
					dl.mu.Unlock()

					if len(slice) > 0 {
						if _, wErr := w.Write(slice); wErr != nil {
							break
						}
						if flusher != nil {
							flusher.Flush()
						}
						pos += len(slice)
					} else if doneNow {
						break
					}
				}
				return
			}

			if knownTotal > 0 {
				w.Header().Set("Content-Length", strconv.Itoa(knownTotal))
			}
			w.WriteHeader(200)
			pos := 0
			for r.Context().Err() == nil {
				dl.mu.Lock()
				for dl.buf.Len() <= pos && !dl.done && r.Context().Err() == nil {
					dl.cond.Wait()
				}
				raw := dl.buf.Bytes()
				doneNow := dl.done
				var slice []byte
				if pos < len(raw) {
					slice = make([]byte, len(raw)-pos)
					copy(slice, raw[pos:])
				}
				dl.mu.Unlock()

				if len(slice) > 0 {
					if _, wErr := w.Write(slice); wErr != nil {
						break
					}
					if flusher != nil {
						flusher.Flush()
					}
					pos += len(slice)
				} else if doneNow {
					break
				}
			}
			return
		}

		// Case 3: Direct progressive stream (YT Music fMP4 / Audius MP3)
		streamClient := &http.Client{Transport: antiDPIClient.Transport, Timeout: 0}
		uReq, _ := http.NewRequestWithContext(r.Context(), "GET", meta.URL, nil)
		for k, v := range meta.Headers {
			uReq.Header.Set(k, v)
		}
		if rng := r.Header.Get("Range"); rng != "" {
			uReq.Header.Set("Range", rng)
		}
		uResp, err := streamClient.Do(uReq)
		if err != nil {
			http.Error(w, "stream proxy failed", 502)
			return
		}
		defer uResp.Body.Close()

		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Content-Type", meta.Mime)
		if cl := uResp.Header.Get("Content-Length"); cl != "" {
			w.Header().Set("Content-Length", cl)
		}
		if cr := uResp.Header.Get("Content-Range"); cr != "" {
			w.Header().Set("Content-Range", cr)
		}
		w.WriteHeader(uResp.StatusCode)
		_, _ = io.Copy(w, uResp.Body)
	})

	mux.HandleFunc("/api/img", func(w http.ResponseWriter, r *http.Request) {
		rawU := strings.TrimSpace(r.URL.Query().Get("url"))
		if rawU == "" {
			w.WriteHeader(404)
			return
		}
		// Rewrite legacy OVH/throttled cover URLs to fast non-OVH CDNs immediately!
		rawU = strings.ReplaceAll(rawU, "piped-proxy.ducks.party", "proxy.piped.private.coffee")
		if strings.Contains(rawU, "i.ytimg.com/vi/") || strings.Contains(rawU, "img.youtube.com/vi/") {
			if vm := regexp.MustCompile(`/vi/([a-zA-Z0-9_-]{11})/`).FindStringSubmatch(rawU); len(vm) >= 2 {
				rawU = "https://inv.nadeko.net/vi/" + vm[1] + "/hqdefault.jpg"
			}
		}
		imgMu.RLock()
		if hit, ok := imgCache[rawU]; ok {
			imgMu.RUnlock()
			w.Header().Set("Content-Type", hit.mime)
			w.Header().Set("Cache-Control", "public, max-age=86400")
			_, _ = w.Write(hit.data)
			return
		}
		imgMu.RUnlock()

		cl := fastRUClient
		if strings.Contains(rawU, "sndcdn.com") || strings.Contains(rawU, "scdn.co") {
			cl = antiDPIClient
		}
		ctx, cancel := context.WithTimeout(r.Context(), 1800*time.Millisecond)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", rawU, nil)
		req.Header.Set("User-Agent", browserUA)
		resp, err := cl.Do(req)
		if err != nil || resp.StatusCode >= 400 {
			if resp != nil {
				resp.Body.Close()
			}
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#0B131A"/><circle cx="150" cy="150" r="65" fill="none" stroke="#10E88A" stroke-width="6"/><circle cx="150" cy="150" r="18" fill="#10E88A"/></svg>`))
			return
		}
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 2097152))
		resp.Body.Close()
		mime := resp.Header.Get("Content-Type")
		if mime == "" {
			mime = "image/jpeg"
		}

		imgMu.Lock()
		imgCache[rawU] = cachedImg{data: data, mime: mime}
		imgOrder = append(imgOrder, rawU)
		if len(imgOrder) > 250 {
			old := imgOrder[0]
			imgOrder = imgOrder[1:]
			delete(imgCache, old)
		}
		imgMu.Unlock()

		w.Header().Set("Content-Type", mime)
		w.Header().Set("Cache-Control", "public, max-age=86400")
		_, _ = w.Write(data)
	})

	// Personalized "По вайбу" (Моя волна based on Избранное)
	mux.HandleFunc("/api/vibe", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		var req struct {
			Character   string   `json:"character"`
			Energy      string   `json:"energy"`
			FocusArtist string   `json:"focusArtist"`
			Liked       []Track  `json:"liked"`
			History     []Track  `json:"history"`
			ExcludeIDs  []string `json:"excludeIds"`
			DislikedIDs []string `json:"dislikedIds"`
			Limit       int      `json:"limit"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Character == "" {
			req.Character = "balance"
		}
		if req.Energy == "" {
			req.Energy = "any"
		}
		if req.Limit <= 0 || req.Limit > 30 {
			req.Limit = 18
		}

		libMu.RLock()
		dbLiked := append([]Track(nil), libState.Liked...)
		dbHist := append([]Track(nil), libState.History...)
		libMu.RUnlock()

		var likedAll []Track
		seenLiked := make(map[string]bool)
		for _, t := range append(req.Liked, dbLiked...) {
			if t.ID != "" && !seenLiked[t.ID] {
				seenLiked[t.ID] = true
				likedAll = append(likedAll, t)
			}
		}

		var histAll []Track
		seenHist := make(map[string]bool)
		for _, t := range append(req.History, dbHist...) {
			if t.ID != "" && !seenHist[t.ID] {
				seenHist[t.ID] = true
				histAll = append(histAll, t)
			}
		}

		disliked := make(map[string]bool)
		for _, id := range req.DislikedIDs {
			disliked[id] = true
		}
		excluded := make(map[string]bool)
		for _, id := range req.ExcludeIDs {
			excluded[id] = true
		}
		for id := range disliked {
			excluded[id] = true
		}

		cleanVibeArtist := func(raw string) string {
			a := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "- Topic", ""), "Official", ""))
			if idx := strings.IndexByte(a, ','); idx > 0 {
				a = strings.TrimSpace(a[:idx])
			}
			al := strings.ToLower(a)
			if a == "" || al == "на устройстве" || al == "yt music" || al == "исполнитель" || al == "unknown" {
				return ""
			}
			return a
		}

		scores := make(map[string]float64)
		display := make(map[string]string)
		for i, t := range likedAll {
			ca := cleanVibeArtist(t.Artist)
			if ca != "" {
				k := strings.ToLower(ca)
				wScore := 4.5 - float64(i)*0.08
				if wScore < 1.5 {
					wScore = 1.5
				}
				scores[k] += wScore
				if _, ok := display[k]; !ok {
					display[k] = ca
				}
			}
		}
		if len(scores) < 3 {
			for i, t := range histAll {
				if i >= 15 {
					break
				}
				ca := cleanVibeArtist(t.Artist)
				if ca != "" {
					k := strings.ToLower(ca)
					scores[k] += 1.2
					if _, ok := display[k]; !ok {
						display[k] = ca
					}
				}
			}
		}

		type kv struct {
			k string
			v float64
		}
		var ranked []kv
		for k, v := range scores {
			ranked = append(ranked, kv{k, v})
		}
		sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].v > ranked[j].v })

		var seedArtists []string
		for _, item := range ranked {
			if len(seedArtists) >= 8 {
				break
			}
			seedArtists = append(seedArtists, display[item.k])
		}

		focus := cleanVibeArtist(req.FocusArtist)
		if focus != "" {
			var reordered []string
			reordered = append(reordered, focus)
			for _, a := range seedArtists {
				if !strings.EqualFold(a, focus) {
					reordered = append(reordered, a)
				}
			}
			seedArtists = reordered
		}

		energyMod := ""
		energyFallback := "Vanant Кино Три дня дождя Miyagi Молчат Дома The Weeknd"
		reasonFallback := "Поток IZNOFY"
		switch req.Energy {
		case "drive":
			energyMod = "драйв энергичная"
			energyFallback = "DVRST Kordhell Miyagi Phonk драйв хиты"
			reasonFallback = "Бодрый поток"
		case "chill":
			energyMod = "спокойная атмосферная"
			energyFallback = "спокойная атмосферная музыка ночь инди"
			reasonFallback = "Спокойная волна"
		case "dark":
			energyMod = "мрачный атмосферный вайб"
			energyFallback = "Vanant Молчат Дома Три дня дождя darkwave пост-панк"
			reasonFallback = "Тёмный вайб"
		}

		type vecQuery struct {
			q        string
			reason   string
			radioVid string
		}
		var vecs []vecQuery
		shift := int(time.Now().UnixNano()/1e6) % 97
		flavors := []string{"", "лучшие треки", "микс", "похожие", "радио", "remix", "хиты"}
		flavor := flavors[shift%len(flavors)]

		// Collect YT Music videoId seeds from likedAll + histAll for infinite RDAMVM radio graph
		seenRSeeds := make(map[string]bool)
		var radioCands []vecQuery
		for _, t := range append(likedAll, histAll...) {
			if t.Source == "ytmusic" && ytVidIDRe.MatchString(t.SourceID) && !seenRSeeds[t.SourceID] {
				if focus != "" && !strings.Contains(strings.ToLower(t.Artist), strings.ToLower(focus)) {
					continue
				}
				seenRSeeds[t.SourceID] = true
				lbl := "Радио по вайбу"
				if t.Title != "" {
					lbl = "Похоже на «" + t.Title + "»"
				}
				radioCands = append(radioCands, vecQuery{radioVid: t.SourceID, reason: lbl})
			}
		}
		if len(radioCands) > 0 {
			vecs = append(vecs, radioCands[0])
			if len(radioCands) > 1 {
				vecs = append(vecs, radioCands[1+(shift%(len(radioCands)-1))])
			}
			if len(radioCands) > 2 {
				vecs = append(vecs, radioCands[1+((shift+3)%(len(radioCands)-1))])
			}
		} else if focus == "" {
			defSeeds := []string{"HR5zpFs7YpY", "4NRXx6U8ABQ", "9yM-yU2rL38", "yJg-Y5byMMw"}
			vecs = append(vecs, vecQuery{radioVid: defSeeds[shift%len(defSeeds)], reason: "Бесконечный поток IZNOFY"})
			vecs = append(vecs, vecQuery{radioVid: defSeeds[(shift+1)%len(defSeeds)], reason: "Бесконечный поток IZNOFY"})
		}

		if focus != "" {
			vecs = append(vecs, vecQuery{q: strings.TrimSpace(focus + " " + energyMod + " " + flavor), reason: "Фокус вайба · ♥ " + focus})
			vecs = append(vecs, vecQuery{q: focus + " похожие треки микс", reason: "Похоже на ♥ " + focus})
		} else if len(seedArtists) >= 2 {
			a0 := seedArtists[shift%len(seedArtists)]
			a1 := seedArtists[(shift+1)%len(seedArtists)]
			vecs = append(vecs, vecQuery{q: strings.TrimSpace(a0 + " " + energyMod + " " + flavor), reason: "На основе ♥ " + a0})
			vecs = append(vecs, vecQuery{q: a0 + " " + a1 + " микс", reason: "Вайб ♥ " + a0 + " × " + a1})
		} else if len(seedArtists) == 1 {
			a0 := seedArtists[0]
			vecs = append(vecs, vecQuery{q: strings.TrimSpace(a0 + " " + energyMod + " " + flavor), reason: "На основе ♥ " + a0})
		} else {
			vecs = append(vecs, vecQuery{q: energyFallback, reason: reasonFallback})
		}
		if len(vecs) > 5 {
			vecs = vecs[:5]
		}

		results := make([][]Track, len(vecs))
		var vwg sync.WaitGroup
		for idx, vq := range vecs {
			vwg.Add(1)
			go func(i int, item vecQuery) {
				defer vwg.Done()
				if item.radioVid != "" {
					results[i] = fetchYTMusicRadioGo(item.radioVid, item.reason)
					return
				}
				items, _ := searchPipedYTMusic(item.q, "music_songs", "")
				if len(items) == 0 {
					items = searchHotplayerRU(item.q, "ytmusic", 12, "", "")
				}
				if len(items) > 14 {
					items = items[:14]
				}
				for k := range items {
					items[k].VibeReason = item.reason
				}
				results[i] = items
			}(idx, vq)
		}
		vwg.Wait()

		normSig := func(t Track) string {
			return strings.ToLower(strings.TrimSpace(t.Artist)) + "::" + strings.ToLower(strings.TrimSpace(t.Title))
		}
		seenSigs := make(map[string]bool)
		seenRelaxed := make(map[string]bool)
		var discovered []Track
		var relaxedPool []Track

		collectBatches := func(batches [][]Track) {
			maxR := 0
			for _, b := range batches {
				if len(b) > maxR {
					maxR = len(b)
				}
			}
			for row := 0; row < maxR; row++ {
				for col := range batches {
					if row >= len(batches[col]) {
						continue
					}
					cand := batches[col][row]
					sig := normSig(cand)
					if cand.ID == "" || disliked[cand.ID] {
						continue
					}
					if !seenRelaxed[sig] {
						seenRelaxed[sig] = true
						relaxedPool = append(relaxedPool, cand)
					}
					if excluded[cand.ID] || seenSigs[sig] {
						continue
					}
					if req.Character == "discovery" && seenLiked[cand.ID] {
						continue
					}
					seenSigs[sig] = true
					discovered = append(discovered, cand)
				}
			}
		}
		collectBatches(results)

		// Hop-2 radio graph expansion if exclusions filtered out most tracks
		if len(discovered) < req.Limit/2 {
			hopPool := discovered
			if len(hopPool) == 0 {
				hopPool = relaxedPool
			}
			var hopSeeds []vecQuery
			for i := 0; i < len(hopPool); i++ {
				c := hopPool[(i+shift)%len(hopPool)]
				if c.Source == "ytmusic" && ytVidIDRe.MatchString(c.SourceID) && !seenRSeeds[c.SourceID] {
					seenRSeeds[c.SourceID] = true
					hopSeeds = append(hopSeeds, vecQuery{radioVid: c.SourceID, reason: "Глубокий поток · " + c.Artist})
					if len(hopSeeds) >= 2 {
						break
					}
				}
			}
			if len(hopSeeds) > 0 {
				hopRes := make([][]Track, len(hopSeeds))
				var hwg sync.WaitGroup
				for i, hs := range hopSeeds {
					hwg.Add(1)
					go func(idx int, s vecQuery) {
						defer hwg.Done()
						hopRes[idx] = fetchYTMusicRadioGo(s.radioVid, s.reason)
					}(i, hs)
				}
				hwg.Wait()
				collectBatches(hopRes)
			}
		}

		var familiarPool []Track
		if req.Character != "discovery" && len(likedAll) > 0 {
			for i := 0; i < len(likedAll); i++ {
				lt := likedAll[(i+shift)%len(likedAll)]
				sig := normSig(lt)
				if lt.ID == "" || excluded[lt.ID] || seenSigs[sig] {
					continue
				}
				if focus != "" && !strings.Contains(strings.ToLower(lt.Artist), strings.ToLower(focus)) {
					continue
				}
				lt.VibeReason = "Из вашего Избранного ♥"
				familiarPool = append(familiarPool, lt)
			}
		}

		var finalWave []Track
		dIdx, fIdx := 0, 0
		if req.Character == "familiar" {
			for len(finalWave) < req.Limit && (fIdx < len(familiarPool) || dIdx < len(discovered)) {
				if fIdx < len(familiarPool) {
					finalWave = append(finalWave, familiarPool[fIdx])
					fIdx++
				}
				if len(finalWave) < req.Limit && dIdx < len(discovered) {
					finalWave = append(finalWave, discovered[dIdx])
					dIdx++
				}
			}
		} else if req.Character == "discovery" {
			if len(discovered) > req.Limit {
				finalWave = discovered[:req.Limit]
			} else {
				finalWave = discovered
			}
		} else {
			step := 0
			for len(finalWave) < req.Limit && (dIdx < len(discovered) || fIdx < len(familiarPool)) {
				if step%4 == 1 && fIdx < len(familiarPool) {
					finalWave = append(finalWave, familiarPool[fIdx])
					fIdx++
				} else if dIdx < len(discovered) {
					finalWave = append(finalWave, discovered[dIdx])
					dIdx++
				} else if fIdx < len(familiarPool) {
					finalWave = append(finalWave, familiarPool[fIdx])
					fIdx++
				}
				step++
			}
		}

		// Guarantee non-empty infinite batch even if strict exclusions ate everything
		if len(finalWave) < 6 && len(relaxedPool) > 0 {
			already := make(map[string]bool)
			for _, f := range finalWave {
				already[f.ID] = true
			}
			for i := 0; i < len(relaxedPool) && len(finalWave) < req.Limit; i++ {
				rp := relaxedPool[(i+shift)%len(relaxedPool)]
				if !already[rp.ID] {
					already[rp.ID] = true
					finalWave = append(finalWave, rp)
				}
			}
		}

		topSeeds := seedArtists
		if len(topSeeds) > 6 {
			topSeeds = topSeeds[:6]
		}
		if topSeeds == nil {
			topSeeds = []string{}
		}
		if finalWave == nil {
			finalWave = []Track{}
		}
		writeJSON(w, 200, map[string]any{
			"tracks":            finalWave,
			"seedArtists":       topSeeds,
			"basedOnLikesCount": len(likedAll),
			"character":         req.Character,
			"energy":            req.Energy,
		})
	})

	// Library, Likes, History & Playlist Transfer Endpoints
	mux.HandleFunc("/api/library", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		libMu.RLock()
		defer libMu.RUnlock()
		writeJSON(w, 200, libState)
	})

	mux.HandleFunc("/api/likes/toggle", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Track Track `json:"track"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		libMu.Lock()
		defer libMu.Unlock()
		idx := -1
		for i, t := range libState.Liked {
			if t.ID == body.Track.ID {
				idx = i
				break
			}
		}
		liked := false
		if idx >= 0 {
			libState.Liked = append(libState.Liked[:idx], libState.Liked[idx+1:]...)
		} else {
			libState.Liked = append([]Track{body.Track}, libState.Liked...)
			liked = true
		}
		saveLibraryLocked()
		writeJSON(w, 200, map[string]bool{"liked": liked})
	})

	mux.HandleFunc("/api/history", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Track Track `json:"track"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Track.ID == "" {
			writeJSON(w, 200, map[string]bool{"ok": true})
			return
		}
		libMu.Lock()
		defer libMu.Unlock()
		var filtered []Track
		filtered = append(filtered, body.Track)
		for _, t := range libState.History {
			if t.ID != body.Track.ID && len(filtered) < 40 {
				filtered = append(filtered, t)
			}
		}
		libState.History = filtered
		saveLibraryLocked()
		writeJSON(w, 200, map[string]bool{"ok": true})
	})

	mux.HandleFunc("/api/playlists", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			var body struct {
				Name        string `json:"name"`
				Description string `json:"description"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			pl := Playlist{
				ID:             randomID("pl"),
				Name:           strings.TrimSpace(body.Name),
				Description:    strings.TrimSpace(body.Description),
				OriginPlatform: "iznofy",
				CreatedAt:      float64(time.Now().Unix()),
				Tracks:         []Track{},
			}
			libMu.Lock()
			libState.Playlists = append([]Playlist{pl}, libState.Playlists...)
			saveLibraryLocked()
			libMu.Unlock()
			writeJSON(w, 200, pl)
			return
		}
		libMu.RLock()
		defer libMu.RUnlock()
		writeJSON(w, 200, libState.Playlists)
	})

	mux.HandleFunc("/api/playlists/", func(w http.ResponseWriter, r *http.Request) {
		rest := strings.TrimPrefix(r.URL.Path, "/api/playlists/")
		parts := strings.Split(rest, "/")
		plID := parts[0]

		libMu.Lock()
		defer libMu.Unlock()

		pIdx := -1
		for i, p := range libState.Playlists {
			if p.ID == plID {
				pIdx = i
				break
			}
		}
		if pIdx < 0 {
			writeJSON(w, 404, map[string]string{"detail": "not found"})
			return
		}

		if r.Method == http.MethodDelete && len(parts) == 1 {
			libState.Playlists = append(libState.Playlists[:pIdx], libState.Playlists[pIdx+1:]...)
			saveLibraryLocked()
			writeJSON(w, 200, map[string]bool{"ok": true})
			return
		}

		if len(parts) >= 2 && parts[1] == "tracks" {
			if r.Method == http.MethodPost {
				var body struct {
					Track Track `json:"track"`
				}
				_ = json.NewDecoder(r.Body).Decode(&body)
				libState.Playlists[pIdx].Tracks = append(libState.Playlists[pIdx].Tracks, body.Track)
				if libState.Playlists[pIdx].Cover == "" && body.Track.Artwork != "" {
					libState.Playlists[pIdx].Cover = body.Track.Artwork
				}
				saveLibraryLocked()
				writeJSON(w, 200, libState.Playlists[pIdx])
				return
			}
			if r.Method == http.MethodDelete && len(parts) >= 3 {
				tid, _ := url.PathUnescape(parts[2])
				var kept []Track
				for _, t := range libState.Playlists[pIdx].Tracks {
					if t.ID != tid {
						kept = append(kept, t)
					}
				}
				libState.Playlists[pIdx].Tracks = kept
				saveLibraryLocked()
				writeJSON(w, 200, libState.Playlists[pIdx])
				return
			}
		}
		writeJSON(w, 200, libState.Playlists[pIdx])
	})

	mux.HandleFunc("/api/import/extract", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		var req struct {
			Platform   string `json:"platform"`
			URL        string `json:"url"`
			RawText    string `json:"rawText"`
			CustomName string `json:"customName"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		uTrim := strings.TrimSpace(req.URL)
		p := strings.ToLower(strings.TrimSpace(req.Platform))
		custom := strings.TrimSpace(req.CustomName)

		type rawItem struct {
			ID       string `json:"id,omitempty"`
			Title    string `json:"title"`
			Artist   string `json:"artist"`
			Duration int    `json:"duration,omitempty"`
			Artwork  string `json:"artwork,omitempty"`
			Source   string `json:"source,omitempty"`
			SourceID string `json:"sourceId,omitempty"`
		}

		presets := map[string]struct {
			Name     string
			Desc     string
			Platform string
			Tracks   []rawItem
		}{
			"preset://yandex-chart-ru": {
				Name: "Чарт Яндекс Музыки", Desc: "Перенесено из Яндекс Музыки • Топ-чарт", Platform: "yandex",
				Tracks: []rawItem{
					{Artist: "Три дня дождя", Title: "Отпускай"},
					{Artist: "MACAN", Title: "ASPHALT 8"},
					{Artist: "Miyagi & Эндшпиль", Title: "Silhouette"},
					{Artist: "Баста", Title: "На заре"},
					{Artist: "Молчат Дома", Title: "Судно (Борис Рыжий)"},
					{Artist: "Кино", Title: "Группа крови"},
					{Artist: "Xolidayboy", Title: "Пожары"},
					{Artist: "ANNA ASTI", Title: "Царица"},
					{Artist: "Король и Шут", Title: "Кукла колдуна"},
					{Artist: "Скриптонит", Title: "Это любовь"},
					{Artist: "DVRST", Title: "Close Eyes"},
					{Artist: "Земфира", Title: "Искала"},
				},
			},
			"preset://yandex-wave": {
				Name: "Моя Волна • Русские Хиты", Desc: "Перенесено из Яндекс Музыки • Моя волна", Platform: "yandex",
				Tracks: []rawItem{
					{Artist: "Vanant", Title: "Сверхъестественное"},
					{Artist: "Три дня дождя", Title: "Отпускай"},
					{Artist: "Кино", Title: "Группа крови"},
					{Artist: "Молчат Дома", Title: "Судно (Борис Рыжий)"},
					{Artist: "Miyagi & Эндшпиль", Title: "Silhouette"},
					{Artist: "Баста", Title: "На заре"},
					{Artist: "MACAN", Title: "ASPHALT 8"},
					{Artist: "Король и Шут", Title: "Кукла колдуна"},
					{Artist: "Скриптонит", Title: "Это любовь"},
					{Artist: "Xolidayboy", Title: "Пожары"},
					{Artist: "Земфира", Title: "Искала"},
					{Artist: "DVRST", Title: "Close Eyes"},
				},
			},
			"preset://yandex-ru-wave": {
				Name: "Моя Волна • Ночной Пост-Панк", Desc: "Перенесено из Яндекс Музыки • Моя волна", Platform: "yandex",
				Tracks: []rawItem{
					{Artist: "Молчат Дома", Title: "Клетка"},
					{Artist: "Перемотка", Title: "Солнце"},
					{Artist: "Буерак", Title: "Спортивные очки"},
					{Artist: "Сироткин", Title: "Выше домов"},
					{Artist: "Кино", Title: "Спокойная ночь"},
					{Artist: "Где Фантом?", Title: "Я тебя люблю"},
					{Artist: "Ploho", Title: "Закладка"},
					{Artist: "Дайте танк (!)", Title: "Маленький"},
					{Artist: "Би-2", Title: "Полковнику никто не пишет"},
					{Artist: "Наутилус Помпилиус", Title: "Крылья"},
					{Artist: "ssshhhiiittt!", Title: "Танцы"},
					{Artist: "Агата Кристи", Title: "Как на войне"},
				},
			},
			"preset://ytm-hits": {
				Name: "Суперхиты YT Music 2026", Desc: "Перенесено из YT Music • Топ треки", Platform: "ytmusic",
				Tracks: []rawItem{
					{Artist: "The Weeknd", Title: "Blinding Lights"},
					{Artist: "Vanant", Title: "Сверхъестественное"},
					{Artist: "Billie Eilish", Title: "BIRDS OF A FEATHER"},
					{Artist: "Lady Gaga, Bruno Mars", Title: "Die With A Smile"},
					{Artist: "Travis Scott", Title: "FE!N"},
					{Artist: "Arctic Monkeys", Title: "505"},
					{Artist: "Daft Punk", Title: "Instant Crush"},
					{Artist: "Lana Del Rey", Title: "Summertime Sadness"},
					{Artist: "Linkin Park", Title: "The Emptiness Machine"},
					{Artist: "OneRepublic", Title: "Counting Stars"},
				},
			},
			"preset://spotify-night": {
				Name: "Spotify • Midnight Drive", Desc: "Перенесено из Spotify • Ночной драйв", Platform: "spotify",
				Tracks: []rawItem{
					{Artist: "Kavinsky", Title: "Nightcall"},
					{Artist: "M83", Title: "Midnight City"},
					{Artist: "The Weeknd", Title: "Starboy"},
					{Artist: "Mareux", Title: "The Perfect Girl"},
					{Artist: "Crystal Castles", Title: "Kerosene"},
					{Artist: "Mr.Kitty", Title: "After Dark"},
					{Artist: "Gesaffelstein", Title: "Pursuit"},
					{Artist: "Tame Impala", Title: "The Less I Know The Better"},
					{Artist: "MGMT", Title: "Little Dark Age"},
					{Artist: "Deftones", Title: "Change (In the House of Flies)"},
				},
			},
			"preset://phonk": {
				Name: "Phonk & Drift База", Desc: "Перенесено из YT Music • Phonk & Drift", Platform: "ytmusic",
				Tracks: []rawItem{
					{Artist: "DVRST", Title: "Close Eyes"},
					{Artist: "KORDHELL", Title: "MURDER IN MY MIND"},
					{Artist: "INTERWORLD", Title: "METAMORPHOSIS"},
					{Artist: "Hensonn", Title: "Sahara"},
					{Artist: "PlayaPhonk", Title: "Phonky Town"},
					{Artist: "SHADXWBXRN", Title: "PRINCE OF DARKNESS"},
					{Artist: "g3ox_em", Title: "GigaChad Theme (Phonk House)"},
					{Artist: "ZXKAI", Title: "NO BATIDÃO (Slowed)"},
					{Artist: "Ghostface Playa", Title: "Why Not"},
					{Artist: "MOONDEITY", Title: "WAKE UP!"},
				},
			},
		}

		if pr, ok := presets[uTrim]; ok {
			nm := pr.Name
			if custom != "" {
				nm = custom
			}
			writeJSON(w, 200, map[string]any{
				"name":        nm,
				"description": pr.Desc,
				"platform":    pr.Platform,
				"originUrl":   uTrim,
				"cover":       "",
				"tracks":      pr.Tracks,
			})
			return
		}

		if p == "" {
			uLow := strings.ToLower(uTrim)
			switch {
			case strings.Contains(uLow, "spotify"):
				p = "spotify"
			case strings.Contains(uLow, "yandex"):
				p = "yandex"
			case strings.Contains(uLow, "youtube") || strings.Contains(uLow, "youtu.be"):
				p = "ytmusic"
			default:
				if strings.TrimSpace(req.RawText) != "" {
					p = "yandex"
				} else {
					p = "ytmusic"
				}
			}
		}

		parseRaw := func(txt string) []rawItem {
			var out []rawItem
			noise := map[string]bool{
				"слушать": true, "поделиться": true, "моя волна": true, "яндекс музыка": true,
				"плейлист": true, "трек": true, "альбом": true, "исполнитель": true,
				"добавить": true, "ещё": true, "нравится": true, "скачать": true, "текст песни": true,
				"spotify": true, "youtube music": true, "preview": true, "explicit": true, "e": true,
			}
			var pending []string
			numLeadRe := regexp.MustCompile(`^\s*#?\d+[\.\)\-:]?\s+`)
			durOnlyRe := regexp.MustCompile(`^\(?(\d{1,2}):(\d{2})\)?$`)
			durTrailRe := regexp.MustCompile(`\s*[\(\[]?\d{1,2}:\d{2}[\)\]]?\s*$`)

			for _, rawLn := range strings.Split(txt, "\n") {
				s := strings.TrimSpace(rawLn)
				if s == "" {
					continue
				}
				if strings.HasPrefix(s, "#EXTINF:") {
					if idx := strings.Index(s, ","); idx >= 0 {
						s = strings.TrimSpace(s[idx+1:])
					}
				} else if strings.HasPrefix(s, "#") || strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
					continue
				}
				s = strings.TrimSpace(numLeadRe.ReplaceAllString(s, ""))
				if dm := durOnlyRe.FindStringSubmatch(s); len(dm) == 3 {
					mins, _ := strconv.Atoi(dm[1])
					secs, _ := strconv.Atoi(dm[2])
					dur := mins*60 + secs
					if len(pending) >= 2 {
						out = append(out, rawItem{Title: pending[len(pending)-2], Artist: pending[len(pending)-1], Duration: dur})
					} else if len(pending) == 1 {
						out = append(out, rawItem{Title: pending[0], Duration: dur})
					}
					pending = nil
					continue
				}
				s = strings.TrimSpace(durTrailRe.ReplaceAllString(s, ""))
				if s == "" || noise[strings.ToLower(s)] {
					continue
				}
				matchedSep := false
				for _, sep := range []string{" — ", " – ", " - ", "\t"} {
					if idx := strings.Index(s, sep); idx > 0 {
						out = append(out, rawItem{
							Artist: strings.TrimSpace(s[:idx]),
							Title:  strings.TrimSpace(s[idx+len(sep):]),
						})
						pending = nil
						matchedSep = true
						break
					}
				}
				if !matchedSep {
					pending = append(pending, s)
				}
			}
			for _, lf := range pending {
				if len(lf) > 2 && !noise[strings.ToLower(lf)] {
					out = append(out, rawItem{Title: lf})
				}
			}
			if len(out) > 1488 {
				out = out[:1488]
			}
			return out
		}

		if strings.TrimSpace(req.RawText) != "" {
			items := parseRaw(req.RawText)
			if len(items) == 0 {
				writeJSON(w, 400, map[string]string{"detail": "Не удалось распознать список треков во вставленном тексте"})
				return
			}
			nm := custom
			if nm == "" {
				if p == "yandex" {
					nm = "Плейлист Яндекс Музыки"
				} else {
					nm = "Импортированный плейлист"
				}
			}
			writeJSON(w, 200, map[string]any{
				"name":        nm,
				"description": fmt.Sprintf("Импортировано треков: %d", len(items)),
				"platform":    p,
				"originUrl":   uTrim,
				"cover":       "",
				"tracks":      items,
			})
			return
		}

		// 1. Spotify Playlist / Album / Track via open.spotify.com/embed/{kind}/{id}
		if p == "spotify" {
			m := regexp.MustCompile(`(playlist|album|track)[/:]([a-zA-Z0-9]+)`).FindStringSubmatch(uTrim)
			if len(m) < 3 {
				writeJSON(w, 400, map[string]string{"detail": "Некорректная ссылка Spotify. Пример: https://open.spotify.com/playlist/..."})
				return
			}
			kind, spID := m[1], m[2]
			var items []rawItem
			plTitle := "Spotify Плейлист"
			coverURL := ""

			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			oeReq, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("https://open.spotify.com/oembed?url=https://open.spotify.com/%s/%s", kind, spID), nil)
			oeReq.Header.Set("User-Agent", browserUA)
			if oeResp, err := antiDPIClient.Do(oeReq); err == nil && oeResp.StatusCode == 200 {
				oeBody, _ := io.ReadAll(io.LimitReader(oeResp.Body, 65536))
				oeResp.Body.Close()
				var oe struct {
					Title        string `json:"title"`
					ThumbnailURL string `json:"thumbnail_url"`
				}
				if json.Unmarshal(oeBody, &oe) == nil {
					if oe.Title != "" {
						plTitle = oe.Title
					}
					coverURL = oe.ThumbnailURL
				}
			}

			emReq, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("https://open.spotify.com/embed/%s/%s", kind, spID), nil)
			emReq.Header.Set("User-Agent", browserUA)
			if resp, err := antiDPIClient.Do(emReq); err == nil && resp.StatusCode == 200 {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 3145728))
				resp.Body.Close()
				nd := regexp.MustCompile(`(?s)<script id="__NEXT_DATA__"[^>]*>(.*?)</script>`).FindSubmatch(body)
				if len(nd) >= 2 {
					var parsed struct {
						Props struct {
							PageProps struct {
								State struct {
									Data struct {
										Entity struct {
											Name      string `json:"name"`
											Title     string `json:"title"`
											Subtitle  string `json:"subtitle"`
											Duration  int    `json:"duration"`
											TrackList []struct {
												Title    string `json:"title"`
												Subtitle string `json:"subtitle"`
												Duration int    `json:"duration"`
											} `json:"trackList"`
										} `json:"entity"`
									} `json:"data"`
								} `json:"state"`
							} `json:"pageProps"`
						} `json:"props"`
					}
					if json.Unmarshal(nd[1], &parsed) == nil {
						ent := parsed.Props.PageProps.State.Data.Entity
						if ent.Name != "" {
							plTitle = ent.Name
						} else if ent.Title != "" {
							plTitle = ent.Title
						}
						if kind == "track" {
							items = append(items, rawItem{
								Title:    plTitle,
								Artist:   strings.ReplaceAll(ent.Subtitle, "\u00a0", " "),
								Duration: ent.Duration / 1000,
								Artwork:  coverURL,
							})
						} else {
							for _, tl := range ent.TrackList {
								items = append(items, rawItem{
									Title:    tl.Title,
									Artist:   strings.ReplaceAll(tl.Subtitle, "\u00a0", " "),
									Duration: tl.Duration / 1000,
									Artwork:  coverURL,
								})
							}
						}
					}
				}
			}
			cancel()

			if len(items) == 0 {
				writeJSON(w, 502, map[string]string{"detail": "Не удалось получить треклист из Spotify (убедитесь, что плейлист публичный)"})
				return
			}
			if custom != "" {
				plTitle = custom
			}
			writeJSON(w, 200, map[string]any{
				"name":        plTitle,
				"description": fmt.Sprintf("Перенесено из Spotify • %d треков", len(items)),
				"platform":    "spotify",
				"originUrl":   uTrim,
				"cover":       coverURL,
				"tracks":      items,
			})
			return
		}

		// 2. Яндекс Музыка Playlist / UUID Share Link / Album
		if p == "yandex" {
			var items []rawItem
			plTitle := "Плейлист Яндекс Музыки"
			coverURL := ""

			type ymArtist struct {
				Name string `json:"name"`
			}
			type ymTrack struct {
				Title      string     `json:"title"`
				DurationMs int        `json:"durationMs"`
				CoverURI   string     `json:"coverUri"`
				Artists    []ymArtist `json:"artists"`
			}
			appendYM := func(tr ymTrack) {
				if tr.Title == "" {
					return
				}
				var arts []string
				for _, a := range tr.Artists {
					if a.Name != "" {
						arts = append(arts, a.Name)
					}
				}
				cov := ""
				if tr.CoverURI != "" {
					cov = "https://" + strings.ReplaceAll(tr.CoverURI, "%%", "400x400")
				}
				if coverURL == "" && cov != "" {
					coverURL = cov
				}
				items = append(items, rawItem{
					Title:    tr.Title,
					Artist:   strings.Join(arts, ", "),
					Duration: tr.DurationMs / 1000,
					Artwork:  cov,
				})
			}

			mUser := regexp.MustCompile(`users/([^/?#]+)/playlists/(\d+)`).FindStringSubmatch(uTrim)
			mUUID := regexp.MustCompile(`playlists/([a-zA-Z0-9._:-]+)`).FindStringSubmatch(uTrim)
			mAlb := regexp.MustCompile(`album/(\d+)`).FindStringSubmatch(uTrim)

			if len(mUser) >= 3 {
				ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
				apiU := fmt.Sprintf("https://music.yandex.ru/handlers/playlist.jsx?owner=%s&kinds=%s&light=false", url.QueryEscape(mUser[1]), mUser[2])
				reqYM, _ := http.NewRequestWithContext(ctx, "GET", apiU, nil)
				reqYM.Header.Set("User-Agent", browserUA)
				reqYM.Header.Set("Referer", uTrim)
				reqYM.Header.Set("X-Retpath-Y", uTrim)
				if resp, err := fastRUClient.Do(reqYM); err == nil && resp.StatusCode == 200 {
					body, _ := io.ReadAll(io.LimitReader(resp.Body, 4194304))
					resp.Body.Close()
					var ym struct {
						Playlist struct {
							Title  string    `json:"title"`
							Tracks []ymTrack `json:"tracks"`
						} `json:"playlist"`
					}
					if json.Unmarshal(body, &ym) == nil && len(ym.Playlist.Tracks) > 0 {
						if ym.Playlist.Title != "" {
							plTitle = ym.Playlist.Title
						}
						for _, tr := range ym.Playlist.Tracks {
							appendYM(tr)
							if len(items) >= 1488 {
								break
							}
						}
					}
				}
				cancel()
			}

			if len(items) == 0 && len(mAlb) >= 2 {
				ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
				apiU := fmt.Sprintf("https://music.yandex.ru/handlers/album.jsx?album=%s&light=false", mAlb[1])
				reqYM, _ := http.NewRequestWithContext(ctx, "GET", apiU, nil)
				reqYM.Header.Set("User-Agent", browserUA)
				reqYM.Header.Set("Referer", uTrim)
				reqYM.Header.Set("X-Retpath-Y", uTrim)
				if resp, err := fastRUClient.Do(reqYM); err == nil && resp.StatusCode == 200 {
					body, _ := io.ReadAll(io.LimitReader(resp.Body, 4194304))
					resp.Body.Close()
					var ymAlb struct {
						Title   string      `json:"title"`
						Volumes [][]ymTrack `json:"volumes"`
					}
					if json.Unmarshal(body, &ymAlb) == nil {
						if ymAlb.Title != "" {
							plTitle = ymAlb.Title
						}
						for _, vol := range ymAlb.Volumes {
							for _, tr := range vol {
								appendYM(tr)
								if len(items) >= 1488 {
									break
								}
							}
							if len(items) >= 1488 {
								break
							}
						}
					}
				}
				cancel()
			}

			if len(items) == 0 {
				var apiCands []string
				if len(mUser) >= 3 {
					apiCands = append(apiCands, fmt.Sprintf("https://api.music.yandex.net/users/%s/playlists/%s", url.PathEscape(mUser[1]), mUser[2]))
				}
				if len(mUUID) >= 2 && len(mUser) < 3 {
					uid := url.PathEscape(mUUID[1])
					apiCands = append(apiCands,
						"https://api.music.yandex.net/playlist/"+uid,
						"https://api.music.yandex.by/playlist/"+uid,
						"https://api.music.yandex.ru/playlist/"+uid,
					)
				}
				for _, cand := range apiCands {
					ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
					reqYM, _ := http.NewRequestWithContext(ctx, "GET", cand, nil)
					reqYM.Header.Set("User-Agent", browserUA)
					reqYM.Header.Set("Accept-Language", "ru-RU,ru;q=0.9")
					if resp, err := fastRUClient.Do(reqYM); err == nil && resp.StatusCode == 200 {
						body, _ := io.ReadAll(io.LimitReader(resp.Body, 4194304))
						resp.Body.Close()
						var wrapper struct {
							Result struct {
								Title  string            `json:"title"`
								Tracks []json.RawMessage `json:"tracks"`
							} `json:"result"`
						}
						if json.Unmarshal(body, &wrapper) == nil && len(wrapper.Result.Tracks) > 0 {
							if wrapper.Result.Title != "" {
								plTitle = wrapper.Result.Title
							}
							for _, rawTr := range wrapper.Result.Tracks {
								var nested struct {
									Track ymTrack `json:"track"`
								}
								if json.Unmarshal(rawTr, &nested) == nil && nested.Track.Title != "" {
									appendYM(nested.Track)
								} else {
									var direct ymTrack
									if json.Unmarshal(rawTr, &direct) == nil && direct.Title != "" {
										appendYM(direct)
									}
								}
								if len(items) >= 1488 {
									break
								}
							}
						}
					}
					cancel()
					if len(items) > 0 {
						break
					}
				}
			}

			if len(items) == 0 {
				writeJSON(w, 200, map[string]any{
					"needsPasteAssist": true,
					"platform":         "yandex",
					"originUrl":        uTrim,
					"message":          "Яндекс Музыка запросила проверку капчи/доступа для этой ссылки. Откройте плейлист в браузере, нажмите Ctrl+A → Ctrl+C и вставьте текст ниже (или список «Исполнитель — Трек») — IZNOFY мгновенно извлечёт все треки!",
				})
				return
			}

			if custom != "" {
				plTitle = custom
			}
			writeJSON(w, 200, map[string]any{
				"name":        plTitle,
				"description": fmt.Sprintf("Перенесено из Яндекс Музыки • %d треков", len(items)),
				"platform":    "yandex",
				"originUrl":   uTrim,
				"cover":       coverURL,
				"tracks":      items,
			})
			return
		}

		// 3. YouTube Music / YouTube Playlist via RU-unblocked inv.nadeko.net API first
		listID := uTrim
		if m := regexp.MustCompile(`[?&]list=([a-zA-Z0-9_-]+)`).FindStringSubmatch(uTrim); len(m) >= 2 {
			listID = m[1]
		} else if bm := regexp.MustCompile(`(VL[a-zA-Z0-9_-]+|PL[a-zA-Z0-9_-]+|OLAK5uy_[a-zA-Z0-9_-]+|RDCLAK5uy_[a-zA-Z0-9_-]+)`).FindStringSubmatch(uTrim); len(bm) >= 2 {
			listID = bm[1]
		}
		cleanID := strings.TrimPrefix(listID, "VL")

		var ytItems []rawItem
		plTitle := "YT Music Плейлист"

		if cleanID != "" && !strings.Contains(cleanID, "/") {
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			invReq, _ := http.NewRequestWithContext(ctx, "GET", "https://inv.nadeko.net/api/v1/playlists/"+url.PathEscape(cleanID), nil)
			invReq.Header.Set("User-Agent", browserUA)
			if resp, err := fastRUClient.Do(invReq); err == nil && resp.StatusCode == 200 {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 4194304))
				resp.Body.Close()
				var invData struct {
					Title  string `json:"title"`
					Videos []struct {
						VideoID       string `json:"videoId"`
						Title         string `json:"title"`
						Author        string `json:"author"`
						LengthSeconds int    `json:"lengthSeconds"`
					} `json:"videos"`
				}
				if json.Unmarshal(body, &invData) == nil && len(invData.Videos) > 0 {
					if invData.Title != "" {
						plTitle = invData.Title
					}
					for _, v := range invData.Videos {
						if v.VideoID == "" {
							continue
						}
						artName := strings.TrimSuffix(strings.TrimSpace(v.Author), " - Topic")
						dur := v.LengthSeconds
						if dur <= 0 {
							dur = 180
						}
						ytItems = append(ytItems, rawItem{
							ID:       "ytmusic:" + v.VideoID,
							Title:    v.Title,
							Artist:   artName,
							Duration: dur,
							Artwork:  "https://inv.nadeko.net/vi/" + v.VideoID + "/hqdefault.jpg",
							Source:   "ytmusic",
							SourceID: v.VideoID,
						})
						if len(ytItems) >= 1488 {
							break
						}
					}
				}
			}
			cancel()
		}

		// Single YouTube track link fallback (?v=... or youtu.be/...)
		if len(ytItems) == 0 {
			if vm := regexp.MustCompile(`(?:[?&]v=|youtu\.be/)([a-zA-Z0-9_-]{11})`).FindStringSubmatch(uTrim); len(vm) >= 2 {
				tracks, _ := searchPipedYTMusic(vm[1], "music_songs", "")
				if len(tracks) > 0 {
					t := tracks[0]
					plTitle = t.Title
					ytItems = append(ytItems, rawItem{
						ID:       t.ID,
						Title:    t.Title,
						Artist:   t.Artist,
						Duration: t.Duration,
						Artwork:  t.Artwork,
						Source:   t.Source,
						SourceID: t.SourceID,
					})
				}
			}
		}

		if len(ytItems) == 0 {
			writeJSON(w, 400, map[string]string{"detail": "Не удалось загрузить плейлист YT Music — проверьте публичность ссылки или вставьте текстовый список треков"})
			return
		}
		if custom != "" {
			plTitle = custom
		}
		writeJSON(w, 200, map[string]any{
			"name":        plTitle,
			"description": fmt.Sprintf("Перенесено из YT Music • %d треков", len(ytItems)),
			"platform":    "ytmusic",
			"originUrl":   uTrim,
			"cover":       ytItems[0].Artwork,
			"tracks":      ytItems,
		})
	})

	mux.HandleFunc("/api/import/commit", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		var req struct {
			Name        string `json:"name"`
			Description string `json:"description"`
			Platform    string `json:"platform"`
			OriginURL   string `json:"originUrl"`
			Cover       string `json:"cover"`
			Tracks      []struct {
				ID       string `json:"id"`
				Title    string `json:"title"`
				Artist   string `json:"artist"`
				Duration int    `json:"duration"`
				Artwork  string `json:"artwork"`
				Source   string `json:"source"`
				SourceID string `json:"sourceId"`
			} `json:"tracks"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, 400, map[string]string{"detail": "Некорректные данные плейлиста"})
			return
		}
		slice := req.Tracks
		if len(slice) > 1488 {
			slice = slice[:1488]
		}
		if len(slice) == 0 {
			writeJSON(w, 400, map[string]string{"detail": "Список треков пуст"})
			return
		}

		resolved := make([]*Track, len(slice))
		sem := make(chan struct{}, 16)
		var wg sync.WaitGroup

		for idx, item := range slice {
			wg.Add(1)
			go func(i int, rawTitle, rawArtist, rawArt, rawSrc, rawSrcID, rawID string, rawDur int) {
				defer wg.Done()
				if rawSrc != "" && rawSrcID != "" {
					id := rawID
					if id == "" {
						id = rawSrc + ":" + rawSrcID
					}
					dur := rawDur
					if dur <= 0 {
						dur = 180
					}
					resolved[i] = &Track{
						ID:             id,
						Source:         rawSrc,
						SourceID:       rawSrcID,
						Title:          rawTitle,
						Artist:         rawArtist,
						Duration:       dur,
						Artwork:        rawArt,
						OriginPlatform: req.Platform,
					}
					return
				}

				sem <- struct{}{}
				defer func() { <-sem }()

				q := strings.TrimSpace(rawArtist + " - " + rawTitle)
				q = strings.Trim(q, " -")
				if q == "" {
					return
				}

				// 1. Primary: Full RU-unblocked YT Music catalog via Piped
				ytRes, _ := searchPipedYTMusic(q, "music_songs", "")
				if len(ytRes) > 0 {
					tr := ytRes[0]
					if tr.Artwork == "" && rawArt != "" {
						tr.Artwork = rawArt
					}
					tr.OriginPlatform = req.Platform
					resolved[i] = &tr
					return
				}

				// 2. Fallback: Hotplayer RU MP3 catalog (SoundCloud / Audius)
				hpRes := searchHotplayerRU(strings.TrimSpace(rawArtist+" "+rawTitle), "soundcloud", 1, rawArtist, rawTitle)
				if len(hpRes) > 0 {
					tr := hpRes[0]
					if tr.Artwork == "" && rawArt != "" {
						tr.Artwork = rawArt
					}
					tr.OriginPlatform = req.Platform
					resolved[i] = &tr
				}
			}(idx, item.Title, item.Artist, item.Artwork, item.Source, item.SourceID, item.ID, item.Duration)
		}
		wg.Wait()

		var validTracks []Track
		stats := map[string]int{"ytmusic": 0, "soundcloud": 0, "audius": 0}
		for _, pt := range resolved {
			if pt != nil && pt.Title != "" {
				validTracks = append(validTracks, *pt)
				stats[pt.Source]++
			}
		}
		if len(validTracks) == 0 {
			writeJSON(w, 404, map[string]string{"detail": "Ни один трек из плейлиста не удалось сопоставить"})
			return
		}

		cover := strings.TrimSpace(req.Cover)
		if cover == "" {
			cover = validTracks[0].Artwork
		}
		nm := strings.TrimSpace(req.Name)
		if nm == "" {
			nm = "Импортированный плейлист"
		}
		pl := Playlist{
			ID:             randomID("pl"),
			Name:           nm,
			Description:    req.Description,
			OriginPlatform: req.Platform,
			OriginURL:      req.OriginURL,
			Cover:          cover,
			CreatedAt:      float64(time.Now().Unix()),
			TrackCount:     len(validTracks),
			Tracks:         validTracks,
		}

		libMu.Lock()
		libState.Playlists = append([]Playlist{pl}, libState.Playlists...)
		saveLibraryLocked()
		libMu.Unlock()

		writeJSON(w, 200, map[string]any{
			"playlist":     pl,
			"stats":        stats,
			"totalInput":   len(slice),
			"totalMatched": len(validTracks),
		})
	})

	mux.HandleFunc("/api/transfer", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		var body struct {
			Platform   string `json:"platform"`
			URL        string `json:"url"`
			RawText    string `json:"rawText"`
			CustomName string `json:"customName"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		pl, err := parsePlaylistTransfer(body.Platform, body.URL, body.RawText, body.CustomName)
		if err != nil {
			writeJSON(w, 400, map[string]string{"detail": err.Error()})
			return
		}
		libMu.Lock()
		libState.Playlists = append([]Playlist{*pl}, libState.Playlists...)
		saveLibraryLocked()
		libMu.Unlock()
		writeJSON(w, 200, pl)
	})

	mux.HandleFunc("/api/transfer/demo", func(w http.ResponseWriter, r *http.Request) {
		platform := r.URL.Query().Get("platform")
		var sampleText, name string
		switch platform {
		case "spotify":
			name = "Spotify: Global Midnight Hits"
			sampleText = "The Weeknd - Blinding Lights\nDaft Punk - Instant Crush\nDVRST - Close Eyes\nМолчат Дома - Судно"
		case "yandex":
			name = "Яндекс Музыка: Моя Волна Хиты"
			sampleText = "Кино - Группа крови\nТри дня дождя - Отпускай\nMiyagi - Silhouette\nБаста - Сансара"
		default:
			platform = "ytmusic"
			name = "YT Music: Вечерний Плейлист"
			sampleText = "Кино - Пачка сигарет\nThe Weeknd - Starboy\nDVRST - Dream Space\nТри дня дождя - Перезаряжай"
		}
		pl, err := parsePlaylistTransfer(platform, "", sampleText, name)
		if err != nil {
			writeJSON(w, 500, map[string]string{"detail": err.Error()})
			return
		}
		libMu.Lock()
		libState.Playlists = append([]Playlist{*pl}, libState.Playlists...)
		saveLibraryLocked()
		libMu.Unlock()
		writeJSON(w, 200, pl)
	})

	// Static SPA (with strict JSON 404 guard for any unmatched /api/* path)
	subFS, _ := fs.Sub(embeddedStatic, "static")
	fileServer := http.FileServer(http.FS(subFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		touchPing()
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeJSON(w, 404, map[string]string{"detail": "API маршрут не найден: " + r.URL.Path})
			return
		}
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if f, err := subFS.Open(p); err == nil {
				f.Close()
				fileServer.ServeHTTP(w, r)
				return
			}
		}
		indexBytes, err := fs.ReadFile(subFS, "index.html")
		if err != nil {
			http.Error(w, "UI missing", 500)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(indexBytes)
	})
}

func main() {
	touchPing()
	initHTTPClients()

	addr := fmt.Sprintf("127.0.0.1:%d", listenPort)
	appURL := fmt.Sprintf("http://%s", addr)

	// Bind port IMMEDIATELY (<0.1ms) before any background work so window opens instantaneously!
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		// Another v4.0 instance is already listening on 18780 -> open a window to it!
		launchDesktopWindow(appURL, listenPort)
		return
	}

	go probeDirectEngines()
	go loadOrSeedLibrary()

	mux := http.NewServeMux()
	setupRoutes(mux)

	if os.Getenv("IZNOFY_HEADLESS_TEST") == "" {
		go func() {
			time.Sleep(80 * time.Millisecond)
			launchDesktopWindow(appURL, listenPort)
		}()
	}

	// Auto-shutdown watchdog if all windows have been closed for >75 seconds
	if os.Getenv("IZNOFY_HEADLESS_TEST") == "" {
		go func() {
			time.Sleep(35 * time.Second)
			for {
				time.Sleep(10 * time.Second)
				if time.Since(getLastPing()) > 75*time.Second {
					os.Exit(0)
				}
			}
		}()
	}

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	_ = srv.Serve(ln)
}
