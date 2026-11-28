//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

func launchDesktopWindow(appURL string, port int) {
	candidates := []string{
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Google", "Chrome", "Application", "chrome.exe"),
	}

	profileDir := filepath.Join(getDataDir(), "webview_profile_v4")
	_ = os.MkdirAll(profileDir, 0755)

	for _, bin := range candidates {
		if bin == "" {
			continue
		}
		if st, err := os.Stat(bin); err == nil && !st.IsDir() {
			args := []string{
				fmt.Sprintf("--app=%s", appURL),
				fmt.Sprintf("--user-data-dir=%s", profileDir),
				"--window-size=1360,860",
				"--autoplay-policy=no-user-gesture-required",
				"--disable-features=PreloadMediaEngagementData,MediaEngagementBypassAutoplayPolicies",
				"--no-first-run",
				"--no-default-browser-check",
			}
			cmd := exec.Command(bin, args...)
			cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: false}
			spawnAt := time.Now()
			if err := cmd.Start(); err == nil {
				go func() {
					_ = cmd.Wait()
					// If process exited in >6s, user closed dedicated app window; if <6s, Edge delegated via IPC -> rely on /api/health heartbeat!
					if time.Since(spawnAt) > 6*time.Second {
						time.Sleep(1500 * time.Millisecond)
						if time.Since(getLastPing()) > 4*time.Second {
							os.Exit(0)
						}
					}
				}()
				return
			}
		}
	}

	// Fallback: open default system browser
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", appURL)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = cmd.Start()
}
