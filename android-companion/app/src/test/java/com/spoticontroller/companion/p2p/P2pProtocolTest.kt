package com.spoticontroller.companion.p2p

import com.spoticontroller.companion.auth.AccessTokenProvider
import com.spoticontroller.companion.spotify.SpotifyApiClient
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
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
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

class P2pProtocolTest {

    private lateinit var server: MockWebServer
    private lateinit var tokenProvider: MutableTokenProvider
    private lateinit var apiClient: SpotifyApiClient
    private lateinit var protocol: P2pProtocol
    private lateinit var savedProtocol: P2pProtocol
    private val json = Json { ignoreUnknownKeys = true }

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        tokenProvider = MutableTokenProvider()
        val okHttp = OkHttpClient.Builder()
            .connectTimeout(2, TimeUnit.SECONDS)
            .readTimeout(2, TimeUnit.SECONDS)
            .build()
        val baseUrl = server.url("/v1").toString().trimEnd('/')
        apiClient = SpotifyApiClient(
            tokenProvider = tokenProvider,
            httpClient = okHttp,
            baseUrl = baseUrl,
            checkSavedTracks = false,
        )
        protocol = P2pProtocol(apiClient)
        savedProtocol = P2pProtocol(
            SpotifyApiClient(
                tokenProvider = tokenProvider,
                httpClient = okHttp,
                baseUrl = baseUrl,
                checkSavedTracks = true,
            )
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `bare PING returns pong payload without id`() {
        val raw = protocol.handleRequest("  PING  ")
        val obj = json.parseToJsonElement(raw).jsonObject

        assertNull(obj["id"])
        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        assertTrue(obj["data"]!!.jsonObject["pong"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun `JSON PING echoes id and returns pong`() {
        val raw = protocol.handleRequest("""{"id":"ping-1","action":"PING"}""")
        val obj = json.parseToJsonElement(raw).jsonObject

        assertEquals("ping-1", obj["id"]!!.jsonPrimitive.content)
        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        assertTrue(obj["data"]!!.jsonObject["pong"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun `GET_STATE returns CompactPlayback fields`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "is_playing": true,
                  "shuffle_state": false,
                  "repeat_state": "context",
                  "device": { "volume_percent": 65 },
                  "item": {
                    "id": "trk-1",
                    "name": "Time",
                    "uri": "spotify:track:trk-1",
                    "artists": [{ "name": "Pink Floyd" }]
                  }
                }
                """.trimIndent()
            )
        )

        val raw = protocol.handleRequest("""{"id":"s-1","action":"GET_STATE"}""")
        val obj = json.parseToJsonElement(raw).jsonObject

        assertEquals("s-1", obj["id"]!!.jsonPrimitive.content)
        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        val data = obj["data"]!!.jsonObject
        assertTrue(data["isPlaying"]!!.jsonPrimitive.boolean)
        assertEquals("Time", data["track"]!!.jsonPrimitive.content)
        assertEquals("Pink Floyd", data["artist"]!!.jsonPrimitive.content)
        assertEquals(65, data["volume"]!!.jsonPrimitive.int)
        assertFalse(data["shuffle"]!!.jsonPrimitive.boolean)
        assertEquals("context", data["repeat"]!!.jsonPrimitive.content)
        assertEquals("spotify:track:trk-1", data["uri"]!!.jsonPrimitive.content)
    }

    @Test
    fun `playback control actions dispatch to SpotifyApiClient and return empty data`() {
        repeat(7) {
            server.enqueue(MockResponse().setResponseCode(204))
        }

        val cases = listOf(
            """{"id":"c1","action":"CMD_PLAY_PAUSE","payload":{"currentlyPlaying":true}}""" to ("PUT" to "/v1/me/player/pause"),
            """{"id":"c2","action":"CMD_PLAY_PAUSE","payload":{"currentlyPlaying":false}}""" to ("PUT" to "/v1/me/player/play"),
            """{"id":"c3","action":"CMD_NEXT"}""" to ("POST" to "/v1/me/player/next"),
            """{"id":"c4","action":"CMD_PREV"}""" to ("POST" to "/v1/me/player/previous"),
            """{"id":"c5","action":"CMD_VOLUME","payload":{"percent":42}}""" to ("PUT" to "/v1/me/player/volume?volume_percent=42"),
            """{"id":"c6","action":"CMD_SHUFFLE","payload":{"enabled":true}}""" to ("PUT" to "/v1/me/player/shuffle?state=true"),
            """{"id":"c7","action":"CMD_REPEAT","payload":{"mode":"track"}}""" to ("PUT" to "/v1/me/player/repeat?state=track"),
        )

        cases.forEachIndexed { idx, (requestJson, expectedHttp) ->
            val raw = protocol.handleRequest(requestJson)
            val obj = json.parseToJsonElement(raw).jsonObject
            assertEquals("c${idx + 1}", obj["id"]!!.jsonPrimitive.content)
            assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
            assertEquals(0, obj["data"]!!.jsonObject.size)

            val recorded = server.takeRequest()
            assertEquals(expectedHttp.first, recorded.method)
            assertEquals(expectedHttp.second, recorded.path)
        }
    }

    @Test
    fun `GET_RECENT uses default limit 8 and maps CompactTrack items`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "items": [
                    {
                      "track": {
                        "id": "t1",
                        "name": "Track One",
                        "uri": "spotify:track:t1",
                        "artists": [{ "name": "Artist A" }]
                      }
                    }
                  ]
                }
                """.trimIndent()
            )
        )

        val raw = protocol.handleRequest("""{"id":"r1","action":"GET_RECENT"}""")
        val obj = json.parseToJsonElement(raw).jsonObject

        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        val items = obj["data"]!!.jsonObject["items"]!!.jsonArray
        assertEquals(1, items.size)
        assertEquals("t1", items[0].jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals("Track One", items[0].jsonObject["name"]!!.jsonPrimitive.content)
        assertEquals("Artist A", items[0].jsonObject["artist"]!!.jsonPrimitive.content)
        assertEquals("spotify:track:t1", items[0].jsonObject["uri"]!!.jsonPrimitive.content)

        val recorded = server.takeRequest()
        assertEquals("/v1/me/player/recently-played?limit=8", recorded.path)
    }

    @Test
    fun `GET_ALBUMS computes hasMore based on clamped limit`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "items": [
                    { "album": { "id": "a1", "name": "Album 1", "uri": "spotify:album:a1", "artists": [{ "name": "Art 1" }] } },
                    { "album": { "id": "a2", "name": "Album 2", "uri": "spotify:album:a2", "artists": [{ "name": "Art 2" }] } }
                  ]
                }
                """.trimIndent()
            )
        )
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "items": [
                    { "album": { "id": "a3", "name": "Album 3", "uri": "spotify:album:a3", "artists": [{ "name": "Art 3" }] } }
                  ]
                }
                """.trimIndent()
            )
        )

        val fullPage = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"al1","action":"GET_ALBUMS","payload":{"limit":2,"offset":0}}""")
        ).jsonObject
        assertTrue(fullPage["ok"]!!.jsonPrimitive.boolean)
        assertEquals(2, fullPage["data"]!!.jsonObject["items"]!!.jsonArray.size)
        assertTrue(fullPage["data"]!!.jsonObject["hasMore"]!!.jsonPrimitive.boolean)
        assertEquals("/v1/me/albums?limit=2&offset=0", server.takeRequest().path)

        val partialPage = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"al2","action":"GET_ALBUMS","payload":{"limit":2,"offset":2}}""")
        ).jsonObject
        assertTrue(partialPage["ok"]!!.jsonPrimitive.boolean)
        assertEquals(1, partialPage["data"]!!.jsonObject["items"]!!.jsonArray.size)
        assertFalse(partialPage["data"]!!.jsonObject["hasMore"]!!.jsonPrimitive.boolean)
        assertEquals("/v1/me/albums?limit=2&offset=2", server.takeRequest().path)
    }

    @Test
    fun `GET_ALBUM_TRACKS fetches album tracks with pagination and hasMore`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "items": [
                    { "id": "t1", "name": "Intro", "uri": "spotify:track:t1", "artists": [{ "name": "Band" }] }
                  ]
                }
                """.trimIndent()
            )
        )

        val raw = protocol.handleRequest(
            """{"id":"at1","action":"GET_ALBUM_TRACKS","payload":{"albumId":"alb-99","limit":5,"offset":10}}"""
        )
        val obj = json.parseToJsonElement(raw).jsonObject

        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        val data = obj["data"]!!.jsonObject
        assertEquals(1, data["items"]!!.jsonArray.size)
        assertFalse(data["hasMore"]!!.jsonPrimitive.boolean)
        assertEquals("/v1/albums/alb-99/tracks?limit=5&offset=10", server.takeRequest().path)
    }

    @Test
    fun `PLAY_ITEM sends uri and optional contextUri`() {
        server.enqueue(MockResponse().setResponseCode(204))
        server.enqueue(MockResponse().setResponseCode(204))

        val res1 = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"p1","action":"PLAY_ITEM","payload":{"uri":"spotify:track:t1"}}""")
        ).jsonObject
        assertTrue(res1["ok"]!!.jsonPrimitive.boolean)
        val body1 = server.takeRequest().body.readUtf8()
        assertTrue(body1.contains("spotify:track:t1"))
        assertFalse(body1.contains("context_uri"))

        val res2 = json.parseToJsonElement(
            protocol.handleRequest(
                """{"id":"p2","action":"PLAY_ITEM","payload":{"uri":"spotify:track:t2","contextUri":"spotify:album:a1"}}"""
            )
        ).jsonObject
        assertTrue(res2["ok"]!!.jsonPrimitive.boolean)
        val body2 = server.takeRequest().body.readUtf8()
        assertTrue(body2.contains("spotify:album:a1"))
        assertTrue(body2.contains("spotify:track:t2"))
    }

    @Test
    fun `malformed JSON, unknown action, and missing payload fields return BAD_REQUEST`() {
        val invalidInputs = listOf(
            "" to null,
            "{not-json" to null,
            "[1,2,3]" to null,
            """{"id":"bad-1","action":"UNKNOWN_ACTION"}""" to "bad-1",
            """{"id":"bad-2"}""" to "bad-2",
            """{"id":"bad-3","action":"CMD_PLAY_PAUSE","payload":{}}""" to "bad-3",
            """{"id":"bad-4","action":"CMD_PLAY_PAUSE","payload":{"currentlyPlaying":"true"}}""" to "bad-4",
            """{"id":"bad-5","action":"CMD_VOLUME"}""" to "bad-5",
            """{"id":"bad-6","action":"CMD_SHUFFLE","payload":{}}""" to "bad-6",
            """{"id":"bad-7","action":"CMD_REPEAT","payload":{"mode":""}}""" to "bad-7",
            """{"id":"bad-8","action":"GET_ALBUM_TRACKS","payload":{}}""" to "bad-8",
            """{"id":"bad-9","action":"PLAY_ITEM","payload":{"uri":"   "}}""" to "bad-9",
            """{"id":"bad-10","action":"GET_RECENT","payload":"not-an-object"}""" to "bad-10",
        )

        invalidInputs.forEach { (input, expectedId) ->
            val obj = json.parseToJsonElement(protocol.handleRequest(input)).jsonObject
            assertFalse("Expected ok=false for $input", obj["ok"]!!.jsonPrimitive.boolean)
            assertEquals("BAD_REQUEST", obj["error"]!!.jsonPrimitive.content)
            if (expectedId == null) {
                assertNull(obj["id"])
            } else {
                assertEquals(expectedId, obj["id"]!!.jsonPrimitive.content)
            }
        }
    }

    @Test
    fun `ApiError variants map to expected protocol error codes`() {
        // NotAuthenticated
        tokenProvider.nextTokenResult = Result.failure(IllegalStateException("Not authenticated"))
        val unauth = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"e1","action":"GET_STATE"}""")
        ).jsonObject
        assertFalse(unauth["ok"]!!.jsonPrimitive.boolean)
        assertEquals("NOT_AUTHENTICATED", unauth["error"]!!.jsonPrimitive.content)
        assertEquals("e1", unauth["id"]!!.jsonPrimitive.content)

        // NoActiveDevice
        tokenProvider.nextTokenResult = Result.success("valid-token")
        server.enqueue(MockResponse().setResponseCode(204))
        val noDevice = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"e2","action":"GET_STATE"}""")
        ).jsonObject
        assertFalse(noDevice["ok"]!!.jsonPrimitive.boolean)
        assertEquals("NO_ACTIVE_DEVICE", noDevice["error"]!!.jsonPrimitive.content)

        // HttpError -> SPOTIFY_ERROR
        server.enqueue(MockResponse().setResponseCode(500).setBody("""{"error":{"message":"Boom"}}"""))
        val httpErr = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"e3","action":"CMD_NEXT"}""")
        ).jsonObject
        assertFalse(httpErr["ok"]!!.jsonPrimitive.boolean)
        assertEquals("SPOTIFY_ERROR", httpErr["error"]!!.jsonPrimitive.content)

        // NetworkError -> NETWORK_ERROR
        tokenProvider.nextTokenResult = Result.failure(IOException("timeout"))
        val netErr = json.parseToJsonElement(
            protocol.handleRequest("""{"id":"e4","action":"CMD_PREV"}""")
        ).jsonObject
        assertFalse(netErr["ok"]!!.jsonPrimitive.boolean)
        assertEquals("NETWORK_ERROR", netErr["error"]!!.jsonPrimitive.content)
    }

    @Test
    fun `list responses exceeding 4095 bytes trim trailing items to stay strictly under 4096 bytes`() {
        val longIdPrefix = "id-" + "x".repeat(220)
        val longUriPrefix = "spotify:track:" + "u".repeat(320)
        val itemsJson = (1..10).joinToString(",") { idx ->
            """
            {
              "track": {
                "id": "$longIdPrefix-$idx",
                "name": "Track Title $idx with extra padding",
                "uri": "$longUriPrefix-$idx",
                "artists": [{ "name": "Artist Name $idx" }]
              }
            }
            """.trimIndent()
        }
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"items":[$itemsJson]}"""))

        val raw = protocol.handleRequest("""{"id":"big-1","action":"GET_RECENT","payload":{"limit":10}}""")
        val byteLen = raw.toByteArray(StandardCharsets.UTF_8).size
        assertTrue("Expected < 4096 bytes, got $byteLen", byteLen < 4096)

        val obj = json.parseToJsonElement(raw).jsonObject
        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        val items = obj["data"]!!.jsonObject["items"]!!.jsonArray
        assertTrue("Expected non-empty trimmed list", items.isNotEmpty())
        assertTrue("Expected trailing items trimmed from 10", items.size < 10)
        assertEquals("$longIdPrefix-1", items[0].jsonObject["id"]!!.jsonPrimitive.content)
    }

    @Test
    fun `GET_STATE serializes extended CompactPlayback fields under 4096 UTF-8 bytes`() {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "is_playing": true,
                  "progress_ms": 64000,
                  "shuffle_state": false,
                  "repeat_state": "context",
                  "context": { "uri": "spotify:album:alb-77" },
                  "device": { "name": "Galaxy A56", "volume_percent": 65 },
                  "actions": { "disallows": { "skipping_prev": false, "skipping_next": true } },
                  "item": {
                    "id": "trk-77",
                    "name": "Money",
                    "uri": "spotify:track:trk-77",
                    "duration_ms": 382000,
                    "artists": [{ "name": "Pink Floyd" }]
                  }
                }
                """.trimIndent()
            )
        )
        server.enqueue(MockResponse().setResponseCode(200).setBody("[true]"))

        val raw = savedProtocol.handleRequest("""{"id":"s-ext","action":"GET_STATE"}""")
        val byteLen = raw.toByteArray(StandardCharsets.UTF_8).size
        assertTrue("Expected < 4096 bytes, got $byteLen", byteLen < 4096)

        val obj = json.parseToJsonElement(raw).jsonObject
        assertEquals("s-ext", obj["id"]!!.jsonPrimitive.content)
        assertTrue(obj["ok"]!!.jsonPrimitive.boolean)
        val data = obj["data"]!!.jsonObject
        assertEquals("trk-77", data["trackId"]!!.jsonPrimitive.content)
        assertEquals("spotify:album:alb-77", data["contextUri"]!!.jsonPrimitive.content)
        assertEquals(64000L, data["progressMs"]!!.jsonPrimitive.long)
        assertEquals(382000L, data["durationMs"]!!.jsonPrimitive.long)
        assertTrue(data["isSaved"]!!.jsonPrimitive.boolean)
        assertEquals("Galaxy A56", data["deviceName"]!!.jsonPrimitive.content)
        assertTrue(data["canPrev"]!!.jsonPrimitive.boolean)
        assertFalse(data["canNext"]!!.jsonPrimitive.boolean)
    }

    @Test
    fun `CMD_TOGGLE_SAVED dispatches PUT and DELETE and returns updated isSaved boolean`() {
        server.enqueue(MockResponse().setResponseCode(200))
        server.enqueue(MockResponse().setResponseCode(200))

        val saveRaw = savedProtocol.handleRequest(
            """{"id":"sav-1","action":"CMD_TOGGLE_SAVED","payload":{"trackId":"trk-1","save":true}}"""
        )
        assertTrue(saveRaw.toByteArray(StandardCharsets.UTF_8).size < 4096)
        val saveObj = json.parseToJsonElement(saveRaw).jsonObject
        assertEquals("sav-1", saveObj["id"]!!.jsonPrimitive.content)
        assertTrue(saveObj["ok"]!!.jsonPrimitive.boolean)
        assertTrue(saveObj["data"]!!.jsonObject["isSaved"]!!.jsonPrimitive.boolean)
        val putReq = server.takeRequest()
        assertEquals("PUT", putReq.method)
        assertEquals("/v1/me/tracks?ids=trk-1", putReq.path)

        val unsaveRaw = savedProtocol.handleRequest(
            """{"id":"sav-2","action":"CMD_TOGGLE_SAVED","payload":{"trackId":"trk-1","save":false}}"""
        )
        val unsaveObj = json.parseToJsonElement(unsaveRaw).jsonObject
        assertEquals("sav-2", unsaveObj["id"]!!.jsonPrimitive.content)
        assertTrue(unsaveObj["ok"]!!.jsonPrimitive.boolean)
        assertFalse(unsaveObj["data"]!!.jsonObject["isSaved"]!!.jsonPrimitive.boolean)
        val delReq = server.takeRequest()
        assertEquals("DELETE", delReq.method)
        assertEquals("/v1/me/tracks?ids=trk-1", delReq.path)
    }

    @Test
    fun `CMD_TOGGLE_SAVED validates payload and maps 403 to NOT_AUTHENTICATED`() {
        val invalidPayloads = listOf(
            """{"id":"bad-s1","action":"CMD_TOGGLE_SAVED","payload":{}}""",
            """{"id":"bad-s2","action":"CMD_TOGGLE_SAVED","payload":{"trackId":"   ","save":true}}""",
            """{"id":"bad-s3","action":"CMD_TOGGLE_SAVED","payload":{"trackId":"trk-1"}}""",
            """{"id":"bad-s4","action":"CMD_TOGGLE_SAVED","payload":{"trackId":"trk-1","save":"true"}}""",
        )
        invalidPayloads.forEach { rawReq ->
            val obj = json.parseToJsonElement(savedProtocol.handleRequest(rawReq)).jsonObject
            assertFalse(obj["ok"]!!.jsonPrimitive.boolean)
            assertEquals("BAD_REQUEST", obj["error"]!!.jsonPrimitive.content)
        }

        server.enqueue(
            MockResponse()
                .setResponseCode(403)
                .setBody("""{"error":{"status":403,"message":"Insufficient client scope"}}""")
        )
        val forbiddenObj = json.parseToJsonElement(
            savedProtocol.handleRequest(
                """{"id":"forb-1","action":"CMD_TOGGLE_SAVED","payload":{"trackId":"trk-1","save":true}}"""
            )
        ).jsonObject
        assertEquals("forb-1", forbiddenObj["id"]!!.jsonPrimitive.content)
        assertFalse(forbiddenObj["ok"]!!.jsonPrimitive.boolean)
        assertEquals("NOT_AUTHENTICATED", forbiddenObj["error"]!!.jsonPrimitive.content)
    }

    private class MutableTokenProvider : AccessTokenProvider {
        var nextTokenResult: Result<String> = Result.success("test-token")
        override fun getValidAccessToken(): Result<String> = nextTokenResult
        override fun refreshAccessToken(): Result<String> = nextTokenResult
    }
}
