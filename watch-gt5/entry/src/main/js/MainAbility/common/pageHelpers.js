import { mapErrorBanner } from './errorBanner.js';
import { createNavigator, navigation } from './navigation.js';

export function resolveNavigator(deps) {
    if (deps && deps.navigation) {
        return deps.navigation;
    }
    if (deps && deps.router) {
        return createNavigator(deps.router);
    }
    return navigation;
}

export function clearErrorBanner(vm) {
    vm.hasError = false;
    vm.errorBanner = '';
    vm.errorHint = '';
}

export function applyErrorBanner(vm, errorCode) {
    const mapped = mapErrorBanner(errorCode);
    vm.hasError = true;
    vm.errorBanner = mapped.text;
    vm.errorHint = mapped.hint;
}

export function resolveTappedItem(items, itemOrIndex) {
    if (typeof itemOrIndex === 'number') {
        if (!Array.isArray(items) || itemOrIndex < 0 || itemOrIndex >= items.length) {
            return null;
        }
        return items[itemOrIndex];
    }
    if (itemOrIndex && typeof itemOrIndex === 'object') {
        return itemOrIndex;
    }
    return null;
}

export function advancePageOffset(vm) {
    const step = Array.isArray(vm.items) && vm.items.length > 0 ? vm.items.length : 8;
    if (!Array.isArray(vm.prevOffsets)) {
        vm.prevOffsets = [];
    }
    vm.prevOffsets.push(vm.offset);
    vm.offset = vm.offset + step;
}

export function rewindPageOffset(vm) {
    if (Array.isArray(vm.prevOffsets) && vm.prevOffsets.length > 0) {
        vm.offset = vm.prevOffsets.pop();
        return;
    }
    vm.offset = Math.max(0, vm.offset - 8);
}
