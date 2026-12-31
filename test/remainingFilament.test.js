'use strict';
const { expect } = require('chai');
const { updateRemainingGrams } = require('../lib/remainingFilament');
const jsonExplorer = require('../lib/jsonExplorer');
const stateAttr = require('../lib/state_attr');

const grams = tray => {
    updateRemainingGrams(tray);
    return tray.remain_g;
};

describe('Estimated remaining filament (remain_g)', () => {
    it('calculates grams from percentage and nominal weight', () => {
        expect(grams({ remain: 78, tray_weight: '1000' })).to.equal(780);
        expect(grams({ remain: 0, tray_weight: '1000' })).to.equal(0);
    });
    it('clears the value for spools without RFID data', () => {
        expect(grams({ remain: -1, tray_weight: '0' })).to.equal(null);
        expect(grams({ remain: 100, tray_weight: '0' })).to.equal(null);
        expect(grams({ remain: -1 })).to.equal(null);
    });
    it('keeps the value for partial reports and values sent by the printer', () => {
        expect(grams({ id: '0' })).to.equal(undefined);
        expect(grams({ remain: 50 })).to.equal(undefined);
        expect(grams({ tray_weight: '1000' })).to.equal(undefined);
        expect(grams({ remain: -1, tray_weight: '0', remain_g: 42 })).to.equal(42);
    });
    it('overwrites the grams of the previous spool in the state', async () => {
        const written = {};
        jsonExplorer.init(
            {
                log: { silly: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
                FORBIDDEN_CHARS: /[\]\[*,;'"`<>\\?]/g,
                setObjectAsync: async () => {},
                extendObjectAsync: async () => {},
                getObjectAsync: async () => null,
                setStateAsync: async (id, state) => (written[id] = state.val),
                subscribeStates: () => {},
            },
            stateAttr,
        );
        for (const tray of [
            { remain: 100, tray_weight: '1000' },
            { remain: -1, tray_weight: '0' },
        ]) {
            updateRemainingGrams(tray);
            await jsonExplorer.traverseJson(tray, 'printer.tray');
        }
        expect(written['printer.tray.remain_g']).to.equal(null);
    });
});
