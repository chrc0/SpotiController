import test from 'node:test';
import assert from 'node:assert/strict';
import indexPage from '../entry/src/main/js/MainAbility/pages/index/index.js';
import { P2pClient, Message, Builder } from '../entry/src/main/js/MainAbility/common/wearengine.js';

function createFakeFeatureAbility() {
    let registeredReceiver = null;
    const calls = [];

    return {
        calls,
        async callAbility(request) {
            calls.push(request);
            const data = request.data || {};
            if (request.messageCode === 1002 && data.message === 'PING') {
                // Simulate companion phone receiving PING and sending PONG back
                if (registeredReceiver) {
                    queueMicrotask(() => {
                        registeredReceiver({ data: 'PONG', isFileType: false });
                    });
                }
                return JSON.stringify({ code: 207, data: 'send success' });
            }
            return JSON.stringify({ code: 200, data: 'ok' });
        },
        subscribeAbilityEvent(request, callback) {
            calls.push(request);
            registeredReceiver = (msg) => {
                callback(JSON.stringify({ code: 0, data: msg }));
            };
        },
        unsubscribeAbilityEvent(request) {
            calls.push(request);
            registeredReceiver = null;
        }
    };
}

function mountPage(p2pClient) {
    const instance = {
        ...indexPage,
        data: { ...indexPage.data },
        onInit: indexPage.onInit,
        onDestroy: indexPage.onDestroy,
        onPingTap: indexPage.onPingTap
    };
    // Expose data properties directly on instance like HarmonyOS FA JS VM does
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
    instance.onInit({ p2pClient });
    return instance;
}

test('Builder creates a Message with PING payload', () => {
    const builder = new Builder();
    builder.setDescription('PING');
    const message = new Message();
    message.builder = builder;

    assert.equal(message.getData(), 'PING');
});

test('tapping Ping sends PING via Wear Engine and updates state with PONG', async () => {
    const fakeFa = createFakeFeatureAbility();
    const p2pClient = new P2pClient({ featureAbility: fakeFa });
    const page = mountPage(p2pClient);

    assert.equal(page.lastReply, 'Waiting...');

    page.onPingTap();
    assert.equal(page.status, 'Sending PING...');

    // Allow microtasks from callAbility + receiver callback to flush
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(page.lastReply, 'PONG');
    assert.equal(page.status, 'Connected');
    assert.equal(page.isPinging, false);

    const sendCall = fakeFa.calls.find((c) => c.messageCode === 1002);
    assert.ok(sendCall, 'expected Wear Engine send call');
    assert.equal(sendCall.data.message, 'PING');
    assert.equal(sendCall.data.bundleName, 'com.spoticontroller.companion');

    page.onDestroy();
});
