import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';
import { CsvWriter } from '../dist/src/csv-writer.js';
import { WaterHeatersRouter } from '../dist/src/routes/water-heaters.js';
import { WaterHeaterStore } from '../dist/src/water-heater-store.js';

test('lists and downloads only matching regular logs for known heaters', async t => {
    const root = await mkdtemp(join(tmpdir(), 'csv-download-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = new WaterHeaterStore();
    for (const id of ['device-1', 'empty', 'linked']) {
        await store.getCreateWaterHeater({ DeviceText: id });
    }
    const dir = join(root, 'device-1');
    await mkdir(dir);
    await writeFile(join(dir, 'device-1-20260101.csv'), 'older\n');
    await writeFile(join(dir, 'device-1-20260103.csv'), 'newer\n');
    await writeFile(join(dir, 'other-20260104.csv'), 'other\n');
    await writeFile(join(dir, 'device-1-invalid.csv'), 'invalid\n');
    await mkdir(join(dir, 'device-1-20260105.csv'));
    await symlink(join(dir, 'device-1-20260103.csv'), join(dir, 'device-1-20260104.csv'));
    await symlink(dir, join(root, 'linked'));
    await mkdir(join(root, 'missing'));
    await writeFile(join(root, 'missing', 'missing-20260101.csv'), 'persisted\n');

    const app = express();
    app.use('/water-heaters', WaterHeatersRouter(store, new CsvWriter(root)));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}/water-heaters`;
    const get = path => fetch(base + path);

    assert.deepEqual(await (await get('/device-1/logs')).json(), {
        success: true, data: ['device-1-20260103.csv', 'device-1-20260101.csv'],
    });
    assert.deepEqual(await (await get('/empty/logs')).json(), { success: true, data: [] });
    const download = await get('/device-1/logs/device-1-20260103.csv');
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /attachment;.*device-1-20260103\.csv/);
    assert.match(download.headers.get('content-type'), /^text\/csv/);
    assert.equal(await download.text(), 'newer\n');
    for (const filename of ['other-20260104.csv', 'device-1-invalid.csv', 'device-1-20260102.csv',
        'device-1-20260104.csv', 'device-1-20260105.csv', '..%2Fdevice-1-20260103.csv']) {
        assert.equal((await get(`/device-1/logs/${filename}`)).status, 404, filename);
    }
    assert.equal((await get('/missing/logs')).status, 404);
    assert.equal((await get('/missing/logs/missing-20260101.csv')).status, 404);
    assert.equal((await get('/empty/logs/empty-20260101.csv')).status, 404);
    assert.equal((await get('/..%2Fdevice-1/logs')).status, 400);
    assert.equal((await get('/linked/logs')).status, 500);
    assert.equal((await get('/linked/logs/linked-20260101.csv')).status, 500);
});

test('returns an error when log storage cannot be read', async t => {
    const root = await mkdtemp(join(tmpdir(), 'csv-download-error-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, 'not-a-directory');
    await writeFile(file, 'x');
    const store = new WaterHeaterStore();
    await store.getCreateWaterHeater({ DeviceText: 'device' });
    const app = express();
    app.use('/water-heaters', WaterHeatersRouter(store, new CsvWriter(file)));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const base = `http://127.0.0.1:${server.address().port}/water-heaters/device/logs`;
    assert.equal((await fetch(base)).status, 500);
    assert.equal((await fetch(`${base}/device-20260101.csv`)).status, 500);
});

test('reports stream errors before a download starts', async t => {
    const store = new WaterHeaterStore();
    await store.getCreateWaterHeater({ DeviceText: 'device' });
    const app = express();
    const logs = {
        openWaterHeaterLog: async () => ({
            createReadStream: () => new Readable({
                read() { this.destroy(new Error('read failed')); },
            }),
        }),
    };
    app.use('/water-heaters', WaterHeatersRouter(store, logs));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const result = await fetch(`http://127.0.0.1:${server.address().port}/water-heaters/device/logs/device-20260101.csv`);
    assert.equal(result.status, 500);
    assert.equal(result.headers.get('content-disposition'), null);
    assert.deepEqual(await result.json(), { success: false, error: 'Failed to read CSV log' });
});
