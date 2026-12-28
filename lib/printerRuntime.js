'use strict';

/**
 * Create an isolated runtime context for one printer while reusing the ioBroker
 * adapter API and existing single-printer implementation.
 *
 * Runtime fields are deliberately own-properties: MQTT state, queues and
 * printing status must never be shared between printers.
 *
 * @param {object} adapter The owning ioBroker adapter instance.
 * @param {object} printer Normalized printer configuration.
 * @returns {object} Printer runtime context.
 */
function createPrinterContext(adapter, printer) {
    const context = Object.create(adapter);

    // ioBroker Adapter API methods access private fields on the actual Adapter
    // instance. Calling them with the Object.create() runtime context as "this"
    // throws (e.g. #objects / #states). Bind API methods to the real adapter;
    // printer-specific adapter methods remain inherited and use the context.
    const adapterApiMethods = [
        'setState',
        'setStateAsync',
        'getStateAsync',
        'extendObject',
        'extendObjectAsync',
        'delObjectAsync',
        'getObjectAsync',
        'subscribeStates',
        'unsubscribeStates',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'writeFileAsync',
        'readDirAsync',
        'delFileAsync',
    ];

    for (const methodName of adapterApiMethods) {
        if (typeof adapter[methodName] === 'function') {
            context[methodName] = adapter[methodName].bind(adapter);
        }
    }

    context.printerId = printer.id;
    context.printerName = printer.name || printer.id;
    context.config = {
        ...adapter.config,
        host: printer.host,
        Password: printer.Password,
        serial: printer.serial,
        printerModel: printer.printerModel,
        requestInterval: printer.requestInterval ?? adapter.config.requestInterval,
    };

    context.client = null;
    context.clientConnection = {
        connected: false,
        connectError: false,
        initiated: false,
        reconnectMessageShown: false,
    };
    context.currentPrintingState = null;
    context.messageQueue = Promise.resolve();
    context.lastHmsErrorCode = null;
    context.hmsErrorCache = null;
    context.printHistory = null;
    context.previewKey = null;
    context.currentJobJson = null;
    context.shuttingDown = false;

    return context;
}

/**
 * Find a configured printer ID from a fully qualified ioBroker state ID.
 *
 * @param {string} stateId Fully qualified state ID.
 * @param {string} namespace Adapter namespace (e.g. "bambulab-connect.0").
 * @param {string[]} printerIds Configured printer IDs.
 * @returns {string|null} Matching printer ID or null.
 */
function getPrinterIdFromStateId(stateId, namespace, printerIds) {
    const prefix = `${namespace}.`;
    if (typeof stateId !== 'string' || !stateId.startsWith(prefix)) {
        return null;
    }

    const relativeId = stateId.slice(prefix.length);
    const firstSegment = relativeId.split('.')[0];
    return printerIds.includes(firstSegment) ? firstSegment : null;
}

/**
 * Stop a printer context and release its timers and MQTT resources.
 * Safe to call more than once.
 *
 * @param {object} context Printer runtime context.
 * @param {object} timers Shared adapter timer registry.
 * @param {(timer: any) => void} clearTimer Adapter timer clearing function.
 */
function shutdownPrinterContext(context, timers, clearTimer) {
    if (!context || context.shuttingDown) {
        return;
    }

    context.shuttingDown = true;

    for (const timerKey of [context.printerId, `${context.printerId}_dataPolling`]) {
        const timer = timers[timerKey];
        if (timer) {
            clearTimer(timer);
            timers[timerKey] = null;
        }
    }

    if (context.client) {
        const client = context.client;
        context.client = null;
        client.removeAllListeners();
        client.end(true);
    }

    context.clientConnection.connected = false;
    context.clientConnection.connectError = false;
    context.clientConnection.initiated = false;
    context.currentPrintingState = null;
    context.messageQueue = Promise.resolve();
}

/**
 * Mark a printer disconnected after its MQTT transport closes.
 *
 * @param {object} context Printer runtime context.
 * @param {Function} setState State setter.
 */
function markPrinterDisconnected(context, setState) {
    if (!context || context.shuttingDown) {
        return;
    }
    if (context.clientConnection.connected) {
        context.log.info(
            `Printer "${context.printerName}" connection lost - printer may have been powered off or become unreachable`,
        );
    }
    context.clientConnection.connected = false;
    setState('info.connection', false, true);
    context.clientConnection.connectError = true;
    context.clientConnection.initiated = false;
}

/**
 * Reuse translated HMS output when the raw printer error entries have not changed.
 * The adapter-added hmsErrors marker is excluded from the signature.
 *
 * @param {object} context Printer runtime context.
 * @param {object|null|undefined} hms Raw HMS payload.
 * @param {string} language Translation language.
 * @param {(entries: object) => object[]} translate HMS translation function.
 * @returns {string} JSON serialized HMS error list.
 */
function getCachedHmsErrorJson(context, hms, language, translate) {
    if (hms == null) {
        context.hmsErrorCache = null;
        return JSON.stringify(translate({}));
    }

    const entries = {};
    for (const key of Object.keys(hms)) {
        if (key !== 'hmsErrors') {
            entries[key] = hms[key];
        }
    }
    const signature = JSON.stringify(entries);
    const cached = context.hmsErrorCache;
    if (cached && cached.signature === signature && cached.language === language) {
        return cached.json;
    }

    const json = JSON.stringify(translate(entries));
    context.hmsErrorCache = { signature, language, json };
    return json;
}

/**
 * Fields that the printer normally reports as objects (stored as ioBroker folders). When such a
 * field arrives as null (vt_tray, 14.12.2026), it is dropped so that no state replaces the folder.
 */
const NULLABLE_STRUCTURES = ['vt_tray'];

/**
 * Remove null values of structure fields from a raw print payload (in place).
 *
 * @param {object} print Raw `message.print` payload.
 * @returns {object} The same payload.
 */
function dropNullStructures(print) {
    if (print && typeof print === 'object') {
        for (const key of NULLABLE_STRUCTURES) {
            if (key in print && print[key] === null) {
                delete print[key];
            }
        }
    }
    return print;
}

module.exports = {
    createPrinterContext,
    getPrinterIdFromStateId,
    shutdownPrinterContext,
    markPrinterDisconnected,
    getCachedHmsErrorJson,
    dropNullStructures,
};
