import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, onTestFinished, test, vi } from 'vitest';
import { startServer } from '../dist/src/app.js';
import { CsvWriter } from '../dist/src/csv-writer.js';
import { restoreWaterHeaters } from '../dist/src/restore-water-heaters.js';
import { WaterHeaterStore } from '../dist/src/water-heater-store.js';
import { WaterHeater, type WaterHeaterState } from '../dist/src/waterheater.js';
import { closeServer, responseJson, serverPort } from './helpers.js';

type HeaterSummary = {
    deviceId: string;
    status?: string;
    setPoint?: number;
    lastUpdated: string;
};
type ApiWaterHeaterState = Omit<WaterHeaterState, 'lastUpdated'> & { lastUpdated: string };

async function temporaryDirectory() {
    const root = await mkdtemp(join(tmpdir(), 'water-heater-restore-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    return root;
}

beforeEach(async () => {
    const root = await temporaryDirectory();
    vi.stubEnv('SCHEDULE_CONFIG', fileURLToPath(new URL('../schedule-config/schedules.sample.json', import.meta.url)));
    vi.stubEnv('SCHEDULE_STATE_DIRECTORY', join(root, 'schedule-state'));
    onTestFinished(() => { vi.unstubAllEnvs(); });
});

async function snapshot(
    writer: CsvWriter,
    heater: WaterHeater,
    timestamp: string,
    update: Record<string, string>,
): Promise<void> {
    await heater.handleUpdateRequest(update);
    heater.state.lastUpdated = new Date(timestamp);
    await writer.withDeviceLock(heater.deviceId, () => writer.writeWaterHeaterState(heater.toStorage()));
}

test('restores latest snapshots before serving APIs and preserves state across updates', async () => {
    const root = await temporaryDirectory();
    const writer = new CsvWriter(root);
    const heater = new WaterHeater('device-1');
    await snapshot(writer, heater, '2026-01-01T10:00:00.000Z', { Mode: 'Old', SetPoint: '110' });
    await snapshot(writer, heater, '2026-01-02T10:00:00.000Z', {
        Mode: 'Hybrid', SetPoint: '125', UpperTemp: '119', Units: 'F',
        AvailableModes: 'Hybrid,Electric', FaultCodes: 'line 1,\n"line 2"',
    });
    await snapshot(writer, heater, '2026-01-02T11:00:00.000Z', { Mode: 'Electric', UpdateRate: '0' });
    const other = new WaterHeater('__proto__');
    await snapshot(writer, other, '2026-01-03T08:00:00.000Z', { Mode: 'Vacation' });
    const latest = join(root, 'device-1', 'device-1-20260102.csv');
    await appendFile(latest, 'bad,row\n"unterminated');
    const before = await readFile(latest, 'utf8');

    const store = new WaterHeaterStore();
    const server = await startServer(store, writer, 0);
    onTestFinished(() => closeServer(server));
    const base = `http://127.0.0.1:${serverPort(server)}`;
    const list = await responseJson<HeaterSummary[]>(await fetch(`${base}/water-heaters`));
    assert.deepEqual(list.find(item => item.deviceId === 'device-1'), {
        deviceId: 'device-1', status: 'Electric', setPoint: 125, lastUpdated: '2026-01-02T11:00:00.000Z',
    });
    assert.ok(list.some(item => item.deviceId === '__proto__'));
    const detail = (await responseJson<{ data: ApiWaterHeaterState }>(await fetch(`${base}/water-heaters/device-1`))).data;
    assert.equal(detail.upperTemperature, 119);
    assert.equal(detail.updateRate, 0);
    assert.deepEqual(detail.availableModes, ['Hybrid', 'Electric']);
    assert.equal(detail.faultCodes, 'line 1,\n"line 2"');
    assert.equal(detail.units, 'F');
    assert.equal(Object.hasOwn(detail, 'grid'), false);
    assert.equal(await readFile(latest, 'utf8'), before);
    assert.deepEqual((await responseJson<{ data: string[] }>(await fetch(`${base}/water-heaters/device-1/logs`))).data,
        ['device-1-20260102.csv', 'device-1-20260101.csv']);
    assert.equal(await (await fetch(`${base}/water-heaters/device-1/logs/device-1-20260102.csv`)).text(), before);

    const result = await fetch(`${base}/~branecky/postAll.php`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ DeviceText: 'device-1', Mode: 'Hybrid' }),
    });
    assert.equal(result.status, 200);
    const updated = (await responseJson<{ data: ApiWaterHeaterState }>(await fetch(`${base}/water-heaters/device-1`))).data;
    assert.equal(updated.mode, 'Hybrid');
    assert.equal(updated.setPoint, 125);
    assert.deepEqual(updated.availableModes, ['Hybrid', 'Electric']);
    assert.equal(updated.faultCodes, 'line 1,\n"line 2"');
    assert.notEqual(updated.lastUpdated, detail.lastUpdated);
});

test('round-trips every recognized state field through the CSV writer', async () => {
    const root = await temporaryDirectory();
    const writer = new CsvWriter(root);
    const heater = new WaterHeater('full');
    await snapshot(writer, heater, '2026-01-02T10:00:00.000Z', {
        ModuleApi: '1.5', ModFwVer: '3.1', MasterFwVer: '02.06', MasterModelId: 'B2.00',
        DisplayFwVer: '00.00', WifiFwVer: 'C2', UpdateRate: '300', Mode: 'Hybrid',
        SetPoint: '123', Units: 'F', LeakDetect: 'NotDetected', MaxSetPoint: '126',
        Grid: 'Disabled', AirFilterStatus: 'OK', CondensePumpFail: 'False',
        AvailableModes: 'Efficiency,Hybrid', SystemInHeating: 'False', HotWaterVol: 'High',
        Leak: 'None', DryFire: 'None', ElementFail: 'None', TankSensorFail: 'None',
        EcoError: 'False', MasterDispFail: 'None', SysSensorFail: 'None',
        CompSensorFail: 'None', SystemFail: 'None', UpperTemp: '120', LowerTemp: '119',
        FaultCodes: '0', UnConnectNumber: '10', AddrData: '05FD|00D9', SignalStrength: '-59',
    });
    const store = new WaterHeaterStore();
    await restoreWaterHeaters(store, writer);
    const restored = await store.getWaterHeater('full');
    assert.ok(restored);
    assert.deepEqual(restored.toStorage(), heater.toStorage());
});

test('a restarted server restores the state recorded by its predecessor', async () => {
    const root = await temporaryDirectory();
    const writer = new CsvWriter(root);
    const first = await startServer(new WaterHeaterStore(), writer, 0);
    const firstBase = `http://127.0.0.1:${serverPort(first)}`;
    const result = await fetch(`${firstBase}/~branecky/postAll.php`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ DeviceText: 'restart', Mode: 'Hybrid', SetPoint: '120' }),
    });
    assert.equal(result.status, 200);
    const before = (await responseJson<{ data: ApiWaterHeaterState }>(
        await fetch(`${firstBase}/water-heaters/restart`),
    )).data;
    await closeServer(first);

    const second = await startServer(new WaterHeaterStore(), writer, 0);
    onTestFinished(() => closeServer(second));
    const base = `http://127.0.0.1:${serverPort(second)}`;
    assert.deepEqual((await responseJson<{ data: ApiWaterHeaterState }>(
        await fetch(`${base}/water-heaters/restart`),
    )).data, before);
    const [restored] = await responseJson<HeaterSummary[]>(await fetch(`${base}/water-heaters`));
    assert.equal(restored?.deviceId, 'restart');
});

test('skips invalid devices without falling back and ignores unsafe filesystem entries', async () => {
    const root = await temporaryDirectory();
    const writer = new CsvWriter(root);
    const heater = new WaterHeater('broken');
    await snapshot(writer, heater, '2026-01-01T10:00:00.000Z', { Mode: 'Old' });
    await writeFile(join(root, 'broken', 'broken-20260102.csv'), 'timestamp,deviceId,mode\n');
    await mkdir(join(root, 'invalid id'));
    await symlink(join(root, 'broken'), join(root, 'linked'));
    await mkdir(join(root, 'empty'));
    await writeFile(join(root, 'not-a-device'), 'ignored');
    const store = new WaterHeaterStore();
    await restoreWaterHeaters(store, writer);
    assert.deepEqual(store.getAllWaterHeaters(), []);

    const missing = new WaterHeaterStore();
    await restoreWaterHeaters(missing, new CsvWriter(join(root, 'missing')));
    assert.deepEqual(missing.getAllWaterHeaters(), []);
    await assert.rejects(
        startServer(new WaterHeaterStore(), new CsvWriter(join(root, 'not-a-device')), 0),
        error => error instanceof Error && 'code' in error && error.code === 'ENOTDIR',
    );
});

test('continues restoring other devices when one log cannot be opened', async () => {
    const root = await temporaryDirectory();
    const writer = new CsvWriter(root);
    for (const id of ['unreadable', 'readable']) {
        await snapshot(writer, new WaterHeater(id), '2026-01-01T10:00:00.000Z', { Mode: 'Hybrid' });
    }
    const open = writer.openWaterHeaterLog.bind(writer);
    writer.openWaterHeaterLog = async (id, filename) => {
        if (id === 'unreadable') throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
        return open(id, filename);
    };
    const store = new WaterHeaterStore();
    await restoreWaterHeaters(store, writer);
    assert.equal(await store.getWaterHeater('unreadable'), undefined);
    assert.equal((await store.getWaterHeater('readable'))?.state.mode, 'Hybrid');
});

test('uses the last complete valid row and validates values and device identity', async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, 'device'));
    await writeFile(join(root, 'device', 'device-20260101.csv'), [
        'deviceId,timestamp,setPoint,availableModes,mode,extra',
        'device,2026-01-01T10:00:00.000Z,120,"[""Hybrid"",""Electric""]",Good,ignored',
        'other,2026-01-01T11:00:00.000Z,121,,Wrong,ignored',
        'device,2026-01-01T12:00:00.000Z,NaN,,Bad,ignored',
        'device,2026-01-01T13:00:00.000Z,122,"[1]",Bad,ignored',
        'device,2026-01-01T13:30:00.000Z,124,"[""Electric""]",Latest,ignored',
        'device,2026-01-01T14:00:00.000Z,123,,Incomplete,ignored',
    ].join('\n'));
    const store = new WaterHeaterStore();
    await restoreWaterHeaters(store, new CsvWriter(root));
    const heater = await store.getWaterHeater('device');
    assert.ok(heater);
    const state = heater.toStorage();
    assert.equal(state.mode, 'Latest');
    assert.equal(state.setPoint, 124);
    assert.deepEqual(state.availableModes, ['Electric']);
    assert.equal(state.lastUpdated.toISOString(), '2026-01-01T13:30:00.000Z');
    assert.equal(Object.hasOwn(state, 'extra'), false);
});

test('does not listen until restoration finishes', async () => {
    const root = await temporaryDirectory();
    const probe = createServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = serverPort(probe);
    await closeServer(probe);

    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writer = new CsvWriter(root);
    const list = writer.listDeviceIds.bind(writer);
    writer.listDeviceIds = async () => { await gate; return list(); };
    const starting = startServer(new WaterHeaterStore(), writer, port);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/water-heaters`));
    release();
    const server = await starting;
    onTestFinished(() => closeServer(server));
    assert.deepEqual(await responseJson<unknown[]>(await fetch(`http://127.0.0.1:${port}/water-heaters`)), []);
});
