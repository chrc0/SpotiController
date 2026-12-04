import { Message, Builder, createP2pClient } from './wearengine.js';
import { PEER_CONFIG } from './peerConfig.js';

export const DEFAULT_TIMEOUT_MS = 5000;

function extractRawMessage(msg) {
    if (typeof msg === 'string') {
        return msg;
    }
    if (msg && typeof msg.data === 'string') {
        return msg.data;
    }
    if (msg && typeof msg.getData === 'function') {
        return String(msg.getData());
    }
    if (msg && msg.data !== undefined && msg.data !== null) {
        return String(msg.data);
    }
    return '';
}

export function createP2pBridge(options) {
    const opts = options || {};
    const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
        ? opts.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    let activePeerConfig = opts.peerConfig || PEER_CONFIG;
    let warnFn = typeof opts.warn === 'function'
        ? opts.warn
        : function (msg) { console.warn(msg); };
    const clientFactory = typeof opts.createP2pClient === 'function'
        ? opts.createP2pClient
        : (opts.p2pClient ? function () { return opts.p2pClient; } : function () { return createP2pClient(); });

    let client = null;
    let receiverRegistered = false;
    let activeRequest = null;
    let reqCounter = 0;
    let warnedBlankFingerprint = false;

    function settleActive(result) {
        if (!activeRequest) {
            return;
        }
        const req = activeRequest;
        activeRequest = null;
        if (req.timer !== null) {
            clearTimeout(req.timer);
        }
        req.resolve(result);
    }

    function handleIncomingMessage(msg) {
        if (!activeRequest) {
            return;
        }
        const rawText = extractRawMessage(msg).trim();
        if (!rawText) {
            return;
        }
        if (rawText === 'PONG' && activeRequest.action === 'PING') {
            settleActive({ ok: true, data: { pong: true }, error: null });
            return;
        }

        let parsed = null;
        try {
            parsed = JSON.parse(rawText);
        } catch (_err) {
            return;
        }

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return;
        }
        if (parsed.id !== activeRequest.id) {
            return;
        }

        if (parsed.ok === true) {
            const data = parsed.data !== undefined ? parsed.data : null;
            settleActive({ ok: true, data: data, error: null });
            return;
        }
        if (parsed.ok === false) {
            const errorCode = typeof parsed.error === 'string' && parsed.error.length > 0
                ? parsed.error
                : 'BAD_RESPONSE';
            settleActive({ ok: false, data: null, error: errorCode });
            return;
        }
        settleActive({ ok: false, data: null, error: 'BAD_RESPONSE' });
    }

    function ensureReady(overrideOptions) {
        const override = overrideOptions || {};
        if (override.peerConfig) {
            activePeerConfig = override.peerConfig;
        }
        if (typeof override.warn === 'function') {
            warnFn = override.warn;
        }
        if (!client) {
            client = clientFactory();
        }
        if (!client) {
            return false;
        }

        const pkgName = activePeerConfig && activePeerConfig.packageName ? activePeerConfig.packageName : '';
        const fingerPrint = activePeerConfig && activePeerConfig.fingerPrint ? activePeerConfig.fingerPrint : '';
        client.setPeerPkgName(pkgName);
        client.setPeerFingerPrint(fingerPrint);

        if (!fingerPrint && !warnedBlankFingerprint) {
            warnedBlankFingerprint = true;
            warnFn('SpotiController: companion SHA-256 fingerprint is blank in common/peerConfig.js');
        }

        if (receiverRegistered) {
            return true;
        }

        let syncFailed = false;
        receiverRegistered = true;
        client.registerReceiver({
            onReceiveMessage: function (msg) {
                handleIncomingMessage(msg);
            },
            onSuccess: function () {
                receiverRegistered = true;
            },
            onFailure: function () {
                syncFailed = true;
                receiverRegistered = false;
                settleActive({ ok: false, data: null, error: 'PHONE_DISCONNECTED' });
            }
        });

        return !syncFailed;
    }

    function sendCommand(action, payload) {
        if (activeRequest) {
            return Promise.resolve({ ok: false, data: null, error: 'BUSY' });
        }
        if (typeof action !== 'string' || action.trim().length === 0) {
            return Promise.resolve({ ok: false, data: null, error: 'BAD_REQUEST' });
        }

        const normalizedAction = action.trim();
        if (!ensureReady()) {
            return Promise.resolve({ ok: false, data: null, error: 'PHONE_DISCONNECTED' });
        }

        reqCounter += 1;
        const reqId = typeof opts.idGenerator === 'function'
            ? String(opts.idGenerator(reqCounter))
            : ('r' + reqCounter + '_' + Date.now());
        const requestJson = JSON.stringify({
            id: reqId,
            action: normalizedAction,
            payload: payload || {}
        });

        const builder = new Builder();
        builder.setDescription(requestJson);
        const message = new Message();
        message.builder = builder;

        return new Promise(function (resolve) {
            activeRequest = {
                id: reqId,
                action: normalizedAction,
                timer: null,
                resolve: resolve
            };

            activeRequest.timer = setTimeout(function () {
                if (activeRequest && activeRequest.id === reqId) {
                    settleActive({ ok: false, data: null, error: 'PHONE_DISCONNECTED' });
                }
            }, timeoutMs);

            client.send(message, {
                onSuccess: function () {
                    // Wait for correlated reply in onReceiveMessage or timeout.
                },
                onFailure: function () {
                    if (activeRequest && activeRequest.id === reqId) {
                        settleActive({ ok: false, data: null, error: 'PHONE_DISCONNECTED' });
                    }
                }
            });
        });
    }

    function destroy() {
        settleActive({ ok: false, data: null, error: 'PHONE_DISCONNECTED' });
        if (client && receiverRegistered) {
            client.unregisterReceiver();
        }
        receiverRegistered = false;
        client = null;
        warnedBlankFingerprint = false;
    }

    return {
        timeoutMs: timeoutMs,
        init: ensureReady,
        sendCommand: sendCommand,
        isBusy: function () {
            return activeRequest !== null;
        },
        getClient: function () {
            return client;
        },
        destroy: destroy,
        reset: destroy
    };
}

export const p2pBridge = createP2pBridge();
