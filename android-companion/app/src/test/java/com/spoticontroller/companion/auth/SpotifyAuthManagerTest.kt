package com.spoticontroller.companion.auth

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

class SpotifyAuthManagerTest {

    private lateinit var server: MockWebServer
    private lateinit var tokenStore: InMemoryTokenStore
    private lateinit var fakeClock: AtomicLong

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        tokenStore = InMemoryTokenStore()
        fakeClock = AtomicLong(1_700_000_000_000L)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun createManager(expirySkewMs: Long = 30_000L): SpotifyAuthManager =
        SpotifyAuthManager(
            clientId = "test-client-id",
            redirectUri = "spoticontroller://callback",
            tokenStore = tokenStore,
            tokenEndpointUrl = server.url("/api/token").toString(),
            clock = { fakeClock.get() },
            expirySkewMs = expirySkewMs
        )

    @Test
    fun `generateCodeVerifier produces RFC 7636 URL-safe unpadded verifier`() {
        val verifier1 = PkceHelper.generateCodeVerifier()
        val verifier2 = PkceHelper.generateCodeVerifier()

        assertTrue(verifier1.length in 43..128)
        assertFalse(verifier1.contains('='))
        assertFalse(verifier1.contains('+'))
        assertFalse(verifier1.contains('/'))
        assertTrue(verifier1.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '_' })
        assertNotEquals(verifier1, verifier2)
    }

    @Test
    fun `generateCodeChallenge produces URL-safe Base64 SHA-256 without padding`() {
        // RFC 7636 Appendix B test vector
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        val expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"

        val challenge = PkceHelper.generateCodeChallenge(verifier)

        assertEquals(expectedChallenge, challenge)
        assertFalse(challenge.contains('='))
        assertFalse(challenge.contains('+'))
        assertFalse(challenge.contains('/'))
    }

    @Test
    fun `buildAuthUrl includes PKCE parameters and required Spotify scopes`() {
        val manager = createManager()
        val url = manager.buildAuthUrl(
            clientId = "my-client",
            redirectUri = "spoticontroller://callback",
            challenge = "test-challenge-123",
            state = "state-xyz"
        )

        val uri = URI(url)
        assertEquals("https", uri.scheme)
        assertEquals("accounts.spotify.com", uri.host)
        assertEquals("/authorize", uri.path)

        val params = parseQueryParams(uri.rawQuery)
        assertEquals("my-client", params["client_id"])
        assertEquals("code", params["response_type"])
        assertEquals("spoticontroller://callback", params["redirect_uri"])
        assertEquals("S256", params["code_challenge_method"])
        assertEquals("test-challenge-123", params["code_challenge"])
        assertEquals("state-xyz", params["state"])
        assertEquals(
            "user-read-playback-state user-modify-playback-state user-read-recently-played user-library-read user-library-modify",
            params["scope"]
        )
    }

    @Test
    fun `exchangeCode parses token response and persists TokenSet`() {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setHeader("Content-Type", "application/json")
                .setBody(
                    """
                    {
                      "access_token": "access-1",
                      "token_type": "Bearer",
                      "scope": "user-read-playback-state",
                      "expires_in": 3600,
                      "refresh_token": "refresh-1"
                    }
                    """.trimIndent()
                )
        )

        val manager = createManager()
        val result = manager.exchangeCode(code = "auth-code-123", verifier = "pkce-verifier-abc")

        assertTrue(result.isSuccess)
        val tokens = result.getOrThrow()
        assertEquals("access-1", tokens.accessToken)
        assertEquals("refresh-1", tokens.refreshToken)
        assertEquals(1_700_000_000_000L + 3_600_000L, tokens.expiresAtEpochMs)
        assertEquals(tokens, tokenStore.read())
        assertTrue(manager.isAuthenticated())

        val recorded = server.takeRequest()
        assertEquals("POST", recorded.method)
        val form = parseQueryParams(recorded.body.readUtf8())
        assertEquals("authorization_code", form["grant_type"])
        assertEquals("auth-code-123", form["code"])
        assertEquals("spoticontroller://callback", form["redirect_uri"])
        assertEquals("test-client-id", form["client_id"])
        assertEquals("pkce-verifier-abc", form["code_verifier"])
    }

    @Test
    fun `exchangeCode returns failure on HTTP error without persisting tokens`() {
        server.enqueue(
            MockResponse()
                .setResponseCode(400)
                .setBody("""{"error":"invalid_grant","error_description":"Invalid authorization code"}""")
        )

        val manager = createManager()
        val result = manager.exchangeCode(code = "bad-code", verifier = "verifier")

        assertTrue(result.isFailure)
        assertNull(tokenStore.read())
        assertFalse(manager.isAuthenticated())
    }

    @Test
    fun `getValidAccessToken returns cached token without network call when valid`() {
        tokenStore.write(
            TokenSet(
                accessToken = "cached-access",
                refreshToken = "refresh-1",
                expiresAtEpochMs = fakeClock.get() + 120_000L
            )
        )
        val manager = createManager(expirySkewMs = 30_000L)

        val result = manager.getValidAccessToken()

        assertTrue(result.isSuccess)
        assertEquals("cached-access", result.getOrThrow())
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `getValidAccessToken refreshes automatically when expiresAt at or before now`() {
        tokenStore.write(
            TokenSet(
                accessToken = "expired-access",
                refreshToken = "refresh-1",
                expiresAtEpochMs = fakeClock.get()
            )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "access_token": "refreshed-access-2",
                      "token_type": "Bearer",
                      "expires_in": 3600,
                      "refresh_token": "refresh-rotated-2"
                    }
                    """.trimIndent()
                )
        )

        val manager = createManager()
        val result = manager.getValidAccessToken()

        assertTrue(result.isSuccess)
        assertEquals("refreshed-access-2", result.getOrThrow())

        val stored = tokenStore.read()!!
        assertEquals("refreshed-access-2", stored.accessToken)
        assertEquals("refresh-rotated-2", stored.refreshToken)
        assertEquals(fakeClock.get() + 3_600_000L, stored.expiresAtEpochMs)

        val recorded = server.takeRequest()
        val form = parseQueryParams(recorded.body.readUtf8())
        assertEquals("refresh_token", form["grant_type"])
        assertEquals("refresh-1", form["refresh_token"])
        assertEquals("test-client-id", form["client_id"])
    }

    @Test
    fun `getValidAccessToken preserves existing refreshToken when omitted in refresh response`() {
        tokenStore.write(
            TokenSet(
                accessToken = "expiring-access",
                refreshToken = "original-refresh",
                expiresAtEpochMs = fakeClock.get() + 5_000L
            )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "access_token": "new-access",
                      "token_type": "Bearer",
                      "expires_in": 1800
                    }
                    """.trimIndent()
                )
        )

        val manager = createManager(expirySkewMs = 30_000L)
        val result = manager.getValidAccessToken()

        assertTrue(result.isSuccess)
        assertEquals("new-access", result.getOrThrow())
        assertEquals("original-refresh", tokenStore.read()?.refreshToken)
    }

    @Test
    fun `getValidAccessToken fails when not authenticated`() {
        val manager = createManager()
        val result = manager.getValidAccessToken()

        assertTrue(result.isFailure)
        assertFalse(manager.isAuthenticated())
        assertEquals(0, server.requestCount)
    }

    @Test
    fun `refreshAccessToken forces refresh even when local expiry has not elapsed`() {
        tokenStore.write(
            TokenSet(
                accessToken = "revoked-early-access",
                refreshToken = "refresh-1",
                expiresAtEpochMs = fakeClock.get() + 600_000L
            )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "access_token": "force-refreshed-access",
                      "token_type": "Bearer",
                      "expires_in": 3600,
                      "refresh_token": "refresh-2"
                    }
                    """.trimIndent()
                )
        )

        val manager = createManager()
        val result = manager.refreshAccessToken()

        assertTrue(result.isSuccess)
        assertEquals("force-refreshed-access", result.getOrThrow())
        assertEquals(1, server.requestCount)
        assertEquals("refresh-2", tokenStore.read()?.refreshToken)
    }

    @Test
    fun `concurrent getValidAccessToken calls perform only one refresh request`() {
        tokenStore.write(
            TokenSet(
                accessToken = "stale-access",
                refreshToken = "refresh-1",
                expiresAtEpochMs = fakeClock.get() - 1_000L
            )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBodyDelay(50, TimeUnit.MILLISECONDS)
                .setBody(
                    """
                    {
                      "access_token": "shared-fresh-access",
                      "token_type": "Bearer",
                      "expires_in": 3600,
                      "refresh_token": "refresh-2"
                    }
                    """.trimIndent()
                )
        )

        val manager = createManager()
        val pool = Executors.newFixedThreadPool(4)
        val startGate = CountDownLatch(1)
        val futures = (1..4).map {
            pool.submit<Result<String>> {
                startGate.await()
                manager.getValidAccessToken()
            }
        }
        startGate.countDown()

        val results = futures.map { it.get(5, TimeUnit.SECONDS) }
        pool.shutdown()

        assertEquals(1, server.requestCount)
        results.forEach { res ->
            assertTrue(res.isSuccess)
            assertEquals("shared-fresh-access", res.getOrThrow())
        }
    }

    @Test
    fun `pending PKCE verifier can be saved and consumed once`() {
        tokenStore.savePendingVerifier("state-1", "verifier-1")

        assertEquals("verifier-1", tokenStore.consumePendingVerifier("state-1"))
        assertNull(tokenStore.consumePendingVerifier("state-1"))
    }

    private fun parseQueryParams(rawQuery: String?): Map<String, String> {
        if (rawQuery.isNullOrBlank()) return emptyMap()
        return rawQuery.split('&').associate { pair ->
            val idx = pair.indexOf('=')
            if (idx < 0) {
                URLDecoder.decode(pair, "UTF-8") to ""
            } else {
                URLDecoder.decode(pair.substring(0, idx), "UTF-8") to
                    URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
            }
        }
    }
}
