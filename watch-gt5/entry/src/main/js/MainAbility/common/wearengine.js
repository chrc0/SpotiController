// JerryScript-safe Lite Wearable Wear Engine wrapper.
// Replace with Huawei's signed wearengine.js + wearengine.js.sha256 once AppGallery Connect signing is active.

export const WearEngineCode = {
    COMM_SUCCESS: 207,
    ERROR_CODE_GENERIC: -1
};

function resolveNativeWearEngine() {
    if (typeof requireNative !== 'function') {
        return null;
    }
    try {
        const mod = requireNative('system.wearengine');
        if (mod) {
            return mod;
        }
    } catch (_err) {
        // Fall through to @system.wearengine fallback
    }
    try {
        return requireNative('@system.wearengine') || null;
    } catch (_err2) {
        return null;
    }
}

export class Builder {
    constructor() {
        this.description = '';
        this.payload = null;
    }

    setDescription(description) {
        this.description = description === undefined || description === null ? '' : String(description);
        return this;
    }

    getDescription() {
        return this.description;
    }

    setPayload(data) {
        this.payload = data === undefined ? null : data;
        return this;
    }

    getPayload() {
        return this.payload;
    }
}

export class Message {
    constructor() {
        this.builder = null;
    }

    getDescription() {
        return this.builder ? this.builder.getDescription() : '';
    }

    getPayload() {
        return this.builder ? this.builder.getPayload() : null;
    }

    getData() {
        if (!this.builder) {
            return '';
        }
        const payload = this.builder.getPayload();
        if (payload !== null && payload !== undefined) {
            return payload;
        }
        return this.builder.getDescription();
    }
}

export class P2pClient {
    constructor(options) {
        const opts = options || {};
        this.peerPkgName = '';
        this.peerFingerPrint = '';
        this._nativeEngine = opts.nativeEngine || null;
    }

    _getNativeEngine() {
        if (this._nativeEngine) {
            return this._nativeEngine;
        }
        return resolveNativeWearEngine();
    }

    setPeerPkgName(pkgName) {
        this.peerPkgName = pkgName || '';
        return this;
    }

    setPeerFingerPrint(fingerPrint) {
        this.peerFingerPrint = fingerPrint || '';
        return this;
    }

    ping(callbacks) {
        const cb = callbacks || {};
        const engine = this._getNativeEngine();
        if (!engine || typeof engine.ping !== 'function') {
            if (cb.onFailure) {
                cb.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: '@system.wearengine unavailable' });
            }
            return;
        }
        engine.ping({
            bundleName: this.peerPkgName,
            fingerPrint: this.peerFingerPrint,
            success: function (res) {
                if (cb.onSuccess) {
                    cb.onSuccess(res);
                }
                if (cb.onPingResult) {
                    cb.onPingResult(res);
                }
            },
            fail: function (err) {
                if (cb.onFailure) {
                    cb.onFailure(err || { code: WearEngineCode.ERROR_CODE_GENERIC, data: 'ping failed' });
                }
            }
        });
    }

    send(message, callbacks) {
        const cb = callbacks || {};
        const engine = this._getNativeEngine();
        if (!engine || typeof engine.send !== 'function') {
            if (cb.onFailure) {
                cb.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: '@system.wearengine unavailable' });
            }
            return;
        }
        const textData = message && typeof message.getDescription === 'function'
            ? message.getDescription()
            : (message && typeof message.getData === 'function' ? String(message.getData()) : String(message || ''));
        const rawPayload = message && typeof message.getPayload === 'function' ? message.getPayload() : null;
        engine.send({
            bundleName: this.peerPkgName,
            fingerPrint: this.peerFingerPrint,
            message: textData,
            data: rawPayload !== null ? rawPayload : textData,
            success: function (res) {
                const result = res || { code: WearEngineCode.COMM_SUCCESS };
                if (cb.onSuccess) {
                    cb.onSuccess(result);
                }
                if (cb.onSendResult) {
                    cb.onSendResult({ count: 1, code: result.code });
                }
                if (cb.onSendProgress) {
                    cb.onSendProgress(100);
                }
            },
            fail: function (err) {
                if (cb.onFailure) {
                    cb.onFailure(err || { code: WearEngineCode.ERROR_CODE_GENERIC, data: 'send failed' });
                }
            }
        });
    }

    registerReceiver(callbacks) {
        const cb = callbacks || {};
        const engine = this._getNativeEngine();
        if (!engine || typeof engine.registerReceiver !== 'function') {
            if (cb.onFailure) {
                cb.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: '@system.wearengine unavailable' });
            }
            return;
        }
        engine.registerReceiver({
            bundleName: this.peerPkgName,
            fingerPrint: this.peerFingerPrint,
            onReceiveMessage: function (msg) {
                if (cb.onReceiveMessage) {
                    cb.onReceiveMessage(msg);
                }
            },
            success: function (res) {
                if (cb.onSuccess) {
                    cb.onSuccess(res);
                }
            },
            fail: function (err) {
                if (cb.onFailure) {
                    cb.onFailure(err || { code: WearEngineCode.ERROR_CODE_GENERIC, data: 'registerReceiver failed' });
                }
            }
        });
    }

    unregisterReceiver(callbacks) {
        const cb = callbacks || {};
        const engine = this._getNativeEngine();
        if (!engine || typeof engine.unregisterReceiver !== 'function') {
            return;
        }
        engine.unregisterReceiver({
            bundleName: this.peerPkgName,
            fingerPrint: this.peerFingerPrint,
            success: function (res) {
                if (cb.onSuccess) {
                    cb.onSuccess(res);
                }
            },
            fail: function (err) {
                if (cb.onFailure) {
                    cb.onFailure(err || { code: WearEngineCode.ERROR_CODE_GENERIC, data: 'unregisterReceiver failed' });
                }
            }
        });
    }
}

export function createP2pClient(options) {
    return new P2pClient(options);
}
