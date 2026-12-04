package com.spoticontroller.companion.service

import com.spoticontroller.companion.p2p.P2pProtocol
import com.spoticontroller.companion.p2p.P2pTransport
import com.spoticontroller.companion.spotify.ApiError
import com.spoticontroller.companion.spotify.ApiResult
import com.spoticontroller.companion.spotify.CompactAlbum
import com.spoticontroller.companion.spotify.CompactPlayback
import com.spoticontroller.companion.spotify.CompactTrack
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

    private class DeferredTransport : P2pTransport {
        var syncErrorOnStart: Throwable? = null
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
