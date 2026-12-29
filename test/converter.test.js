const { expect } = require('chai');
const { stageParser } = require('../lib/converter');

describe('stageParser', () => {
    it('names the classic and the newer H2 print stages', () => {
        expect(stageParser(-1)).to.equal('Idle');
        expect(stageParser(7)).to.equal('Heating hotend');
        expect(stageParser(39)).to.equal('Calibrating nozzle offset');
        expect(stageParser(77)).to.equal('Preparing AMS');
        expect(stageParser(255)).to.equal('Idle');
    });

    it('returns unknown stages as text', () => {
        expect(stageParser(200)).to.equal('200');
    });
});
