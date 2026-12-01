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
    const client = new Client(options.timeoutMs ?? 30000);
    try {
        await client.access({
            host: options.host,
            port: FTP_PORT,
            user: FTP_USER,
            password: options.accessCode,
            secure: 'implicit',
            // The printer uses a self-signed certificate; the connection stays in the home network.
            secureOptions: { rejectUnauthorized: false },
        });
        const files = [];
        for (const folder of SEARCH_FOLDERS) {
            try {
                for (const info of await client.list(folder)) {
                    if (info.isFile && /\.3mf$/i.test(info.name)) {
                        files.push({ folder, name: info.name, size: info.size, modifiedAt: info.modifiedAt });
                    }
                }
            } catch {
                // Folder does not exist on this model.
            }
        }
        const file = pickJobFile(files, options.gcodeFile, options.subtaskName);
        if (!file) {
            throw new Error(`job file not found on printer (${files.length} 3MF files checked)`);
        }
        if (file.size > MAX_FILE_BYTES) {
            throw new Error(`job file too large (${file.size} bytes)`);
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
