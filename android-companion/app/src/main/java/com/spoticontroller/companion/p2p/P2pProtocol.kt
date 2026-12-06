package com.spoticontroller.companion.p2p

import com.spoticontroller.companion.spotify.ApiError
import com.spoticontroller.companion.spotify.ApiResult
import com.spoticontroller.companion.spotify.CompactAlbum
import com.spoticontroller.companion.spotify.CompactPlayback
import com.spoticontroller.companion.spotify.CompactTrack
import com.spoticontroller.companion.spotify.SpotifyApiClient
import com.spoticontroller.companion.spotify.SpotifyControllerBackend
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.nio.charset.StandardCharsets

/**
 * Synchronous JSON command router between Wear Engine P2P messages and [SpotifyControllerBackend].
 *
 * Guarantees every serialized response fits strictly under [MAX_RESPONSE_BYTES] (4096 UTF-8 bytes).
 */
class P2pProtocol(
    private val backend: SpotifyControllerBackend,
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    fun handleRequest(rawJson: String): String {
        if (rawJson.trim() == ACTION_PING) {
            return encodeSuccess(id = null, data = PONG_DATA)
        }

        val root = runCatching { json.parseToJsonElement(rawJson) }.getOrNull() as? JsonObject
            ?: return encodeError(id = null, errorCode = ERROR_BAD_REQUEST)

        val requestId = extractId(root["id"])
        val actionElement = root["action"] as? JsonPrimitive
        val action = if (actionElement != null && actionElement.isString) {
            actionElement.content.trim()
        } else {
            ""
        }
        if (action.isBlank()) {
            return encodeError(requestId, ERROR_BAD_REQUEST)
        }

        val payload = when (val payloadElement = root["payload"]) {
            null, JsonNull -> EMPTY_JSON_OBJECT
            is JsonObject -> payloadElement
            else -> return encodeError(requestId, ERROR_BAD_REQUEST)
        }

        return when (action) {
            ACTION_PING -> encodeSuccess(requestId, PONG_DATA)
            ACTION_GET_STATE -> mapResult(requestId, backend.getCurrentPlayback()) { playback ->
                json.encodeToJsonElement(CompactPlayback.serializer(), playback).jsonObject
            }
            ACTION_CMD_PLAY_PAUSE -> {
                val currentlyPlaying = payload.requireBoolean("currentlyPlaying")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                mapEmptyResult(requestId, backend.togglePlayPause(currentlyPlaying))
            }
            ACTION_CMD_NEXT -> mapEmptyResult(requestId, backend.nextTrack())
            ACTION_CMD_PREV -> mapEmptyResult(requestId, backend.previousTrack())
            ACTION_CMD_VOLUME -> {
                val percent = payload.requireInt("percent")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                mapEmptyResult(requestId, backend.setVolume(percent))
            }
            ACTION_CMD_SHUFFLE -> {
                val enabled = payload.requireBoolean("enabled")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                mapEmptyResult(requestId, backend.setShuffle(enabled))
            }
            ACTION_CMD_REPEAT -> {
                val mode = payload.requireNonBlankString("mode")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                mapEmptyResult(requestId, backend.setRepeat(mode))
            }
            ACTION_CMD_TOGGLE_SAVED -> {
                val trackId = payload.requireNonBlankString("trackId")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val save = payload.requireBoolean("save")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                mapResult(requestId, backend.setTrackSaved(trackId, save)) { isSaved ->
                    buildJsonObject {
                        put("isSaved", isSaved)
                    }
                }
            }
            ACTION_GET_RECENT -> {
                val limit = payload.optionalInt("limit", SpotifyApiClient.DEFAULT_LIMIT)
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                handleListResult(requestId, backend.getRecentTracks(limit)) { items ->
                    buildJsonObject {
                        put("items", json.encodeToJsonElement(ListSerializer(CompactTrack.serializer()), items))
                    }
                }
            }
            ACTION_GET_ALBUMS -> {
                val limit = payload.optionalInt("limit", SpotifyApiClient.DEFAULT_LIMIT)
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val offset = payload.optionalInt("offset", 0)
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val clampedLimit = limit.coerceIn(SpotifyApiClient.MIN_LIMIT, SpotifyApiClient.MAX_LIMIT)
                handleListResult(requestId, backend.getSavedAlbums(limit, offset)) { items, totalCount ->
                    buildJsonObject {
                        put("items", json.encodeToJsonElement(ListSerializer(CompactAlbum.serializer()), items))
                        put("hasMore", totalCount >= clampedLimit)
                    }
                }
            }
            ACTION_GET_ALBUM_TRACKS -> {
                val albumId = payload.requireNonBlankString("albumId")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val limit = payload.optionalInt("limit", SpotifyApiClient.DEFAULT_LIMIT)
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val offset = payload.optionalInt("offset", 0)
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val clampedLimit = limit.coerceIn(SpotifyApiClient.MIN_LIMIT, SpotifyApiClient.MAX_LIMIT)
                handleListResult(requestId, backend.getAlbumTracks(albumId, limit, offset)) { items, totalCount ->
                    buildJsonObject {
                        put("items", json.encodeToJsonElement(ListSerializer(CompactTrack.serializer()), items))
                        put("hasMore", totalCount >= clampedLimit)
                    }
                }
            }
            ACTION_PLAY_ITEM -> {
                val uri = payload.requireNonBlankString("uri")
                    ?: return encodeError(requestId, ERROR_BAD_REQUEST)
                val contextUri = when (val ctxElement = payload["contextUri"]) {
                    null, JsonNull -> null
                    is JsonPrimitive -> {
                        if (!ctxElement.isString) return encodeError(requestId, ERROR_BAD_REQUEST)
                        ctxElement.content.takeIf { it.isNotBlank() }
                    }
                    else -> return encodeError(requestId, ERROR_BAD_REQUEST)
                }
                mapEmptyResult(requestId, backend.playItem(uri, contextUri))
            }
            else -> encodeError(requestId, ERROR_BAD_REQUEST)
        }
    }

    private fun extractId(element: JsonElement?): String? {
        val primitive = element as? JsonPrimitive ?: return null
        if (primitive is JsonNull) return null
        return primitive.content
    }

    private fun JsonObject.requireBoolean(key: String): Boolean? {
        val primitive = this[key] as? JsonPrimitive ?: return null
        if (primitive is JsonNull || primitive.isString) return null
        return primitive.booleanOrNull
    }

    private fun JsonObject.requireInt(key: String): Int? {
        val primitive = this[key] as? JsonPrimitive ?: return null
        if (primitive is JsonNull || primitive.isString) return null
        return primitive.intOrNull
    }

    private fun JsonObject.optionalInt(key: String, defaultValue: Int): Int? {
        val element = this[key]
        if (element == null || element is JsonNull) return defaultValue
        val primitive = element as? JsonPrimitive ?: return null
        if (primitive.isString) return null
        return primitive.intOrNull
    }

    private fun JsonObject.requireNonBlankString(key: String): String? {
        val primitive = this[key] as? JsonPrimitive ?: return null
        if (primitive is JsonNull || !primitive.isString) return null
        return primitive.content.takeIf { it.isNotBlank() }
    }

    private fun mapEmptyResult(id: String?, result: ApiResult<Unit>): String =
        mapResult(id, result) { EMPTY_JSON_OBJECT }

    private inline fun <T> mapResult(
        id: String?,
        result: ApiResult<T>,
        dataMapper: (T) -> JsonObject,
    ): String = when (result) {
        is ApiResult.Success -> encodeSuccess(id, dataMapper(result.value))
        is ApiResult.Failure -> encodeError(id, mapApiError(result.error))
    }

    private inline fun <T> handleListResult(
        id: String?,
        result: ApiResult<List<T>>,
        dataBuilder: (List<T>) -> JsonObject,
    ): String = handleListResult(id, result) { items, _ -> dataBuilder(items) }

    private inline fun <T> handleListResult(
        id: String?,
        result: ApiResult<List<T>>,
        dataBuilder: (items: List<T>, originalCount: Int) -> JsonObject,
    ): String = when (result) {
        is ApiResult.Failure -> encodeError(id, mapApiError(result.error))
        is ApiResult.Success -> {
            val allItems = result.value
            val originalCount = allItems.size
            var count = originalCount
            var encoded = encodeSuccess(id, dataBuilder(allItems, originalCount))
            while (encoded.utf8ByteLength() >= MAX_RESPONSE_BYTES && count > 0) {
                count--
                encoded = encodeSuccess(id, dataBuilder(allItems.subList(0, count), originalCount))
            }
            if (encoded.utf8ByteLength() >= MAX_RESPONSE_BYTES) {
                encodeSuccess(id = null, data = dataBuilder(emptyList(), originalCount))
            } else {
                encoded
            }
        }
    }

    private fun mapApiError(error: ApiError): String = when (error) {
        ApiError.NotAuthenticated -> ERROR_NOT_AUTHENTICATED
        ApiError.NoActiveDevice -> ERROR_NO_ACTIVE_DEVICE
        is ApiError.NetworkError -> ERROR_NETWORK_ERROR
        is ApiError.HttpError -> ERROR_SPOTIFY_ERROR
    }

    private fun encodeSuccess(id: String?, data: JsonObject): String {
        val obj = buildJsonObject {
            if (id != null) put("id", id)
            put("ok", true)
            put("data", data)
        }
        val raw = json.encodeToString(JsonObject.serializer(), obj)
        if (raw.utf8ByteLength() < MAX_RESPONSE_BYTES || id == null) {
            return raw
        }
        val withoutId = buildJsonObject {
            put("ok", true)
            put("data", data)
        }
        return json.encodeToString(JsonObject.serializer(), withoutId)
    }

    private fun encodeError(id: String?, errorCode: String): String {
        val obj = buildJsonObject {
            if (id != null) put("id", id)
            put("ok", false)
            put("error", errorCode)
        }
        val raw = json.encodeToString(JsonObject.serializer(), obj)
        if (raw.utf8ByteLength() < MAX_RESPONSE_BYTES || id == null) {
            return raw
        }
        val withoutId = buildJsonObject {
            put("ok", false)
            put("error", errorCode)
        }
        return json.encodeToString(JsonObject.serializer(), withoutId)
    }

    private fun String.utf8ByteLength(): Int = toByteArray(StandardCharsets.UTF_8).size

    companion object {
        const val MAX_RESPONSE_BYTES = 4096

        const val ACTION_PING = "PING"
        const val ACTION_GET_STATE = "GET_STATE"
        const val ACTION_CMD_PLAY_PAUSE = "CMD_PLAY_PAUSE"
        const val ACTION_CMD_NEXT = "CMD_NEXT"
        const val ACTION_CMD_PREV = "CMD_PREV"
        const val ACTION_CMD_VOLUME = "CMD_VOLUME"
        const val ACTION_CMD_SHUFFLE = "CMD_SHUFFLE"
        const val ACTION_CMD_REPEAT = "CMD_REPEAT"
        const val ACTION_CMD_TOGGLE_SAVED = "CMD_TOGGLE_SAVED"
        const val ACTION_GET_RECENT = "GET_RECENT"
        const val ACTION_GET_ALBUMS = "GET_ALBUMS"
        const val ACTION_GET_ALBUM_TRACKS = "GET_ALBUM_TRACKS"
        const val ACTION_PLAY_ITEM = "PLAY_ITEM"

        const val ERROR_BAD_REQUEST = "BAD_REQUEST"
        const val ERROR_NOT_AUTHENTICATED = "NOT_AUTHENTICATED"
        const val ERROR_NO_ACTIVE_DEVICE = "NO_ACTIVE_DEVICE"
        const val ERROR_NETWORK_ERROR = "NETWORK_ERROR"
        const val ERROR_SPOTIFY_ERROR = "SPOTIFY_ERROR"

        private val EMPTY_JSON_OBJECT = JsonObject(emptyMap())
        private val PONG_DATA = buildJsonObject { put("pong", true) }
    }
}
