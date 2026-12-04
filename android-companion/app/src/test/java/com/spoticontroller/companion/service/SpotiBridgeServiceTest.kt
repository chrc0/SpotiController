package com.spoticontroller.companion.service

import com.spoticontroller.companion.auth.SpotifyAuthManager
import com.spoticontroller.companion.p2p.P2pProtocol
import com.spoticontroller.companion.p2p.P2pTransport
import com.spoticontroller.companion.spotify.ApiError
import com.spoticontroller.companion.spotify.ApiResult
import com.spoticontroller.companion.spotify.CompactAlbum
import com.spoticontroller.companion.spotify.CompactPlayback
import com.spoticontroller.companion.spotify.CompactTrack
import com.spoticontroller.companion.spotify.SpotifyApiClient
import com.spoticontroller.companion.spotify.SpotifyControllerBackend
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class SpotiBridgeServiceTest {

    private val executor = Executors.newSingleThreadExecutor()

    @After
    fun tearDown() {
        executor.shutdownNow()
    }

    @Test
    fun `start sets connecting status first and transitions to listening only on onReady`() {
        val transport = DeferredTransport()
        val statuses = mutableListOf<BridgeStatus>()
        val session = BridgeSession(
            transport = transport,
            protocol = P2pProtocol(StubBackend()),
            executor = executor,
            isDebugBuild = false,
            isFingerPrintConfigured = true,
            onStatusChanged = { statuses.add(it) },
        )

        session.start()

        assertEquals(1, statuses.size)
        assertTrue(statuses.last().isRunning)
        assertEquals(BridgeSession.STATUS_CONNECTING, statuses.last().detail)

        transport.triggerReady()

        assertEquals(2, statuses.size)
        assertEquals(BridgeSession.STATUS_LISTENING, statuses.last().detail)
    }

    @Test
    fun `synchronous onError during startListening is not overwritten by listening status`() {
        val transport = DeferredTransport().apply {
            syncErrorOnStart = SecurityException("DEVICE_MANAGER denied")
        }
        val statuses = mutableListOf<BridgeStatus>()
        val session = BridgeSession(
            transport = transport,
            protocol = P2pProtocol(StubBackend()),
            executor = executor,
            isDebugBuild = true,
            isFingerPrintConfigured = false,
            onStatusChanged = { statuses.add(it) },
        )

        session.start()

        assertTrue(statuses.last().isRunning)
        assertTrue(statuses.last().detail.contains("DEVICE_MANAGER denied"))
        assertFalse(statuses.any { it.detail.contains(BridgeSession.STATUS_LISTENING) })
    }

    @Test
    fun `incoming message runs protocol off caller thread and sends JSON reply`() {
        val transport = DeferredTransport()
        val statuses = mutableListOf<BridgeStatus>()
        val callbackThread = Thread.currentThread().id
        var backendThread = -1L
        val replyLatch = CountDownLatch(1)

        val session = BridgeSession(
            transport = transport,
            protocol = P2pProtocol(object : StubBackend() {
                override fun getCurrentPlayback(): ApiResult<CompactPlayback> {
                    backendThread = Thread.currentThread().id
                    return ApiResult.Failure(ApiError.NoActiveDevice)
                }
            }),
            executor = executor,
            isDebugBuild = false,
            isFingerPrintConfigured = true,
            onStatusChanged = { statuses.add(it) },
        )

        session.start()
        transport.triggerReady()
        transport.onSendHook = { replyLatch.countDown() }
        transport.triggerMessage("watch-gt5", """{"id":"m1","action":"GET_STATE"}""")

        assertTrue("Timed out waiting for background reply", replyLatch.await(3, TimeUnit.SECONDS))
        assertNotEquals(-1L, backendThread)
        assertNotEquals(callbackThread, backendThread)
        assertEquals(1, transport.sentMessages.size)
        assertEquals("watch-gt5", transport.sentMessages.single().first)
        assertTrue(transport.sentMessages.single().second.contains("NO_ACTIVE_DEVICE"))
    }

    @Test
    fun `BridgeSession retries with backoff after disconnect and recovers on reconnect`() {
        val scheduler = Executors.newSingleThreadScheduledExecutor()
        try {
            val attempts = AtomicInteger(0)
            val readyLatch = CountDownLatch(1)
            val statuses = mutableListOf<BridgeStatus>()

            val transport = object : P2pTransport {
                override fun startListening(
                    onMessage: (deviceId: String, payload: String) -> Unit,
                    onError: (Throwable) -> Unit,
                    onReady: () -> Unit,
                ) {
                    val attempt = attempts.incrementAndGet()
                    if (attempt < 3) {
                        onError(IllegalStateException("No connected Huawei wearable device found"))
                    } else {
                        onReady()
                        readyLatch.countDown()
                    }
                }

                override fun stopListening() = Unit

                override fun sendMessage(
                    deviceId: String,
                    payload: String,
                    onResult: (Result<Unit>) -> Unit,
                ) = Unit
            }

            val session = BridgeSession(
                transport = transport,
                protocol = P2pProtocol(StubBackend()),
                executor = executor,
                isDebugBuild = false,
                isFingerPrintConfigured = true,
                onStatusChanged = { synchronized(statuses) { statuses.add(it) } },
                scheduler = scheduler,
                retryDelaysMs = listOf(15L, 15L, 15L),
                maxRetries = 5,
            )

            session.start()
            assertTrue("Timed out waiting for reconnect recovery", readyLatch.await(2, TimeUnit.SECONDS))
            assertEquals(3, attempts.get())
            synchronized(statuses) {
                assertEquals(BridgeSession.STATUS_LISTENING, statuses.last().detail)
            }
            session.stop()
        } finally {
            scheduler.shutdownNow()
        }
    }

    @Test
    fun `BridgeSession stops retrying on SecurityException and cancels pending retry on stop`() {
        val scheduler = Executors.newSingleThreadScheduledExecutor()
        try {
            // 1) SecurityException does not schedule retry
            val secTransport = DeferredTransport().apply {
                syncErrorOnStart = SecurityException("Grant Wear Engine permission in app")
            }
            val secSession = BridgeSession(
                transport = secTransport,
                protocol = P2pProtocol(StubBackend()),
                executor = executor,
                isDebugBuild = false,
                isFingerPrintConfigured = true,
                onStatusChanged = {},
                scheduler = scheduler,
                retryDelaysMs = listOf(15L),
                maxRetries = 3,
            )
            secSession.start()
            Thread.sleep(60)
            assertEquals(1, secTransport.startCalls)
            secSession.stop()

            // 2) stop() cancels pending retry
            val retryTransport = DeferredTransport().apply {
                syncErrorOnStart = IllegalStateException("Watch disconnected")
            }
            val retrySession = BridgeSession(
                transport = retryTransport,
                protocol = P2pProtocol(StubBackend()),
                executor = executor,
                isDebugBuild = false,
                isFingerPrintConfigured = true,
                onStatusChanged = {},
                scheduler = scheduler,
                retryDelaysMs = listOf(120L),
                maxRetries = 3,
            )
            retrySession.start()
            assertEquals(1, retryTransport.startCalls)
            retrySession.stop()
            Thread.sleep(180)
            assertEquals(1, retryTransport.startCalls)
        } finally {
            scheduler.shutdownNow()
        }
    }

    @Test
    fun `bridge HTTP clients configure fail-fast 3s socket timeouts and 4s call timeout`() {
        val clients = listOf(
            SpotiBridgeService.createBridgeHttpClient(),
            SpotifyApiClient.defaultHttpClient(),
            SpotifyAuthManager.defaultHttpClient(),
        )
        for (client in clients) {
            assertEquals(3_000, client.connectTimeoutMillis)
            assertEquals(3_000, client.readTimeoutMillis)
            assertEquals(3_000, client.writeTimeoutMillis)
            assertEquals(4_000, client.callTimeoutMillis)
        }
    }

    private class DeferredTransport : P2pTransport {
        var syncErrorOnStart: Throwable? = null
        var startCalls = 0
        private var messageCallback: ((String, String) -> Unit)? = null
        private var errorCallback: ((Throwable) -> Unit)? = null
        private var readyCallback: (() -> Unit)? = null
        val sentMessages = mutableListOf<Pair<String, String>>()
        var onSendHook: (() -> Unit)? = null

        override fun startListening(
            onMessage: (deviceId: String, payload: String) -> Unit,
            onError: (Throwable) -> Unit,
            onReady: () -> Unit,
        ) {
            startCalls++
            messageCallback = onMessage
            errorCallback = onError
            readyCallback = onReady
            syncErrorOnStart?.let { onError(it) }
        }

        override fun stopListening() {
            messageCallback = null
            errorCallback = null
            readyCallback = null
        }

        override fun sendMessage(
            deviceId: String,
            payload: String,
            onResult: (Result<Unit>) -> Unit,
        ) {
            sentMessages.add(deviceId to payload)
            onResult(Result.success(Unit))
            onSendHook?.invoke()
        }

        fun triggerReady() {
            readyCallback?.invoke()
        }

        fun triggerMessage(deviceId: String, payload: String) {
            messageCallback?.invoke(deviceId, payload)
        }
    }

    private open class StubBackend : SpotifyControllerBackend {
        override fun getCurrentPlayback(): ApiResult<CompactPlayback> = ApiResult.Failure(ApiError.NoActiveDevice)
        override fun togglePlayPause(currentlyPlaying: Boolean): ApiResult<Unit> = ApiResult.Success(Unit)
        override fun nextTrack(): ApiResult<Unit> = ApiResult.Success(Unit)
        override fun previousTrack(): ApiResult<Unit> = ApiResult.Success(Unit)
        override fun setVolume(percent: Int): ApiResult<Unit> = ApiResult.Success(Unit)
        override fun setShuffle(enabled: Boolean): ApiResult<Unit> = ApiResult.Success(Unit)
        override fun setRepeat(mode: String): ApiResult<Unit> = ApiResult.Success(Unit)
        override fun getRecentTracks(limit: Int): ApiResult<List<CompactTrack>> = ApiResult.Success(emptyList())
        override fun getSavedAlbums(limit: Int, offset: Int): ApiResult<List<CompactAlbum>> = ApiResult.Success(emptyList())
        override fun getAlbumTracks(albumId: String, limit: Int, offset: Int): ApiResult<List<CompactTrack>> =
            ApiResult.Success(emptyList())
        override fun playItem(uri: String, contextUri: String?): ApiResult<Unit> = ApiResult.Success(Unit)
    }
}
