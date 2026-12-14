'use strict';

const { expect } = require('chai');
const {
    createPrinterContext,
    getPrinterIdFromStateId,
    shutdownPrinterContext,
    markPrinterDisconnected,
    getCachedHmsErrorJson,
    dropNullStructures,
} = require('../lib/printerRuntime');

describe('printerRuntime', () => {
    it('creates independent runtime fields for each printer', () => {
        const adapter = {
            config: { requestInterval: 300, legacy: true },
            log: {},
        };
        const first = createPrinterContext(adapter, {
            id: 'A1_Mini',
            name: 'A1 Mini',
            host: '192.168.1.10',
            Password: 'token-a',
            serial: 'SERIAL_A',
            printerModel: 'A1 mini',
        });
        const second = createPrinterContext(adapter, {
            id: 'X1C',
            name: 'X1 Carbon',
            host: '192.168.1.11',
            Password: 'token-b',
            serial: 'SERIAL_B',
            printerModel: 'X1C',
            requestInterval: 600,
        });

        expect(Object.getPrototypeOf(first)).to.equal(adapter);
        expect(first.client).to.equal(null);
        expect(second.client).to.equal(null);
        expect(first.clientConnection).not.to.equal(second.clientConnection);
        expect(first.messageQueue).not.to.equal(second.messageQueue);
        expect(first.currentPrintingState).to.equal(null);
        expect(first.config.host).to.equal('192.168.1.10');
        expect(second.config.host).to.equal('192.168.1.11');
        expect(first.config.requestInterval).to.equal(300);
        expect(second.config.requestInterval).to.equal(600);

        first.clientConnection.connected = true;
        first.currentPrintingState = 1;
        expect(second.clientConnection.connected).to.equal(false);
        expect(second.currentPrintingState).to.equal(null);
    });

    it('clears per-printer timers and closes MQTT on shutdown', () => {
        const adapter = { config: {}, log: {} };
        const context = createPrinterContext(adapter, {
            id: 'A1_Mini',
            host: '192.168.1.10',
            Password: 'token',
            serial: 'SERIAL_A',
        });
        const cleared = [];
        const timers = { A1_Mini: 'mqtt-retry', A1_Mini_dataPolling: 'polling' };
        let endedWithForce = false;
        context.client = {
            removeAllListeners: () => {},
            end: force => {
                endedWithForce = force;
            },
        };

        shutdownPrinterContext(context, timers, timer => cleared.push(timer));

        expect(context.shuttingDown).to.equal(true);
        expect(cleared).to.deep.equal(['mqtt-retry', 'polling']);
        expect(timers.A1_Mini).to.equal(null);
        expect(timers.A1_Mini_dataPolling).to.equal(null);
        expect(context.client).to.equal(null);
        expect(endedWithForce).to.equal(true);
        expect(context.clientConnection.connected).to.equal(false);
    });

    it('makes printer shutdown idempotent', () => {
        const context = createPrinterContext({ config: {}, log: {} }, { id: 'P1', serial: 'S' });
        let clearedCount = 0;
        const timers = { P1: 'timer' };
        shutdownPrinterContext(context, timers, () => clearedCount++);
        shutdownPrinterContext(context, timers, () => clearedCount++);
        expect(clearedCount).to.equal(1);
    });

    it('shuts down one printer without affecting another runtime', () => {
        const adapter = { config: {}, log: {} };
        const first = createPrinterContext(adapter, { id: 'A1_Mini', serial: 'SERIAL_A' });
        const second = createPrinterContext(adapter, { id: 'X1C', serial: 'SERIAL_B' });
        const cleared = [];
        const timers = {
            A1_Mini: 'retry-a',
            A1_Mini_dataPolling: 'poll-a',
            X1C: 'retry-b',
            X1C_dataPolling: 'poll-b',
        };
        let firstEnded = false;
        let secondEnded = false;
        first.client = {
            removeAllListeners: () => {},
            end: force => {
                firstEnded = force;
            },
        };
        second.client = {
            removeAllListeners: () => {},
            end: force => {
                secondEnded = force;
            },
        };
        first.clientConnection.connected = true;
        second.clientConnection.connected = true;
        first.currentPrintingState = 2;
        second.currentPrintingState = 3;

        shutdownPrinterContext(first, timers, timer => cleared.push(timer));

        expect(cleared).to.deep.equal(['retry-a', 'poll-a']);
        expect(timers.A1_Mini).to.equal(null);
        expect(timers.A1_Mini_dataPolling).to.equal(null);
        expect(timers.X1C).to.equal('retry-b');
        expect(timers.X1C_dataPolling).to.equal('poll-b');
        expect(firstEnded).to.equal(true);
        expect(secondEnded).to.equal(false);
        expect(first.client).to.equal(null);
        expect(second.client).not.to.equal(null);
        expect(first.clientConnection.connected).to.equal(false);
        expect(second.clientConnection.connected).to.equal(true);
        expect(first.currentPrintingState).to.equal(null);
        expect(second.currentPrintingState).to.equal(3);
    });

    it('logs a single warning for an offline transition and ignores repeated MQTT close events', () => {
        const states = [];
        const warnings = [];
        const infos = [];
        const adapter = { config: {}, log: { warn: message => warnings.push(message), info: message => infos.push(message) } };
        const context = createPrinterContext(adapter, { id: 'P1', name: 'Bambu A1 Mini 2', serial: 'S1' });
        context.clientConnection.connected = true;
        context.clientConnection.initiated = true;
        markPrinterDisconnected(context, (...args) => states.push(args));
        markPrinterDisconnected(context, (...args) => states.push(args));
        expect(context.clientConnection.connected).to.equal(false);
        expect(context.clientConnection.connectError).to.equal(true);
        expect(context.clientConnection.initiated).to.equal(false);
        expect(states).to.deep.equal([
            ['info.connection', false, true],
            ['info.connection', false, true],
        ]);
        expect(warnings).to.deep.equal([]);
        expect(infos).to.deep.equal([
            'Printer "Bambu A1 Mini 2" connection lost - printer may have been powered off or become unreachable',
        ]);
    });

    it('keeps an initially unreachable printer silent during adapter startup', () => {
        const states = [];
        const warnings = [];
        const adapter = { config: {}, log: { warn: message => warnings.push(message), info: () => {} } };
        const offlinePrinter = createPrinterContext(adapter, { id: 'P2', serial: 'S2' });

        markPrinterDisconnected(offlinePrinter, (...args) => states.push(args));

        expect(offlinePrinter.clientConnection.connected).to.equal(false);
        expect(offlinePrinter.clientConnection.connectError).to.equal(true);
        expect(states).to.deep.equal([['info.connection', false, true]]);
        expect(warnings).to.deep.equal([]);
    });

    it('ignores MQTT close callbacks during shutdown', () => {
        const states = [];
        const context = createPrinterContext({ config: {}, log: { warn: () => {} } }, { id: 'P1', serial: 'S1' });
        context.shuttingDown = true;
        context.clientConnection.connected = true;
        markPrinterDisconnected(context, (...args) => states.push(args));
        expect(context.clientConnection.connected).to.equal(true);
        expect(states).to.deep.equal([]);
    });

    it('routes fully qualified states to the configured printer ID', () => {
        const ids = ['A1_Mini', 'X1C', 'H2C'];
        expect(getPrinterIdFromStateId('bambulab-connect.0.A1_Mini.control.pause', 'bambulab-connect.0', ids))
            .to.equal('A1_Mini');
        expect(getPrinterIdFromStateId('bambulab-connect.0.X1C.hms.hmsErrors', 'bambulab-connect.0', ids))
            .to.equal('X1C');
        expect(getPrinterIdFromStateId('bambulab-connect.0.unknown.control.pause', 'bambulab-connect.0', ids))
            .to.equal(null);
        expect(getPrinterIdFromStateId('other.0.X1C.control.pause', 'bambulab-connect.0', ids))
            .to.equal(null);
    });
    it('drops a null vt_tray so the vt_tray folder is not replaced by a state', () => {
        const print = { vt_tray: null, nozzle_temper: 30 };
        dropNullStructures(print);
        expect(print).to.deep.equal({ nozzle_temper: 30 });
        const tray = { vt_tray: { id: '254' } };
        expect(dropNullStructures(tray).vt_tray).to.deep.equal({ id: '254' });
    });
    describe('HMS translation cache', () => {
        it('reuses translation for repeated payloads and ignores the adapter marker', () => {
            const context = createPrinterContext({ config: {}, log: {} }, { id: 'P1', serial: 'S1' });
            const payload = { '0': { attr: 1, code: 2 } };
            let translations = 0;
            const translate = entries => { translations++; return Object.keys(entries); };
            const first = getCachedHmsErrorJson(context, payload, 'en', translate);
            payload.hmsErrors = true;
            const second = getCachedHmsErrorJson(context, payload, 'en', translate);
            expect(first).to.equal(second);
            expect(translations).to.equal(1);
        });
        it('invalidates on payload and language changes', () => {
            const context = createPrinterContext({ config: {}, log: {} }, { id: 'P1', serial: 'S1' });
            let translations = 0;
            const translate = entries => { translations++; return Object.keys(entries); };
            getCachedHmsErrorJson(context, { '0': { attr: 1, code: 2 } }, 'en', translate);
            getCachedHmsErrorJson(context, { '0': { attr: 1, code: 3 } }, 'en', translate);
            getCachedHmsErrorJson(context, { '0': { attr: 1, code: 3 } }, 'de', translate);
            expect(translations).to.equal(3);
        });
        it('keeps caches separate between printers and clears cache for missing HMS', () => {
            const adapter = { config: {}, log: {} };
            const first = createPrinterContext(adapter, { id: 'P1', serial: 'S1' });
            const second = createPrinterContext(adapter, { id: 'P2', serial: 'S2' });
            let translations = 0;
            const translate = entries => { translations++; return Object.keys(entries); };
            const payload = { '0': { attr: 1, code: 2 } };
            getCachedHmsErrorJson(first, payload, 'en', translate);
            getCachedHmsErrorJson(second, payload, 'en', translate);
            expect(translations).to.equal(2);
            getCachedHmsErrorJson(first, null, 'en', translate);
            expect(first.hmsErrorCache).to.equal(null);
            expect(second.hmsErrorCache).not.to.equal(null);
        });
    });

});
