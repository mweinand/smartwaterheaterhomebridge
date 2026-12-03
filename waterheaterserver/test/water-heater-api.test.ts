import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { onTestFinished, test } from 'vitest';
import { CsvWriter } from '../dist/src/csv-writer.js';
import { IngestRouter } from '../dist/src/routes/ingest.js';
import { WaterHeatersRouter } from '../dist/src/routes/water-heaters.js';
import { WaterHeaterStore } from '../dist/src/water-heater-store.js';
import { closeServer, listen, responseJson, serverPort } from './helpers.js';

type HeaterDetails = {
    data: { mode?: string };
    desiredState: unknown;
    limits: unknown;
};

test('PATCH validates and queues desired state for subsequent device updates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'water-heater-api-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const store = new WaterHeaterStore();
    const heater = await store.getCreateWaterHeater({ DeviceText: 'device-1' });
    await heater.handleUpdateRequest({
        Mode: 'Hybrid', SetPoint: '120', UpdateRate: '300',
        AvailableModes: 'Hybrid,Electric', MaxSetPoint: '130',
    });
    const writer = new CsvWriter(root);
    const app = express();
    app.use(express.json());
    app.use('/water-heaters', WaterHeatersRouter(store, writer));
    app.use('/~branecky', IngestRouter(store, writer));
    const server = await listen(app);
    onTestFinished(() => closeServer(server));
    const base = `http://127.0.0.1:${serverPort(server)}`;
    const patch = (path: string, body: unknown) => fetch(`${base}/water-heaters/${path}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });

    let details = await responseJson<HeaterDetails>(await fetch(`${base}/water-heaters/device-1`));
    assert.deepEqual(details.desiredState, {});
    assert.deepEqual(details.limits, { setPoint: { min: 60, max: 130 }, updateRate: { min: 30, max: 600 } });

    let response = await patch('device-1', { mode: 'Electric', setPoint: 125 });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, data: { mode: 'Electric', setPoint: 125 } });
    response = await patch('device-1', { updateRate: 60 });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        success: true, data: { mode: 'Electric', setPoint: 125, updateRate: 60 },
    });
    assert.equal(heater.state.mode, 'Hybrid');
    assert.equal(heater.state.setPoint, 120);

    const expected = { mode: 'Electric', setPoint: 125, updateRate: 60 };
    details = await responseJson<HeaterDetails>(await fetch(`${base}/water-heaters/device-1`));
    assert.deepEqual(details.desiredState, expected);
    assert.equal(details.data.mode, 'Hybrid');
    for (const [body, error] of [
        [{ mode: 'Vacation', setPoint: 100 }, 'Desired mode Vacation is not available'],
        [{ setPoint: 131 }, 'Desired setPoint 131 is out of range (60-130)'],
        [{ updateRate: 29 }, 'Desired updateRate 29 is out of range (30-600)'],
        [{ setPoint: '125' }, 'Invalid desired state field: setPoint'],
        [{ updateRate: null }, 'Invalid desired state field: updateRate'],
        [{ deviceId: 'other' }, 'Invalid desired state field: deviceId'],
        [[], 'Desired state must be a JSON object'],
    ] as const) {
        response = await patch('device-1', body);
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { success: false, error });
        assert.deepEqual(heater.desiredState, expected);
    }
    assert.equal((await patch('missing', { setPoint: 120 })).status, 404);
    assert.equal((await patch('..%2Fdevice-1', { setPoint: 120 })).status, 400);

    response = await fetch(`${base}/~branecky/postAll.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ DeviceText: 'device-1' }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        Success: '0', Mode: 'Electric', SetPoint: '125', UpdateRate: '60',
    });

});

test('GET exposes default desired-state limits when no maximum was reported', async () => {
    const root = await mkdtemp(join(tmpdir(), 'water-heater-api-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const store = new WaterHeaterStore();
    await store.getCreateWaterHeater({ DeviceText: 'device-2' });
    const app = express();
    app.use('/water-heaters', WaterHeatersRouter(store, new CsvWriter(root)));
    const server = await listen(app);
    onTestFinished(() => closeServer(server));
    const details = await responseJson<HeaterDetails>(await fetch(`http://127.0.0.1:${serverPort(server)}/water-heaters/device-2`));
    assert.deepEqual(details.limits, { setPoint: { min: 60, max: 140 }, updateRate: { min: 30, max: 600 } });
});
