import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { onTestFinished, test, vi } from 'vitest';
import WebSocket from 'ws';
import { startServer } from '../dist/src/app.js';
import { CsvWriter } from '../dist/src/csv-writer.js';
import { IngestRouter } from '../dist/src/routes/ingest.js';
import { WaterHeaterUpdates, type WaterHeaterUpdate } from '../dist/src/water-heater-updates.js';
import { WaterHeaterStore } from '../dist/src/water-heater-store.js';
import { closeServer, listen, serverPort } from './helpers.js';

async function closeWebSocket(socket: WebSocket): Promise<void> {
    if (socket.readyState === WebSocket.CLOSED) return;
    const closed = once(socket, 'close');
    socket.close();
    await closed;
}

test('broadcasts the canonical heater snapshot after a successful ingest', async () => {
    const root = await mkdtemp(join(tmpdir(), 'water-heater-websocket-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    vi.stubEnv('SCHEDULE_CONFIG', fileURLToPath(new URL('../schedule-config/schedules.sample.json', import.meta.url)));
    vi.stubEnv('SCHEDULE_STATE_DIRECTORY', join(root, 'schedule-state'));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const store = new WaterHeaterStore();
    const server = await startServer(store, new CsvWriter(root), 0);
    const socket = new WebSocket(`ws://127.0.0.1:${serverPort(server)}/updates`);
    onTestFinished(async () => {
        await closeWebSocket(socket);
        await closeServer(server);
    });
    await once(socket, 'open');
    const message = once(socket, 'message');

    const response = await fetch(`http://127.0.0.1:${serverPort(server)}/~branecky/postAll.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            DeviceText: 'test-device',
            Mode: 'Hybrid',
            SetPoint: '120',
            AvailableModes: 'Hybrid,Electric',
            MaxSetPoint: '130',
        }),
    });

    assert.equal(response.status, 200);
    const [raw] = await message;
    const update = JSON.parse(raw.toString()) as WaterHeaterUpdate;
    assert.equal(update.type, 'water-heater-updated');
    assert.deepEqual(update.summary, {
        deviceId: 'test-device',
        status: 'Hybrid',
        setPoint: 120,
        lastUpdated: update.summary.lastUpdated,
    });
    assert.equal(update.details.success, true);
    assert.equal(update.details.data.deviceId, 'test-device');
    assert.equal(update.details.data.mode, 'Hybrid');
    assert.equal(update.details.data.setPoint, 120);
    assert.equal(typeof update.details.data.lastUpdated, 'string');
    assert.deepEqual(update.details.desiredState, {});
    assert.deepEqual(update.details.limits, {
        setPoint: { min: 60, max: 130 },
        updateRate: { min: 30, max: 600 },
    });
});

test('does not publish failed ingests', async () => {
    const root = await mkdtemp(join(tmpdir(), 'water-heater-websocket-failure-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const blockedLogs = join(root, 'not-a-directory');
    await writeFile(blockedLogs, 'blocked');
    const store = new WaterHeaterStore();
    const updates = new WaterHeaterUpdates();
    const publish = vi.spyOn(updates, 'publish');
    const app = express();
    app.use(express.json());
    app.use('/~branecky', IngestRouter(store, new CsvWriter(blockedLogs), undefined, updates));
    const server = await listen(app);
    onTestFinished(() => closeServer(server));

    const response = await fetch(`http://127.0.0.1:${serverPort(server)}/~branecky/postAll.php`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ DeviceText: 'test-device', SetPoint: '120' }),
    });

    assert.equal(response.status, 500);
    assert.equal(publish.mock.calls.length, 0);
});
