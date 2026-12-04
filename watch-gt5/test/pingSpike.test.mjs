import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import indexPage from '../entry/src/main/js/MainAbility/pages/index/index.js';
import { P2pClient, Message, Builder, createP2pClient } from '../entry/src/main/js/MainAbility/common/wearengine.js';
import { PEER_CONFIG } from '../entry/src/main/js/MainAbility/common/peerConfig.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wearenginePath = path.resolve(__dirname, '../entry/src/main/js/MainAbility/common/wearengine.js');

function createFakeNativeWearEngine() {
    let registeredReceiver = null;
    const calls = [];

    return {
        calls,
        ping(options) {
            calls.push({ op: 'ping', options });
            if (options && options.success) {
                options.success({ code: 200, data: 'pong' });
            }
        },
        send(options) {
            calls.push({ op: 'send', options });
            if (options && options.message === 'PING') {
                queueMicrotask(() => {
                    if (options.success) {
                        options.success({ code: 207, data: 'send success' });
                    }
                });
                if (registeredReceiver) {
                    setTimeout(() => {
                        registeredReceiver({ data: 'PONG' });
                    }, 5);
                }
                return;
            }
            if (options && options.fail) {
                queueMicrotask(() => {
                    options.fail({ code: -1, data: 'unexpected payload' });
                });
            }
        },
        registerReceiver(options) {
            calls.push({ op: 'registerReceiver', options });
            registeredReceiver = options ? options.onReceiveMessage : null;
            if (options && options.success) {
                options.success({ code: 0, data: 'registered' });
            }
        },
        unregisterReceiver(options) {
            calls.push({ op: 'unregisterReceiver', options });
            registeredReceiver = null;
            if (options && options.success) {
                options.success({ code: 0, data: 'unregistered' });
            }
        }
    };
}

function mountPage(deps) {
    const instance = {
        ...indexPage,
        data: { ...indexPage.data },
        onInit: indexPage.onInit,
        onDestroy: indexPage.onDestroy,
        onPingTap: indexPage.onPingTap
    };
    for (const key of Object.keys(instance.data)) {
        Object.defineProperty(instance, key, {
            get() {
                return instance.data[key];
            },
            set(value) {
                instance.data[key] = value;
            },
            enumerable: true,
            configurable: true
        });
    }
    instance.onInit(deps);
    return instance;
}

test('wearengine.js uses JerryScript-safe JS without globalThis, FeatureAbility, ?., or ??', () => {
    const src = fs.readFileSync(wearenginePath, 'utf8');
    assert.equal(src.includes('globalThis'), false, 'must not reference globalThis');
    assert.equal(src.includes('FeatureAbility'), false, 'must not reference FeatureAbility');
    assert.equal(src.includes('?.'), false, 'must not use optional chaining ?.');
    assert.equal(src.includes('??'), false, 'must not use nullish coalescing ??');
    assert.equal(src.includes('@system.wearengine'), true, 'must reference @system.wearengine');
});

test('Builder keeps setDescription and setPayload distinct', () => {
    const builder = new Builder();
    builder.setDescription('PING');
    builder.setPayload('RAW_BYTES');

    assert.equal(builder.getDescription(), 'PING');
    assert.equal(builder.getPayload(), 'RAW_BYTES');

    const message = new Message();
    message.builder = builder;
    assert.equal(message.getDescription(), 'PING');
    assert.equal(message.getPayload(), 'RAW_BYTES');
    assert.equal(message.getData(), 'RAW_BYTES');

    const descOnlyBuilder = new Builder();
    descOnlyBuilder.setDescription('PING');
    const descOnlyMsg = new Message();
    descOnlyMsg.builder = descOnlyBuilder;
    assert.equal(descOnlyMsg.getData(), 'PING');
});

test('tapping Ping sends PING via @system.wearengine factory and updates state with PONG', async () => {
    const nativeEngine = createFakeNativeWearEngine();
    const warnings = [];
    const page = mountPage({
        createP2pClient: () => createP2pClient({ nativeEngine }),
        peerConfig: { ...PEER_CONFIG, fingerPrint: 'AA:BB:CC:DD' },
        warn: (msg) => warnings.push(msg)
    });

    assert.equal(warnings.length, 0);
    assert.equal(page.lastReply, 'Waiting...');

    page.onPingTap();
    assert.equal(page.status, 'Sending PING...');

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(page.lastReply, 'PONG');
    assert.equal(page.status, 'Connected');
    assert.equal(page.isPinging, false);

    const sendCall = nativeEngine.calls.find((c) => c.op === 'send');
    assert.ok(sendCall, 'expected @system.wearengine send call');
    assert.equal(sendCall.options.message, 'PING');
    assert.equal(sendCall.options.bundleName, 'com.spoticontroller.companion');
    assert.equal(sendCall.options.fingerPrint, 'AA:BB:CC:DD');

    page.onDestroy();
    const unregCall = nativeEngine.calls.find((c) => c.op === 'unregisterReceiver');
    assert.ok(unregCall, 'expected unregisterReceiver call on destroy');
});

test('blank fingerprint logs clear warning while still configuring peer package', () => {
    const nativeEngine = createFakeNativeWearEngine();
    const warnings = [];
    const page = mountPage({
        createP2pClient: () => new P2pClient({ nativeEngine }),
        peerConfig: { packageName: 'com.spoticontroller.companion', fingerPrint: '' },
        warn: (msg) => warnings.push(msg)
    });

    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /fingerprint/i);
    assert.equal(page._p2pClient.peerPkgName, 'com.spoticontroller.companion');
    assert.equal(page._p2pClient.peerFingerPrint, '');
    page.onDestroy();
});
