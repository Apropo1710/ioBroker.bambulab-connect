'use strict';

/**
 * Download the 3MF of the current print job from the printer's local FTPS
 * server (implicit TLS, port 990, user "bblp", password = access code).
 *
 * The printer only reports the file name, not its folder, so the usual
 * folders are listed once and the matching 3MF is picked.
 */

const path = require('node:path');
const { constants } = require('node:crypto');
const { Client, enterPassiveModeIPv4 } = require('basic-ftp');

const FTP_PORT = 990;
const FTP_USER = 'bblp';
const SEARCH_FOLDERS = ['/cache', '/', '/sdcard', '/model'];
const MAX_FILE_BYTES = 500 * 1024 * 1024;
/** Number of FTP protocol lines kept for the error message. */
const PROTOCOL_LINES = 16;

/**
 * @param {string|null} name File name.
 * @returns {string} Name without folder and without .gcode/.3mf endings, lower case.
 */
function baseName(name) {
    return path.posix
        .basename(String(name || ''))
        .toLowerCase()
        .replace(/\.3mf$/, '')
        .replace(/\.gcode$/, '');
}

/**
 * Pick the job file from directory listings.
 *
 * @param {{folder: string, name: string, size: number, modifiedAt?: Date}[]} files Listed 3MF files.
 * @param {string|null} gcodeFile gcode_file reported by the printer.
 * @param {string|null} subtaskName subtask_name reported by the printer.
 * @returns {{folder: string, name: string, size: number}|null} Best match.
 */
function pickJobFile(files, gcodeFile, subtaskName) {
    const wanted = [gcodeFile, subtaskName].map(baseName).filter(Boolean);
    if (!wanted.length) {
        return null;
    }
    const matches = files.filter(file => wanted.includes(baseName(file.name)));
    if (!matches.length) {
        return null;
    }
    matches.sort((a, b) => (b.modifiedAt?.getTime() ?? 0) - (a.modifiedAt?.getTime() ?? 0));
    return matches[0];
}

/**
 * Download the 3MF of the current job.
 *
 * @param {{host: string, accessCode: string, gcodeFile: string|null, subtaskName: string|null, targetPath: string, timeoutMs?: number}} options Options.
 * @returns {Promise<string>} Remote path of the downloaded file.
 */
async function downloadJobFile(options) {
    const protocol = [];
    const client = new Client(options.timeoutMs ?? 30000);
    // Keep the last protocol lines for the log (basic-ftp masks the password itself).
    client.ftp.verbose = true;
    client.ftp.log = message => {
        protocol.push(String(message).replace(/\s+/g, ' ').trim().slice(0, 160));
        if (protocol.length > PROTOCOL_LINES) {
            protocol.shift();
        }
    };
    // Resume the TLS session by session ID instead of a session ticket. Starts with the default
    // (works on the A1 Mini) and switches once the printer answers "522 session reuse required"
    // (seen on the X1C with TLS 1.2 and tickets).
    let noTicket = false;
    const connect = async () => {
        if (!client.closed) {
            client.close();
        }
        await client.access({
            host: options.host,
            port: FTP_PORT,
            user: FTP_USER,
            password: options.accessCode,
            secure: 'implicit',
            // The printer uses a self-signed certificate; the connection stays in the home network.
            // vsftpd on the printer requires the data connection to reuse the TLS session of the
            // control connection ("session reuse required"). With TLS 1.3 Node has no reusable
            // session at that point, so the connection is limited to TLS 1.2 (what the printer uses).
            secureOptions: {
                rejectUnauthorized: false,
                maxVersion: 'TLSv1.2',
                ...(noTicket ? { secureOptions: constants.SSL_OP_NO_TICKET } : {}),
            },
        });
        // Plain PASV like Python's ftplib (used by the Home Assistant integration). The X1C closed
        // the control connection on the first listing with the default EPSV-first strategy.
        client.prepareTransfer = enterPassiveModeIPv4;
        const control = /** @type {import('node:tls').TLSSocket} */ (client.ftp.socket);
        if (typeof control.getSession === 'function') {
            protocol.push(
                `TLS control: ${control.getProtocol?.()} ${control.getCipher?.()?.name || '?'}, session ${
                    control.getSession()?.length ?? 0
                } B, ticket ${control.getTLSTicket?.()?.length ?? 0} B, noTicket ${noTicket}`,
            );
        }
    };
    // Report whether the data connection really resumed the control session.
    const dataSocketProperty = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(client.ftp), 'dataSocket');
    if (dataSocketProperty?.get && dataSocketProperty.set) {
        const { get, set } = dataSocketProperty;
        Object.defineProperty(client.ftp, 'dataSocket', {
            configurable: true,
            get() {
                return get.call(this);
            },
            set(socket) {
                set.call(this, socket);
                if (socket && typeof socket.isSessionReused === 'function') {
                    socket.once('secureConnect', () => {
                        protocol.push(`TLS data: resumed ${socket.isSessionReused()}`);
                    });
                }
            },
        });
    }
    try {
        await connect();
        const files = [];
        const failures = [];
        const listFolder = async folder => {
            if (client.closed) {
                // A failed listing must not end the search in the other folders.
                await connect();
            }
            for (const info of await client.list(folder)) {
                if (info.isFile && /\.3mf$/i.test(info.name)) {
                    files.push({ folder, name: info.name, size: info.size, modifiedAt: info.modifiedAt });
                }
            }
        };
        for (const folder of SEARCH_FOLDERS) {
            try {
                try {
                    await listFolder(folder);
                } catch (e) {
                    const reuseRefused = protocol.some(line => line.includes('session reuse required'));
                    if (noTicket || !reuseRefused) {
                        throw e;
                    }
                    noTicket = true;
                    protocol.push('(retry with TLS session ID instead of ticket)');
                    await connect();
                    await listFolder(folder);
                }
            } catch (e) {
                // Folders differ between models; keep the reason for the log.
                failures.push(`${folder}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        const file = pickJobFile(files, options.gcodeFile, options.subtaskName);
        if (!file) {
            const wanted = [options.gcodeFile, options.subtaskName].filter(Boolean).join(' / ');
            const reasons = failures.length ? `; not readable: ${failures.join('; ')}` : '';
            const trace = failures.length === SEARCH_FOLDERS.length ? `; FTP: ${protocol.join(' | ')}` : '';
            throw new Error(
                `job file "${wanted}" not found on printer (${files.length} 3MF files checked${reasons}${trace})`,
            );
        }
        if (file.size > MAX_FILE_BYTES) {
            throw new Error(`job file too large (${file.size} bytes)`);
        }
        if (client.closed) {
            await connect();
        }
        const remotePath = path.posix.join(file.folder, file.name);
        await client.downloadTo(options.targetPath, remotePath);
        return remotePath;
    } finally {
        client.close();
    }
}

module.exports = {
    downloadJobFile,
    pickJobFile,
};
