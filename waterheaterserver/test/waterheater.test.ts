import assert from 'node:assert/strict';
import { test } from 'vitest';
import { WaterHeater, type WaterHeaterState } from '../dist/src/waterheater.js';

test('initializes a heater with its identity and an empty desired state', () => {
    const before = Date.now();
    const heater = new WaterHeater('heater-1');
    const after = Date.now();

    assert.equal(heater.deviceId, 'heater-1');
    assert.equal(heater.state.deviceId, 'heater-1');
    assert.ok(heater.state.lastUpdated instanceof Date);
    assert.ok(heater.state.lastUpdated.getTime() >= before && heater.state.lastUpdated.getTime() <= after);
    assert.deepEqual(heater.desiredState, {});
    assert.deepEqual(heater.toIngestResponse(), { Success: '0' });
});

test('updates recognized fields, preserves omitted fields, and ignores credentials and unknown fields', async () => {
    const heater = new WaterHeater('heater-1');
    heater.state.lastUpdated = new Date('2000-01-01T00:00:00Z');
    await heater.handleUpdateRequest({
        DeviceText: 'other-device', Password: 'not-stored', Unknown: 'ignored',
        ModuleApi: '1.5', MasterModelId: 'model', Mode: 'Hybrid', SetPoint: '123',
        UpdateRate: '300', MaxSetPoint: '140', UpperTemp: '0', LowerTemp: '',
        AvailableModes: 'Hybrid,Electric', Units: 'F', Leak: 'None',
    });

    const { lastUpdated, ...state } = heater.toStorage();
    assert.deepEqual(state, {
        deviceId: 'heater-1', moduleAPI: '1.5', masterModelId: 'model',
        mode: 'Hybrid', setPoint: 123, updateRate: 300, maxSetPoint: 140,
        upperTemperature: 0, lowerTemperature: undefined,
        availableModes: ['Hybrid', 'Electric'], units: 'F', leak: 'None',
    });
    assert.ok(lastUpdated.getTime() > Date.parse('2000-01-01T00:00:00Z'));

    await heater.handleUpdateRequest({ Mode: 'Electric', SetPoint: '' });
    assert.equal(heater.state.mode, 'Electric');
    assert.equal(heater.state.setPoint, undefined);
    assert.equal(heater.state.updateRate, 300);
    assert.deepEqual(heater.state.availableModes, ['Hybrid', 'Electric']);
    assert.equal(heater.state.units, 'F');
});

test('rejects invalid recognized update values', async () => {
    const heater = new WaterHeater('heater-1');
    await assert.rejects(heater.handleUpdateRequest({ SetPoint: 'NaN' }), /Invalid numeric value for SetPoint/);
    await assert.rejects(heater.handleUpdateRequest({ UpdateRate: 'Infinity' }), /Invalid numeric value for UpdateRate/);
    await assert.rejects(heater.handleUpdateRequest({ Mode: 123 }), /Invalid value for Mode/);
});

test('sends desired changes until the heater reports them applied', async () => {
    const heater = new WaterHeater('heater-1');
    await heater.handleUpdateRequest({
        Mode: 'Hybrid', SetPoint: '120', UpdateRate: '300',
        AvailableModes: 'Hybrid,Electric', MaxSetPoint: '140',
    });
    heater.setDesiredState({ mode: 'Electric', setPoint: 125 });
    heater.setDesiredState({ updateRate: 60 });

    const pending = { Success: '0', Mode: 'Electric', SetPoint: '125', UpdateRate: '60' };
    assert.deepEqual(heater.toIngestResponse(), pending);
    assert.deepEqual(heater.toIngestResponse(), pending);
    assert.equal(heater.state.mode, 'Hybrid');
    assert.equal(heater.state.setPoint, 120);
    assert.equal(heater.state.updateRate, 300);

    await heater.handleUpdateRequest({ Mode: 'Electric', SetPoint: '125' });
    assert.deepEqual(heater.toIngestResponse(), { Success: '0', UpdateRate: '60' });

    await heater.handleUpdateRequest({ UpdateRate: '60' });
    assert.deepEqual(heater.toIngestResponse(), { Success: '0' });
});

test('validates desired mode, set point, and update rate before changing desired state', async () => {
    const heater = new WaterHeater('heater-1');
    assert.throws(() => heater.setDesiredState({ mode: 'Hybrid' }), /Desired mode Hybrid is not available/);
    await heater.handleUpdateRequest({ AvailableModes: 'Hybrid,Electric', MaxSetPoint: '130' });
    heater.setDesiredState({ mode: 'Hybrid', setPoint: 60, updateRate: 30 });
    heater.setDesiredState({ setPoint: 130, updateRate: 600 });
    const expected = { mode: 'Hybrid', setPoint: 130, updateRate: 600 };
    assert.deepEqual(heater.desiredState, expected);

    const invalidDesiredStates: Array<[Partial<WaterHeaterState>, RegExp]> = [
        [{ mode: 'Vacation' }, /Desired mode Vacation is not available/],
        [{ setPoint: 59 }, /out of range \(60-130\)/],
        [{ setPoint: 131 }, /out of range \(60-130\)/],
        [{ updateRate: 29 }, /out of range \(30-600\)/],
        [{ updateRate: 601 }, /out of range \(30-600\)/],
    ];
    for (const [desired, message] of invalidDesiredStates) {
        assert.throws(() => heater.setDesiredState(desired), message);
        assert.deepEqual(heater.desiredState, expected);
    }

    const withoutMaximum = new WaterHeater('heater-2');
    withoutMaximum.setDesiredState({ setPoint: 140 });
    assert.throws(() => withoutMaximum.setDesiredState({ setPoint: 141 }), /out of range \(60-140\)/);
});

test('does not send a desired mode that is no longer available', async () => {
    const heater = new WaterHeater('heater-1');
    await heater.handleUpdateRequest({ Mode: 'Hybrid', AvailableModes: 'Hybrid,Electric' });
    heater.setDesiredState({ mode: 'Electric', setPoint: 120 });
    await heater.handleUpdateRequest({ AvailableModes: 'Hybrid' });

    assert.deepEqual(heater.toIngestResponse(), { Success: '0', SetPoint: '120' });
    await heater.handleUpdateRequest({ AvailableModes: 'Hybrid,Electric' });
    assert.deepEqual(heater.toIngestResponse(), { Success: '0', Mode: 'Electric', SetPoint: '120' });
});
