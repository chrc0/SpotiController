const WEAR_ENGINE_BUNDLE = 'com.huawei.watch.wearable.wearengine';
const WEAR_ENGINE_ABILITY = 'com.huawei.watch.wearable.wearengine.WearEngineService';

export const WearEngineCode = {
    MSG_PING: 1001,
    MSG_SEND: 1002,
    MSG_REGISTER_RECEIVER: 1003,
    MSG_UNREGISTER_RECEIVER: 1004,
    COMM_SUCCESS: 207,
    ERROR_CODE_GENERIC: -1
};

export class Builder {
    constructor() {
        this.messageInfo = '';
    }

    setDescription(description) {
        this.messageInfo = description == null ? '' : String(description);
        return this;
    }

    setPayload(data) {
        this.messageInfo = data == null ? '' : String(data);
        return this;
    }

    getData() {
        return this.messageInfo;
    }
}

export class Message {
    constructor() {
        this.builder = null;
    }

    getData() {
        return this.builder ? this.builder.getData() : '';
    }
}

function parseAbilityResult(raw) {
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw);
        } catch (_err) {
            return { code: WearEngineCode.ERROR_CODE_GENERIC, data: raw };
        }
    }
    return raw || { code: WearEngineCode.ERROR_CODE_GENERIC, data: '' };
}

export class P2pClient {
    constructor(options = {}) {
        this.peerPkgName = '';
        this.peerFingerPrint = '';
        this._featureAbility = options.featureAbility || null;
    }

    _getFeatureAbility() {
        if (this._featureAbility) {
            return this._featureAbility;
        }
        if (typeof globalThis !== 'undefined' && globalThis.FeatureAbility) {
            return globalThis.FeatureAbility;
        }
        return null;
    }

    setPeerPkgName(pkgName) {
        this.peerPkgName = pkgName || '';
        return this;
    }

    setPeerFingerPrint(fingerPrint) {
        this.peerFingerPrint = fingerPrint || '';
        return this;
    }

    ping(callbacks = {}) {
        const fa = this._getFeatureAbility();
        if (!fa || typeof fa.callAbility !== 'function') {
            callbacks.onFailure && callbacks.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: 'FeatureAbility unavailable' });
            return Promise.resolve();
        }
        return Promise.resolve(
            fa.callAbility({
                bundleName: WEAR_ENGINE_BUNDLE,
                abilityName: WEAR_ENGINE_ABILITY,
                messageCode: WearEngineCode.MSG_PING,
                abilityType: 1,
                syncOption: 0,
                data: {
                    bundleName: this.peerPkgName,
                    fingerPrint: this.peerFingerPrint
                }
            })
        ).then((raw) => {
            const res = parseAbilityResult(raw);
            if (res.code === 200 || res.code === 207 || res.code === 0) {
                callbacks.onSuccess && callbacks.onSuccess(res);
                callbacks.onPingResult && callbacks.onPingResult(res);
            } else {
                callbacks.onFailure && callbacks.onFailure(res);
            }
        }).catch((err) => {
            callbacks.onFailure && callbacks.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: String(err) });
        });
    }

    send(message, callbacks = {}) {
        const fa = this._getFeatureAbility();
        if (!fa || typeof fa.callAbility !== 'function') {
            callbacks.onFailure && callbacks.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: 'FeatureAbility unavailable' });
            return Promise.resolve();
        }
        const payload = message && typeof message.getData === 'function' ? message.getData() : String(message || '');
        return Promise.resolve(
            fa.callAbility({
                bundleName: WEAR_ENGINE_BUNDLE,
                abilityName: WEAR_ENGINE_ABILITY,
                messageCode: WearEngineCode.MSG_SEND,
                abilityType: 1,
                syncOption: 0,
                data: {
                    bundleName: this.peerPkgName,
                    fingerPrint: this.peerFingerPrint,
                    message: payload
                }
            })
        ).then((raw) => {
            const res = parseAbilityResult(raw);
            if (res.code === WearEngineCode.COMM_SUCCESS || res.code === 200 || res.code === 0) {
                callbacks.onSuccess && callbacks.onSuccess(res);
                callbacks.onSendResult && callbacks.onSendResult({ count: 1, code: res.code });
                callbacks.onSendProgress && callbacks.onSendProgress(100);
            } else {
                callbacks.onFailure && callbacks.onFailure(res);
            }
        }).catch((err) => {
            callbacks.onFailure && callbacks.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: String(err) });
        });
    }

    registerReceiver(callbacks = {}) {
        const fa = this._getFeatureAbility();
        if (!fa || typeof fa.subscribeAbilityEvent !== 'function') {
            callbacks.onFailure && callbacks.onFailure({ code: WearEngineCode.ERROR_CODE_GENERIC, data: 'FeatureAbility unavailable' });
            return;
        }
        fa.subscribeAbilityEvent(
            {
                bundleName: WEAR_ENGINE_BUNDLE,
                abilityName: WEAR_ENGINE_ABILITY,
                messageCode: WearEngineCode.MSG_REGISTER_RECEIVER,
                abilityType: 1,
                syncOption: 0,
                data: {
                    bundleName: this.peerPkgName,
                    fingerPrint: this.peerFingerPrint
                }
            },
            (raw) => {
                const parsed = parseAbilityResult(raw);
                const msg = parsed && parsed.data ? parsed.data : parsed;
                callbacks.onReceiveMessage && callbacks.onReceiveMessage(msg);
            }
        );
        callbacks.onSuccess && callbacks.onSuccess();
    }

    unregisterReceiver(callbacks = {}) {
        const fa = this._getFeatureAbility();
        if (!fa || typeof fa.unsubscribeAbilityEvent !== 'function') {
            return;
        }
        fa.unsubscribeAbilityEvent({
            bundleName: WEAR_ENGINE_BUNDLE,
            abilityName: WEAR_ENGINE_ABILITY,
            messageCode: WearEngineCode.MSG_UNREGISTER_RECEIVER,
            abilityType: 1,
            syncOption: 0,
            data: {
                bundleName: this.peerPkgName,
                fingerPrint: this.peerFingerPrint
            }
        });
        callbacks.onSuccess && callbacks.onSuccess();
    }
}
