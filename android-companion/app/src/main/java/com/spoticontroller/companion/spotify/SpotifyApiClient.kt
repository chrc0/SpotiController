package com.spoticontroller.companion.spotify

import com.spoticontroller.companion.auth.AccessTokenProvider
import com.spoticontroller.companion.auth.SpotifyAuthException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Backend contract consumed by [com.spoticontroller.companion.p2p.P2pProtocol].
 */
interface SpotifyControllerBackend {
    fun getCurrentPlayback(): ApiResult<CompactPlayback>
    fun togglePlayPause(currentlyPlaying: Boolean): ApiResult<Unit>
    fun nextTrack(): ApiResult<Unit>
    fun previousTrack(): ApiResult<Unit>
    fun setVolume(percent: Int): ApiResult<Unit>
    fun setShuffle(enabled: Boolean): ApiResult<Unit>
    fun setRepeat(mode: String): ApiResult<Unit>
    fun getRecentTracks(limit: Int = SpotifyApiClient.DEFAULT_LIMIT): ApiResult<List<CompactTrack>>
    fun getSavedAlbums(
        limit: Int = SpotifyApiClient.DEFAULT_LIMIT,
        offset: Int = 0,
    ): ApiResult<List<CompactAlbum>>
    fun getAlbumTracks(
        albumId: String,
        limit: Int = SpotifyApiClient.DEFAULT_LIMIT,
        offset: Int = 0,
    ): ApiResult<List<CompactTrack>>
    fun playItem(uri: String, contextUri: String? = null): ApiResult<Unit>
}

/**
 * Synchronous Spotify Web API client that maps responses to compact watch-ready DTOs
 * and retries once after an HTTP 401 via [AccessTokenProvider.refreshAccessToken].
 */
class SpotifyApiClient(
    private val tokenProvider: AccessTokenProvider,
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val baseUrl: String = DEFAULT_BASE_URL,
) : SpotifyControllerBackend {
    private val json = Json { ignoreUnknownKeys = true }

    override fun getCurrentPlayback(): ApiResult<CompactPlayback> {
        val url = buildUrl(listOf("me", "player"))
        return executeJson(method = "GET", url = url, pathSegments = listOf("me", "player")) { statusCode, rawBody ->
            if (statusCode == 204 || rawBody.isBlank()) {
                ApiResult.Failure(ApiError.NoActiveDevice)
            } else {
                val dto = json.decodeFromString<PlaybackStateResponse>(rawBody)
                val item = dto.item
                ApiResult.Success(
                    CompactPlayback(
                        isPlaying = dto.isPlaying,
                        track = truncateCompact(item?.name.orEmpty()),
                        artist = truncateCompact(formatArtists(item?.artists.orEmpty())),
                        volume = (dto.device?.volumePercent ?: 0).coerceIn(0, 100),
                        shuffle = dto.shuffleState,
                        repeat = dto.repeatState,
                        uri = item?.uri?.takeIf { it.isNotBlank() },
                    )
                )
            }
        }
    }

    override fun togglePlayPause(currentlyPlaying: Boolean): ApiResult<Unit> {
        val action = if (currentlyPlaying) "pause" else "play"
        val segments = listOf("me", "player", action)
        return executeEmptyCommand(
            method = "PUT",
            url = buildUrl(segments),
            pathSegments = segments,
            body = EMPTY_BODY,
        )
    }

    override fun nextTrack(): ApiResult<Unit> {
        val segments = listOf("me", "player", "next")
        return executeEmptyCommand(
            method = "POST",
            url = buildUrl(segments),
            pathSegments = segments,
            body = EMPTY_BODY,
        )
    }

    override fun previousTrack(): ApiResult<Unit> {
        val segments = listOf("me", "player", "previous")
        return executeEmptyCommand(
            method = "POST",
            url = buildUrl(segments),
            pathSegments = segments,
            body = EMPTY_BODY,
        )
    }

    override fun setVolume(percent: Int): ApiResult<Unit> {
        val clamped = percent.coerceIn(0, 100)
        val segments = listOf("me", "player", "volume")
        return executeEmptyCommand(
            method = "PUT",
            url = buildUrl(segments, mapOf("volume_percent" to clamped.toString())),
            pathSegments = segments,
            body = EMPTY_BODY,
        )
    }

    override fun setShuffle(enabled: Boolean): ApiResult<Unit> {
        val segments = listOf("me", "player", "shuffle")
        return executeEmptyCommand(
            method = "PUT",
            url = buildUrl(segments, mapOf("state" to enabled.toString())),
            pathSegments = segments,
            body = EMPTY_BODY,
        )
    }

    override fun setRepeat(mode: String): ApiResult<Unit> {
        if (mode !in VALID_REPEAT_MODES) {
            return ApiResult.Failure(ApiError.HttpError(400, "Invalid repeat mode: $mode"))
        }
        val segments = listOf("me", "player", "repeat")
        return executeEmptyCommand(
            method = "PUT",
            url = buildUrl(segments, mapOf("state" to mode)),
            pathSegments = segments,
            body = EMPTY_BODY,
        )
    }

    override fun getRecentTracks(limit: Int): ApiResult<List<CompactTrack>> {
        val clampedLimit = limit.coerceIn(MIN_LIMIT, MAX_LIMIT)
        val segments = listOf("me", "player", "recently-played")
        return executeJson(
            method = "GET",
            url = buildUrl(segments, mapOf("limit" to clampedLimit.toString())),
            pathSegments = segments,
        ) { _, rawBody ->
            val dto = json.decodeFromString<RecentlyPlayedResponse>(rawBody)
            ApiResult.Success(dto.items.map { it.track.toCompactTrack() })
        }
    }

    override fun getSavedAlbums(limit: Int, offset: Int): ApiResult<List<CompactAlbum>> {
        val clampedLimit = limit.coerceIn(MIN_LIMIT, MAX_LIMIT)
        val clampedOffset = offset.coerceAtLeast(0)
        val segments = listOf("me", "albums")
        return executeJson(
            method = "GET",
            url = buildUrl(
                segments,
                mapOf("limit" to clampedLimit.toString(), "offset" to clampedOffset.toString()),
            ),
            pathSegments = segments,
        ) { _, rawBody ->
            val dto = json.decodeFromString<SavedAlbumsResponse>(rawBody)
            ApiResult.Success(dto.items.map { it.album.toCompactAlbum() })
        }
    }

    override fun getAlbumTracks(
        albumId: String,
        limit: Int,
        offset: Int,
    ): ApiResult<List<CompactTrack>> {
        if (albumId.isBlank()) {
            return ApiResult.Failure(ApiError.HttpError(400, "albumId must not be blank"))
        }
        val clampedLimit = limit.coerceIn(MIN_LIMIT, MAX_LIMIT)
        val clampedOffset = offset.coerceAtLeast(0)
        val segments = listOf("albums", albumId, "tracks")
        return executeJson(
            method = "GET",
            url = buildUrl(
                segments,
                mapOf("limit" to clampedLimit.toString(), "offset" to clampedOffset.toString()),
            ),
            pathSegments = segments,
        ) { _, rawBody ->
            val dto = json.decodeFromString<AlbumTracksResponse>(rawBody)
            ApiResult.Success(dto.items.map { it.toCompactTrack() })
        }
    }

    override fun playItem(uri: String, contextUri: String?): ApiResult<Unit> {
        if (uri.isBlank()) {
            return ApiResult.Failure(ApiError.HttpError(400, "uri must not be blank"))
        }
        val payload = if (contextUri != null) {
            json.encodeToString(PlayContextRequest(contextUri = contextUri, offset = PlayOffset(uri)))
        } else {
            json.encodeToString(PlayUrisRequest(uris = listOf(uri)))
        }
        val segments = listOf("me", "player", "play")
        return executeEmptyCommand(
            method = "PUT",
            url = buildUrl(segments),
            pathSegments = segments,
            body = payload.toRequestBody(JSON_MEDIA_TYPE),
        )
    }

    private fun executeEmptyCommand(
        method: String,
        url: HttpUrl,
        pathSegments: List<String>,
        body: RequestBody,
    ): ApiResult<Unit> = executeJson(method, url, pathSegments, body) { _, _ ->
        ApiResult.Success(Unit)
    }

    private inline fun <T> executeJson(
        method: String,
        url: HttpUrl,
        pathSegments: List<String>,
        body: RequestBody? = null,
        crossinline mapper: (statusCode: Int, rawBody: String) -> ApiResult<T>,
    ): ApiResult<T> {
        val initialToken = tokenProvider.getValidAccessToken().getOrElse { ex ->
            return ApiResult.Failure(mapTokenFailure(ex))
        }

        val firstAttempt = performCall(method, url, pathSegments, body, initialToken, mapper)
        if (firstAttempt !is CallOutcome.Unauthorized) {
            return firstAttempt.toResult()
        }

        val refreshedToken = tokenProvider.refreshAccessToken().getOrElse { ex ->
            return ApiResult.Failure(mapTokenFailure(ex))
        }

        val retryAttempt = performCall(method, url, pathSegments, body, refreshedToken, mapper)
        return when (retryAttempt) {
            is CallOutcome.Unauthorized -> ApiResult.Failure(ApiError.NotAuthenticated)
            else -> retryAttempt.toResult()
        }
    }

    private fun mapTokenFailure(error: Throwable): ApiError =
        if (error is IOException && error !is SpotifyAuthException) {
            ApiError.NetworkError(error.message ?: "Network error")
        } else {
            ApiError.NotAuthenticated
        }

    private inline fun <T> performCall(
        method: String,
        url: HttpUrl,
        pathSegments: List<String>,
        body: RequestBody?,
        accessToken: String,
        mapper: (statusCode: Int, rawBody: String) -> ApiResult<T>,
    ): CallOutcome<T> {
        val request = Request.Builder()
            .url(url)
            .method(method, body)
            .header("Authorization", "Bearer $accessToken")
            .header("Accept", "application/json")
            .build()

        return try {
            httpClient.newCall(request).execute().use { response ->
                val code = response.code
                val rawBody = response.body?.string().orEmpty()
                when {
                    code == 401 -> CallOutcome.Unauthorized
                    code == 204 && method == "GET" && pathSegments == PLAYER_ROOT_SEGMENTS ->
                        CallOutcome.Done(ApiResult.Failure(ApiError.NoActiveDevice))
                    code == 404 && isPlayerCommandPath(pathSegments) ->
                        CallOutcome.Done(ApiResult.Failure(ApiError.NoActiveDevice))
                    response.isSuccessful -> {
                        val mapped = runCatching { mapper(code, rawBody) }.getOrElse { err ->
                            ApiResult.Failure(
                                ApiError.HttpError(code, "Malformed Spotify response: ${err.message ?: "unknown"}")
                            )
                        }
                        CallOutcome.Done(mapped)
                    }
                    else -> {
                        CallOutcome.Done(
                            ApiResult.Failure(
                                ApiError.HttpError(code, parseSpotifyError(code, rawBody))
                            )
                        )
                    }
                }
            }
        } catch (e: IOException) {
            CallOutcome.Done(ApiResult.Failure(ApiError.NetworkError(e.message ?: "Network error")))
        }
    }

    private fun isPlayerCommandPath(pathSegments: List<String>): Boolean =
        pathSegments.size >= 2 &&
            pathSegments[0] == "me" &&
            pathSegments[1] == "player" &&
            pathSegments.getOrNull(2) != "recently-played"

    private fun buildUrl(pathSegments: List<String>, queryParams: Map<String, String> = emptyMap()): HttpUrl {
        val builder = baseUrl.trimEnd('/').toHttpUrl().newBuilder()
        pathSegments.forEach { builder.addPathSegment(it) }
        queryParams.forEach { (k, v) -> builder.addQueryParameter(k, v) }
        return builder.build()
    }

    private fun parseSpotifyError(code: Int, rawBody: String): String {
        if (rawBody.isBlank()) return "HTTP $code"
        return runCatching {
            val wrapper = json.decodeFromString<SpotifyApiErrorWrapper>(rawBody)
            wrapper.error?.message?.takeIf { it.isNotBlank() } ?: rawBody
        }.getOrDefault(rawBody)
    }

    private fun SpotifyTrackDto.toCompactTrack(): CompactTrack = CompactTrack(
        id = id,
        name = truncateCompact(name),
        artist = truncateCompact(formatArtists(artists)),
        uri = uri,
    )

    private fun SpotifyAlbumDto.toCompactAlbum(): CompactAlbum = CompactAlbum(
        id = id,
        name = truncateCompact(name),
        artist = truncateCompact(formatArtists(artists)),
        uri = uri,
    )

    private fun formatArtists(artists: List<SpotifyArtistDto>): String =
        artists.joinToString(", ") { it.name.trim() }

    private sealed interface CallOutcome<out T> {
        data object Unauthorized : CallOutcome<Nothing>
        data class Done<T>(val result: ApiResult<T>) : CallOutcome<T>

        fun toResult(): ApiResult<T> = when (this) {
            is Done -> result
            Unauthorized -> ApiResult.Failure(ApiError.NotAuthenticated)
        }
    }

    @Serializable
    private data class PlaybackStateResponse(
        @SerialName("is_playing") val isPlaying: Boolean = false,
        @SerialName("shuffle_state") val shuffleState: Boolean = false,
        @SerialName("repeat_state") val repeatState: String = "off",
        val device: SpotifyDeviceDto? = null,
        val item: SpotifyTrackDto? = null,
    )

    @Serializable
    private data class SpotifyDeviceDto(
        @SerialName("volume_percent") val volumePercent: Int? = null,
    )

    @Serializable
    private data class SpotifyTrackDto(
        val id: String = "",
        val name: String = "",
        val uri: String = "",
        val artists: List<SpotifyArtistDto> = emptyList(),
    )

    @Serializable
    private data class SpotifyArtistDto(
        val name: String = "",
    )

    @Serializable
    private data class RecentlyPlayedResponse(
        val items: List<PlayHistoryItemDto> = emptyList(),
    )

    @Serializable
    private data class PlayHistoryItemDto(
        val track: SpotifyTrackDto,
    )

    @Serializable
    private data class SavedAlbumsResponse(
        val items: List<SavedAlbumItemDto> = emptyList(),
    )

    @Serializable
    private data class SavedAlbumItemDto(
        val album: SpotifyAlbumDto,
    )

    @Serializable
    private data class SpotifyAlbumDto(
        val id: String = "",
        val name: String = "",
        val uri: String = "",
        val artists: List<SpotifyArtistDto> = emptyList(),
    )

    @Serializable
    private data class AlbumTracksResponse(
        val items: List<SpotifyTrackDto> = emptyList(),
    )

    @Serializable
    private data class PlayUrisRequest(
        val uris: List<String>,
    )

    @Serializable
    private data class PlayContextRequest(
        @SerialName("context_uri") val contextUri: String,
        val offset: PlayOffset,
    )

    @Serializable
    private data class PlayOffset(
        val uri: String,
    )

    @Serializable
    private data class SpotifyApiErrorWrapper(
        val error: SpotifyApiErrorBody? = null,
    )

    @Serializable
    private data class SpotifyApiErrorBody(
        val status: Int? = null,
        val message: String? = null,
    )

    companion object {
        const val DEFAULT_BASE_URL = "https://api.spotify.com/v1"
        const val DEFAULT_LIMIT = 8
        const val MIN_LIMIT = 1
        const val MAX_LIMIT = 10
        const val MAX_TEXT_LENGTH = 48

        private val PLAYER_ROOT_SEGMENTS = listOf("me", "player")
        private val VALID_REPEAT_MODES = setOf("off", "context", "track")
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val EMPTY_BODY = "".toRequestBody(null)

        internal fun truncateCompact(value: String, maxLen: Int = MAX_TEXT_LENGTH): String {
            val trimmed = value.trim()
            if (trimmed.length <= maxLen) return trimmed
            return if (maxLen <= 3) trimmed.take(maxLen) else trimmed.take(maxLen - 3) + "..."
        }

        internal fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(3, TimeUnit.SECONDS)
            .readTimeout(3, TimeUnit.SECONDS)
            .writeTimeout(3, TimeUnit.SECONDS)
            .callTimeout(4, TimeUnit.SECONDS)
            .build()
    }
}
