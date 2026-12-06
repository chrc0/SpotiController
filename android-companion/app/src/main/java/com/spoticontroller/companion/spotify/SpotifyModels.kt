package com.spoticontroller.companion.spotify

import kotlinx.serialization.Serializable

/**
 * Result wrapper for Spotify Web API operations.
 */
sealed interface ApiResult<out T> {
    data class Success<T>(val value: T) : ApiResult<T>
    data class Failure(val error: ApiError) : ApiResult<Nothing>
}

/**
 * Typed domain errors returned by [SpotifyApiClient].
 */
sealed interface ApiError {
    data object NoActiveDevice : ApiError
    data object NotAuthenticated : ApiError
    data class HttpError(val code: Int, val message: String) : ApiError
    data class NetworkError(val message: String) : ApiError
}

/**
 * Compact playback snapshot sent over Wear Engine P2P (omits album art URLs).
 */
@Serializable
data class CompactPlayback(
    val isPlaying: Boolean,
    val track: String,
    val artist: String,
    val volume: Int,
    val shuffle: Boolean,
    val repeat: String,
    val uri: String? = null,
    val trackId: String? = null,
    val contextUri: String? = null,
    val progressMs: Long = 0L,
    val durationMs: Long = 0L,
    val isSaved: Boolean = false,
    val deviceName: String = "",
    val canPrev: Boolean = true,
    val canNext: Boolean = true,
)

/**
 * Compact track item for recent tracks and album tracklists (omits album art URLs).
 */
@Serializable
data class CompactTrack(
    val id: String,
    val name: String,
    val artist: String,
    val uri: String,
)

/**
 * Compact saved album summary (omits album art URLs).
 */
@Serializable
data class CompactAlbum(
    val id: String,
    val name: String,
    val artist: String,
    val uri: String,
)
