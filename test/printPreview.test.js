'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { expect } = require('chai');
const { PrintHistoryTracker } = require('../lib/printHistory');
const { pickJobFile, listEntryTime, isSystemJobFile } = require('../lib/jobFile');
const { parseModelMetadata, plateCandidates, readPreview } = require('../lib/threeMf');

const START = 1764200000;

/**
 * Build a minimal ZIP file (deflated entries).
 *
 * @param {Record<string, Buffer|string>} files Entries.
 * @returns {Buffer} ZIP content.
 */
function buildZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const data = Buffer.from(content);
        const compressed = zlib.deflateRawSync(data);
        const nameBuffer = Buffer.from(name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuffer.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(8, 10);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuffer.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBuffer, compressed);
        centrals.push(central, nameBuffer);
        offset += 30 + nameBuffer.length + compressed.length;
    }
    const cd = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(Object.keys(files).length, 8);
    eocd.writeUInt16LE(Object.keys(files).length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, eocd]);
}

describe('print preview', () => {
    it('reads plate picture and MakerWorld metadata from a 3MF', async () => {
        const file = path.join(os.tmpdir(), `bambu-preview-test-${process.pid}.3mf`);
        fs.writeFileSync(
            file,
            buildZip({
                '3D/3dmodel.model':
                    '<model><metadata name="Title">Baby &amp; Dragon</metadata><metadata name="Designer">maya</metadata>' +
                    '<resources></resources><metadata name="DesignModelId">US1</metadata></model>',
                'Metadata/slice_info.config': '<config><plate><metadata key="index" value="2"/></plate></config>',
                'Metadata/plate_1.png': 'one',
                'Metadata/plate_2.png': 'two',
            }),
        );
        try {
            const result = await readPreview(file, null);
            expect(result).to.include({ title: 'Baby & Dragon', designer: 'maya', makerWorld: true });
            expect(result.picture?.toString()).to.equal('two');
        } finally {
            fs.rmSync(file, { force: true });
        }
    });

    it('treats own models without MakerWorld markers as own', () => {
        expect(parseModelMetadata('<metadata name="Title">Box</metadata>')).to.deep.equal({
            title: 'Box',
            designer: null,
            makerWorld: false,
            profileTitle: null,
            designModelId: null,
        });
    });

    it('does not treat own models sliced while logged in as MakerWorld models', () => {
        expect(
            parseModelMetadata(
                '<metadata name="Title">Kopf</metadata><metadata name="ProfileUserId">123</metadata>' +
                    '<metadata name="ProfileUserName">me</metadata>',
            ).makerWorld,
        ).to.equal(false);
    });

    it('reads profile title and design id for recognising the job file', () => {
        const meta = parseModelMetadata(
            '<metadata name="ProfileTitle">0.2mm layer, 3 walls, 15% infill</metadata>' +
                '<metadata name="DesignModelId">2518894</metadata>',
        );
        expect(meta.profileTitle).to.equal('0.2mm layer, 3 walls, 15% infill');
        expect(meta.designModelId).to.equal('2518894');
    });

    it('prefers the plate from gcode_file', () => {
        expect(plateCandidates('', '/data/Metadata/plate_3.gcode')).to.deep.equal([3, 1]);
    });

    it('picks the newest matching 3MF on the printer', () => {
        const files = [
            { folder: '/', name: 'other.3mf', size: 1, modifiedAt: new Date(3) },
            { folder: '/', name: 'dragonbaby.gcode.3mf', size: 1, modifiedAt: new Date(1) },
            { folder: '/cache', name: 'dragonbaby.3mf', size: 1, modifiedAt: new Date(2) },
        ];
        expect(pickJobFile(files, 'dragonbaby.3mf', 'dragonbaby')?.folder).to.equal('/cache');
        expect(pickJobFile(files, null, 'missing')).to.equal(null);
        const studio = [
            { folder: '/', name: 'AllBases (1).gcode.3mf', size: 1 },
            { folder: '/', name: 'Other.gcode.3mf', size: 1 },
        ];
        expect(pickJobFile(studio, '/data/Metadata/plate_1.gcode', 'AllBases (1)_plate_1')?.name).to.equal(
            'AllBases (1).gcode.3mf',
        );
        expect(
            pickJobFile([{ folder: '/', name: 'plate_1.gcode.3mf', size: 1 }], '/data/Metadata/plate_2.gcode', null),
        ).to.equal(null);
    });

    it('reads the modification time of vsftpd LIST entries', () => {
        const now = new Date(Date.UTC(2026, 11, 6, 18, 0));
        expect(listEntryTime({ rawModifiedAt: 'Dec  6 15:20' }, now)?.toISOString()).to.equal(
            '2026-12-06T15:20:00.000Z',
        );
        expect(listEntryTime({ rawModifiedAt: 'Dec 31 23:00' }, now)?.toISOString()).to.equal(
            '2025-12-31T23:00:00.000Z',
        );
        expect(listEntryTime({ rawModifiedAt: 'Mar  4  2025' }, now)?.toISOString()).to.equal(
            '2025-03-04T00:00:00.000Z',
        );
        expect(listEntryTime({ rawModifiedAt: '' }, now)).to.equal(undefined);
    });

    it('keeps preview data and design ID with the job and its history entry', () => {
        const tracker = new PrintHistoryTracker();
        tracker.update({
            gcode_state: 'RUNNING',
            subtask_name: 'dragonbaby',
            task_id: '1508970504',
            gcode_start_time: START,
            design_id: '2518894',
        });
        const meta = { previewFile: 'p/task-1508970504.png', title: 'Dragon', designer: 'maya', makerWorld: true };
        expect(tracker.setJobMeta('task-1508970504', meta)).to.equal(false);
        expect(tracker.currentJob()).to.include({ designId: '2518894', title: 'Dragon' });
        const entry = tracker.update({ gcode_state: 'FINISH' });
        expect(entry).to.include({ key: 'task-1508970504', designId: '2518894', previewFile: meta.previewFile });
        expect([...tracker.referencedPreviews()]).to.deep.equal([meta.previewFile]);
    });

    it('adds a late preview to an already recorded entry and ignores design ID 0', () => {
        const tracker = new PrintHistoryTracker();
        tracker.update({
            gcode_state: 'RUNNING',
            subtask_name: 'Box',
            task_id: '0',
            gcode_start_time: START,
            design_id: '0',
        });
        const entry = tracker.update({ gcode_state: 'FINISH' });
        expect(entry).to.include({ key: `start-${START}`, designId: null, previewFile: null });
        const meta = { previewFile: 'p/x.png', title: null, designer: null, makerWorld: false };
        expect(tracker.setJobMeta(`start-${START}`, meta)).to.equal(true);
        expect(JSON.parse(tracker.toJSON())[0].previewFile).to.equal('p/x.png');
    });
});

describe('isSystemJobFile', () => {
    it('detects firmware calibration G-code', () => {
        expect(isSystemJobFile('/usr/etc/print/auto_cali_for_user_param.gcode')).to.equal(true);
    });

    it('keeps normal print jobs', () => {
        expect(isSystemJobFile('/cache/Duschstangenablage 50mm Halterung_plate_3.gcode.3mf')).to.equal(false);
        expect(isSystemJobFile('/sdcard/model.gcode.3mf')).to.equal(false);
        expect(isSystemJobFile('Metadata/plate_1.gcode')).to.equal(false);
        expect(isSystemJobFile(null)).to.equal(false);
        expect(isSystemJobFile(undefined)).to.equal(false);
    });
});
