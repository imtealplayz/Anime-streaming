package com.imtealplayz.animeteal

import android.content.Context
import android.graphics.Bitmap
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.ui.window.Dialog
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import java.io.File
import java.io.FileOutputStream
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

private val AppBg = Color(0xFF07090E)
private val Panel = Color(0xFF0D141B)
private val Panel2 = Color(0xFF111C25)
private val Teal = Color(0xFF2DD4BF)
private val Muted = Color(0xFF9AAAB4)

private enum class MainTab { HOME, SEARCH, LIBRARY, SETTINGS }
private enum class SettingsPage { HOME, ACCOUNT, SUBTITLES }

private data class WatchEntry(
    val anime: AnimeItem,
    val episode: EpisodeItem,
    val positionMs: Long,
    val thumbnailPath: String = "",
)

private data class PlaybackSession(
    val anime: AnimeItem,
    val episode: EpisodeItem,
    val stream: StreamSource,
    val alternatives: List<StreamSource>,
    val category: String,
    val initialPositionMs: Long,
    val sourceRefreshAttempts: Int = 0,
    val captureEpisodeThumbnail: Boolean = false,
    val previousEpisode: EpisodeItem? = null,
    val nextEpisode: EpisodeItem? = null,
)

private class LocalLibrary(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("animeteal_native", Context.MODE_PRIVATE)

    init {
        // Clear the old user-editable endpoint preference from previous builds.
        prefs.edit().remove("api_base").apply()
    }

    fun favorites(): List<AnimeItem> = readCards("favorites")

    fun watchLater(): List<AnimeItem> = readCards("watch_later")

    fun toggleWatchLater(item: AnimeItem): List<AnimeItem> {
        val items = watchLater().toMutableList()
        val index = items.indexOfFirst { it.id == item.id }
        if (index >= 0) items.removeAt(index) else items.add(0, item)
        saveCards("watch_later", items)
        return items
    }

    fun shouldShowContinueMovedTip(): Boolean =
        !prefs.getBoolean("continue_moved_tip_seen", false)

    fun markContinueMovedTipSeen() {
        prefs.edit().putBoolean("continue_moved_tip_seen", true).apply()
    }

    fun toggleFavorite(item: AnimeItem): List<AnimeItem> {
        val items = favorites().toMutableList()
        val index = items.indexOfFirst { it.id == item.id }
        if (index >= 0) items.removeAt(index) else items.add(0, item)
        saveCards("favorites", items)
        return items
    }

    private fun episodeThumbnailFile(animeId: String, episodeNumber: Int): File {
        val safeId = animeId.replace(Regex("[^A-Za-z0-9_-]"), "_")
        val directory = File(appContext.filesDir, "episode-thumbnails")
        return File(directory, safeId + "-" + episodeNumber + ".jpg")
    }

    fun hasEpisodeThumbnail(animeId: String, episodeNumber: Int): Boolean =
        episodeThumbnailFile(animeId, episodeNumber).isFile

    fun history(): List<WatchEntry> {
        val array = try {
            JSONArray(prefs.getString("history", "[]") ?: "[]")
        } catch (_: Exception) {
            JSONArray()
        }
        return buildList {
            for (index in 0 until array.length()) {
                val obj = array.optJSONObject(index) ?: continue
                val anime = obj.optJSONObject("anime") ?: continue
                val episode = obj.optJSONObject("episode") ?: continue
                val thumbnailPath = obj.optString("thumbnailPath")
                    .takeIf { it.isNotBlank() && File(it).isFile }
                    .orEmpty()
                add(
                    WatchEntry(
                        anime = cardFromJson(anime),
                        episode = EpisodeItem(
                            id = episode.optString("id"),
                            number = episode.optInt("number", 1),
                            title = episode.optString("title", "Episode"),
                        ),
                        positionMs = obj.optLong("positionMs", 0L),
                        thumbnailPath = thumbnailPath,
                    )
                )
            }
        }
    }

    private fun storeHistory(entries: List<WatchEntry>) {
        val array = JSONArray()
        entries.take(30).forEach { item ->
            array.put(
                JSONObject()
                    .put("anime", cardToJson(item.anime))
                    .put(
                        "episode",
                        JSONObject()
                            .put("id", item.episode.id)
                            .put("number", item.episode.number)
                            .put("title", item.episode.title)
                    )
                    .put("positionMs", item.positionMs)
                    .put("thumbnailPath", item.thumbnailPath)
            )
        }
        prefs.edit().putString("history", array.toString()).apply()
    }

    fun saveProgress(anime: AnimeItem, episode: EpisodeItem, positionMs: Long) {
        val existing = history()
        val previous = existing.firstOrNull { it.anime.id == anime.id }
        val thumbnailPath = if (previous?.episode?.id == episode.id) {
            previous.thumbnailPath
        } else {
            if (!previous?.thumbnailPath.isNullOrBlank()) File(previous!!.thumbnailPath).delete()
            ""
        }
        val updated = existing.filterNot { it.anime.id == anime.id }.toMutableList()
        updated.add(0, WatchEntry(anime, episode, positionMs, thumbnailPath))
        storeHistory(updated)
    }

    fun saveEpisodeThumbnail(anime: AnimeItem, episode: EpisodeItem, bitmap: Bitmap): Boolean {
        val file = episodeThumbnailFile(anime.id, episode.number)
        return try {
            file.parentFile?.mkdirs()
            FileOutputStream(file).use { output ->
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 86, output)) {
                    throw IllegalStateException("Could not encode episode thumbnail.")
                }
                output.flush()
            }

            val entries = history().toMutableList()
            val index = entries.indexOfFirst { it.anime.id == anime.id }
            if (index >= 0 && entries[index].episode.id == episode.id) {
                entries[index] = entries[index].copy(thumbnailPath = file.absolutePath)
            } else {
                if (index >= 0) entries.removeAt(index)
                entries.add(0, WatchEntry(anime, episode, 0L, file.absolutePath))
            }
            storeHistory(entries)
            true
        } catch (_: Exception) {
            file.delete()
            false
        } finally {
            if (!bitmap.isRecycled) bitmap.recycle()
        }
    }

    private fun readCards(key: String): List<AnimeItem> {
        val array = try {
            JSONArray(prefs.getString(key, "[]") ?: "[]")
        } catch (_: Exception) {
            JSONArray()
        }
        return buildList {
            for (index in 0 until array.length()) {
                array.optJSONObject(index)?.let { add(cardFromJson(it)) }
            }
        }
    }

    private fun saveCards(key: String, cards: List<AnimeItem>) {
        val array = JSONArray()
        cards.forEach { array.put(cardToJson(it)) }
        prefs.edit().putString(key, array.toString()).apply()
    }

    private fun cardToJson(item: AnimeItem) = JSONObject()
        .put("id", item.id)
        .put("name", item.name)
        .put("poster", item.poster)
        .put("type", item.type)
        .put("episodes", item.episodes)
        .put("description", item.description)
        .put("rating", item.rating)

    private fun cardFromJson(obj: JSONObject) = AnimeItem(
        id = obj.optString("id"),
        name = obj.optString("name"),
        poster = obj.optString("poster"),
        type = obj.optString("type", "Anime"),
        episodes = obj.optInt("episodes", 0),
        description = obj.optString("description"),
        rating = obj.optString("rating"),
    )
}

@Composable
fun AnimeTealApp() {
    val context = LocalContext.current
    val library = remember { LocalLibrary(context) }
    val api = remember { AnimeApi() }
    val subtitleStore = remember { SubtitlePreferencesStore(context) }
    val discordAuth = remember { DiscordAuthManager(context) }
    val mainActivity = context as? MainActivity
    var authAccount by remember { mutableStateOf(discordAuth.current()) }
    var authBusy by remember { mutableStateOf(false) }
    var authError by remember { mutableStateOf<String?>(null) }
    var subtitlePreferences by remember { mutableStateOf(subtitleStore.load()) }

    fun changeSubtitlePreferences(next: SubtitlePreferences) {
        subtitlePreferences = next
        subtitleStore.save(next)
    }

    var tab by remember { mutableStateOf(MainTab.HOME) }
    var settingsPage by remember { mutableStateOf(SettingsPage.HOME) }
    var selectedAnime by remember { mutableStateOf<AnimeItem?>(null) }
    var playerState by remember { mutableStateOf<PlaybackSession?>(null) }
    var resolving by remember { mutableStateOf(false) }
    var resolvingMessage by remember { mutableStateOf("Connecting to anime providers…") }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var updateInfo by remember { mutableStateOf<AppUpdateInfo?>(null) }

    val favorites = remember { mutableStateListOf<AnimeItem>().apply { addAll(library.favorites()) } }
    val watchLater = remember { mutableStateListOf<AnimeItem>().apply { addAll(library.watchLater()) } }
    val history = remember { mutableStateListOf<WatchEntry>().apply { addAll(library.history()) } }
    var showContinueMovedTip by remember { mutableStateOf(library.shouldShowContinueMovedTip()) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) {
        updateInfo = AppUpdateChecker.check(context)
        authAccount = discordAuth.refresh() ?: discordAuth.current()
    }

    val pendingAuthTicket = mainActivity?.authTicket
    LaunchedEffect(pendingAuthTicket) {
        val ticket = pendingAuthTicket ?: return@LaunchedEffect
        authBusy = true
        authError = null
        try {
            authAccount = discordAuth.exchangeTicket(ticket)
        } catch (error: Exception) {
            authError = error.message ?: "Discord sign-in could not be completed."
        } finally {
            mainActivity?.clearAuthTicket()
            authBusy = false
        }
    }

    LaunchedEffect(authAccount?.accessToken) {
        if (authAccount != null) {
            while (true) {
                delay(15 * 60 * 1000L)
                val refreshed = discordAuth.refresh()
                authAccount = refreshed
                if (refreshed == null) break
            }
        }
    }

    fun toggleFavorite(item: AnimeItem) {
        val updated = library.toggleFavorite(item)
        favorites.clear()
        favorites.addAll(updated)
    }

    fun toggleWatchLater(item: AnimeItem) {
        val updated = library.toggleWatchLater(item)
        watchLater.clear()
        watchLater.addAll(updated)
    }

    fun dismissContinueMovedTip() {
        library.markContinueMovedTipSeen()
        showContinueMovedTip = false
    }

    fun startEpisode(
        anime: AnimeItem,
        episode: EpisodeItem,
        category: String = "sub",
        resumePositionMs: Long? = null,
        refreshSources: Boolean = false,
        refreshAttemptCount: Int = 0,
    ) {
        scope.launch {
            resolving = true
            errorMessage = null
            try {
                // /servers already performs the backend's concurrent provider fan-out
                // and returns source URLs ready for native Media3 playback. Avoid
                // adding a 6-second single-provider timeout before that request.
                resolvingMessage = "Finding playable ${category.uppercase()} sources…"
                val discovered = try {
                    api.servers(episode.id, category, refresh = refreshSources)
                } catch (discoveryError: Exception) {
                    if (discoveryError is kotlinx.coroutines.CancellationException) throw discoveryError
                    // The provider-list endpoint can fail with a gateway error while
                    // the backend's direct /stream fallback is still available.
                    emptyList()
                }
                var candidates = discovered
                    .asSequence()
                    .flatMap { it.sources.asSequence() }
                    .filter { source ->
                        val type = source.type.lowercase()
                        source.url.startsWith("https://") &&
                            (type.contains("hls") || type.contains("mpegurl") ||
                                type.contains("mp4") || source.url.contains(".m3u8", true) ||
                                source.url.contains(".mp4", true))
                    }
                    .distinctBy { it.url }
                    .toList()

                // /stream is the last-resort backend fallback chain, used only
                // when concurrent provider discovery finds no native source.
                if (candidates.isEmpty()) {
                    resolvingMessage = "Trying automatic provider fallback…"
                    candidates = listOf(api.sourceAuto(episode.id, category))
                }

                val first = candidates.firstOrNull()
                    ?: throw IllegalStateException(
                        "No playable ${category.uppercase()} stream is currently available for this episode."
                    )
                resolvingMessage = "Preparing AnimeTeal Player…"
                val savedPositionMs = (resumePositionMs ?: history.firstOrNull {
                    it.anime.id == anime.id && it.episode.id == episode.id
                }?.positionMs ?: 0L).coerceAtLeast(0L)

                // Episode metadata is cached when playback starts from the detail page.
                val episodeList = try {
                    api.episodes(anime.id)
                } catch (_: Exception) {
                    emptyList()
                }
                val episodeIndex = episodeList.indexOfFirst { it.number == episode.number }
                val previousEpisode = if (episodeIndex > 0) episodeList[episodeIndex - 1] else null
                val nextEpisode = if (episodeIndex >= 0) episodeList.getOrNull(episodeIndex + 1) else null

                library.saveProgress(anime, episode, savedPositionMs)
                history.clear()
                history.addAll(library.history())
                playerState = PlaybackSession(
                    anime = anime,
                    episode = episode,
                    stream = first,
                    alternatives = candidates.drop(1),
                    category = category,
                    initialPositionMs = savedPositionMs,
                    sourceRefreshAttempts = if (refreshSources) refreshAttemptCount + 1 else refreshAttemptCount,
                    captureEpisodeThumbnail = !library.hasEpisodeThumbnail(anime.id, episode.number),
                    previousEpisode = previousEpisode,
                    nextEpisode = nextEpisode,
                )
            } catch (e: Exception) {
                errorMessage = e.message ?: "Unable to resolve this episode."
                if (playerState == null) tab = MainTab.HOME
            } finally {
                resolving = false
            }
        }
    }

    BackHandler(
        enabled = updateInfo?.isRequired == true ||
            playerState != null || selectedAnime != null ||
            (tab == MainTab.SETTINGS && settingsPage != SettingsPage.HOME) ||
            tab != MainTab.HOME,
    ) {
        when {
            updateInfo?.isRequired == true -> Unit
            playerState != null -> playerState = null
            selectedAnime != null -> selectedAnime = null
            tab == MainTab.SETTINGS && settingsPage != SettingsPage.HOME ->
                settingsPage = SettingsPage.HOME
            else -> tab = MainTab.HOME
        }
    }

    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Teal,
            onPrimary = Color(0xFF05201D),
            secondary = Color(0xFF67E8F9),
            background = AppBg,
            surface = Panel,
            onBackground = Color(0xFFF2F6F7),
            onSurface = Color(0xFFF2F6F7),
        )
    ) {
        Surface(modifier = Modifier.fillMaxSize(), color = AppBg) {
            when {
                playerState != null -> {
                    val state = playerState!!
                    NativePlayerScreen(
                        anime = state.anime,
                        episode = state.episode,
                        stream = state.stream,
                        category = state.category,
                        previousEpisode = state.previousEpisode,
                        nextEpisode = state.nextEpisode,
                        onNavigateEpisode = { targetEpisode ->
                            startEpisode(state.anime, targetEpisode, state.category)
                        },
                        subtitlePreferences = subtitlePreferences,
                        onSubtitlePreferencesChange = ::changeSubtitlePreferences,
                        captureEpisodeThumbnail = state.captureEpisodeThumbnail,
                        onEpisodeThumbnail = { bitmap ->
                            scope.launch {
                                val saved = withContext(Dispatchers.IO) {
                                    library.saveEpisodeThumbnail(state.anime, state.episode, bitmap)
                                }
                                if (saved) {
                                    history.clear()
                                    history.addAll(library.history())
                                    val activeSession = playerState
                                    if (
                                        activeSession?.anime?.id == state.anime.id &&
                                        activeSession.episode.id == state.episode.id
                                    ) {
                                        playerState = activeSession.copy(captureEpisodeThumbnail = false)
                                    }
                                }
                            }
                        },
                        initialPositionMs = state.initialPositionMs,
                        hasAlternateSource = state.alternatives.isNotEmpty(),
                        hasRefreshedSources = state.sourceRefreshAttempts > 0,
                        onRefreshSources = { position ->
                            if (state.sourceRefreshAttempts == 0) {
                                startEpisode(
                                    state.anime,
                                    state.episode,
                                    state.category,
                                    position,
                                    refreshSources = true,
                                    refreshAttemptCount = state.sourceRefreshAttempts,
                                )
                            }
                        },
                        isResolvingLanguage = resolving,
                        resolveError = errorMessage,
                        onDismissResolveError = { errorMessage = null },
                        onBack = { playerState = null },
                        onProgress = { position ->
                            library.saveProgress(state.anime, state.episode, position)
                            history.clear()
                            history.addAll(library.history())
                        },
                        onTryNextSource = { position ->
                            val next = state.alternatives.firstOrNull()
                            if (next != null) {
                                playerState = state.copy(
                                    stream = next,
                                    alternatives = state.alternatives.drop(1),
                                    initialPositionMs = position.coerceAtLeast(0L),
                                )
                            }
                        },
                        onChangeLanguage = { nextCategory, position ->
                            if (nextCategory != state.category) {
                                startEpisode(state.anime, state.episode, nextCategory, position)
                            }
                        },
                        onRetry = { position ->
                            startEpisode(
                                state.anime,
                                state.episode,
                                state.category,
                                position,
                                refreshSources = true,
                                refreshAttemptCount = state.sourceRefreshAttempts,
                            )
                        },
                    )
                }
                selectedAnime != null -> {
                    AnimeDetailScreen(
                        api = api,
                        anime = selectedAnime!!,
                        isFavorite = favorites.any { it.id == selectedAnime!!.id },
                        isWatchLater = watchLater.any { it.id == selectedAnime!!.id },
                        account = authAccount,
                        onLogin = {
                            try {
                                authError = null
                                discordAuth.beginLogin(context)
                            } catch (error: Exception) {
                                authError = error.message ?: "Could not open Discord sign-in."
                            }
                        },
                        onBack = { selectedAnime = null },
                        onFavorite = { toggleFavorite(selectedAnime!!) },
                        onWatchLater = { toggleWatchLater(selectedAnime!!) },
                        onPlay = { episode, category -> startEpisode(selectedAnime!!, episode, category) },
                    )
                }
                else -> {
                    Scaffold(
                        containerColor = AppBg,
                        bottomBar = {
                            NavigationBar(containerColor = Color(0xFF0A1117)) {
                                NavigationBarItem(
                                    selected = tab == MainTab.HOME,
                                    onClick = { tab = MainTab.HOME },
                                    icon = { Icon(Icons.Filled.Home, contentDescription = null) },
                                    label = { Text("Home") },
                                    colors = navColors(),
                                )
                                NavigationBarItem(
                                    selected = tab == MainTab.SEARCH,
                                    onClick = { tab = MainTab.SEARCH },
                                    icon = { Icon(Icons.Filled.Search, contentDescription = null) },
                                    label = { Text("Search") },
                                    colors = navColors(),
                                )
                                NavigationBarItem(
                                    selected = tab == MainTab.LIBRARY,
                                    onClick = { tab = MainTab.LIBRARY },
                                    icon = { Icon(Icons.Filled.Favorite, contentDescription = null) },
                                    label = { Text("Library") },
                                    colors = navColors(),
                                )
                                NavigationBarItem(
                                    selected = tab == MainTab.SETTINGS,
                                    onClick = {
                                        settingsPage = SettingsPage.HOME
                                        tab = MainTab.SETTINGS
                                    },
                                    icon = { Icon(Icons.Filled.Settings, contentDescription = null) },
                                    label = { Text("Settings") },
                                    colors = navColors(),
                                )
                            }
                        }
                    ) { padding ->
                        Box(Modifier.fillMaxSize().padding(padding)) {
                            when (tab) {
                                MainTab.HOME -> HomeScreen(
                                    api = api,
                                    history = history,
                                    onAnimeClick = { selectedAnime = it },
                                    onSearchClick = { tab = MainTab.SEARCH },
                                    onResume = { startEpisode(it.anime, it.episode) },
                                    showContinueMovedTip = showContinueMovedTip,
                                    onDismissContinueMovedTip = ::dismissContinueMovedTip,
                                )
                                MainTab.SEARCH -> SearchScreen(api, { selectedAnime = it })
                                MainTab.LIBRARY -> LibraryScreen(
                                    favorites = favorites,
                                    watchLater = watchLater,
                                    onAnimeClick = { selectedAnime = it },
                                )
                                MainTab.SETTINGS -> when (settingsPage) {
                    SettingsPage.HOME -> SettingsHomeScreen(
                        onAccountClick = { settingsPage = SettingsPage.ACCOUNT },
                        onSubtitlesClick = { settingsPage = SettingsPage.SUBTITLES },
                    )
                    SettingsPage.ACCOUNT -> Column(Modifier.fillMaxSize()) {
                        SettingsDetailHeader("Account", onBack = { settingsPage = SettingsPage.HOME })
                        AccountSettingsCard(
                            account = authAccount,
                            loading = authBusy,
                            error = authError,
                            onSignIn = {
                                try {
                                    authError = null
                                    discordAuth.beginLogin(context)
                                } catch (error: Exception) {
                                    authError = error.message ?: "Could not open Discord sign-in."
                                }
                            },
                            onSignOut = {
                                scope.launch {
                                    authBusy = true
                                    discordAuth.logout()
                                    authAccount = null
                                    authBusy = false
                                }
                            },
                        )
                    }
                    SettingsPage.SUBTITLES -> SubtitleSettingsScreen(
                        preferences = subtitlePreferences,
                        onChange = ::changeSubtitlePreferences,
                        onBack = { settingsPage = SettingsPage.HOME },
                    )
                }
                            }
                            if (resolving || errorMessage != null) {
                                ResolveOverlay(resolving, errorMessage, { errorMessage = null }, resolvingMessage)
                            }
                        }
                    }
                }
            }
        }

        val availableUpdate = updateInfo
        if (availableUpdate != null) {
            AlertDialog(
                onDismissRequest = {
                    if (!availableUpdate.isRequired) updateInfo = null
                },
                title = {
                    Text(if (availableUpdate.isRequired) "Update required" else "AnimeTeal update available")
                },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                        Text(
                            if (availableUpdate.isRequired) {
                                "This version is no longer supported. Update to AnimeTeal " +
                                    availableUpdate.versionName +
                                    " before continuing. The app will not work until it is updated."
                            } else {
                                "Version " + availableUpdate.versionName +
                                    " is ready. Open AnimeTeal's official download page to get the update."
                            }
                        )
                        if (availableUpdate.releaseNotes.isNotBlank()) {
                            Text(
                                availableUpdate.releaseNotes,
                                color = Muted,
                                fontSize = 13.sp,
                                lineHeight = 19.sp,
                            )
                        }
                        Text(
                            "The APK will download from AnimeTeal's official GitHub release. Android will ask you to confirm installation.",
                            color = Muted,
                            fontSize = 12.sp,
                            lineHeight = 17.sp,
                        )
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            try {
                                context.startActivity(
                                    Intent(Intent.ACTION_VIEW, Uri.parse(availableUpdate.websiteUrl))
                                )
                            } catch (_: Exception) {
                                // Keep the app usable if no browser can handle the link.
                            }
                            if (!availableUpdate.isRequired) updateInfo = null
                        }
                    ) {
                        Text("Open download page", color = Teal)
                    }
                },
                dismissButton = {
                    if (!availableUpdate.isRequired) {
                        TextButton(onClick = { updateInfo = null }) {
                            Text("Later", color = Muted)
                        }
                    }
                },
                containerColor = Panel2,
                titleContentColor = Color.White,
                textContentColor = Color.White,
            )
        }
    }
}

@Composable
private fun SettingsHomeScreen(
    onAccountClick: () -> Unit,
    onSubtitlesClick: () -> Unit,
) {
    Column(
        Modifier.fillMaxSize().background(AppBg).verticalScroll(rememberScrollState())
            .padding(horizontal = 18.dp, vertical = 20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Settings", color = Color.White, fontSize = 26.sp, fontWeight = FontWeight.Black)
        Text("Manage your account and player appearance.", color = Muted, fontSize = 12.sp)
        SettingsOptionCard(
            title = "Account",
            description = "Discord sign-in and your AnimeTeal account.",
            onClick = onAccountClick,
        )
        SettingsOptionCard(
            title = "Subtitles",
            description = "Font, size, colour, background, outline and position.",
            onClick = onSubtitlesClick,
        )
    }
}

@Composable
private fun SettingsDetailHeader(title: String, onBack: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp)) {
        TextButton(
            onClick = onBack,
            contentPadding = PaddingValues(horizontal = 0.dp, vertical = 4.dp),
        ) {
            Text("‹ Settings", color = Teal, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
        Text(title, color = Color.White, fontSize = 23.sp, fontWeight = FontWeight.Black)
    }
}

@Composable
private fun SettingsOptionCard(
    title: String,
    description: String,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        color = Panel,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, Color(0xFF263B43)),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(17.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Text(title, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
            Text(description, color = Muted, fontSize = 11.sp, lineHeight = 16.sp)
        }
    }
}

@Composable
private fun navColors() = NavigationBarItemDefaults.colors(
    selectedIconColor = Teal,
    selectedTextColor = Teal,
    indicatorColor = Color(0xFF153A3A),
    unselectedIconColor = Muted,
    unselectedTextColor = Muted,
)

@Composable
private fun AppHeader(
    title: String = "AnimeTeal",
    trailing: @Composable RowScope.() -> Unit = {},
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column {
            Text(title, fontSize = 24.sp, fontWeight = FontWeight.Black, color = Color.White, letterSpacing = (-0.5).sp)
            if (title == "AnimeTeal") Text("Discover • Watch • Enjoy", fontSize = 10.sp, color = Muted)
        }
        Row(content = trailing)
    }
}

@Composable
private fun HomeScreen(
    api: AnimeApi,
    history: List<WatchEntry>,
    onAnimeClick: (AnimeItem) -> Unit,
    onSearchClick: () -> Unit,
    onResume: (WatchEntry) -> Unit,
    showContinueMovedTip: Boolean,
    onDismissContinueMovedTip: () -> Unit,
) {
    var feed by remember(api) { mutableStateOf<HomeFeed?>(null) }
    var loading by remember(api) { mutableStateOf(true) }
    var error by remember(api) { mutableStateOf<String?>(null) }
    var refreshKey by remember { mutableIntStateOf(0) }

    LaunchedEffect(api, refreshKey) {
        loading = true
        error = null
        try {
            feed = api.home()
        } catch (e: Exception) {
            error = e.message ?: "Could not load anime."
        } finally {
            loading = false
        }
    }

    Column(Modifier.fillMaxSize()) {
        AppHeader {
            TextButton(onClick = onSearchClick) {
                Icon(Icons.Filled.Search, contentDescription = "Search", tint = Teal)
                Spacer(Modifier.width(4.dp))
                Text("Search", color = Teal)
            }
        }
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = 24.dp, top = 4.dp),
            verticalArrangement = Arrangement.spacedBy(22.dp),
        ) {
            item(key = "continue-watching") {
                ContinueWatchingSection(history = history, onResume = onResume)
            }
            if (loading) {
                item(key = "home-loading") { LoadingHome() }
            } else if (feed == null) {
                item(key = "home-error") { ErrorPanel(error ?: "No catalogue data was returned.") { refreshKey++ } }
            } else {
                val data = feed!!
                if (data.spotlight.isNotEmpty()) item { SpotlightCard(data.spotlight.first(), onAnimeClick) }
                if (data.trending.isNotEmpty()) item { AnimeRail("Trending now", data.trending, onAnimeClick) }
                if (data.latest.isNotEmpty()) item { AnimeRail("Recently updated", data.latest, onAnimeClick) }
                if (data.popular.isNotEmpty()) item { AnimeRail("Most popular", data.popular, onAnimeClick) }
                if (data.spotlight.isEmpty() && data.trending.isEmpty() && data.latest.isEmpty()) {
                    item { ErrorPanel("The API connected, but its home response was empty.") { refreshKey++ } }
                }
            }
        }
    }

    if (showContinueMovedTip) ContinueMovedOverlay(onDismiss = onDismissContinueMovedTip)
}

@Composable
private fun ContinueWatchingSection(
    history: List<WatchEntry>,
    onResume: (WatchEntry) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 18.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Continue watching", color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            if (history.isNotEmpty()) Text(history.size.toString() + " in progress", color = Muted, fontSize = 10.sp)
        }
        if (history.isEmpty()) {
            Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                color = Panel,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, Color(0x334C626D)),
            ) {
                Row(
                    Modifier.padding(horizontal = 14.dp, vertical = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Icon(Icons.Filled.PlayArrow, contentDescription = null, tint = Teal, modifier = Modifier.size(25.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("Your next episode starts here", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        Text("Anime you watch will appear in this section.", color = Muted, fontSize = 10.sp)
                    }
                }
            }
        } else {
            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(11.dp)) {
                items(history, key = { "continue:" + it.anime.id }) { entry ->
                    val thumbnailModel = entry.thumbnailPath
                        .takeIf { it.isNotBlank() && File(it).isFile }
                        ?.let(::File) ?: entry.anime.poster
                    Surface(
                        onClick = { onResume(entry) },
                        modifier = Modifier.width(222.dp),
                        color = Panel,
                        shape = RoundedCornerShape(16.dp),
                        border = BorderStroke(1.dp, Color(0x334C626D)),
                    ) {
                        Column {
                            Box(
                                Modifier.fillMaxWidth().height(125.dp).background(Panel2)
                            ) {
                                AsyncImage(
                                    model = thumbnailModel,
                                    contentDescription = entry.anime.name + " episode " + entry.episode.number,
                                    modifier = Modifier.fillMaxSize(),
                                    contentScale = ContentScale.Crop,
                                )
                                Box(
                                    Modifier.fillMaxSize().background(
                                        Brush.verticalGradient(listOf(Color.Transparent, Color(0x66000000)))
                                    )
                                )
                                Surface(
                                    modifier = Modifier.align(Alignment.Center),
                                    color = Color(0xB8000000),
                                    shape = CircleShape,
                                    border = BorderStroke(1.dp, Color(0x66FFFFFF)),
                                ) {
                                    Icon(
                                        Icons.Filled.PlayArrow,
                                        contentDescription = null,
                                        tint = Color.White,
                                        modifier = Modifier.padding(9.dp).size(22.dp),
                                    )
                                }
                                Surface(
                                    modifier = Modifier.align(Alignment.BottomEnd).padding(9.dp),
                                    color = Color(0xB8000000),
                                    shape = RoundedCornerShape(6.dp),
                                ) {
                                    Text(
                                        "EP " + entry.episode.number,
                                        color = Color.White,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp),
                                    )
                                }
                            }
                            Column(
                                Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Text(
                                    entry.anime.name,
                                    color = Color.White,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 13.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    "Continue from episode " + entry.episode.number,
                                    color = Muted,
                                    fontSize = 10.sp,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ContinueMovedOverlay(onDismiss: () -> Unit) {
    val glowTransition = rememberInfiniteTransition(label = "continue-moved-glow")
    val glowAlpha by glowTransition.animateFloat(
        initialValue = 0.35f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(durationMillis = 900), repeatMode = RepeatMode.Reverse),
        label = "continue-moved-glow-alpha",
    )
    Dialog(onDismissRequest = onDismiss) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = Panel,
            shape = RoundedCornerShape(24.dp),
            border = BorderStroke(2.dp, Teal.copy(alpha = glowAlpha)),
            shadowElevation = 28.dp,
        ) {
            Column(
                modifier = Modifier.padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Surface(color = Teal.copy(alpha = 0.14f), shape = CircleShape) {
                    Icon(Icons.Filled.PlayArrow, contentDescription = null, tint = Teal, modifier = Modifier.padding(13.dp).size(28.dp))
                }
                Text("Continue watching has been moved here", color = Color.White, fontSize = 19.sp, fontWeight = FontWeight.Black)
                Text(
                    "Your progress now lives on Home. Pick up right where you left off without opening your Library.",
                    color = Muted,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
                Button(
                    onClick = onDismiss,
                    colors = ButtonDefaults.buttonColors(containerColor = Teal, contentColor = Color(0xFF05201D)),
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    Text("Got it", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@Composable
private fun LoadingHome() {
    Column(Modifier.fillMaxSize().padding(18.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Box(Modifier.fillMaxWidth().height(220.dp).clip(RoundedCornerShape(22.dp)).background(Panel2))
        repeat(3) { Box(Modifier.fillMaxWidth().height(155.dp).clip(RoundedCornerShape(18.dp)).background(Panel)) }
    }
}

@Composable
private fun SpotlightCard(item: AnimeItem, onClick: (AnimeItem) -> Unit) {
    Box(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(260.dp)
            .clip(RoundedCornerShape(22.dp)).background(Panel2).clickable { onClick(item) }
    ) {
        AsyncImage(model = item.poster, contentDescription = item.name, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE607090E), AppBg))))
        Column(Modifier.align(Alignment.BottomStart).padding(18.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Text("FEATURED", color = Teal, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
            Text(item.name, color = Color.White, fontSize = 25.sp, fontWeight = FontWeight.Black, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(
                listOf(item.type, item.episodes.takeIf { it > 0 }?.let { "$it episodes" }).filterNotNull().joinToString("  •  "),
                color = Color(0xFFD5E0E3),
                fontSize = 12.sp,
            )
            Surface(color = Teal, shape = RoundedCornerShape(10.dp)) {
                Text("View anime  →", modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp), color = Color(0xFF05201D), fontWeight = FontWeight.Bold, fontSize = 12.sp)
            }
        }
    }
}

@Composable
private fun AnimeRail(title: String, items: List<AnimeItem>, onAnimeClick: (AnimeItem) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(title, color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Text("AnimeTeal", color = Muted, fontSize = 10.sp)
        }
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(11.dp)) {
            items(items, key = { it.id }) { item ->
                PosterCard(item = item, onClick = { onAnimeClick(item) })
            }
        }
    }
}

@Composable
private fun PosterCard(item: AnimeItem, onClick: () -> Unit) {
    Column(Modifier.width(116.dp).clickable(onClick = onClick), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.width(116.dp).height(158.dp).clip(RoundedCornerShape(13.dp)).background(Panel2)) {
            AsyncImage(model = item.poster, contentDescription = item.name, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            if (item.type.isNotBlank()) {
                Surface(modifier = Modifier.align(Alignment.TopStart).padding(6.dp), color = Color(0xB8000000), shape = RoundedCornerShape(5.dp)) {
                    Text(item.type, color = Color.White, fontSize = 9.sp, modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp))
                }
            }
        }
        Text(item.name, color = Color(0xFFE8F0F2), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, minLines = 2, overflow = TextOverflow.Ellipsis, lineHeight = 15.sp)
    }
}

@Composable
private fun SearchScreen(api: AnimeApi, onAnimeClick: (AnimeItem) -> Unit) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<AnimeItem>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(query, api) {
        if (query.trim().length < 2) {
            results = emptyList()
            error = null
            loading = false
            return@LaunchedEffect
        }
        val submittedQuery = query.trim()
        loading = true
        error = null
        try {
            delay(350)
            val nextResults = api.search(submittedQuery)
            if (query.trim() == submittedQuery) results = nextResults
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            error = e.message ?: "Search failed."
        } finally {
            loading = false
        }
    }

    Column(Modifier.fillMaxSize()) {
        AppHeader(title = "Explore anime")
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            singleLine = true,
            placeholder = { Text("Search titles...") },
            leadingIcon = { Icon(Icons.Filled.Search, null) },
            colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = Teal,
                unfocusedBorderColor = Color(0xFF26353E),
                focusedTextColor = Color.White,
                unfocusedTextColor = Color.White,
                cursorColor = Teal,
            ),
            shape = RoundedCornerShape(14.dp),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text),
        )
        when {
            query.trim().length < 2 -> Text("Search by anime title", Modifier.padding(20.dp), color = Muted, fontSize = 13.sp)
            loading -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally).padding(30.dp), color = Teal)
            error != null -> ErrorPanel(error!!) { query = query + " " }
            results.isEmpty() -> Text("No results found.", Modifier.padding(20.dp), color = Muted)
            else -> LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(results, key = { it.id }) { item -> AnimeListRow(item, onClick = { onAnimeClick(item) }) }
            }
        }
    }
}

@Composable
private fun AnimeListRow(item: AnimeItem, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(13.dp)).background(Panel).clickable(onClick = onClick).padding(9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        AsyncImage(model = item.poster, contentDescription = item.name, modifier = Modifier.width(62.dp).height(86.dp).clip(RoundedCornerShape(9.dp)).background(Panel2), contentScale = ContentScale.Crop)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(item.name, color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(
                listOf(item.type, item.episodes.takeIf { it > 0 }?.let { "$it episodes" }, item.rating.takeIf { it.isNotBlank() }).filterNotNull().joinToString("  •  "),
                color = Muted,
                fontSize = 11.sp,
            )
        }
        Text("›", color = Teal, fontSize = 28.sp)
    }
}

@Composable
private fun AnimeDetailScreen(
    api: AnimeApi,
    anime: AnimeItem,
    isFavorite: Boolean,
    isWatchLater: Boolean,
    account: DiscordAccount?,
    onLogin: () -> Unit,
    onBack: () -> Unit,
    onFavorite: () -> Unit,
    onWatchLater: () -> Unit,
    onPlay: (EpisodeItem, String) -> Unit,
) {
    var detail by remember(anime.id) { mutableStateOf<AnimeDetail?>(null) }
    var episodes by remember(anime.id) { mutableStateOf<List<EpisodeItem>>(emptyList()) }
    var loading by remember(anime.id) { mutableStateOf(true) }
    var error by remember(anime.id) { mutableStateOf<String?>(null) }
    var category by remember(anime.id) { mutableStateOf("sub") }
    var synopsisExpanded by remember(anime.id) { mutableStateOf(false) }
    var comments by remember(anime.id) { mutableStateOf<List<AnimeComment>>(emptyList()) }
    var commentsLoading by remember(anime.id) { mutableStateOf(true) }
    var commentText by remember(anime.id) { mutableStateOf("") }
    var commentSpoiler by remember(anime.id) { mutableStateOf(false) }
    var commentError by remember(anime.id) { mutableStateOf<String?>(null) }
    var postingComment by remember(anime.id) { mutableStateOf(false) }
    var revealedComments by remember(anime.id) { mutableStateOf<Set<String>>(emptySet()) }
    val commentScope = rememberCoroutineScope()

    LaunchedEffect(api, anime.id) {
        loading = true
        error = null
        try {
            val loaded = coroutineScope {
                val detailRequest = async { api.detail(anime.id) }
                val episodesRequest = async { api.episodes(anime.id) }
                detailRequest.await() to episodesRequest.await()
            }
            detail = loaded.first
            episodes = loaded.second
        } catch (e: Exception) {
            error = e.message ?: "Could not load this anime."
        } finally {
            loading = false
        }
    }

    LaunchedEffect(api, anime.id) {
        commentsLoading = true
        try {
            comments = api.animeComments(anime.id)
            commentError = null
        } catch (e: Exception) {
            commentError = e.message ?: "Comments are temporarily unavailable."
        } finally {
            commentsLoading = false
        }
    }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Text("‹  Back", color = Teal) }
            Spacer(Modifier.weight(1f))
            IconButton(onClick = onWatchLater) {
                Icon(
                    if (isWatchLater) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                    contentDescription = "Toggle Watch Later",
                    tint = if (isWatchLater) Teal else Color.White,
                )
            }
            IconButton(onClick = onFavorite) {
                Icon(if (isFavorite) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder, contentDescription = "Toggle favorite", tint = if (isFavorite) Teal else Color.White)
            }
        }

        if (loading) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Teal) }
        } else {
            val info = detail
            LazyColumn(contentPadding = PaddingValues(bottom = 30.dp), verticalArrangement = Arrangement.spacedBy(17.dp)) {
                item {
                    Box(Modifier.fillMaxWidth().height(210.dp).background(Panel2)) {
                        AsyncImage(model = info?.banner ?: anime.poster, contentDescription = anime.name, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, AppBg))))
                        Column(Modifier.align(Alignment.BottomStart).padding(18.dp)) {
                            Text(info?.item?.name ?: anime.name, color = Color.White, fontWeight = FontWeight.Black, fontSize = 25.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text(
                                listOf(info?.item?.type ?: anime.type, info?.status, info?.duration).filterNotNull().filter { it.isNotBlank() }.joinToString("  •  "),
                                color = Color(0xFFD4E0E3),
                                fontSize = 11.sp,
                            )
                        }
                    }
                }
                item {
                    Column(Modifier.padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        val synopsis = info?.description?.takeIf { it.isNotBlank() } ?: anime.description.ifBlank { "No synopsis available." }
                        Text(
                            synopsis,
                            color = Color(0xFFC4D0D5),
                            fontSize = 13.sp,
                            lineHeight = 20.sp,
                            maxLines = if (synopsisExpanded) Int.MAX_VALUE else 5,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (synopsis.length > 240) {
                            TextButton(onClick = { synopsisExpanded = !synopsisExpanded }) {
                                Text(
                                    if (synopsisExpanded) "Show less" else "Show more",
                                    color = Teal,
                                )
                            }
                        }
                        if (info?.genres?.isNotEmpty() == true) {
                            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                info.genres.forEach { genre ->
                                    Surface(color = Panel2, shape = RoundedCornerShape(7.dp), border = BorderStroke(1.dp, Color(0xFF263B43))) {
                                        Text(genre, color = Teal, fontSize = 10.sp, modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp))
                                    }
                                }
                            }
                        }
                        if (error != null) Text(error!!, color = Color(0xFFFF9A9A), fontSize = 12.sp)
                    }
                }

                item {
                    Column(Modifier.padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("Community discussion", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                            Spacer(Modifier.weight(1f))
                            Text("${comments.size} comments", color = Muted, fontSize = 10.sp)
                        }

                        if (account == null) {
                            Text("Sign in with Discord to post a comment. Everyone can read the discussion.", color = Muted, fontSize = 11.sp)
                            Button(onClick = onLogin, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF5865F2), contentColor = Color.White)) {
                                Text("Continue with Discord")
                            }
                        } else {
                            OutlinedTextField(
                                value = commentText,
                                onValueChange = { commentText = it.take(1000) },
                                modifier = Modifier.fillMaxWidth(),
                                placeholder = { Text("Share your thoughts about this anime…") },
                                minLines = 2,
                                maxLines = 5,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedBorderColor = Teal,
                                    unfocusedBorderColor = Color(0xFF26353E),
                                    focusedTextColor = Color.White,
                                    unfocusedTextColor = Color.White,
                                    cursorColor = Teal,
                                ),
                                shape = RoundedCornerShape(12.dp),
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(
                                    checked = commentSpoiler,
                                    onCheckedChange = { commentSpoiler = it },
                                    colors = CheckboxDefaults.colors(checkedColor = Teal),
                                )
                                Text("Contains spoilers", color = Muted, fontSize = 11.sp)
                                Spacer(Modifier.weight(1f))
                                Text("${commentText.length}/1000", color = Muted, fontSize = 10.sp)
                            }
                            Button(
                                onClick = {
                                    val currentAccount = account
                                    val text = commentText.trim()
                                    if (currentAccount != null && text.isNotBlank() && !postingComment) {
                                        commentScope.launch {
                                            postingComment = true
                                            commentError = null
                                            try {
                                                val posted = api.postAnimeComment(
                                                    anime.id,
                                                    anime.name,
                                                    text,
                                                    commentSpoiler,
                                                    currentAccount.accessToken,
                                                )
                                                comments = listOf(posted) + comments
                                                commentText = ""
                                                commentSpoiler = false
                                            } catch (e: Exception) {
                                                commentError = e.message ?: "Your comment could not be posted."
                                            } finally {
                                                postingComment = false
                                            }
                                        }
                                    }
                                },
                                enabled = commentText.isNotBlank() && !postingComment,
                                colors = ButtonDefaults.buttonColors(containerColor = Teal, contentColor = Color(0xFF05201D)),
                            ) {
                                Text(if (postingComment) "Posting…" else "Post comment")
                            }
                        }

                        if (!commentError.isNullOrBlank()) {
                            Text(commentError!!, color = Color(0xFFFF9A9A), fontSize = 11.sp)
                        }
                        if (commentsLoading) {
                            CircularProgressIndicator(color = Teal, modifier = Modifier.size(22.dp))
                        } else if (comments.isEmpty()) {
                            Text("No comments yet. Start the conversation.", color = Muted, fontSize = 11.sp)
                        } else {
                            comments.forEach { comment ->
                                Row(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Panel).padding(11.dp),
                                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    AsyncImage(
                                        model = comment.avatarUrl,
                                        contentDescription = null,
                                        modifier = Modifier.size(34.dp).clip(RoundedCornerShape(50)),
                                    )
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(comment.displayName, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                                        if (comment.spoiler && !revealedComments.contains(comment.id)) {
                                            TextButton(onClick = {
                                                revealedComments = revealedComments + comment.id
                                            }) {
                                                Text("Spoiler — tap to reveal", color = Color(0xFFFBBF24), fontSize = 10.sp)
                                            }
                                        } else {
                                            Text(comment.content, color = Color(0xFFD1DCE0), fontSize = 12.sp, lineHeight = 17.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                item {
                    Column(Modifier.padding(horizontal = 18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("Episodes", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                            Spacer(Modifier.weight(1f))
                            Row {
                                CategoryChip("SUB", category == "sub") { category = "sub" }
                                Spacer(Modifier.width(6.dp))
                                CategoryChip("DUB", category == "dub") { category = "dub" }
                            }
                        }
                        if (episodes.isEmpty()) {
                            Text("No episode list was returned by the API.", color = Muted, fontSize = 12.sp)
                        } else {
                            episodes.forEach { episode ->
                                Row(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(11.dp)).background(Panel).clickable { onPlay(episode, category) }.padding(horizontal = 13.dp, vertical = 13.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text("Episode ${episode.number}", color = Teal, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                        Text(episode.title, color = Color.White, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    Text("PLAY  ›", color = Teal, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CategoryChip(label: String, selected: Boolean, onClick: () -> Unit) {
    Surface(onClick = onClick, color = if (selected) Teal else Panel2, contentColor = if (selected) Color(0xFF05201D) else Muted, shape = RoundedCornerShape(8.dp)) {
        Text(label, modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp), fontSize = 10.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun LibraryScreen(
    favorites: List<AnimeItem>,
    watchLater: List<AnimeItem>,
    onAnimeClick: (AnimeItem) -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        AppHeader(title = "Your playlists")
        LazyColumn(
            contentPadding = PaddingValues(bottom = 24.dp, top = 4.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text("Favorites", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                        Text("Anime you've saved with the heart button", color = Muted, fontSize = 10.sp)
                    }
                    Text(favorites.size.toString(), color = Teal, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                }
            }
            if (favorites.isEmpty()) {
                item { PlaylistEmptyState("No favorites yet", "Open an anime and tap the heart to add it to Favorites.") }
            } else {
                items(favorites, key = { "favorite:" + it.id }) { item ->
                    AnimeListRow(item, onClick = { onAnimeClick(item) })
                }
            }
            item {
                Spacer(Modifier.height(9.dp))
                Box(Modifier.fillMaxWidth().height(1.dp).padding(horizontal = 18.dp).background(Color(0x334C626D)))
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 9.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text("Watch Later", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 19.sp)
                        Text("Keep a list of anime to watch next", color = Muted, fontSize = 10.sp)
                    }
                    Text(watchLater.size.toString(), color = Teal, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                }
            }
            if (watchLater.isEmpty()) {
                item { PlaylistEmptyState("Your Watch Later list is empty", "Open an anime and tap the bookmark to save it for later.") }
            } else {
                items(watchLater, key = { "watch-later:" + it.id }) { item ->
                    AnimeListRow(item, onClick = { onAnimeClick(item) })
                }
            }
        }
    }
}

@Composable
private fun PlaylistEmptyState(title: String, message: String) {
    Surface(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        color = Panel,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, Color(0x334C626D)),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
            Text(message, color = Muted, fontSize = 10.sp)
        }
    }
}

@Composable
private fun ErrorPanel(message: String, onRetry: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(24.dp).clip(RoundedCornerShape(16.dp)).background(Panel).padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Couldn't load AnimeTeal", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.sp)
        Text(message, color = Muted, fontSize = 12.sp, lineHeight = 17.sp)
        Button(onClick = onRetry, colors = ButtonDefaults.buttonColors(containerColor = Teal, contentColor = Color(0xFF05201D))) {
            Text("Retry")
        }
    }
}

@Composable
private fun ResolveOverlay(
    loading: Boolean,
    message: String?,
    onDismiss: () -> Unit,
    loadingText: String,
) {
    if (loading) {
        Box(Modifier.fillMaxSize().background(Color(0xAA000000)), contentAlignment = Alignment.Center) {
            Column(Modifier.clip(RoundedCornerShape(16.dp)).background(Panel2).padding(22.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                CircularProgressIndicator(color = Teal)
                Text(loadingText, color = Color.White, fontSize = 13.sp)
            }
        }
    } else if (message != null) {
        AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text("Playback unavailable") },
            text = { Text(message) },
            confirmButton = { TextButton(onClick = onDismiss) { Text("OK", color = Teal) } },
            containerColor = Panel2,
            titleContentColor = Color.White,
            textContentColor = Muted,
        )
    }
}


@Composable
private fun AccountSettingsCard(
    account: DiscordAccount?,
    loading: Boolean,
    error: String?,
    onSignIn: () -> Unit,
    onSignOut: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)
            .clip(RoundedCornerShape(16.dp)).background(Panel).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Text("AnimeTeal account", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold)
        if (account == null) {
            Text("Sign in with Discord to use your AnimeTeal account and community features across devices.", color = Muted, fontSize = 11.sp, lineHeight = 16.sp)
            Button(
                onClick = onSignIn,
                enabled = !loading,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF5865F2), contentColor = Color.White),
            ) {
                Text(if (loading) "Connecting…" else "Continue with Discord")
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                AsyncImage(
                    model = account.avatarUrl,
                    contentDescription = "Discord profile picture",
                    modifier = Modifier.size(42.dp).clip(RoundedCornerShape(50)),
                )
                Column(Modifier.weight(1f)) {
                    Text(account.displayName, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(if (account.isAdmin) "AnimeTeal administrator" else "Connected with Discord", color = Muted, fontSize = 10.sp)
                }
                TextButton(onClick = onSignOut, enabled = !loading) {
                    Text("Sign out", color = Teal)
                }
            }
        }
        if (!error.isNullOrBlank()) {
            Text(error, color = Color(0xFFFF9A9A), fontSize = 11.sp)
        }
    }
}
