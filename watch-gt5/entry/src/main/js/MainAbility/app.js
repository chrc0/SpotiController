import { p2pBridge } from './common/p2pBridge.js';

export default {
    onCreate() {
        try {
            p2pBridge.init();
        } catch (_err) {
            // Safe no-op in Previewer when native WearEngine is unavailable
        }
    },
    onDestroy() {
        try {
            p2pBridge.destroy();
        } catch (_err) {
            // Safe no-op in Previewer
        }
    }
};
