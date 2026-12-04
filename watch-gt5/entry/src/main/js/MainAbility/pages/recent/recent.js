import { p2pBridge } from '../../common/p2pBridge.js';
import {
    applyErrorBanner,
    clearErrorBanner,
    resolveNavigator,
    resolveTappedItem
} from '../../common/pageHelpers.js';

export default {
    data: {
        title: 'Recentes',
        items: [],
        loading: false,
        inFlight: false,
        hasError: false,
        errorBanner: '',
        errorHint: '',
        isEmpty: false
    },

    onInit(deps) {
        const options = deps || {};
        this._destroyed = false;
        this._bridge = options.p2pBridge || p2pBridge;
        this._nav = resolveNavigator(options);
    },

    onShow() {
        this._destroyed = false;
        this.loadRecent();
    },

    onDestroy() {
        this._destroyed = true;
    },

    loadRecent() {
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        const self = this;
        self.loading = true;
        self.inFlight = true;
        clearErrorBanner(self);

        this._bridge.sendCommand('GET_RECENT', { limit: 8 }).then(function (res) {
            self.loading = false;
            self.inFlight = false;
            if (self._destroyed) {
                return;
            }
            if (res && res.ok) {
                const data = res.data || {};
                const list = Array.isArray(data.items) ? data.items : [];
                self.items = list;
                self.isEmpty = list.length === 0;
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode !== 'BUSY') {
                applyErrorBanner(self, errCode);
            }
        });
    },

    onTrackTap(itemOrIndex) {
        if (this.inFlight || !this._bridge || this._destroyed) {
            return;
        }
        const track = resolveTappedItem(this.items, itemOrIndex);
        if (!track || !track.uri) {
            return;
        }
        const self = this;
        self.inFlight = true;
        clearErrorBanner(self);

        this._bridge.sendCommand('PLAY_ITEM', { uri: track.uri }).then(function (res) {
            self.inFlight = false;
            if (self._destroyed) {
                return;
            }
            if (res && res.ok) {
                if (self._nav) {
                    self._nav.goIndex();
                }
                return;
            }
            const errCode = res && res.error ? res.error : 'PHONE_DISCONNECTED';
            if (errCode !== 'BUSY') {
                applyErrorBanner(self, errCode);
            }
        });
    },

    onRetryTap() {
        this.loadRecent();
    },

    onBackTap() {
        if (this._nav) {
            this._nav.goIndex();
        }
    }
};
