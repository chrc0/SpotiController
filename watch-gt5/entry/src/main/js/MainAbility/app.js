import { p2pBridge } from './common/p2pBridge.js';

export default {
    onCreate() {
        console.info('SpotiController Watch onCreate');
        p2pBridge.init();
    },
    onDestroy() {
        console.info('SpotiController Watch onDestroy');
        p2pBridge.destroy();
    }
};
