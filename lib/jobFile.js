'use strict';

/**
 * Download the 3MF of the current print job from the printer's local FTPS
 * server (implicit TLS, port 990, user "bblp", password = access code).
 *
 * The printer only reports the file name, not its folder, so the usual
 * folders are listed once and the matching 3MF is picked.
 */

const path = require('node:path');
const { Client } = require('basic-ftp');

const FTP_PORT = 990;
const FTP_USER = 'bblp';
const SEARCH_FOLDERS = ['/cache', '/', '/sdcard', '/model'];
const MAX_FILE_BYTES = 500 * 1024 * 1024;
/** Number of FTP protocol lines kept for the error message. */
const PROTOCOL_LINES = 16;
/** Newest 3MF files that are downloaded and checked when no file name matches the job. */
const NEWEST_CANDIDATES = 3;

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
 * @param {string} name Name from baseName().
 * @returns {string} Name without a trailing "_plate_<n>".
 */
function stripPlate(name) {
    return name.replace(/_plate_\d+$/, '');
}

/**
 * True for G-code that ships with the printer firmware (calibration, maintenance), e.g.
 * "/usr/etc/print/auto_cali_for_user_param.gcode". Such jobs have no 3MF on the printer,
 * so no preview can be loaded.
 *
 * @param {string|null|undefined} gcodeFile gcode_file reported by the printer.
 * @returns {boolean} Whether the file is a firmware-internal job.
 */
function isSystemJobFile(gcodeFile) {
    return typeof gcodeFile === 'string' && gcodeFile.trim().startsWith('/usr/');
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
    let matches = files.filter(file => wanted.includes(baseName(file.name)));
    if (!matches.length) {
        // Bambu Studio may report "<project>_plate_1" while the file is "<project>.gcode.3mf" (or the
        // other way round), so compare once more without the plate suffix.
        const loose = wanted.map(stripPlate).filter(name => name.length > 0 && !/^plate_\d+$/.test(name));
        matches = files.filter(file => loose.includes(stripPlate(baseName(file.name))));
    }
    if (!matches.length) {
        return null;
    }
    matches.sort((a, b) => (b.modifiedAt?.getTime() ?? 0) - (a.modifiedAt?.getTime() ?? 0));
    return matches[0];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Modification time of a LIST entry. basic-ftp only fills `modifiedAt` for MLSD, which the printer
 * (vsftpd) does not support, so the Unix date ("Dec  6 15:20" or "Dec  6  2025") is parsed here.
 *
 * @param {{modifiedAt?: Date, rawModifiedAt?: string}} info List entry.
 * @param {Date} [now] Current time (for the missing year).
 * @returns {Date|undefined} Modification time (printer time, treated as UTC; only used for ordering).
 */
function listEntryTime(info, now = new Date()) {
    if (info.modifiedAt) {
        return info.modifiedAt;
    }
    const match = /^([A-Za-z]{3})\s+(\d{1,2})\s+(?:(\d{1,2}):(\d{2})|(\d{4}))$/.exec(
        String(info.rawModifiedAt || '').trim(),
    );
    const month = match ? MONTHS.indexOf(match[1].toLowerCase()) : -1;
    if (!match || month < 0) {
        return undefined;
    }
    const day = Number(match[2]);
    if (match[5]) {
        return new Date(Date.UTC(Number(match[5]), month, day));
    }
    let year = now.getUTCFullYear();
    const time = Date.UTC(year, month, day, Number(match[3]), Number(match[4]));
    // Without a year the date lies within the last six months; a date ahead of now is last year's.
    if (time > now.getTime() + 24 * 3600 * 1000) {
        year--;
    }
    return new Date(Date.UTC(year, month, day, Number(match[3]), Number(match[4])));
}

/**
 * Download the 3MF of the current job.
 *
 * When no file name matches the job (H2C: MakerWorld prints are named after the model while the
 * printer reports the profile name), the newest files are downloaded and checked with `verify`.
 *
 * @param {{host: string, accessCode: string, gcodeFile: string|null, subtaskName: string|null, targetPath: string, timeoutMs?: number, verify?: (localPath: string) => Promise<true|string>}} options Options. `verify` returns true for the job file, otherwise a short description for the log.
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
                // basic-ftp opens the data connection with these options. Node only resumes a
                // stored TLS session for the host it was created for; without the host the data
                // connection got a new session and the printer refused it (522, seen on the X1C).
                host: options.host,
            },
        });
        const control = /** @type {import('node:tls').TLSSocket} */ (client.ftp.socket);
        if (typeof control.getSession === 'function') {
            protocol.push(
                `TLS control: ${control.getProtocol?.()} ${control.getCipher?.()?.name || '?'}, session ${
                    control.getSession()?.length ?? 0
                } B, ticket ${control.getTLSTicket?.()?.length ?? 0} B`,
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
        /** @type {Record<string, string[]>} Subfolders per searched folder (for the log). */
        const subfolders = {};
        let undated = 0;
        const listFolder = async folder => {
            if (client.closed) {
                // A failed listing must not end the search in the other folders.
                await connect();
            }
            for (const info of await client.list(folder)) {
                if (info.isFile && /\.3mf$/i.test(info.name)) {
                    const modifiedAt = listEntryTime(info);
                    if (!modifiedAt) {
                        undated++;
                    }
                    files.push({ folder, name: info.name, size: info.size, modifiedAt });
                } else if (info.isDirectory && !info.name.startsWith('.')) {
                    (subfolders[folder] ??= []).push(info.name);
                }
            }
        };
        for (const folder of SEARCH_FOLDERS) {
            try {
                await listFolder(folder);
            } catch (e) {
                // Folders differ between models; keep the reason for the log.
                failures.push(`${folder}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        const download = async file => {
            if (file.size > MAX_FILE_BYTES) {
                throw new Error(`job file too large (${file.size} bytes)`);
            }
            if (client.closed) {
                await connect();
            }
            const remotePath = path.posix.join(file.folder, file.name);
            await client.downloadTo(options.targetPath, remotePath);
            return remotePath;
        };
        const file = pickJobFile(files, options.gcodeFile, options.subtaskName);
        if (file) {
            return await download(file);
        }
        const wanted = [options.gcodeFile, options.subtaskName].filter(Boolean).join(' / ');
        /** @type {string[]} */
        const checked = [];
        if (options.verify) {
            const newest = files
                .filter(candidate => candidate.size <= MAX_FILE_BYTES)
                .sort((a, b) => (b.modifiedAt?.getTime() ?? 0) - (a.modifiedAt?.getTime() ?? 0))
                .slice(0, NEWEST_CANDIDATES);
            for (const candidate of newest) {
                checked.push(
                    `${path.posix.join(candidate.folder, candidate.name)} [${candidate.modifiedAt?.toISOString() ?? '?'}]`,
                );
                const remotePath = await download(candidate);
                const result = await options.verify(options.targetPath);
                if (result === true) {
                    return remotePath;
                }
                checked[checked.length - 1] += ` ${result}`;
            }
        }
        const reasons = failures.length ? `; not readable: ${failures.join('; ')}` : '';
        const trace = failures.length === SEARCH_FOLDERS.length ? `; FTP: ${protocol.join(' | ')}` : '';
        const folders = SEARCH_FOLDERS.map(
            folder => `${folder}: ${files.filter(f => f.folder === folder).length}`,
        ).join(', ');
        const newestInfo = checked.length ? `; newest checked by content: ${checked.join('; ')}` : '';
        // Where else the printer might keep the job file (H2C job from Bambu Studio not listed, 13.12.2026).
        const dirInfo = Object.entries(subfolders)
            .map(([folder, names]) => `${folder} [${names.slice(0, 15).join(', ')}${names.length > 15 ? ', …' : ''}]`)
            .join(', ');
        const subfolderInfo = dirInfo ? `; subfolders: ${dirInfo}` : '';
        const undatedInfo = undated ? `; ${undated} without date` : '';
        throw new Error(
            `job file "${wanted}" not found on printer (${files.length} 3MF files checked – ${folders}${undatedInfo}${newestInfo}${subfolderInfo}${reasons}${trace})`,
        );
    } finally {
        client.close();
    }
}

module.exports = {
    downloadJobFile,
    pickJobFile,
    listEntryTime,
    isSystemJobFile,
};
