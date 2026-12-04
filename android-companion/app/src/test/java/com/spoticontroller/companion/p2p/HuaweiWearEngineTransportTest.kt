package com.spoticontroller.companion.p2p

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeWearEngineGateway : WearEngineGateway {
    var configuredPkgName: String? = null
    var configuredFingerPrint: String? = null
    var permissionGranted = true
    var bondedDevicesResult: Result<List<WearDevice>> = Result.success(emptyList())
    var registerCalls = 0
    var unregisterCalls = 0
    var bondedDevicesCalls = 0
    var requestPermissionCalls = 0
    var pendingPermissionDecision: ((Boolean) -> Unit)? = null
    var pendingBondedDevicesCallback: ((Result<List<WearDevice>>) -> Unit)? = null
    var deferPermissionRequest = false
    var deferBondedDevices = false
    var registerFailure: Throwable? = null
    var sendFailure: Throwable? = null
    var activeMessageHandler: ((String) -> Unit)? = null
    var connectionChangedHandler: (() -> Unit)? = null
    val sentPayloads = mutableListOf<Pair<String, String>>()

    override fun configurePeer(pkgName: String, fingerPrint: String) {
        configuredPkgName = pkgName
        configuredFingerPrint = fingerPrint
    }

    override fun checkDeviceManagerPermission(onResult: (Result<Boolean>) -> Unit) {
        onResult(Result.success(permissionGranted))
    }

    override fun requestDeviceManagerPermission(onDecision: (Result<Boolean>) -> Unit) {
        requestPermissionCalls++
        if (deferPermissionRequest) {
            pendingPermissionDecision = { granted -> onDecision(Result.success(granted)) }
        } else {
            onDecision(Result.success(permissionGranted))
        }
    }

    override fun fetchBondedDevices(onResult: (Result<List<WearDevice>>) -> Unit) {
        bondedDevicesCalls++
        if (deferBondedDevices) {
            pendingBondedDevicesCallback = onResult
        } else {
            onResult(bondedDevicesResult)
        }
    }

    override fun registerReceiver(
        device: WearDevice,
        onReceive: (String) -> Unit,
        onError: (Throwable) -> Unit,
        onRegistered: () -> Unit
    ): Any {
        registerCalls++
        activeMessageHandler = onReceive
        val failure = registerFailure
        if (failure != null) {
            onError(failure)
        } else {
            onRegistered()
        }
        return Any()
    }

    override fun unregisterReceiver(token: Any) {
        unregisterCalls++
        activeMessageHandler = null
    }

    override fun registerConnectionMonitor(device: WearDevice, onConnectionChanged: () -> Unit): Any? {
        connectionChangedHandler = onConnectionChanged
        return Any()
    }

    override fun unregisterConnectionMonitor(token: Any) {
        connectionChangedHandler = null
    }

    override fun sendMessage(
        device: WearDevice,
        payload: String,
        onResult: (Result<Unit>) -> Unit
    ) {
        sentPayloads.add(device.id to payload)
        val failure = sendFailure
        if (failure != null) {
            onResult(Result.failure(failure))
        } else {
            onResult(Result.success(Unit))
        }
    }
}

class HuaweiWearEngineTransportTest {

    @Test
    fun `requests DEVICE_MANAGER permission when check returns false and registers on grant`() {
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = false
            deferPermissionRequest = true
            bondedDevicesResult = Result.success(
                listOf(WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = true, nativeHandle = "dev1"))
            )
        }
        val warnings = mutableListOf<String>()
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "FF:EE"),
            isDebugBuild = true,
            warnLogger = { warnings.add(it) },
            allowPermissionPrompt = true
        )
        val errors = mutableListOf<Throwable>()
        val received = mutableListOf<Pair<String, String>>()

        transport.startListening(
            onMessage = { id, payload -> received.add(id to payload) },
            onError = { errors.add(it) }
        )

        assertEquals(1, gateway.requestPermissionCalls)
        assertEquals(0, gateway.bondedDevicesCalls)

        gateway.pendingPermissionDecision?.invoke(true)

        assertEquals(1, gateway.bondedDevicesCalls)
        assertEquals(1, gateway.registerCalls)
        assertTrue(errors.isEmpty())
        assertTrue(warnings.isEmpty())

        gateway.activeMessageHandler?.invoke("PING")
        assertEquals(listOf("gt5-1" to "PING"), received)
    }

    @Test
    fun `reports unauthorized error and skips discovery when permission is denied`() {
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = false
            deferPermissionRequest = true
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {},
            allowPermissionPrompt = true
        )
        val errors = mutableListOf<Throwable>()

        transport.startListening(
            onMessage = { _, _ -> },
            onError = { errors.add(it) }
        )
        gateway.pendingPermissionDecision?.invoke(false)

        assertEquals(0, gateway.bondedDevicesCalls)
        assertEquals(0, gateway.registerCalls)
        assertEquals(1, errors.size)
        assertTrue(errors.single() is SecurityException)
    }

    @Test
    fun `does not fall back to disconnected bonded device`() {
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            bondedDevicesResult = Result.success(
                listOf(WearDevice(id = "gt5-offline", name = "Watch GT 5", isConnected = false, nativeHandle = "dev0"))
            )
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {},
            allowPermissionPrompt = true
        )
        val errors = mutableListOf<Throwable>()

        transport.startListening(
            onMessage = { _, _ -> },
            onError = { errors.add(it) }
        )

        assertEquals(0, gateway.registerCalls)
        assertEquals(1, errors.size)
        assertTrue(errors.single().message?.contains("connected", ignoreCase = true) == true)
    }

    @Test
    fun `stopListening while bondedDevices is in flight prevents late registerReceiver`() {
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            deferBondedDevices = true
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {},
            allowPermissionPrompt = true
        )
        val errors = mutableListOf<Throwable>()

        transport.startListening(
            onMessage = { _, _ -> },
            onError = { errors.add(it) }
        )
        assertEquals(1, gateway.bondedDevicesCalls)

        transport.stopListening()

        gateway.pendingBondedDevicesCallback?.invoke(
            Result.success(listOf(WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = true, nativeHandle = "dev1")))
        )

        assertEquals(0, gateway.registerCalls)
        assertTrue(errors.isEmpty())
    }

    @Test
    fun `logs warning in debug build when peer fingerprint is blank`() {
        val gateway = FakeWearEngineGateway()
        val warnings = mutableListOf<String>()
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = ""),
            isDebugBuild = true,
            warnLogger = { warnings.add(it) }
        )

        transport.startListening(onMessage = { _, _ -> }, onError = {})

        assertEquals("com.spoticontroller.watch", gateway.configuredPkgName)
        assertEquals("", gateway.configuredFingerPrint)
        assertEquals(1, warnings.size)
        assertTrue(warnings.single().contains("fingerprint", ignoreCase = true))
        assertFalse(PeerConfig("com.spoticontroller.watch", "").isFingerPrintConfigured)
    }

    @Test
    fun `onReady fires only after receiver registration succeeds`() {
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            deferBondedDevices = true
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {},
            allowPermissionPrompt = true
        )
        var readyCount = 0
        val errors = mutableListOf<Throwable>()

        transport.startListening(
            onMessage = { _, _ -> },
            onError = { errors.add(it) },
            onReady = { readyCount++ }
        )

        assertEquals(0, readyCount)
        assertEquals(0, gateway.registerCalls)

        gateway.pendingBondedDevicesCallback?.invoke(
            Result.success(listOf(WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = true, nativeHandle = "dev1")))
        )

        assertEquals(1, gateway.registerCalls)
        assertEquals(1, readyCount)
        assertTrue(errors.isEmpty())
    }

    @Test
    fun `onReady does not fire on permission denial, missing device, or register failure`() {
        // 1) Permission denied
        val deniedGateway = FakeWearEngineGateway().apply { permissionGranted = false }
        var deniedReady = 0
        HuaweiWearEngineTransport(
            gateway = deniedGateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {}
        ).startListening(
            onMessage = { _, _ -> },
            onError = {},
            onReady = { deniedReady++ }
        )
        assertEquals(0, deniedReady)

        // 2) No connected device
        val offlineGateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            bondedDevicesResult = Result.success(emptyList())
        }
        var offlineReady = 0
        HuaweiWearEngineTransport(
            gateway = offlineGateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {}
        ).startListening(
            onMessage = { _, _ -> },
            onError = {},
            onReady = { offlineReady++ }
        )
        assertEquals(0, offlineReady)

        // 3) registerReceiver async failure
        val failingRegisterGateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            bondedDevicesResult = Result.success(
                listOf(WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = true, nativeHandle = "dev1"))
            )
            registerFailure = IllegalStateException("registerReceiver failed")
        }
        var failedReady = 0
        val registerErrors = mutableListOf<Throwable>()
        HuaweiWearEngineTransport(
            gateway = failingRegisterGateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = true,
            warnLogger = {}
        ).startListening(
            onMessage = { _, _ -> },
            onError = { registerErrors.add(it) },
            onReady = { failedReady++ }
        )
        assertEquals(0, failedReady)
        assertEquals(1, registerErrors.size)
    }

    @Test
    fun `background transport does not call requestPermission when DEVICE_MANAGER is missing`() {
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = false
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = false,
            warnLogger = {},
            allowPermissionPrompt = false
        )
        val errors = mutableListOf<Throwable>()

        transport.startListening(
            onMessage = { _, _ -> },
            onError = { errors.add(it) }
        )

        assertEquals(0, gateway.requestPermissionCalls)
        assertEquals(0, gateway.bondedDevicesCalls)
        assertEquals(1, errors.size)
        assertTrue(errors.single() is SecurityException)
        assertEquals(HuaweiWearEngineTransport.PERMISSION_REQUIRED_MESSAGE, errors.single().message)
    }

    @Test
    fun `clears cached activeDevice on sendMessage failure and rediscovers connected device`() {
        val initialDevice = WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = true, nativeHandle = "dev1")
        val reconnectedDevice = WearDevice(id = "gt5-2", name = "Watch GT 5", isConnected = true, nativeHandle = "dev2")
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            bondedDevicesResult = Result.success(listOf(initialDevice))
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = false,
            warnLogger = {}
        )

        transport.startListening(onMessage = { _, _ -> }, onError = {})
        assertEquals(1, gateway.bondedDevicesCalls)

        // First send fails -> activeDevice must be cleared
        gateway.sendFailure = IllegalStateException("Watch BLE disconnected")
        var firstResult: Result<Unit>? = null
        transport.sendMessage("gt5-1", "payload-1") { firstResult = it }
        assertTrue(firstResult?.isFailure == true)

        // Next send must re-query bondedDevices instead of using stale cached device
        gateway.sendFailure = null
        gateway.bondedDevicesResult = Result.success(listOf(reconnectedDevice))
        var secondResult: Result<Unit>? = null
        transport.sendMessage("gt5-1", "payload-2") { secondResult = it }
        assertTrue(secondResult?.isSuccess == true)
        assertEquals(2, gateway.bondedDevicesCalls)
        assertEquals("gt5-2" to "payload-2", gateway.sentPayloads.last())
    }

    @Test
    fun `connection monitor reports disconnect when active device becomes disconnected`() {
        val connected = WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = true, nativeHandle = "dev1")
        val disconnected = WearDevice(id = "gt5-1", name = "Watch GT 5", isConnected = false, nativeHandle = "dev1")
        val gateway = FakeWearEngineGateway().apply {
            permissionGranted = true
            bondedDevicesResult = Result.success(listOf(connected))
        }
        val transport = HuaweiWearEngineTransport(
            gateway = gateway,
            peerConfig = PeerConfig(packageName = "com.spoticontroller.watch", fingerPrint = "AA:BB"),
            isDebugBuild = false,
            warnLogger = {}
        )
        val errors = mutableListOf<Throwable>()

        transport.startListening(onMessage = { _, _ -> }, onError = { errors.add(it) })
        gateway.bondedDevicesResult = Result.success(listOf(disconnected))
        gateway.connectionChangedHandler?.invoke()

        assertEquals(1, errors.size)
        assertTrue(errors.single().message?.contains("lost", ignoreCase = true) == true)
    }
}
