"use client";

import React, {
  useEffect,
  useRef,
  useMemo,
  useState,
  HTMLAttributes,
} from "react";
import Artplayer from "artplayer";
import type { Option } from "artplayer";
import Hls from "hls.js";

// Helper functions and types (keep or import from your types file)
import { IEpisodeServers, IEpisodeSource, IEpisodes } from "@/types/episodes"; // Adjust path as needed
import loadingImage from "@/assets/genkai.gif"; // Adjust path as needed
import artplayerPluginHlsControl from "artplayer-plugin-hls-control";
import artplayerPluginAmbilight from "artplayer-plugin-ambilight";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth-store";
import useBookMarks from "@/hooks/use-get-bookmark";
import { pb } from "@/lib/pocketbase";
import Image from "next/image";
import { saveEpisodeThumbnail } from "@/lib/episode-thumbnails";

const WATCH_PROGRESS_UPDATE_INTERVAL = 10000; // Update every 10 seconds
const WATCH_PROGRESS_MIN_WATCH_TIME = 10; // Min seconds watched to create record

const ANIRAKU_API_BASE_URL = "https://api.aniraku.tech";

function normalizeAnirakuProxyUrl(value: string): string | null {
  try {
    const url = new URL(value, ANIRAKU_API_BASE_URL);
    const hostname = url.hostname.toLowerCase();
    const isAnirakuHost =
      hostname === "aniraku.tech" || hostname.endsWith(".aniraku.tech");

    if (
      url.protocol === "https:" &&
      isAnirakuHost &&
      url.pathname === "/api/v1/proxy"
    ) {
      // Browser media requests originate from animeteal.vercel.app. Aniraku's
      // proxy edge rejects that referrer, even though the minted media token is
      // valid. Relay the master playlist through AnimeTeal's same-origin proxy;
      // it supplies Aniraku's required referrer and rewrites every nested
      // playlist, key and segment URL back through the same relay.
      return `/api/proxy?url=${encodeURIComponent(url.toString())}&referer=${encodeURIComponent("https://aniraku.tech/")}`;
    }
  } catch {
    // Leave non-URL provider links to the legacy proxy path.
  }

  return null;
}

// --- Define Props for the Combined Player ---
interface ArtPlayerProps extends HTMLAttributes<HTMLDivElement> {
  episodeInfo: IEpisodeSource; // Source info including URLs, tracks, intro/outro
  animeInfo: { title: string; image: string; id: string }; // Basic anime info for poster etc.
  subOrDub: "sub" | "dub"; // Use literal type for clarity
  episodes?: IEpisodes; // Optional: If needed for playlist features later
  getInstance?: (art: Artplayer) => void; // Callback to get the instance
  autoSkip?: boolean;
  serversData: IEpisodeServers;
  onError?: () => void;
}

// --- Helper to generate highlights ---
interface HighlightPoint {
  time: number;
  text: string;
}
const generateHighlights = (
  start: number | undefined | null,
  end: number | undefined | null,
  label: string,
): HighlightPoint[] => {
  if (start == null || end == null || start >= end) return []; // Use >= to avoid single-second highlights
  const highlights: HighlightPoint[] = [];
  for (let time = Math.floor(start); time <= Math.floor(end); time++) {
    highlights.push({ time, text: label });
  }
  return highlights;
};

// --- The Combined ArtPlayer Component ---
function AnimeTealPlayer({
  episodeInfo,
  animeInfo,
  subOrDub,
  getInstance,
  autoSkip = true,
  serversData,
  onError,
  ...rest // Spread other div attributes like className, id, etc.
}: ArtPlayerProps): JSX.Element {
  const artContainerRef = useRef<HTMLDivElement>(null); // Ref for the mounting div
  const artInstanceRef = useRef<Artplayer | null>(null); // Ref for the ArtPlayer instance
  const hlsInstanceRef = useRef<Hls | null>(null); // Ref for the Hls.js instance

  // State only needed for the current auto-skip setting
  const [isAutoSkipEnabled, setIsAutoSkipEnabled] = useState(autoSkip);

  const bookmarkIdRef = useRef<string | null>(null);
  const watchHistoryIdsRef = useRef<string[]>([]); // Store initial list
  const watchedRecordIdRef = useRef<string | null>(null);
  const updateTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastUpdateTimeRef = useRef<number>(0);
  const hasMetMinWatchTimeRef = useRef<boolean>(false); // Track if min time met for this episode
  const initialSeekTimeRef = useRef<number | null>(null);
  const lastLocalWatchWriteRef = useRef<number>(0);
  const lastMediaSessionPositionUpdateRef = useRef<number>(0);
  const lastThumbnailCaptureRef = useRef<{ key: string; time: number; savedAt: number }>({ key: "", time: -1, savedAt: 0 });
  const thumbnailCapturePendingRef = useRef<number>(0);

  const { auth } = useAuthStore();
  const { createOrUpdateBookMark, syncWatchProgress } = useBookMarks({
    populate: false,
  });

  useEffect(() => {
    setIsAutoSkipEnabled(autoSkip);
  }, [autoSkip]);

  // --- Construct Stream URI via Next.js internal /api/proxy ---
  const uri = useMemo(() => {
    const firstSourceUrl = episodeInfo?.sources?.[0]?.url;
    if (!firstSourceUrl) return null;

    // Aniraku now returns opaque /api/v1/proxy?k=… links, sometimes
    // relative. Root them at its API host and never wrap them a second time.
    const anirakuProxyUrl = normalizeAnirakuProxyUrl(firstSourceUrl);
    if (anirakuProxyUrl) return anirakuProxyUrl;

    const referer = episodeInfo?.headers?.Referer;
    const encodedUrl = encodeURIComponent(firstSourceUrl);
    const refererParam = referer ? `&referer=${encodeURIComponent(referer)}` : "";
    return `/api/proxy?url=${encodedUrl}${refererParam}`;
  }, [episodeInfo]);

  const skipTimesRef = useRef<{
    introStart?: number;
    introEnd?: number;
    validIntro: boolean;
    outroStart?: number;
    outroEnd?: number;
    validOutro: boolean;
  }>({ validIntro: false, validOutro: false });

  useEffect(() => {
    if (!auth || !animeInfo.id || !serversData.episodeId) {
      // Reset refs if critical info is missing
      bookmarkIdRef.current = null;
      watchedRecordIdRef.current = null;
      watchHistoryIdsRef.current = [];
      hasMetMinWatchTimeRef.current = false;
      initialSeekTimeRef.current = null;
      return;
    }

    let isMounted = true; // Track mount status for async operations

    const fetchBookmarkAndWatchedId = async () => {
      const id = await createOrUpdateBookMark(
        animeInfo.id,
        animeInfo.title,
        animeInfo.image,
        "watching",
        false,
      );

      if (!isMounted || !id) {
        bookmarkIdRef.current = null; // Clear if failed or unmounted
        watchedRecordIdRef.current = null;
        watchHistoryIdsRef.current = [];
        initialSeekTimeRef.current = null;
        hasMetMinWatchTimeRef.current = false;
        return;
      }

      bookmarkIdRef.current = id;
      hasMetMinWatchTimeRef.current = false; // Reset min watch time check

      // Now find the specific watched record ID for THIS episode
      // Fetch again with expand (or use initial list if sufficient)
      try {
        const expandedBookmark = await pb.collection("bookmarks").getOne(id, {
          expand: "watchHistory",
        });

        if (!isMounted) return;

        const history = expandedBookmark.expand?.watchHistory as
          | any[]
          | undefined;
        const currentEpNo = parseInt(serversData.episodeNo);
        const existingWatched = history?.find(
          (watched: any) =>
            (currentEpNo && Number(watched.episodeNumber) === currentEpNo) ||
            (watched.episodeId && watched.episodeId === serversData.episodeId),
        );

        if (existingWatched) {
          watchedRecordIdRef.current = existingWatched.id;
          initialSeekTimeRef.current =
            typeof existingWatched.current === "number"
              ? existingWatched.current
              : null;
          hasMetMinWatchTimeRef.current =
            initialSeekTimeRef.current !== null &&
            initialSeekTimeRef.current >= WATCH_PROGRESS_MIN_WATCH_TIME;
        } else {
          watchedRecordIdRef.current = null; // Explicitly set to null
          initialSeekTimeRef.current = null; // Ensure it's null if no record
          hasMetMinWatchTimeRef.current = false;
        }
      } catch (e) {
        console.error("Error fetching bookmark watch history:", e);
        if (!isMounted) return;
        // Keep bookmarkId, but assume no watched record found
        watchedRecordIdRef.current = null;
        initialSeekTimeRef.current = null; // Ensure it's null if no record
        hasMetMinWatchTimeRef.current = false;
      }
    };

    fetchBookmarkAndWatchedId();

    return () => {
      isMounted = false; // Cleanup flag
      // Optional: Clear refs on unmount? Or rely on fetch logic?
      // bookmarkIdRef.current = null;
      // watchedRecordIdRef.current = null;
    };
  }, [
    auth,
    animeInfo.id,
    animeInfo.title,
    animeInfo.image,
    serversData.episodeId,
    createOrUpdateBookMark,
  ]);

  // --- Effect for Player Initialization and Cleanup ---
  useEffect(() => {
    // Wait for container ref and valid URI
    if (!artContainerRef.current || !uri) {
      // Clean up previous instances if URI becomes invalid or ref detach
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      if (artInstanceRef.current) {
        artInstanceRef.current.destroy(true);
        artInstanceRef.current = null;
      }
      return;
    }

    // Make sure start/end are valid numbers before creating range
    const introStart = episodeInfo?.intro?.start;
    const introEnd = episodeInfo?.intro?.end;
    skipTimesRef.current.validIntro =
      typeof introStart === "number" &&
      typeof introEnd === "number" &&
      introStart < introEnd;
    skipTimesRef.current.introStart = introStart;
    skipTimesRef.current.introEnd = introEnd;

    const outroStart = episodeInfo?.outro?.start;
    const outroEnd = episodeInfo?.outro?.end; // Use let for potential modification
    skipTimesRef.current.validOutro =
      typeof outroStart === "number" &&
      typeof outroEnd === "number" &&
      outroStart < outroEnd; // Adjust condition if needed
    skipTimesRef.current.outroStart = outroStart;
    skipTimesRef.current.outroEnd = outroEnd; // Store the raw value

    // The video URL is normalized to AnimeTeal's /api/proxy route before it
    // reaches ArtPlayer. Detect Aniraku from the original source instead of
    // inspecting that already-rewritten URL, or raw subtitle tracks skip the
    // Aniraku media proxy and lose its request handling.
    const usesAnirakuProxy = (() => {
      try {
        const sourceUrl = new URL(
          episodeInfo?.sources?.[0]?.url || "",
          ANIRAKU_API_BASE_URL,
        );
        const hostname = sourceUrl.hostname.toLowerCase();
        return (
          (hostname === "aniraku.tech" || hostname.endsWith(".aniraku.tech")) &&
          sourceUrl.pathname === "/api/v1/proxy"
        );
      } catch {
        return false;
      }
    })();
    const proxySubtitleUrl = (rawUrl: string) => {
      if (!rawUrl) return rawUrl;

      // Preserve opaque Aniraku links as absolute API URLs. Returning only
      // pathname + query would incorrectly send them to animeteal.vercel.app.
      const anirakuProxyUrl = normalizeAnirakuProxyUrl(rawUrl);
      if (anirakuProxyUrl) return anirakuProxyUrl;

      if (usesAnirakuProxy) {
        const params = new URLSearchParams({ url: rawUrl });
        const requestHeaders = episodeInfo.requestHeaders ?? episodeInfo.headers;
        if (requestHeaders && Object.keys(requestHeaders).length > 0) {
          params.set("headers", JSON.stringify(requestHeaders));
        }
        return `${ANIRAKU_API_BASE_URL}/api/v1/proxy?${params.toString()}`;
      }

      const referer = episodeInfo?.headers?.Referer;
      const refererParam = referer ? `&referer=${encodeURIComponent(referer)}` : "";
      return `/api/proxy?url=${encodeURIComponent(rawUrl)}${refererParam}`;
    };

    const getSubtitleType = (rawUrl: string) => {
      const extension = rawUrl.split("?")[0].split("#")[0].split(".").pop()?.toLowerCase();
      return extension === "srt" || extension === "ass" || extension === "vtt"
        ? extension
        : "vtt";
    };
    // Aniraku's proxy normalizes ASS/SRT/SSA to WebVTT server-side.
    // The browser must therefore always parse its proxied captions as VTT.
    const subtitleTypeForTrack = (rawUrl: string) =>
      usesAnirakuProxy ? "vtt" : getSubtitleType(rawUrl);

    const isEnglishTrack = (track: { lang?: string; label?: string }) =>
      /^(en|eng|english)(?:[-_].*)?$/i.test(track.lang || "") ||
      /english/i.test(track.label || "");

    const defaultTrack =
      episodeInfo?.subtitles?.find(isEnglishTrack) ||
      episodeInfo?.subtitles?.[0];

    const defaultTrackProxyUrl = defaultTrack
      ? proxySubtitleUrl(defaultTrack.url)
      : undefined;
    const hasSubtitleTracks = (episodeInfo?.subtitles ?? []).some(
      (track) => typeof track?.url === "string" && track.url.length > 0,
    );
    const shouldStartWithSubtitles =
      subOrDub === "sub" && Boolean(defaultTrackProxyUrl);

    const trackOptions: any = (episodeInfo?.subtitles ?? []).map((track) => ({
      default: track === defaultTrack,
      html: track.label || track.lang || "Subtitle",
      url: track.url,
      type: subtitleTypeForTrack(track.url),
    }));

    // Direct Subtitle Option based on subOrDub. Dub audio remains selectable
    // independently; captions can still be enabled manually when available.
    const subtitleConfig: Option["subtitle"] =
      subOrDub === "sub" && defaultTrack && defaultTrackProxyUrl
        ? {
            url: defaultTrackProxyUrl,
            type: subtitleTypeForTrack(defaultTrack.url),
            style: {
              color: "#FFFFFF",
              fontSize: "22px",
              textShadow: "2px 2px 4px rgba(0,0,0,0.8)",
            },
            encoding: "utf-8",
            escape: false,
          }
        : {};

    const seekBy = (seconds: number) => {
      const art = artInstanceRef.current;
      if (!art || !Number.isFinite(art.duration) || art.duration <= 0) return;
      art.seek = Math.max(0, Math.min(art.duration, art.currentTime + seconds));
    };

    const rewindControl = {
      name: "seek-back-10",
      index: 5,
      position: "left",
      html: `
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
          <path d="M9 5 4 9l5 4M4 9h9a7 7 0 1 1-6.4 4.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          <text x="12" y="16" text-anchor="middle" font-size="6.5" font-weight="700" fill="currentColor">10</text>
        </svg>`,
      tooltip: "Rewind 10 seconds",
      style: {
        width: "36px",
        height: "36px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
      },
      click: () => seekBy(-10),
    };

    const forwardControl = {
      name: "seek-forward-10",
      index: 6,
      position: "left",
      html: `
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
          <path d="m15 5 5 4-5 4m5-4h-9a7 7 0 1 0 6.4 4.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          <text x="12" y="16" text-anchor="middle" font-size="6.5" font-weight="700" fill="currentColor">10</text>
        </svg>`,
      tooltip: "Forward 10 seconds",
      style: {
        width: "36px",
        height: "36px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
      },
      click: () => seekBy(10),
    };

    const captionsControl = {
      name: "captions-toggle",
      index: 20,
      position: "right",
      html: `
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" stroke-width="1.7"/>
          <path d="M7 10.2c.5-.7 1.1-1 1.9-1 .7 0 1.3.2 1.8.7M7 13.3c.5.7 1.1 1 1.9 1 .7 0 1.3-.2 1.8-.7M13.5 10.2c.5-.7 1.1-1 1.9-1 .7 0 1.3.2 1.8.7M13.5 13.3c.5.7 1.1 1 1.9 1 .7 0 1.3-.2 1.8-.7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
        </svg>`,
      tooltip: hasSubtitleTracks ? "Toggle subtitles" : "No subtitles available",
      style: {
        width: "36px",
        height: "36px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
      },
      click: (controlItem: any) => {
        const art = artInstanceRef.current;
        if (!art) return;
        if (!hasSubtitleTracks || !defaultTrackProxyUrl) {
          art.notice.show = "No subtitle tracks are available for this source.";
          return;
        }

        const showSubtitles = !art.subtitle.show;
        if (showSubtitles && !art.subtitle.url) {
          art.subtitle.switch(defaultTrackProxyUrl, {
            type: subtitleTypeForTrack(defaultTrack!.url),
            name: defaultTrack!.label || defaultTrack!.lang || "Subtitle",
          });
        }
        art.subtitle.show = showSubtitles;
        if (controlItem?.style) {
          controlItem.style.color = showSubtitles ? "#22d3ee" : "";
        }
      },
    };

    const manualSkipControl = {
      name: "manual-skip", // Unique name
      position: "right", // Place near other controls
      html: `
                <div style="display: flex; align-items: center; gap: 4px; padding: 0 6px;">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>
                    <span class="art-skip-text">Skip</span>
                </div>
            `, // Icon + Text (use a class for text if needed)
      tooltip: "Skip", // Initial tooltip
      style: {
        display: "none", // Start hidden
        cursor: "pointer",
        borderRadius: "4px",
        marginRight: "10px", // Space from toggle
        padding: "3px 0", // Adjust padding for vertical centering
      },
      click: function(controlItem: any) {
        const art = artInstanceRef.current;
        if (!art) return;
        const { introEnd, outroStart, outroEnd, validIntro, validOutro } =
          skipTimesRef.current;
        const currentTime = art.currentTime;
        const duration = art.duration;
      saveLocalWatchProgress(currentTime);

        let seekTarget: number | null = null;
        const resolvedOutroEnd =
          validOutro && outroEnd === 0 && duration > 0 ? duration : outroEnd;

        if (
          validIntro &&
          typeof introEnd === "number" &&
          currentTime >= skipTimesRef.current.introStart! &&
          currentTime < introEnd
        ) {
          seekTarget = introEnd;
        } else if (
          validOutro &&
          typeof outroStart === "number" &&
          typeof resolvedOutroEnd === "number" &&
          currentTime >= outroStart &&
          currentTime < resolvedOutroEnd
        ) {
          // Seek slightly before end if target is duration
          seekTarget =
            resolvedOutroEnd === duration ? duration - 0.1 : resolvedOutroEnd;
        }

        if (typeof seekTarget === "number") {
          art.seek = Math.min(seekTarget, duration); // Seek
        }

        // Hide the button immediately after click
        if (controlItem.style) controlItem.style.display = "none";
      },
    };

    let currentHlsInstanceForCleanup: Hls | null = null;

    // Combine All Options
    const finalOptions: Option = {
      container: artContainerRef.current,
      url: uri,
      type: "m3u8", // Explicitly set type for HLS
      customType: {
        m3u8: (
          videoElement: HTMLMediaElement,
          url: string,
          artPlayerInstance: Artplayer,
        ) => {
          if (Hls.isSupported()) {
            // Destroy previous HLS instance if attached to this player
            if (hlsInstanceRef.current) {
              hlsInstanceRef.current.destroy();
            }
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              startFragPrefetch: true,
              startLevel: -1,
              capLevelToPlayerSize: true,
              maxBufferLength: 45,
              maxMaxBufferLength: 180,
              maxBufferSize: 80 * 1024 * 1024,
              backBufferLength: 30,
              maxBufferHole: 0.5,
            });
            hls.loadSource(url);
            hls.attachMedia(videoElement);
            hls.on(Hls.Events.ERROR, (event, data) => {
              if (data.fatal) {
                console.error("Fatal HLS error encountered:", data);
                if (onError) onError();
              }
            });
            hlsInstanceRef.current = hls; // Store ref
            currentHlsInstanceForCleanup = hls; // Store for cleanup
            // Make sure HLS instance is destroyed when ArtPlayer instance is destroyed
            artPlayerInstance.on("destroy", () => {
              if (hlsInstanceRef.current === hls) {
                hls.destroy();
                hlsInstanceRef.current = null;
                currentHlsInstanceForCleanup = null;
              }
            });
          } else if (
            videoElement.canPlayType("application/vnd.apple.mpegurl")
          ) {
            videoElement.src = url; // Fallback for Safari native HLS
          } else {
            artPlayerInstance.notice.show =
              "HLS playback is not supported on your browser.";
          }
        },
      },
      plugins: [
        artplayerPluginHlsControl({
          // Configure HLS controls
          quality: {
            control: true,
            setting: true,
            getName: (level: { height?: number; bitrate?: number }) =>
              level.height ? `${level.height}P` : "Auto", // Type level
            title: "Quality",
            auto: "Auto",
          },
          audio: {
            control: true,
            setting: true,
            getName: (track: { name?: string }) => track.name ?? "Unknown", // Type track
            title: "Audio",
            auto: "Auto",
          },
        }),
        artplayerPluginAmbilight({
          // Configure Ambilight
          blur: "30", // Use numbers
          opacity: 0.8,
          frequency: 10,
          duration: 0.3,
          zIndex: -1,
        }),
      ],
      settings: [
        // Configure settings panel items
        {
          width: 250,
          html: "Subtitle",
          tooltip: "Subtitle",
          selector: [
            {
              html: "Display",
              tooltip: shouldStartWithSubtitles ? "Hide" : "Show",
              switch: shouldStartWithSubtitles,
              onSwitch: function(item) {
                const showSubtitle = !item.switch;
                if (showSubtitle && (!hasSubtitleTracks || !defaultTrackProxyUrl)) {
                  art.notice.show = "No subtitle tracks are available for this source.";
                  item.tooltip = "Show";
                  return false;
                }
                art.subtitle.show = showSubtitle;
                item.tooltip = showSubtitle ? "Hide" : "Show";
                return showSubtitle;
              },
            },
            ...trackOptions, // Add subtitle track choices
          ],
          onSelect: function(item: any) {
            if (item.url && typeof item.url === "string") {
              const proxiedUrl = proxySubtitleUrl(item.url);
              art.subtitle.switch(proxiedUrl, {
                type: item.type || subtitleTypeForTrack(item.url),
                name: item.html,
              });
              art.subtitle.show = true;
              return item.html ?? "Subtitle";
            }
            return item.html ?? "Subtitle";
          },
        },
      ],
      controls: [rewindControl, forwardControl, manualSkipControl, captionsControl],
      highlight: [
        ...generateHighlights(
          episodeInfo?.intro?.start,
          episodeInfo?.intro?.end,
          "Intro",
        ),
        ...generateHighlights(
          episodeInfo?.outro?.start,
          episodeInfo?.outro?.end,
          "Outro",
        ),
      ],
      poster: animeInfo.image,
      volume: 0.8,
      isLive: false,
      muted: false,
      autoplay: true,
      autoOrientation: true,
      pip: true,
      autoSize: false,
      autoMini: false,
      screenshot: true,
      setting: true,
      loop: false,
      flip: false,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      subtitleOffset: true,
      miniProgressBar: false,
      mutex: true,
      backdrop: true,
      playsInline: true,
      autoPlayback: true,
      airplay: true,
      theme: "#F5316F",
      moreVideoAttr: { crossOrigin: "anonymous" },
      subtitle: subtitleConfig,
      icons: {
        loading: `<img width="60" height="60" src="${loadingImage.src}">`,
      },
    };

    // --- Initialize ArtPlayer ---
    const art = new Artplayer(finalOptions);
    artInstanceRef.current = art;
    // Publish the current episode to the browser Media Session API.
    // Android Chrome can surface this as lock-screen / notification media controls.
    const mediaSession =
      typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    const video = art.video;
    video.preload = "auto";
    video.autoplay = true;

    const setMediaSessionPosition = (force = false) => {
      if (!mediaSession) return;
      const duration = art.duration;
      const now = Date.now();
      if (!force && now - lastMediaSessionPositionUpdateRef.current < 1000) return;
      if (!Number.isFinite(duration) || duration <= 0) return;

      try {
        mediaSession.setPositionState({
          duration,
          playbackRate: video.playbackRate || 1,
          position: Math.max(0, Math.min(art.currentTime, duration)),
        });
        lastMediaSessionPositionUpdateRef.current = now;
      } catch {
        // Some browsers reject position updates until media metadata is ready.
      }
    };

    const updateMediaPlaybackState = () => {
      if (!mediaSession) return;
      mediaSession.playbackState = video.ended
        ? "none"
        : video.paused
          ? "paused"
          : "playing";
      setMediaSessionPosition(true);
    };

    if (mediaSession) {
      if (typeof MediaMetadata !== "undefined") {
        mediaSession.metadata = new MediaMetadata({
          title: animeInfo.title + " · Episode " + serversData.episodeNo,
          artist: "AnimeTeal",
          album: animeInfo.title,
          artwork: [
            {
              src: animeInfo.image || "/icon-192x192.png",
              sizes: "512x512",
            },
          ],
        });
      }
      mediaSession.playbackState = "paused";

      try {
        mediaSession.setActionHandler("play", () => { void art.play(); });
        mediaSession.setActionHandler("pause", () => art.pause());
        mediaSession.setActionHandler("stop", () => {
          art.pause();
          art.seek = 0;
          if (mediaSession) mediaSession.playbackState = "none";
        });
        mediaSession.setActionHandler("seekbackward", (details) => {
          const offset = details.seekOffset ?? 10;
          art.seek = Math.max(0, art.currentTime - offset);
          setMediaSessionPosition(true);
        });
        mediaSession.setActionHandler("seekforward", (details) => {
          const offset = details.seekOffset ?? 10;
          art.seek = Math.min(art.duration || art.currentTime + offset, art.currentTime + offset);
          setMediaSessionPosition(true);
        });
        mediaSession.setActionHandler("seekto", (details) => {
          if (typeof details.seekTime === "number" && Number.isFinite(details.seekTime)) {
            art.seek = Math.max(0, Math.min(details.seekTime, art.duration || details.seekTime));
            setMediaSessionPosition(true);
          }
        });
      } catch {
        // A browser may not support every optional media action.
      }
    }

    const handleMediaSessionPlay = () => updateMediaPlaybackState();
    const handleMediaSessionPause = () => updateMediaPlaybackState();
    const handleMediaSessionTimeUpdate = () => setMediaSessionPosition();
    const handleMediaSessionSeeked = () => setMediaSessionPosition(true);
    const handleMediaSessionEnded = () => {
      if (mediaSession) mediaSession.playbackState = "none";
    };

    video.addEventListener("play", handleMediaSessionPlay);
    video.addEventListener("pause", handleMediaSessionPause);
    video.addEventListener("timeupdate", handleMediaSessionTimeUpdate);
    video.addEventListener("seeked", handleMediaSessionSeeked);
    video.addEventListener("loadedmetadata", handleMediaSessionSeeked);
    video.addEventListener("ratechange", handleMediaSessionSeeked);
    video.addEventListener("ended", handleMediaSessionEnded);

    const saveLocalWatchProgress = (currentTime: number) => {
      if (typeof window === "undefined" || currentTime < WATCH_PROGRESS_MIN_WATCH_TIME) return;

      const now = Date.now();
      if (now - lastLocalWatchWriteRef.current < WATCH_PROGRESS_UPDATE_INTERVAL) return;

      const episodeNumber = String(Number.parseInt(serversData.episodeNo, 10) || 1);
      try {
        const stored = localStorage.getItem("watched");
        const history = stored ? JSON.parse(stored) : [];
        const entries = Array.isArray(history) ? history : [];
        const existingIndex = entries.findIndex(
          (item: any) => item?.anime?.id === animeInfo.id,
        );

        const entry = existingIndex >= 0
          ? entries[existingIndex]
          : { anime: { id: animeInfo.id, title: animeInfo.title, poster: animeInfo.image }, episodes: [] };

        const episodes = Array.isArray(entry.episodes) ? entry.episodes.map(String) : [];
        const previousIndex = episodes.indexOf(episodeNumber);
        if (previousIndex >= 0) episodes.splice(previousIndex, 1);
        episodes.push(episodeNumber);
        entry.anime = { id: animeInfo.id, title: animeInfo.title, poster: animeInfo.image };
        entry.episodes = episodes;

        if (existingIndex >= 0) entries.splice(existingIndex, 1);
        entries.push(entry);
        localStorage.setItem("watched", JSON.stringify(entries));
        window.dispatchEvent(new Event("animeteal:watch-history-updated"));
        lastLocalWatchWriteRef.current = now;
      } catch (error) {
        console.warn("Could not save local watch history:", error);
      }
    };

    // Capture the displayed frame as a local episode thumbnail. The image stays
    // in this browser/device and is never uploaded to AnimeTeal servers.
    const captureEpisodeThumbnail = (force = false) => {
      const videoElement = video as HTMLVideoElement;
      const episodeNumber = Number.parseInt(serversData.episodeNo, 10) || 1;
      const currentTime = Number.isFinite(videoElement.currentTime)
        ? videoElement.currentTime
        : art.currentTime;
      if (!animeInfo.id || currentTime < WATCH_PROGRESS_MIN_WATCH_TIME || videoElement.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !videoElement.videoWidth || !videoElement.videoHeight) return;

      const key = animeInfo.id + ":" + episodeNumber;
      const now = Date.now();
      const lastCapture = lastThumbnailCaptureRef.current;
      if (lastCapture.key === key && Math.abs(lastCapture.time - currentTime) < 1 && now - lastCapture.savedAt < 10000) return;
      if (!force && lastCapture.key === key && now - lastCapture.savedAt < 60000) return;

      const scale = Math.min(1, 640 / videoElement.videoWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(videoElement.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(videoElement.videoHeight * scale));
      const context = canvas.getContext("2d");
      if (!context || (thumbnailCapturePendingRef.current > 0 && !force)) return;
      thumbnailCapturePendingRef.current += 1;
      try {
        context.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
      } catch {
        thumbnailCapturePendingRef.current = Math.max(0, thumbnailCapturePendingRef.current - 1);
        // Some third-party streams do not permit canvas frame extraction.
        return;
      }

      try {
        canvas.toBlob((blob) => {
          thumbnailCapturePendingRef.current = Math.max(0, thumbnailCapturePendingRef.current - 1);
          if (!blob || blob.size === 0) return;
          lastThumbnailCaptureRef.current = { key, time: currentTime, savedAt: Date.now() };
          void saveEpisodeThumbnail(animeInfo.id, episodeNumber, blob, currentTime).catch((error) => {
            console.warn("Could not save local episode thumbnail:", error);
          });
        }, "image/webp", 0.78);
      } catch {
        thumbnailCapturePendingRef.current = Math.max(0, thumbnailCapturePendingRef.current - 1);
        // A tainted canvas can throw when the browser tries to encode it.
      }
    };
    // --- Skip Logic Handler ---
    const handleTimeUpdate = () => {
      const art = artInstanceRef.current;
      if (!art || art.loading.show) return;

      const currentTime = art.currentTime;
      const duration = art.duration;
      captureEpisodeThumbnail();
      const {
        introStart,
        introEnd,
        validIntro,
        outroStart,
        outroEnd,
        validOutro,
      } = skipTimesRef.current; // Use ref

      const resolvedOutroEnd =
        validOutro && outroEnd === 0 && duration > 0 ? duration : outroEnd;
      const inIntro =
        validIntro &&
        typeof introStart === "number" &&
        typeof introEnd === "number" &&
        currentTime >= introStart &&
        currentTime < introEnd;
      const inOutro =
        validOutro &&
        typeof outroStart === "number" &&
        typeof resolvedOutroEnd === "number" &&
        currentTime >= outroStart &&
        currentTime < resolvedOutroEnd;

      // Get the manual skip control instance *once* per update
      const manualSkip = art.controls["manual-skip"]; // Access by name

      if (isAutoSkipEnabled) {
        // Auto Skip Logic
        if (manualSkip?.style?.display !== "none") {
          // Ensure manual button is hidden
          if (manualSkip?.style) manualSkip.style.display = "none";
        }
        if (inIntro && typeof introEnd === "number") {
          art.seek = introEnd;
        } else if (inOutro && typeof resolvedOutroEnd === "number") {
          const seekTarget =
            resolvedOutroEnd === duration ? duration - 0.1 : resolvedOutroEnd;
          art.seek = Math.min(seekTarget, duration);
        }
      } else {
        // Manual Skip Button Logic
        if (!manualSkip) return; // Guard if control not found

        if (inIntro || inOutro) {
          // Show the button
          if (manualSkip.style?.display === "none") {
            if (manualSkip.style) manualSkip.style.display = "inline-flex";
          }
          // Update text/tooltip
          const skipText = inIntro ? "Intro" : "Outro";
          // Update HTML text if needed (more complex, might need querySelector)
          const textElement = manualSkip.querySelector(".art-skip-text");
          if (textElement && textElement.textContent !== `Skip ${skipText}`) {
            textElement.textContent = `Skip ${skipText}`;
          }
        } else {
          // Hide the button
          if (manualSkip.style?.display !== "none") {
            if (manualSkip.style) manualSkip.style.display = "none";
          }
        }
      }

      // --- Watch Progress Tracking ---
      // 1. Check if minimum watch time is met to potentially create record
      if (
        !hasMetMinWatchTimeRef.current &&
        currentTime >= WATCH_PROGRESS_MIN_WATCH_TIME
      ) {
        console.log("Minimum watch time met.");
        hasMetMinWatchTimeRef.current = true;
        // Immediately sync progress if min time just met and no record exists
        if (!watchedRecordIdRef.current) {
          console.log("Triggering initial sync after min watch time.");
          syncWatchProgress(
            bookmarkIdRef.current,
            null, // Force creation attempt
            {
              episodeId: serversData.episodeId,
              episodeNumber: parseInt(serversData.episodeNo),
              current: currentTime,
              duration: duration,
            },
          ).then((newId) => {
            if (newId) {
              watchedRecordIdRef.current = newId;
              watchHistoryIdsRef.current.push(newId);
            }
          });
          lastUpdateTimeRef.current = Date.now(); // Prevent immediate throttled update
        }
      }

      // 2. Throttle updates if playing and min time met OR record already exists
      if (
        (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current) &&
        Date.now() - lastUpdateTimeRef.current > WATCH_PROGRESS_UPDATE_INTERVAL
      ) {
        // Call sync directly now, timer approach less reliable with state/refs
        // console.log("Updating progress via interval check")
        syncWatchProgress(bookmarkIdRef.current, watchedRecordIdRef.current, {
          episodeId: serversData.episodeId,
          episodeNumber: parseInt(serversData.episodeNo),
          current: currentTime,
          duration: duration,
        }).then((id) => {
          if (id) watchedRecordIdRef.current = id; // Update ref just in case
        });
        lastUpdateTimeRef.current = Date.now(); // Reset timer
      }
    };

    // --- Event Listeners ---
    art.on("ready", () => {
      console.log("ArtPlayer ready. Duration:", art.duration);
      void video.play().catch(() => {
        art.notice.show = "Autoplay was blocked by your browser. Press Play to start.";
      });
      // Adjust subtitle size initially
      art.subtitle.style({
        fontSize: art.height * 0.04 + "px", // Adjust multiplier as needed
      });
      // --- SEEK TO LAST POSITION ---
      const seekTime = initialSeekTimeRef.current;
      // Check if seekTime is a valid number, greater than 0,
      // and less than the duration (minus a small buffer like 5s to avoid seeking to the very end)
      if (
        seekTime !== null &&
        seekTime > 0 &&
        art.duration > 0 &&
        seekTime < art.duration - 5
      ) {
        console.log(`Player ready, seeking to initial timestamp: ${seekTime}`);
        // Optional: Add a very small delay for HLS stability if needed
        setTimeout(() => {
          if (artInstanceRef.current) {
            // Check if instance still exists
            artInstanceRef.current.seek = seekTime;
          }
        }, 100);
        initialSeekTimeRef.current = null;
      } else {
        console.log(
          "Player ready, not seeking (no valid initial time found or near end).",
        );
        initialSeekTimeRef.current = null; // Clear ref even if not seeking
      }
    });

    art.on("resize", () => {
      if (!artInstanceRef.current) return; // Guard against destroyed instance
      // Clamp font size between reasonable min/max values
      const newSize = Math.max(
        14,
        Math.min(32, artInstanceRef.current.height * 0.04),
      );
      artInstanceRef.current.subtitle.style({ fontSize: `${newSize}px` });
    });

    art.on("error", (error, reconnectTime) => {
      console.error(
        "ArtPlayer Error:",
        error,
        "Reconnect attempt:",
        reconnectTime,
      );
      if (onError) onError();
    });

    art.on("video:timeupdate", handleTimeUpdate);

    const handleInteractionUpdate = () => {
      const art = artInstanceRef.current;
      if (!art || !art.duration || art.duration <= 0) return;
      saveLocalWatchProgress(art.currentTime);
      // Only update if min time met or record exists
      if (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current) {
        console.log("Syncing progress on pause/seek.");
        // Clear any pending throttled update
        if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
        syncWatchProgress(bookmarkIdRef.current, watchedRecordIdRef.current, {
          episodeId: serversData.episodeId,
          episodeNumber: parseInt(serversData.episodeNo),
          current: art.currentTime,
          duration: art.duration,
        }).then((id) => {
          if (id) watchedRecordIdRef.current = id;
        });
        lastUpdateTimeRef.current = Date.now();
      }
    };
    art.on("video:pause", handleInteractionUpdate);
    art.on("video:seeked", handleInteractionUpdate);
    const handleThumbnailPause = () => captureEpisodeThumbnail(true);
    video.addEventListener("pause", handleThumbnailPause);

    // --- Callback for Parent ---
    if (getInstance && typeof getInstance === "function") {
      getInstance(art);
    }

    // --- Cleanup Function ---
    return () => {
      console.log(
        "Running cleanup for ArtPlayer instance:",
        artInstanceRef.current?.id,
      );

      const art = artInstanceRef.current; // Get instance ref
      const hls = hlsInstanceRef.current; // Get HLS ref

      if (art && art.duration > 0) captureEpisodeThumbnail(true);

      if (hls) {
        console.log("Cleanup: Detaching HLS media");
        // Although hls.destroy() calls detachMedia, being explicit can sometimes help timing
        if (hls.media) {
          hls.detachMedia();
        }
        console.log("Cleanup: Destroying HLS instance.");
        hls.destroy();
        hlsInstanceRef.current = null;
      }

      if (art && art.duration > 0) saveLocalWatchProgress(art.currentTime);

      if (
        art &&
        art.duration > 0 &&
        (hasMetMinWatchTimeRef.current || watchedRecordIdRef.current)
      ) {
        console.log("Syncing final progress on unmount.");
        // Use current values directly
        syncWatchProgress(bookmarkIdRef.current, watchedRecordIdRef.current, {
          episodeId: serversData.episodeId,
          episodeNumber: parseInt(serversData.episodeNo),
          current: art.currentTime,
          duration: art.duration,
        }); // Don't need to wait for promise here
      }

      // Clear throttle timer
      if (updateTimerRef.current) {
        clearTimeout(updateTimerRef.current);
        updateTimerRef.current = null;
      }

      if (art) {
        console.log("Cleanup: Destroying ArtPlayer instance.");
        art.off("video:pause", handleInteractionUpdate);
        art.off("video:seeked", handleInteractionUpdate);
        art.off("video:timeupdate", handleTimeUpdate);

        video.removeEventListener("play", handleMediaSessionPlay);
        video.removeEventListener("pause", handleMediaSessionPause);
        video.removeEventListener("timeupdate", handleMediaSessionTimeUpdate);
        video.removeEventListener("seeked", handleMediaSessionSeeked);
        video.removeEventListener("loadedmetadata", handleMediaSessionSeeked);
        video.removeEventListener("ratechange", handleMediaSessionSeeked);
        video.removeEventListener("ended", handleMediaSessionEnded);
        video.removeEventListener("pause", handleThumbnailPause);
        if (mediaSession) {
          mediaSession.playbackState = "none";
          mediaSession.metadata = null;
          try {
            mediaSession.setActionHandler("play", null);
            mediaSession.setActionHandler("pause", null);
            mediaSession.setActionHandler("stop", null);
            mediaSession.setActionHandler("seekbackward", null);
            mediaSession.setActionHandler("seekforward", null);
            mediaSession.setActionHandler("seekto", null);
          } catch {
            // Ignore unsupported media action cleanup.
          }
        }
        console.log("Cleanup: Pausing player");
        art.pause(); // Explicitly pause

        if (art.video) {
          console.log("Cleanup: Removing video src and loading");
          art.video.removeAttribute("src"); // Remove source
          art.video.load(); // Force reload/reset state
        }

        if (currentHlsInstanceForCleanup) {
          console.log(
            "Cleanup: Destroying HLS instance specifically for ArtPlayer:",
            art.id,
          );
          currentHlsInstanceForCleanup.destroy();
          // If the global hlsInstanceRef still points to this one, nullify it.
          if (hlsInstanceRef.current === currentHlsInstanceForCleanup) {
            hlsInstanceRef.current = null;
          }
          currentHlsInstanceForCleanup = null; // Clear the closure variable
        } else if (hlsInstanceRef.current) {
          // Fallback: if currentHlsInstanceForCleanup wasn't set but global one exists,
          // it *might* be the one. This is less ideal but a safeguard.
          // The art.on('destroy') for HLS should have ideally handled this.
          console.warn(
            "Cleanup: currentHlsInstanceForCleanup was null, attempting to destroy hlsInstanceRef.current for ArtPlayer:",
            art.id,
          );
          hlsInstanceRef.current.destroy();
          hlsInstanceRef.current = null;
        }

        art.destroy(true);
        if (artInstanceRef.current === art) {
          artInstanceRef.current = null;
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, episodeInfo, animeInfo, subOrDub, getInstance, autoSkip]);

  // --- Render ---
  return (
    <div
      className={cn(
        "relative w-full h-auto aspect-video  min-h-[20vh] sm:min-h-[30vh] md:min-h-[40vh] lg:min-h-[60vh] max-h-[500px] lg:max-h-[calc(100vh-150px)] bg-black overflow-hidden", // Added relative and overflow-hidden
        rest.className ?? "",
      )}
    >
      <div ref={artContainerRef} className="w-full h-full">
        {!uri && (
          <div
            className="w-full h-full flex items-center justify-center bg-cover bg-center"
            style={{ backgroundImage: `url(${animeInfo.image})` }}
          >
            <Image
              width="60"
              height="60"
              src={loadingImage.src}
              alt="Loading..."
            />
          </div>
        )}
      </div>
    </div>
  );
}

export { AnimeTealPlayer };
export default AnimeTealPlayer;
