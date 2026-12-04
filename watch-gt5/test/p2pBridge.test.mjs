import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createP2pClient } from '../entry/src/main/js/MainAbility/common/wearengine.js';
import { createNavigator } from '../entry/src/main/js/MainAbility/common/navigation.js';
import { createP2pBridge, p2pBridge } from '../entry/src/main/js/MainAbility/common/p2pBridge.js';
import indexPage from '../entry/src/main/js/MainAbility/pages/index/index.js';
import appLifecycle from '../entry/src/main/js/MainAbility/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mainAbilityDir = path.resolve(__dirname, '../entry/src/main/js/MainAbility');
const configJsonPath = path.resolve(__dirname, '../entry/src/main/config.json');

function createFakeNativeWearEngine(options = {}) {
    let registeredReceiver = null;
    const calls = [];
    const autoReply = options.autoReply || null;
    const failSend = Boolean(options.failSend);
    const failRegister = Boolean(options.failRegister);

    return {
        calls,
        emitReceive(data) {
            if (registeredReceiver) {
                registeredReceiver({ data });
            }
        },
        send(sendOptions) {
            calls.push({ op: 'send', options: sendOptions });
            if (failSend) {
                queueMicrotask(() => {
                    if (sendOptions && sendOptions.fail) {
                        sendOptions.fail({ code: -1, data: 'send failed' });
                    }
                });
                return;
            }
            queueMicrotask(() => {
                if (sendOptions && sendOptions.success) {
                    sendOptions.success({ code: 207, data: 'send success' });
                }
            });
            if (autoReply) {
                setTimeout(() => {
                    if (registeredReceiver) {
                        const reply = autoReply(sendOptions.message);
                        if (reply !== undefined && reply !== null) {
                            registeredReceiver({ data: reply });
                        }
                    }
                }, 5);
            }
        },
        registerReceiver(regOptions) {
            calls.push({ op: 'registerReceiver', options: regOptions });
            if (failRegister) {
                if (regOptions && regOptions.fail) {
                    regOptions.fail({ code: -1, data: 'register failed' });
                }
                return;
            }
            registeredReceiver = regOptions ? regOptions.onReceiveMessage : null;
            if (regOptions && regOptions.success) {
                regOptions.success({ code: 0, data: 'registered' });
            }
        },
        unregisterReceiver(unregOptions) {
            calls.push({ op: 'unregisterReceiver', options: unregOptions });
            registeredReceiver = null;
            if (unregOptions && unregOptions.success) {
                unregOptions.success({ code: 0, data: 'unregistered' });
            }
        }
    };
}

test('all Watch GT 5 JS files under MainAbility are JerryScript-safe', () => {
    const filesToCheck = [
        'common/p2pBridge.js',
        'app.js',
        'pages/index/index.js',
        'pages/recent/recent.js',
        'pages/albums/albums.js',
        'pages/albumTracks/albumTracks.js'
    ];
    for (const rel of filesToCheck) {
        const fullPath = path.join(mainAbilityDir, rel);
        const src = fs.readFileSync(fullPath, 'utf8');
        assert.equal(src.includes('globalThis'), false, `${rel} must not use globalThis`);
        assert.equal(src.includes('FeatureAbility'), false, `${rel} must not use FeatureAbility`);
        assert.equal(src.includes('?.'), false, `${rel} must not use optional chaining ?.`);
        assert.equal(src.includes('??'), false, `${rel} must not use nullish coalescing ??`);
        assert.equal(/\basync\b/.test(src), false, `${rel} must not use async`);
        assert.equal(/\bawait\b/.test(src), false, `${rel} must not use await`);
    }
});

test('config.json registers all 4 Watch GT 5 pages and launcher skills', () => {
    const cfg = JSON.parse(fs.readFileSync(configJsonPath, 'utf8'));
    assert.deepEqual(cfg.module.js[0].pages, [
        'pages/index/index',
        'pages/recent/recent',
        'pages/albums/albums',
        'pages/albumTracks/albumTracks'
    ]);
    const mainAbility = cfg.module.abilities.find((a) => a.name === '.MainAbility');
    assert.ok(mainAbility, '.MainAbility must exist');
    assert.equal(mainAbility.visible, true);
    assert.deepEqual(mainAbility.skills, [
        {
            actions: ['action.system.home'],
            entities: ['entity.system.home']
        }
    ]);
});

test('exports shared p2pBridge singleton with 5000ms default timeout', () => {
    assert.equal(typeof p2pBridge.sendCommand, 'function');
    assert.equal(typeof p2pBridge.isBusy, 'function');
    assert.equal(typeof p2pBridge.destroy, 'function');
    assert.equal(typeof p2pBridge.reset, 'function');
    assert.equal(p2pBridge.isBusy(), false);
    assert.equal(p2pBridge.timeoutMs, 5000);
});

test('sendCommand("PING") sends correlated JSON request and resolves normalized ok result', async () => {
    const nativeEngine = createFakeNativeWearEngine({
        autoReply(raw) {
            const parsed = JSON.parse(raw);
            assert.equal(parsed.action, 'PING');
            assert.deepEqual(parsed.payload, {});
            assert.ok(typeof parsed.id === 'string' && parsed.id.length > 0);
            return JSON.stringify({ id: parsed.id, ok: true, data: { pong: true } });
        }
    });
    const warnings = [];
    const bridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' },
        warn: (msg) => warnings.push(msg)
    });

    const result = await bridge.sendCommand('PING');
    assert.deepEqual(result, { ok: true, data: { pong: true }, error: null });
    assert.equal(bridge.isBusy(), false);
    assert.equal(warnings.length, 0);

    const sendCalls = nativeEngine.calls.filter((c) => c.op === 'send');
    assert.equal(sendCalls.length, 1);
    assert.equal(sendCalls[0].options.bundleName, 'com.spoticontroller.companion');
    assert.equal(sendCalls[0].options.fingerPrint, 'AA:BB');

    bridge.destroy();
});

test('sendCommand("PING") accepts legacy plain PONG reply', async () => {
    const nativeEngine = createFakeNativeWearEngine({
        autoReply() {
            return 'PONG';
        }
    });
    const bridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const result = await bridge.sendCommand('PING');
    assert.deepEqual(result, { ok: true, data: { pong: true }, error: null });
    bridge.destroy();
});

test('correlates response by id and maps server error responses cleanly', async () => {
    const nativeEngine = createFakeNativeWearEngine({
        autoReply(raw) {
            const parsed = JSON.parse(raw);
            if (parsed.action === 'CMD_PLAY_PAUSE') {
                return JSON.stringify({ id: parsed.id, ok: false, error: 'NO_ACTIVE_DEVICE' });
            }
            return JSON.stringify({ id: parsed.id, ok: true, data: { track: 'Song' } });
        }
    });
    const bridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const errRes = await bridge.sendCommand('CMD_PLAY_PAUSE', { currentlyPlaying: true });
    assert.deepEqual(errRes, { ok: false, data: null, error: 'NO_ACTIVE_DEVICE' });

    const okRes = await bridge.sendCommand('GET_STATE');
    assert.deepEqual(okRes, { ok: true, data: { track: 'Song' }, error: null });

    // registerReceiver should only have been called once across multiple commands
    const regCalls = nativeEngine.calls.filter((c) => c.op === 'registerReceiver');
    assert.equal(regCalls.length, 1);

    bridge.destroy();
});

test('ignores stale/mismatched id and malformed JSON until matching reply arrives', async () => {
    const nativeEngine = createFakeNativeWearEngine();
    const bridge = createP2pBridge({
        timeoutMs: 200,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const promise = bridge.sendCommand('GET_STATE');
    await new Promise((r) => setTimeout(r, 10));

    const sendCall = nativeEngine.calls.find((c) => c.op === 'send');
    const req = JSON.parse(sendCall.options.message);

    // Mismatched id and unparseable JSON should be ignored safely
    nativeEngine.emitReceive(JSON.stringify({ id: 'stale-999', ok: true, data: { wrong: true } }));
    nativeEngine.emitReceive('{not-valid-json');
    assert.equal(bridge.isBusy(), true);

    nativeEngine.emitReceive(JSON.stringify({ id: req.id, ok: true, data: { isPlaying: true } }));
    const res = await promise;
    assert.deepEqual(res, { ok: true, data: { isPlaying: true }, error: null });
    assert.equal(bridge.isBusy(), false);
    bridge.destroy();
});

test('resolves BAD_RESPONSE when reply matches id but has malformed structure', async () => {
    const nativeEngine = createFakeNativeWearEngine({
        autoReply(raw) {
            const parsed = JSON.parse(raw);
            return JSON.stringify({ id: parsed.id, ok: 'not-a-boolean' });
        }
    });
    const bridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const res = await bridge.sendCommand('GET_STATE');
    assert.deepEqual(res, { ok: false, data: null, error: 'BAD_RESPONSE' });
    bridge.destroy();
});

test('times out after timeoutMs and resolves PHONE_DISCONNECTED', async () => {
    const nativeEngine = createFakeNativeWearEngine();
    const bridge = createP2pBridge({
        timeoutMs: 35,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const res = await bridge.sendCommand('PING');
    assert.deepEqual(res, { ok: false, data: null, error: 'PHONE_DISCONNECTED' });
    assert.equal(bridge.isBusy(), false);

    // Subsequent request works after timeout clears lock
    const secondPromise = bridge.sendCommand('PING');
    await new Promise((r) => setTimeout(r, 5));
    const sendCalls = nativeEngine.calls.filter((c) => c.op === 'send');
    const req2 = JSON.parse(sendCalls[1].options.message);
    nativeEngine.emitReceive(JSON.stringify({ id: req2.id, ok: true, data: { pong: true } }));
    const res2 = await secondPromise;
    assert.deepEqual(res2, { ok: true, data: { pong: true }, error: null });

    bridge.destroy();
});

test('maps send failure to PHONE_DISCONNECTED and releases lock', async () => {
    const nativeEngine = createFakeNativeWearEngine({ failSend: true });
    const bridge = createP2pBridge({
        timeoutMs: 200,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const res = await bridge.sendCommand('CMD_NEXT');
    assert.deepEqual(res, { ok: false, data: null, error: 'PHONE_DISCONNECTED' });
    assert.equal(bridge.isBusy(), false);
    bridge.destroy();
});

test('maps registerReceiver failure to PHONE_DISCONNECTED and retries on next command', async () => {
    let shouldFail = true;
    const nativeEngine = {
        calls: [],
        _receiver: null,
        registerReceiver(opts) {
            this.calls.push({ op: 'registerReceiver' });
            if (shouldFail) {
                if (opts.fail) opts.fail({ code: -1, data: 'unavailable' });
                return;
            }
            this._receiver = opts.onReceiveMessage;
            if (opts.success) opts.success({ code: 0 });
        },
        send(opts) {
            this.calls.push({ op: 'send', opts });
            const req = JSON.parse(opts.message);
            if (opts.success) opts.success({ code: 207 });
            setTimeout(() => {
                if (this._receiver) {
                    this._receiver({ data: JSON.stringify({ id: req.id, ok: true, data: { pong: true } }) });
                }
            }, 5);
        },
        unregisterReceiver() {}
    };

    const bridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const first = await bridge.sendCommand('PING');
    assert.deepEqual(first, { ok: false, data: null, error: 'PHONE_DISCONNECTED' });
    assert.equal(bridge.isBusy(), false);

    shouldFail = false;
    const second = await bridge.sendCommand('PING');
    assert.deepEqual(second, { ok: true, data: { pong: true }, error: null });
    assert.equal(nativeEngine.calls.filter((c) => c.op === 'registerReceiver').length, 2);

    bridge.destroy();
});

test('rejects concurrent background sendCommand with BUSY while request is in flight', async () => {
    const nativeEngine = createFakeNativeWearEngine();
    const bridge = createP2pBridge({
        timeoutMs: 200,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const firstPromise = bridge.sendCommand('GET_STATE', {}, { background: true });
    assert.equal(bridge.isBusy(), true);

    const concurrentBgRes = await bridge.sendCommand('GET_STATE', {}, { background: true });
    assert.deepEqual(concurrentBgRes, { ok: false, data: null, error: 'BUSY' });
    assert.equal(nativeEngine.calls.filter((c) => c.op === 'send').length, 1);

    const req = JSON.parse(nativeEngine.calls.find((c) => c.op === 'send').options.message);
    nativeEngine.emitReceive(JSON.stringify({ id: req.id, ok: true, data: { ok: 1 } }));
    const firstRes = await firstPromise;
    assert.deepEqual(firstRes, { ok: true, data: { ok: 1 }, error: null });
    assert.equal(bridge.isBusy(), false);

    bridge.destroy();
});

test('queues foreground request behind active background poll and displaces older queued request with BUSY', async () => {
    const nativeEngine = createFakeNativeWearEngine();
    const bridge = createP2pBridge({
        timeoutMs: 500,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    // Active background poll
    const bgPromise = bridge.sendCommand('GET_STATE', {}, { background: true });
    assert.equal(bridge.isBusy(), true);

    // First foreground tap queues behind background poll
    const firstQueuedPromise = bridge.sendCommand('CMD_VOLUME', { percent: 40 });
    // Second foreground tap displaces first queued tap with BUSY
    const secondQueuedPromise = bridge.sendCommand('CMD_NEXT', {});

    const displacedRes = await firstQueuedPromise;
    assert.deepEqual(displacedRes, { ok: false, data: null, error: 'BUSY' });
    assert.equal(nativeEngine.calls.filter((c) => c.op === 'send').length, 1);

    // Settle active background poll -> CMD_NEXT runs automatically
    const req1 = JSON.parse(nativeEngine.calls.filter((c) => c.op === 'send')[0].options.message);
    assert.equal(req1.action, 'GET_STATE');
    nativeEngine.emitReceive(JSON.stringify({ id: req1.id, ok: true, data: { track: 'Old' } }));

    const bgRes = await bgPromise;
    assert.deepEqual(bgRes, { ok: true, data: { track: 'Old' }, error: null });

    const sendCallsAfterBg = nativeEngine.calls.filter((c) => c.op === 'send');
    assert.equal(sendCallsAfterBg.length, 2);
    const req2 = JSON.parse(sendCallsAfterBg[1].options.message);
    assert.equal(req2.action, 'CMD_NEXT');
    nativeEngine.emitReceive(JSON.stringify({ id: req2.id, ok: true, data: {} }));

    const fgRes = await secondQueuedPromise;
    assert.deepEqual(fgRes, { ok: true, data: {}, error: null });
    assert.equal(bridge.isBusy(), false);

    bridge.destroy();
});

test('requireNative requests system.router and system.wearengine without @ prefix first, falling back to @', () => {
    const previousRequireNative = globalThis.requireNative;
    const requested = [];
    try {
        globalThis.requireNative = (name) => {
            requested.push(name);
            if (name === 'system.router') {
                return { replace() {} };
            }
            if (name === 'system.wearengine') {
                return { send() {}, registerReceiver() {}, unregisterReceiver() {}, ping() {} };
            }
            return null;
        };

        const nav = createNavigator();
        assert.equal(nav.goRecent(), true);
        assert.deepEqual(requested, ['system.router']);

        requested.length = 0;
        const client = createP2pClient();
        client.ping({ onSuccess() {}, onFailure() {} });
        assert.deepEqual(requested, ['system.wearengine']);

        // Verify fallback to @system.* only when non-@ returns falsy
        requested.length = 0;
        globalThis.requireNative = (name) => {
            requested.push(name);
            if (name === '@system.router') return { replace() {} };
            if (name === '@system.wearengine') return { ping() {} };
            return null;
        };
        assert.equal(nav.goIndex(), true);
        client.ping({ onSuccess() {}, onFailure() {} });
        assert.deepEqual(requested, ['system.router', '@system.router', 'system.wearengine', '@system.wearengine']);
    } finally {
        if (previousRequireNative === undefined) {
            delete globalThis.requireNative;
        } else {
            globalThis.requireNative = previousRequireNative;
        }
    }
});

test('catches synchronous throws in registerReceiver, send, and unregisterReceiver cleanly', async () => {
    let throwOnRegister = true;
    let throwOnSend = false;
    let throwOnUnregister = false;
    const regAttempts = [];

    const throwingClient = {
        setPeerPkgName() {},
        setPeerFingerPrint() {},
        registerReceiver(cb) {
            regAttempts.push('register');
            if (throwOnRegister) {
                throw new Error('sync register failure');
            }
            if (cb && cb.onSuccess) cb.onSuccess({ code: 0 });
        },
        send() {
            if (throwOnSend) {
                throw new Error('sync send failure');
            }
        },
        unregisterReceiver() {
            if (throwOnUnregister) {
                throw new Error('sync unregister failure');
            }
        }
    };

    const bridge = createP2pBridge({
        timeoutMs: 200,
        createP2pClient: () => throwingClient,
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    // 1) Synchronous throw in registerReceiver resets receiverRegistered and settles PHONE_DISCONNECTED
    const regErrRes = await bridge.sendCommand('PING');
    assert.deepEqual(regErrRes, { ok: false, data: null, error: 'PHONE_DISCONNECTED' });
    assert.equal(bridge.isBusy(), false);

    // 2) Next call re-attempts registerReceiver; synchronous throw in send settles PHONE_DISCONNECTED
    throwOnRegister = false;
    throwOnSend = true;
    const sendErrRes = await bridge.sendCommand('CMD_NEXT');
    assert.equal(regAttempts.length, 2);
    assert.deepEqual(sendErrRes, { ok: false, data: null, error: 'PHONE_DISCONNECTED' });
    assert.equal(bridge.isBusy(), false);

    // 3) Synchronous throw in unregisterReceiver during destroy does not throw
    throwOnUnregister = true;
    assert.doesNotThrow(() => bridge.destroy());
    assert.equal(bridge.isBusy(), false);
});

test('destroy() unregisters receiver, settles in-flight request, and allows clean re-init', async () => {
    const nativeEngine = createFakeNativeWearEngine();
    const bridge = createP2pBridge({
        timeoutMs: 5000,
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const inflight = bridge.sendCommand('GET_STATE');
    assert.equal(bridge.isBusy(), true);

    bridge.destroy();
    const res = await inflight;
    assert.deepEqual(res, { ok: false, data: null, error: 'PHONE_DISCONNECTED' });
    assert.equal(bridge.isBusy(), false);
    assert.equal(nativeEngine.calls.filter((c) => c.op === 'unregisterReceiver').length, 1);

    // Calling sendCommand after destroy re-registers cleanly
    const afterPromise = bridge.sendCommand('PING');
    const sendCalls = nativeEngine.calls.filter((c) => c.op === 'send');
    const req = JSON.parse(sendCalls[1].options.message);
    nativeEngine.emitReceive(JSON.stringify({ id: req.id, ok: true, data: { pong: true } }));
    const afterRes = await afterPromise;
    assert.deepEqual(afterRes, { ok: true, data: { pong: true }, error: null });
    assert.equal(nativeEngine.calls.filter((c) => c.op === 'registerReceiver').length, 2);

    bridge.reset();
});

test('index.js wires p2pBridge.sendCommand("PING") and updates status/lastReply', async () => {
    const nativeEngine = createFakeNativeWearEngine({
        autoReply(raw) {
            const parsed = JSON.parse(raw);
            return JSON.stringify({ id: parsed.id, ok: true, data: { pong: true } });
        }
    });
    const bridge = createP2pBridge({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: 'AA:BB' }
    });

    const page = {
        ...indexPage,
        data: { ...indexPage.data }
    };
    for (const key of Object.keys(page.data)) {
        Object.defineProperty(page, key, {
            get() { return page.data[key]; },
            set(value) { page.data[key] = value; },
            enumerable: true,
            configurable: true
        });
    }

    page.onInit({ p2pBridge: bridge });
    page.onPingTap();
    assert.equal(page.status, 'Sending PING...');

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(page.lastReply, 'PONG');
    assert.equal(page.status, 'Connected');
    assert.equal(page.isPinging, false);

    page.onDestroy();
    bridge.destroy();
});

test('app.js onCreate and onDestroy manage p2pBridge lifecycle safely', () => {
    assert.equal(typeof appLifecycle.onCreate, 'function');
    assert.equal(typeof appLifecycle.onDestroy, 'function');
    appLifecycle.onCreate();
    appLifecycle.onDestroy();
    assert.equal(p2pBridge.isBusy(), false);
});

