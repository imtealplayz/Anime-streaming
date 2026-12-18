"use client";

import React, { useEffect, useState } from "react";
import { useAnimeStore } from "@/store/anime-store";
import dynamic from "next/dynamic";

const AnimeTealPlayer = dynamic(() => import("@/components/animeteal-player"), {
  ssr: false,
});
import { useGetEpisodeData } from "@/query/get-episode-data";
import { Captions, Mic, AlertCircle, Tv, ChevronLeft, ChevronRight } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "sonner";

import { useGetAllEpisodes } from "@/query/get-all-episodes";

import type { IEpisodeSource } from "@/types/episodes";
import { useGetSourceAvailable } from "@/query/get-source-available";

type FallbackLanguagePool = {
  episodeData: IEpisodeSource;
  provider: string;
};

type FallbackLanguagePools = {
  sub: FallbackLanguagePool | null;
  dub: FallbackLanguagePool | null;
};

const VideoPlayerSection = () => {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const animeIdParam = searchParams.get("anime") || "";
  const epParam = searchParams.get("ep");
  const episodeIdParam = searchParams.get("episode") || "";
  const { selectedEpisode, setSelectedEpisode, anime } = useAnimeStore();

  const { data: isSourceAvailable } = useGetSourceAvailable();
  const { data: allEpisodesData } = useGetAllEpisodes(animeIdParam);

  // Match episode number from ?ep= parameter if present
  const targetEpByNumber = epParam && allEpisodesData?.episodes
    ? allEpisodesData.episodes.find((e) => e.number === Number(epParam))
    : null;

  // Resolve active episode ID prioritizing ?ep= parameter
  const activeEpisodeId =
    targetEpByNumber?.episodeId ||
    episodeIdParam ||
    selectedEpisode ||
    allEpisodesData?.episodes?.[0]?.episodeId ||
    "";

  // Sync selectedEpisode in store with ?ep= parameter if provided
  useEffect(() => {
    if (targetEpByNumber?.episodeId && selectedEpisode !== targetEpByNumber.episodeId) {
      setSelectedEpisode(targetEpByNumber.episodeId);
    }
  }, [targetEpByNumber?.episodeId, selectedEpisode, setSelectedEpisode]);

  const isPrimaryDisabled = isSourceAvailable === false;

  const [useFallback, setUseFallback] = useState<boolean>(false);

  const { data: episodeData, isLoading: isLoadingData } =
    useGetEpisodeData(activeEpisodeId, !isPrimaryDisabled && !useFallback);

  const isFallbackActive =
    isSourceAvailable === false ||
    useFallback ||
    (!isLoadingData && (!episodeData || !episodeData.sources?.length));

  const [autoSkip, setAutoSkip] = useState<boolean>(true);
  const [preferredCategory, setPreferredCategory] = useState<"sub" | "dub">("sub");
  const [languagePreferenceReady, setLanguagePreferenceReady] = useState(false);
  const [languageNotice, setLanguageNotice] = useState("");

  const [anirakuFallbackPools, setAnirakuFallbackPools] =
    useState<FallbackLanguagePools>({ sub: null, dub: null });
  const [anirakuFallbackLoading, setAnirakuFallbackLoading] = useState(false);
  const [anirakuFallbackError, setAnirakuFallbackError] = useState("");
  const [anirakuRetryKey, setAnirakuRetryKey] = useState(0);
  const [anirakuAutoRefreshAttempted, setAnirakuAutoRefreshAttempted] = useState(false);

  useEffect(() => {
    setUseFallback(false);
    setAnirakuFallbackPools({ sub: null, dub: null });
    setAnirakuFallbackError("");
    setAnirakuRetryKey(0);
    setAnirakuAutoRefreshAttempted(false);
  }, [activeEpisodeId]);

  useEffect(() => {
    const storedSkip = localStorage.getItem("autoSkip");
    if (storedSkip !== null) setAutoSkip(storedSkip === "true");

    const storedCategory = localStorage.getItem("preferredCategory");
    if (storedCategory === "sub" || storedCategory === "dub") {
      setPreferredCategory(storedCategory);
    }
    setLanguagePreferenceReady(true);
  }, []);

  function onHandleAutoSkipChange(value: boolean) {
    setAutoSkip(value);
    localStorage.setItem("autoSkip", JSON.stringify(value));
  }

  // Extract dynamic providers from EpisodeResponse
  const rawProviders = allEpisodesData?.rawResponse?.providers || {};
  const providerNames = Object.keys(rawProviders);

  // Extract current episode number from activeEpisodeId
  const episodeList = allEpisodesData?.episodes ?? [];
  const currentEpNumber =
    episodeList.find((e) => e.episodeId === activeEpisodeId)?.number ||
    (epParam ? Number(epParam) : 1);
  useEffect(() => {
    setLanguageNotice("");
  }, [currentEpNumber]);

  const currentEpisodeIndex = episodeList.findIndex((episode) => episode.number === currentEpNumber);
  const previousEpisode = currentEpisodeIndex > 0 ? episodeList[currentEpisodeIndex - 1] : undefined;
  const nextEpisode = currentEpisodeIndex >= 0 ? episodeList[currentEpisodeIndex + 1] : undefined;

  const navigateToEpisode = (targetEpisode?: (typeof episodeList)[number]) => {
    if (!targetEpisode || !pathname) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set("anime", animeIdParam);
    params.set("ep", String(targetEpisode.number));
    params.set("episode", targetEpisode.episodeId);
    router.push(pathname + "?" + params.toString(), { scroll: false });
  };

  const episodeNavigation = (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-900/75 p-3">
      <Button size="sm" variant="outline" disabled={!previousEpisode} onClick={() => navigateToEpisode(previousEpisode)} className="border-slate-700 bg-slate-800/80 text-gray-200 hover:bg-slate-700 disabled:opacity-40">
        <ChevronLeft className="mr-1 h-4 w-4" /> Previous Episode
      </Button>
      <span className="text-xs font-semibold text-slate-400">Episode {currentEpNumber}{episodeList.length ? " / " + episodeList.length : ""}</span>
      <Button size="sm" variant="outline" disabled={!nextEpisode} onClick={() => navigateToEpisode(nextEpisode)} className="border-slate-700 bg-slate-800/80 text-gray-200 hover:bg-slate-700 disabled:opacity-40">
        Next Episode <ChevronRight className="ml-1 h-4 w-4" />
      </Button>
    </div>
  );

  // In fallback mode, language availability comes from Aniraku's actual
  // per-language server discovery, not the legacy provider metadata.
  const hasSub = isFallbackActive
    ? Boolean(anirakuFallbackPools.sub)
    : providerNames.some((p) =>
        (rawProviders[p]?.episodes?.sub || []).some((ep: any) => ep.number === currentEpNumber),
      );
  const hasDub = isFallbackActive
    ? Boolean(anirakuFallbackPools.dub)
    : providerNames.some((p) =>
        (rawProviders[p]?.episodes?.dub || []).some((ep: any) => ep.number === currentEpNumber),
      );

  const unavailableLanguageMessage = (category: "sub" | "dub") =>
    `${category.toUpperCase()} isn't available for Episode ${currentEpNumber}.`;

  const handleCategoryChange = (cat: "sub" | "dub") => {
    if (isFallbackActive) {
      if (!anirakuFallbackPools[cat]) {
        const message = unavailableLanguageMessage(cat);
        setLanguageNotice(message);
        toast.warning(message);
        return;
      }
      setLanguageNotice("");
      setPreferredCategory(cat);
      localStorage.setItem("preferredCategory", cat);
      return;
    }

    const targetEpisode = providerNames
      .flatMap((pName) => rawProviders[pName]?.episodes?.[cat] || [])
      .find((episode: any) => episode.number === currentEpNumber && episode.id);

    if (!targetEpisode?.id) {
      const message = unavailableLanguageMessage(cat);
      setLanguageNotice(message);
      toast.warning(message);
      return;
    }

    setLanguageNotice("");
    setPreferredCategory(cat);
    localStorage.setItem("preferredCategory", cat);
    setSelectedEpisode(targetEpisode.id);
  };

  // Synchronize activeEpisodeId category with preferredCategory ("sub" or "dub")
  useEffect(() => {
    if (!languagePreferenceReady || isFallbackActive || !providerNames.length || !allEpisodesData?.rawResponse?.providers) return;

    const cleanParts = activeEpisodeId.replace(/^\//, "").split("/");
    const activeCat = cleanParts[3] === "dub" ? "dub" : "sub";

    // Only switch to a language when that exact episode exists for it.
    if (activeCat === preferredCategory) {
      return;
    }

    const preferredEpisode = providerNames
      .flatMap((pName) => rawProviders[pName]?.episodes?.[preferredCategory] || [])
      .find((episode: any) => episode.number === currentEpNumber && episode.id);

    if (preferredEpisode?.id) {
      setSelectedEpisode(preferredEpisode.id);
      return;
    }

    const otherCategory = preferredCategory === "sub" ? "dub" : "sub";
    const otherEpisode = providerNames
      .flatMap((pName) => rawProviders[pName]?.episodes?.[otherCategory] || [])
      .find((episode: any) => episode.number === currentEpNumber && episode.id);

    if (otherEpisode?.id) {
      const message = `${preferredCategory.toUpperCase()} isn't available for Episode ${currentEpNumber}. Switching to ${otherCategory.toUpperCase()}.`;
      setLanguageNotice(message);
      toast.warning(message, { duration: 5000 });
      setPreferredCategory(otherCategory);
      localStorage.setItem("preferredCategory", otherCategory);
      setSelectedEpisode(otherEpisode.id);
    } else {
      setLanguageNotice(unavailableLanguageMessage(preferredCategory));
    }
  }, [
    currentEpNumber,
    preferredCategory,
    providerNames,
    rawProviders,
    activeEpisodeId,
    setSelectedEpisode,
    allEpisodesData,
    isFallbackActive,
    languagePreferenceReady,
  ]);

  const handleProviderSelect = (pName: string, category: "sub" | "dub") => {
    const targetEpisode = (rawProviders[pName]?.episodes?.[category] || [])
      .find((episode: any) => episode.number === currentEpNumber && episode.id);

    if (!targetEpisode?.id) {
      const message = `${category.toUpperCase()} isn't available from ${pName} for Episode ${currentEpNumber}.`;
      setLanguageNotice(message);
      toast.warning(message);
      return;
    }

    setLanguageNotice("");
    setPreferredCategory(category);
    localStorage.setItem("preferredCategory", category);
    setSelectedEpisode(targetEpisode.id);
  };

  // Cleanly extract active provider and category regardless of leading slash e.g. "watch/kiwi/178005/sub/slug"
  const cleanParts = activeEpisodeId.replace(/^\//, "").split("/");
  const currentProviderName = cleanParts[1] || providerNames[0] || "kiwi";
  const activeCategory = isFallbackActive
    ? preferredCategory
    : cleanParts[3] === "dub"
      ? "dub"
      : preferredCategory;

  const activeFallbackPool = anirakuFallbackPools[activeCategory];
  const anirakuFallbackData = activeFallbackPool?.episodeData ?? null;
  const anirakuFallbackProvider = activeFallbackPool?.provider ?? "Aniraku";

  useEffect(() => {
    if (!isFallbackActive) {
      setAnirakuFallbackPools({ sub: null, dub: null });
      setAnirakuFallbackError("");
      setAnirakuFallbackLoading(false);
      return;
    }
    if (!languagePreferenceReady) return;

    const animeId = Number(animeIdParam);
    const episode = Number(currentEpNumber);
    if (!Number.isInteger(animeId) || animeId <= 0 || !Number.isInteger(episode) || episode <= 0) {
      setAnirakuFallbackPools({ sub: null, dub: null });
      setAnirakuFallbackLoading(false);
      setAnirakuFallbackError("This episode is missing a valid AniList ID or episode number.");
      return;
    }

    const controller = new AbortController();
    let isCurrent = true;
    setAnirakuFallbackPools({ sub: null, dub: null });
    setAnirakuFallbackError("");
    setAnirakuFallbackLoading(true);

    const discoverLanguage = async (lang: "sub" | "dub") => {
      try {
        const params = new URLSearchParams({
          animeId: String(animeId),
          episode: String(episode),
          lang,
          refresh: anirakuRetryKey > 0 ? "1" : "0",
        });
        const response = await fetch("/api/aniraku/servers?" + params.toString(), {
          method: "GET",
          cache: "no-store",
          signal: controller.signal,
        });

        const rawBody = await response.text();
        let payload: any;
        try {
          payload = JSON.parse(rawBody);
        } catch {
          throw new Error(`Aniraku returned a non-JSON response for ${lang.toUpperCase()}.`);
        }

        if (!response.ok) {
          throw new Error(
            payload?.error ||
              `${lang.toUpperCase()} source discovery returned HTTP ${response.status}.`,
          );
        }
        if (!Array.isArray(payload)) {
          throw new Error(`Aniraku returned an invalid ${lang.toUpperCase()} server list.`);
        }

        const candidates = payload.flatMap((server: any) =>
          (Array.isArray(server?.sources) ? server.sources : []).map((source: any) => ({
            server,
            source,
          })),
        );

        const playableCandidates = candidates.filter(({ source }: any) => {
          const type = String(source?.type || "").toLowerCase();
          const verdict = String(source?.verification || "").toLowerCase();
          return (
            typeof source?.url === "string" &&
            /^https?:\/\//i.test(source.url) &&
            (type === "hls" || type === "m3u8") &&
            verdict !== "dead" &&
            verdict !== "embed"
          );
        });

        // Prefer a playable source that also supplies captions, while
        // preserving provider order when no captioned source exists.
        const selected =
          playableCandidates.find(
            ({ source }: any) =>
              Array.isArray(source?.subtitles) && source.subtitles.length > 0,
          ) || playableCandidates[0];

        if (!selected) {
          return {
            pool: null as FallbackLanguagePool | null,
            error: `No direct HLS ${lang.toUpperCase()} source was returned for this episode.`,
          };
        }

        const subtitles = (
          Array.isArray(selected.source.subtitles) ? selected.source.subtitles : []
        )
          .filter(
            (track: any) =>
              typeof track?.url === "string" && /^https?:\/\//i.test(track.url),
          )
          .map((track: any) => ({
            lang: String(track.lang || track.label || "Unknown"),
            label: String(track.label || track.lang || "Subtitle"),
            url: track.url,
          }));

        const providerHeaders = selected.server?.headers &&
          typeof selected.server.headers === "object"
          ? Object.fromEntries(
              Object.entries(selected.server.headers).filter(
                ([, value]) => typeof value === "string",
              ),
            ) as Record<string, string>
          : {};
        const referer = providerHeaders.Referer || providerHeaders.referer || "";

        const episodeData: IEpisodeSource = {
          headers: { Referer: referer },
          requestHeaders: providerHeaders,
          subtitles,
          intro: { start: 0, end: 0 },
          outro: { start: 0, end: 0 },
          sources: [{ url: selected.source.url, type: "m3u8" }],
          anilistID: animeId,
          malID: 0,
        };

        return {
          pool: {
            episodeData,
            provider: selected.server?.name || selected.server?.provider || "Aniraku",
          } as FallbackLanguagePool,
          error: null as string | null,
        };
      } catch (error) {
        return {
          pool: null as FallbackLanguagePool | null,
          error: controller.signal.aborted
            ? null
            : error instanceof Error
              ? error.message
              : `Could not discover ${lang.toUpperCase()} sources.`,
        };
      }
    };

    const preferredLanguage = preferredCategory;
    const otherLanguage = preferredLanguage === "sub" ? "dub" : "sub";
    const preferredPromise = discoverLanguage(preferredLanguage);
    const otherPromise = discoverLanguage(otherLanguage);

    preferredPromise.then((preferredResult) => {
      if (!isCurrent || controller.signal.aborted || !preferredResult.pool) return;
      setAnirakuFallbackPools((current) => ({ ...current, [preferredLanguage]: preferredResult.pool }));
      setAnirakuFallbackError("");
      setAnirakuFallbackLoading(false);
    });

    Promise.all([preferredPromise, otherPromise]).then(([preferredResult, otherResult]) => {
      if (!isCurrent || controller.signal.aborted) return;
      setAnirakuFallbackPools({
        sub: preferredLanguage === "sub" ? preferredResult.pool : otherResult.pool,
        dub: preferredLanguage === "dub" ? preferredResult.pool : otherResult.pool,
      });
      if (!preferredResult.pool && otherResult.pool) {
        const message = `${preferredLanguage.toUpperCase()} isn't available for Episode ${episode}. Switching to ${otherLanguage.toUpperCase()}.`;
        setLanguageNotice(message);
        toast.warning(message, { duration: 5000 });
        setPreferredCategory(otherLanguage);
        localStorage.setItem("preferredCategory", otherLanguage);
      } else if (preferredResult.pool) {
        setLanguageNotice("");
      }
      const errors = [!preferredResult.pool ? preferredResult.error : null, !otherResult.pool ? otherResult.error : null].filter(Boolean);
      setAnirakuFallbackError(!preferredResult.pool && !otherResult.pool ? errors.join(" ") : "");
      setAnirakuFallbackLoading(false);
    });

    return () => {
      isCurrent = false;
      controller.abort();
    };
  }, [isFallbackActive, languagePreferenceReady, animeIdParam, currentEpNumber, anirakuRetryKey]);




  if (!activeEpisodeId || isLoadingData) {
    return (
      <div className="h-auto aspect-video lg:max-h-[calc(100vh-150px)] min-h-[20vh] sm:min-h-[30vh] md:min-h-[40vh] lg:min-h-[60vh] w-full animate-pulse bg-slate-800 rounded-xl"></div>
    );
  }

  // When the legacy stream fails, discover a direct HLS source and use AnimeTeal's native player.
  if (isFallbackActive) {
    const fallbackAnimeId = animeIdParam || anime?.anime?.info?.id || "0";
    const playerInfo = {
      id: fallbackAnimeId,
      title: anime?.anime?.info?.name || "Anime",
      image: anime?.anime?.info?.poster || "",
    };

    if (anirakuFallbackLoading) {
      return (
        <div className="flex aspect-video min-h-[20vh] sm:min-h-[30vh] md:min-h-[40vh] lg:min-h-[60vh] w-full items-center justify-center rounded-xl border border-slate-800 bg-black text-sm text-slate-300">
          Finding a direct stream for Episode {currentEpNumber}…
        </div>
      );
    }

    if (!anirakuFallbackData) {
      return (
        <div className="flex aspect-video min-h-[20vh] sm:min-h-[30vh] md:min-h-[40vh] lg:min-h-[60vh] w-full flex-col items-center justify-center gap-4 rounded-xl border border-slate-800 bg-black p-6 text-center">
          <Tv className="h-8 w-8 text-cyan-400" />
          <div className="max-w-xl space-y-2">
            <h3 className="text-lg font-bold text-white">No direct stream available</h3>
            <p className="text-sm leading-relaxed text-slate-400">
              {anirakuFallbackError || "AnimeTeal could not find a playable HLS source for this episode."}
            </p>
            <p className="text-xs text-slate-500">
              Third-party redirect embeds are intentionally not loaded. Try discovering sources again.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => setAnirakuRetryKey((value) => value + 1)}
            className="bg-cyan-500 text-slate-950 hover:bg-cyan-400"
          >
            Retry source search
          </Button>
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-4 w-full">
        {languageNotice && (
          <Alert variant="default" className="rounded-xl border-amber-500/25 bg-amber-950/30 text-amber-100">
            <AlertCircle className="h-4 w-4 text-amber-300" />
            <AlertTitle className="font-bold">Language unavailable</AlertTitle>
            <AlertDescription className="text-amber-100/80">
              {languageNotice}
            </AlertDescription>
          </Alert>
        )}
        <AnimeTealPlayer
          key={`${activeCategory}-${anirakuFallbackData.sources[0]?.url}-${anirakuRetryKey}`}
          episodeInfo={anirakuFallbackData}
          serversData={{
            episodeId: activeEpisodeId,
            episodeNo: String(currentEpNumber),
            sub: anirakuFallbackPools.sub
              ? [{ serverId: 1, serverName: anirakuFallbackPools.sub.provider }]
              : [],
            dub: anirakuFallbackPools.dub
              ? [{ serverId: 1, serverName: anirakuFallbackPools.dub.provider }]
              : [],
            raw: [],
          }}
          animeInfo={playerInfo}
          subOrDub={activeCategory}
          autoSkip={autoSkip}
          onError={() => {
            setAnirakuFallbackPools((current) => ({
              ...current,
              [activeCategory]: null,
            }));
            if (!anirakuAutoRefreshAttempted) {
              setAnirakuAutoRefreshAttempted(true);
              setAnirakuFallbackError("The stream failed. Refreshing available providers…");
              setAnirakuRetryKey((value) => value + 1);
              return;
            }
            setAnirakuFallbackError(
              `The direct ${activeCategory.toUpperCase()} stream failed. Try the other language or retry source search.`,
            );
          }}
        />
        {episodeNavigation}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4 shadow-lg">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-bold tracking-wider text-slate-400">CATEGORY:</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={!hasSub}
              onClick={() => handleCategoryChange("sub")}
              className={
                "h-8 rounded-xl px-4 text-xs font-semibold " +
                (activeCategory === "sub"
                  ? "bg-cyan-600 text-white"
                  : "bg-slate-800/60 text-slate-400 hover:bg-slate-800 hover:text-white")
              }
            >
              <Captions className="mr-1.5 h-3.5 w-3.5" /> SUB
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!hasDub}
              onClick={() => handleCategoryChange("dub")}
              className={
                "h-8 rounded-xl px-4 text-xs font-semibold " +
                (activeCategory === "dub"
                  ? "bg-emerald-600 text-white"
                  : "bg-slate-800/60 text-slate-400 hover:bg-slate-800 hover:text-white")
              }
            >
              <Mic className="mr-1.5 h-3.5 w-3.5" /> DUB
            </Button>
          </div>
          <span className="text-xs text-slate-500">
            Direct HLS · {anirakuFallbackProvider} · AnimeTeal native player
          </span>
        </div>
        <Alert variant="default" className="rounded-xl border-emerald-900/60 bg-emerald-950/20 text-emerald-300">
          <AlertCircle className="h-4 w-4 text-emerald-400" />
          <AlertTitle className="font-bold">AnimeTeal native playback</AlertTitle>
          <AlertDescription className="mt-1 text-xs text-emerald-300/80">
            This episode is playing as a direct stream inside AnimeTeal. No third-party ad-click iframe is loaded.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div>
        {languageNotice && (
          <Alert variant="default" className="rounded-xl border-amber-500/25 bg-amber-950/30 text-amber-100">
            <AlertCircle className="h-4 w-4 text-amber-300" />
            <AlertTitle className="font-bold">Language unavailable</AlertTitle>
            <AlertDescription className="text-amber-100/80">
              {languageNotice}
            </AlertDescription>
          </Alert>
        )}
      <AnimeTealPlayer
        key={episodeData.sources?.[0]?.url}
        episodeInfo={episodeData}
        serversData={{
          episodeId: activeEpisodeId,
          episodeNo: String(currentEpNumber),
          sub: providerNames.map((p, idx) => ({ serverId: idx + 1, serverName: p })),
          dub: [],
          raw: [],
        }}
        animeInfo={{
          id: anime?.anime?.info?.id || "0",
          title: anime?.anime?.info?.name || "Anime",
          image: anime?.anime?.info?.poster || "",
        }}
        subOrDub={activeCategory}
        autoSkip={autoSkip}
        onError={() => setUseFallback(true)}
      />
      {episodeNavigation}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 w-full p-5 bg-slate-900/80 backdrop-blur-md rounded-b-2xl border-t border-white/10 shadow-lg">
        <div className="flex flex-col gap-3 w-full md:w-auto">
          <div className="flex flex-wrap items-center gap-3">
            <Captions className="text-cyan-400 h-4 w-4 shrink-0" />
            <p className="font-bold text-xs text-slate-300 tracking-wider">SERVERS (SUB):</p>
            {providerNames.map((pName) => {
              const hasSub = (rawProviders[pName]?.episodes?.sub || []).length > 0;
              if (!hasSub) return null;
              const isActive =
                currentProviderName.toLowerCase() === pName.toLowerCase() &&
                activeCategory === "sub";

              return (
                <Button
                  size="sm"
                  key={`sub-${pName}`}
                  className={`uppercase font-bold text-xs px-3 rounded-xl transition-all ${
                    isActive
                      ? "bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-md shadow-cyan-500/30 ring-1 ring-cyan-400/50 scale-105"
                      : "bg-slate-800/60 text-slate-300 hover:bg-slate-800 hover:text-white"
                  }`}
                  onClick={() => handleProviderSelect(pName, "sub")}
                >
                  {pName}
                </Button>
              );
            })}
          </div>

          {providerNames.some((p) => (rawProviders[p]?.episodes?.dub || []).length > 0) && (
            <div className="flex flex-wrap items-center gap-3 mt-1">
              <Mic className="text-emerald-400 h-4 w-4 shrink-0" />
              <p className="font-bold text-xs text-slate-300 tracking-wider">SERVERS (DUB):</p>
              {providerNames.map((pName) => {
                const hasDub = (rawProviders[pName]?.episodes?.dub || []).length > 0;
                if (!hasDub) return null;
                const isActive =
                  currentProviderName.toLowerCase() === pName.toLowerCase() &&
                  activeCategory === "dub";

                return (
                  <Button
                    size="sm"
                    key={`dub-${pName}`}
                    className={`uppercase font-bold text-xs px-3 rounded-xl transition-all ${
                      isActive
                        ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/30 ring-1 ring-emerald-400/50 scale-105"
                        : "bg-slate-800/60 text-slate-300 hover:bg-slate-800 hover:text-white"
                    }`}
                    onClick={() => handleProviderSelect(pName, "dub")}
                  >
                    {pName}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm shrink-0 self-start md:self-auto">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setUseFallback(true)}
            className="h-8 px-3 text-xs border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-gray-200 flex items-center gap-1.5"
          >
            <Tv className="h-3.5 w-3.5 text-yellow-400" /> Switch to Fallback Player
          </Button>
          <div className="flex flex-row items-center space-x-2">
            <Switch
              checked={autoSkip}
              onCheckedChange={(e) => onHandleAutoSkipChange(e)}
              id="auto-skip"
            />
            <p>Auto Skip</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VideoPlayerSection;
