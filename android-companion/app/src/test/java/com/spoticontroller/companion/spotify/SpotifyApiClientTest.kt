package com.spoticontroller.companion.spotify

import com.spoticontroller.companion.auth.AccessTokenProvider
import com.spoticontroller.companion.auth.SpotifyAuthException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

class SpotifyApiClientTest {

    private lateinit var server: MockWebServer
    private lateinit var tokenProvider: FakeAccessTokenProvider
    private lateinit var fakeClock: AtomicLong
    private lateinit var client: SpotifyApiClient
    private lateinit var savedCheckClient: SpotifyApiClient

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        tokenProvider = FakeAccessTokenProvider()
        fakeClock = AtomicLong(1_700_000_000_000L)
        val okHttp = OkHttpClient.Builder()
            .connectTimeout(2, TimeUnit.SECONDS)
            .readTimeout(2, TimeUnit.SECONDS)
            .build()
        val baseUrl = server.url("/v1").toString().trimEnd('/')
        client = SpotifyApiClient(
            tokenProvider = tokenProvider,
            httpClient = okHttp,
            baseUrl = baseUrl,
            checkSavedTracks = false,
            clock = { fakeClock.get() },
        )
        savedCheckClient = SpotifyApiClient(
            tokenProvider = tokenProvider,
            httpClient = okHttp,
            baseUrl = baseUrl,
            checkSavedTracks = true,
            clock = { fakeClock.get() },
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `getCurrentPlayback maps response to CompactPlayback and truncates long names`() {
        val longTrack = "A Very Long Track Title That Definitely Exceeds Forty Eight Characters"
        val longArtist1 = "Artist One With A Super Long Name"
        val longArtist2 = "Artist Two Also Very Long Name"
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "is_playing": true,
                      "shuffle_state": true,
                      "repeat_state": "context",
                      "device": {
                        "id": "dev-1",
                        "name": "Living Room",
                        "volume_percent": 135
                      },
                      "item": {
                        "id": "trk-1",
                        "name": "$longTrack",
                        "uri": "spotify:track:trk-1",
                        "artists": [
                          {"name": "$longArtist1"},
                          {"name": "$longArtist2"}
                        ],
                        "album": {
                          "images": [{"url": "https://i.scdn.co/image/should-be-ignored"}]
                        }
                      }
                    }
                    """.trimIndent()
                )
        )

        val result = client.getCurrentPlayback()

        assertTrue(result is ApiResult.Success)
        val playback = (result as ApiResult.Success).value
        assertTrue(playback.isPlaying)
        assertTrue(playback.shuffle)
        assertEquals("context", playback.repeat)
        assertEquals(100, playback.volume)
        assertEquals("spotify:track:trk-1", playback.uri)
        assertTrue(playback.track.length <= 48)
        assertTrue(playback.artist.length <= 48)
        assertTrue(playback.track.startsWith("A Very Long Track Title"))
        assertTrue(playback.artist.startsWith("Artist One"))

        val recorded = server.takeRequest()
        assertEquals("GET", recorded.method)
        assertEquals("/v1/me/player", recorded.path)
        assertEquals("Bearer initial-access-token", recorded.getHeader("Authorization"))
    }

    @Test
    fun `getCurrentPlayback maps 204 No Content to NoActiveDevice`() {
        server.enqueue(MockResponse().setResponseCode(204))

        val result = client.getCurrentPlayback()

        assertEquals(ApiResult.Failure(ApiError.NoActiveDevice), result)
    }

    @Test
    fun `player commands send expected HTTP methods, paths, query params, and empty bodies`() {
        repeat(7) {
            server.enqueue(MockResponse().setResponseCode(204))
        }

        assertEquals(ApiResult.Success(Unit), client.togglePlayPause(currentlyPlaying = true))
        assertEquals(ApiResult.Success(Unit), client.togglePlayPause(currentlyPlaying = false))
        assertEquals(ApiResult.Success(Unit), client.nextTrack())
        assertEquals(ApiResult.Success(Unit), client.previousTrack())
        assertEquals(ApiResult.Success(Unit), client.setVolume(150))
        assertEquals(ApiResult.Success(Unit), client.setShuffle(true))
        assertEquals(ApiResult.Success(Unit), client.setRepeat("track"))

        val r1 = server.takeRequest()
        assertEquals("PUT", r1.method)
        assertEquals("/v1/me/player/pause", r1.path)

        val r2 = server.takeRequest()
        assertEquals("PUT", r2.method)
        assertEquals("/v1/me/player/play", r2.path)

        val r3 = server.takeRequest()
        assertEquals("POST", r3.method)
        assertEquals("/v1/me/player/next", r3.path)

        val r4 = server.takeRequest()
        assertEquals("POST", r4.method)
        assertEquals("/v1/me/player/previous", r4.path)

        val r5 = server.takeRequest()
        assertEquals("PUT", r5.method)
        assertEquals("/v1/me/player/volume?volume_percent=100", r5.path)

        val r6 = server.takeRequest()
        assertEquals("PUT", r6.method)
        assertEquals("/v1/me/player/shuffle?state=true", r6.path)

        val r7 = server.takeRequest()
        assertEquals("PUT", r7.method)
        assertEquals("/v1/me/player/repeat?state=track", r7.path)
    }

    @Test
    fun `setVolume clamps negative values to 0`() {
        server.enqueue(MockResponse().setResponseCode(204))

        val result = client.setVolume(-25)

        assertEquals(ApiResult.Success(Unit), result)
        val recorded = server.takeRequest()
        assertEquals("/v1/me/player/volume?volume_percent=0", recorded.path)
    }

    @Test
    fun `404 on player command maps to NoActiveDevice`() {
        server.enqueue(
            MockResponse()
                .setResponseCode(404)
                .setBody("""{"error":{"status":404,"message":"Player command failed: No active device found"}}""")
        )

        val result = client.nextTrack()

        assertEquals(ApiResult.Failure(ApiError.NoActiveDevice), result)
    }

    @Test
    fun `404 on non-player endpoint maps to HttpError`() {
        server.enqueue(
            MockResponse()
                .setResponseCode(404)
                .setBody("""{"error":{"status":404,"message":"Album not found"}}""")
        )

        val result = client.getAlbumTracks(albumId = "missing-album", limit = 8, offset = 0)

        assertTrue(result is ApiResult.Failure)
        val error = (result as ApiResult.Failure).error
        assertTrue(error is ApiError.HttpError)
        assertEquals(404, (error as ApiError.HttpError).code)
        assertTrue(error.message.contains("Album not found"))
    }

    @Test
    fun `401 triggers single token refresh and retries request with refreshed Bearer token`() {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":{"status":401,"message":"The access token expired"}}"""))
        server.enqueue(MockResponse().setResponseCode(204))

        val result = client.setShuffle(false)

        assertEquals(ApiResult.Success(Unit), result)
        assertEquals(1, tokenProvider.refreshCalls)
        assertEquals(2, server.requestCount)

        val firstAttempt = server.takeRequest()
        assertEquals("Bearer initial-access-token", firstAttempt.getHeader("Authorization"))
        val retryAttempt = server.takeRequest()
        assertEquals("Bearer refreshed-access-token", retryAttempt.getHeader("Authorization"))
        assertEquals("/v1/me/player/shuffle?state=false", retryAttempt.path)
    }

    @Test
    fun `401 when refresh fails returns NotAuthenticated without retrying`() {
        tokenProvider.refreshResult = Result.failure(IllegalStateException("Refresh revoked"))
        server.enqueue(MockResponse().setResponseCode(401))

        val result = client.nextTrack()

        assertEquals(ApiResult.Failure(ApiError.NotAuthenticated), result)
        assertEquals(1, tokenProvider.refreshCalls)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `401 after retry still returns NotAuthenticated and refreshes only once`() {
        server.enqueue(MockResponse().setResponseCode(401))
        server.enqueue(MockResponse().setResponseCode(401))

        val result = client.getCurrentPlayback()

        assertEquals(ApiResult.Failure(ApiError.NotAuthenticated), result)
        assertEquals(1, tokenProvider.refreshCalls)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `initial getValidAccessToken failure returns NotAuthenticated without network request`() {
        tokenProvider.validResult = Result.failure(IllegalStateException("Not logged in"))

        val result = client.getCurrentPlayback()

        assertEquals(ApiResult.Failure(ApiError.NotAuthenticated), result)
        assertEquals(0, server.requestCount)
        assertEquals(0, tokenProvider.refreshCalls)
    }

    @Test
    fun `getRecentTracks clamps limit to 1-10 and maps CompactTrack list`() {
        val longName = "Track Name That Is Way Too Long For The Watch Display Screen"
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "items": [
                        {
                          "track": {
                            "id": "t1",
                            "name": "$longName",
                            "uri": "spotify:track:t1",
                            "artists": [{"name": "Artist A"}],
                            "album": {"images": [{"url": "https://ignored"}]}
                          }
                        }
                      ]
                    }
                    """.trimIndent()
                )
        )

        val result = client.getRecentTracks(limit = 50)

        assertTrue(result is ApiResult.Success)
        val tracks = (result as ApiResult.Success).value
        assertEquals(1, tracks.size)
        assertEquals("t1", tracks[0].id)
        assertEquals("spotify:track:t1", tracks[0].uri)
        assertEquals("Artist A", tracks[0].artist)
        assertTrue(tracks[0].name.length <= 48)

        val recorded = server.takeRequest()
        assertEquals("/v1/me/player/recently-played?limit=10", recorded.path)
    }

    @Test
    fun `getSavedAlbums clamps limit and offset and maps CompactAlbum list`() {
        val longAlbum = "An Album Title That Also Exceeds Forty Eight Characters Limit Easily"
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "items": [
                        {
                          "album": {
                            "id": "alb-1",
                            "name": "$longAlbum",
                            "uri": "spotify:album:alb-1",
                            "artists": [{"name": "Artist One"}, {"name": "Artist Two"}],
                            "images": [{"url": "https://ignored"}]
                          }
                        }
                      ]
                    }
                    """.trimIndent()
                )
        )

        val result = client.getSavedAlbums(limit = 0, offset = -5)

        assertTrue(result is ApiResult.Success)
        val albums = (result as ApiResult.Success).value
        assertEquals(1, albums.size)
        assertEquals("alb-1", albums[0].id)
        assertEquals("spotify:album:alb-1", albums[0].uri)
        assertEquals("Artist One, Artist Two", albums[0].artist)
        assertTrue(albums[0].name.length <= 48)

        val recorded = server.takeRequest()
        assertEquals("/v1/me/albums?limit=1&offset=0", recorded.path)
    }

    @Test
    fun `getAlbumTracks clamps parameters and maps CompactTrack list`() {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "items": [
                        {
                          "id": "trk-9",
                          "name": "Short Track",
                          "uri": "spotify:track:trk-9",
                          "artists": [{"name": "Solo Artist"}]
                        }
                      ]
                    }
                    """.trimIndent()
                )
        )

        val result = client.getAlbumTracks(albumId = "alb-9", limit = 8, offset = 16)

        assertTrue(result is ApiResult.Success)
        val tracks = (result as ApiResult.Success).value
        assertEquals(
            listOf(
                CompactTrack(
                    id = "trk-9",
                    name = "Short Track",
                    artist = "Solo Artist",
                    uri = "spotify:track:trk-9",
                )
            ),
            tracks
        )

        val recorded = server.takeRequest()
        assertEquals("/v1/albums/alb-9/tracks?limit=8&offset=16", recorded.path)
    }

    @Test
    fun `playItem sends uris array when contextUri is null and context_uri with offset when non-null`() {
        server.enqueue(MockResponse().setResponseCode(204))
        server.enqueue(MockResponse().setResponseCode(204))

        assertEquals(
            ApiResult.Success(Unit),
            client.playItem(uri = "spotify:track:t1", contextUri = null)
        )
        assertEquals(
            ApiResult.Success(Unit),
            client.playItem(uri = "spotify:track:t2", contextUri = "spotify:album:a1")
        )

        val req1 = server.takeRequest()
        assertEquals("PUT", req1.method)
        assertEquals("/v1/me/player/play", req1.path)
        val json1 = Json.parseToJsonElement(req1.body.readUtf8()).jsonObject
        assertEquals("spotify:track:t1", json1["uris"]!!.jsonArray[0].jsonPrimitive.content)
        assertNull(json1["context_uri"])

        val req2 = server.takeRequest()
        assertEquals("PUT", req2.method)
        assertEquals("/v1/me/player/play", req2.path)
        val json2 = Json.parseToJsonElement(req2.body.readUtf8()).jsonObject
        assertEquals("spotify:album:a1", json2["context_uri"]!!.jsonPrimitive.content)
        assertEquals("spotify:track:t2", json2["offset"]!!.jsonObject["uri"]!!.jsonPrimitive.content)
        assertFalse(json2.containsKey("uris"))
    }

    @Test
    fun `500 HTTP error and network IOException map to HttpError and NetworkError`() {
        server.enqueue(
            MockResponse()
                .setResponseCode(500)
                .setBody("""{"error":{"status":500,"message":"Internal Server Error"}}""")
        )

        val httpResult = client.getRecentTracks()
        assertTrue(httpResult is ApiResult.Failure)
        val httpErr = (httpResult as ApiResult.Failure).error
        assertTrue(httpErr is ApiError.HttpError)
        assertEquals(500, (httpErr as ApiError.HttpError).code)

        server.shutdown()
        val netResult = client.getRecentTracks()
        assertTrue(netResult is ApiResult.Failure)
        assertTrue((netResult as ApiResult.Failure).error is ApiError.NetworkError)
    }

    @Test
    fun `getValidAccessToken IOException maps to NetworkError and SpotifyAuthException maps to NotAuthenticated`() {
        tokenProvider.validResult = Result.failure(IOException("Timeout reaching Spotify token endpoint"))

        val ioResult = client.getCurrentPlayback()

        assertEquals(ApiResult.Failure(ApiError.NetworkError("Timeout reaching Spotify token endpoint")), ioResult)
        assertEquals(0, server.requestCount)

        tokenProvider.validResult = Result.failure(SpotifyAuthException(400, "invalid_grant"))

        val authResult = client.getCurrentPlayback()

        assertEquals(ApiResult.Failure(ApiError.NotAuthenticated), authResult)
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `401 refresh IOException maps to NetworkError and SpotifyAuthException maps to NotAuthenticated`() {
        tokenProvider.refreshResult = Result.failure(IOException("Offline during refresh"))
        server.enqueue(MockResponse().setResponseCode(401))

        val ioResult = client.nextTrack()

        assertEquals(ApiResult.Failure(ApiError.NetworkError("Offline during refresh")), ioResult)
        assertEquals(1, tokenProvider.refreshCalls)
        assertEquals(1, server.requestCount)

        tokenProvider.refreshResult = Result.failure(SpotifyAuthException(400, "Refresh token revoked"))
        server.enqueue(MockResponse().setResponseCode(401))

        val authResult = client.nextTrack()

        assertEquals(ApiResult.Failure(ApiError.NotAuthenticated), authResult)
        assertEquals(2, tokenProvider.refreshCalls)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `getCurrentPlayback maps progressMs, durationMs, trackId, contextUri, deviceName, canPrev, canNext, and caches isSaved for 30s`() {
        val playerBody = """
            {
              "is_playing": true,
              "progress_ms": 42000,
              "shuffle_state": false,
              "repeat_state": "off",
              "context": {
                "uri": "spotify:album:alb-1"
              },
              "device": {
                "name": "Galaxy A56",
                "volume_percent": 75
              },
              "actions": {
                "disallows": {
                  "skipping_prev": true,
                  "skipping_next": false
                }
              },
              "item": {
                "id": "trk-9",
                "name": "Track Nine",
                "uri": "spotify:track:trk-9",
                "duration_ms": 180000,
                "artists": [{"name": "Artist Nine"}]
              }
            }
        """.trimIndent()
        server.enqueue(MockResponse().setResponseCode(200).setBody(playerBody))
        server.enqueue(MockResponse().setResponseCode(200).setBody("[true]"))

        val firstResult = savedCheckClient.getCurrentPlayback()
        assertTrue(firstResult is ApiResult.Success)
        val first = (firstResult as ApiResult.Success).value
        assertEquals("trk-9", first.trackId)
        assertEquals("spotify:album:alb-1", first.contextUri)
        assertEquals(42000L, first.progressMs)
        assertEquals(180000L, first.durationMs)
        assertTrue(first.isSaved)
        assertEquals("Galaxy A56", first.deviceName)
        assertFalse(first.canPrev)
        assertTrue(first.canNext)

        val playerReq1 = server.takeRequest()
        assertEquals("/v1/me/player", playerReq1.path)
        val containsReq1 = server.takeRequest()
        assertEquals("GET", containsReq1.method)
        assertEquals("/v1/me/tracks/contains?ids=trk-9", containsReq1.path)

        // Within 30s TTL: uses cached isSaved without calling /contains again
        fakeClock.addAndGet(10_000L)
        server.enqueue(MockResponse().setResponseCode(200).setBody(playerBody))

        val secondResult = savedCheckClient.getCurrentPlayback()
        assertTrue(secondResult is ApiResult.Success)
        assertTrue((secondResult as ApiResult.Success).value.isSaved)
        assertEquals(3, server.requestCount)
        server.takeRequest()

        // After 30s TTL: refreshes /contains
        fakeClock.addAndGet(25_000L)
        server.enqueue(MockResponse().setResponseCode(200).setBody(playerBody))
        server.enqueue(MockResponse().setResponseCode(200).setBody("[false]"))

        val thirdResult = savedCheckClient.getCurrentPlayback()
        assertTrue(thirdResult is ApiResult.Success)
        assertFalse((thirdResult as ApiResult.Success).value.isSaved)
        assertEquals(5, server.requestCount)
    }

    @Test
    fun `getCurrentPlayback degrades 403 on contains to isSaved false and skips contains when item id is blank`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "is_playing": true,
                  "progress_ms": 5000,
                  "item": {
                    "id": "trk-403",
                    "name": "Track Forbidden",
                    "uri": "spotify:track:trk-403",
                    "duration_ms": 120000,
                    "artists": [{"name": "Artist"}]
                  }
                }
                """.trimIndent()
            )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(403)
                .setBody("""{"error":{"status":403,"message":"Insufficient client scope"}}""")
        )

        val forbiddenContains = savedCheckClient.getCurrentPlayback()
        assertTrue(forbiddenContains is ApiResult.Success)
        assertFalse((forbiddenContains as ApiResult.Success).value.isSaved)
        assertEquals(2, server.requestCount)
        server.takeRequest()
        server.takeRequest()

        // Null item (e.g. ad/podcast/idle): skips /contains and clamps progress/duration to 0
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "is_playing": false,
                  "progress_ms": null,
                  "item": null
                }
                """.trimIndent()
            )
        )

        val nullItemResult = savedCheckClient.getCurrentPlayback()
        assertTrue(nullItemResult is ApiResult.Success)
        val nullPlayback = (nullItemResult as ApiResult.Success).value
        assertNull(nullPlayback.trackId)
        assertEquals(0L, nullPlayback.progressMs)
        assertEquals(0L, nullPlayback.durationMs)
        assertFalse(nullPlayback.isSaved)
        assertEquals(3, server.requestCount)
    }

    @Test
    fun `setTrackSaved sends PUT or DELETE to me tracks, updates cache, and maps 403 to NotAuthenticated`() {
        server.enqueue(MockResponse().setResponseCode(200))
        val saveRes = savedCheckClient.setTrackSaved("trk-9", saved = true)
        assertEquals(ApiResult.Success(true), saveRes)
        val putReq = server.takeRequest()
        assertEquals("PUT", putReq.method)
        assertEquals("/v1/me/tracks?ids=trk-9", putReq.path)

        // Subsequent getCurrentPlayback uses updated cache without /contains network call
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "is_playing": true,
                  "item": {
                    "id": "trk-9",
                    "name": "Track Nine",
                    "uri": "spotify:track:trk-9",
                    "duration_ms": 180000,
                    "artists": [{"name": "Artist Nine"}]
                  }
                }
                """.trimIndent()
            )
        )
        val cachedState = savedCheckClient.getCurrentPlayback()
        assertTrue((cachedState as ApiResult.Success).value.isSaved)
        assertEquals(2, server.requestCount)
        server.takeRequest()

        server.enqueue(MockResponse().setResponseCode(200))
        val unsaveRes = savedCheckClient.setTrackSaved("trk-9", saved = false)
        assertEquals(ApiResult.Success(false), unsaveRes)
        val delReq = server.takeRequest()
        assertEquals("DELETE", delReq.method)
        assertEquals("/v1/me/tracks?ids=trk-9", delReq.path)

        server.enqueue(
            MockResponse()
                .setResponseCode(403)
                .setBody("""{"error":{"status":403,"message":"Insufficient client scope"}}""")
        )
        val forbiddenRes = savedCheckClient.setTrackSaved("trk-9", saved = true)
        assertEquals(ApiResult.Failure(ApiError.NotAuthenticated), forbiddenRes)
    }

    private class FakeAccessTokenProvider : AccessTokenProvider {
        var validResult: Result<String> = Result.success("initial-access-token")
        var refreshResult: Result<String> = Result.success("refreshed-access-token")
        var refreshCalls: Int = 0

        override fun getValidAccessToken(): Result<String> = validResult

        override fun refreshAccessToken(): Result<String> {
            refreshCalls++
            return refreshResult
        }
    }
}
