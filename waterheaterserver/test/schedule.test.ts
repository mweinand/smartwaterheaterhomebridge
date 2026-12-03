import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { onTestFinished, test } from 'vitest';
import { CsvWriter } from '../dist/src/csv-writer.js';
import { IngestRouter } from '../dist/src/routes/ingest.js';
import { WaterHeatersRouter } from '../dist/src/routes/water-heaters.js';
import { parseSchedules, transitions } from '../dist/src/schedule.js';
import { ScheduleService } from '../dist/src/schedule-service.js';
import { WaterHeaterStore } from '../dist/src/water-heater-store.js';
import { closeServer, listen, serverPort } from './helpers.js';

const config = {
    version: 1,
    devices: {
        'device-1': {
            timeZone: 'America/Chicago', units: 'F',
            entries: [
                { days: [1, 2, 3, 4, 5], time: '05:00', mode: 'Hybrid', setPoint: 135 },
                { days: [1, 2, 3, 4, 5], time: '06:45', mode: 'Efficiency', setPoint: 120 },
                { days: [1, 2, 3, 4, 5], time: '19:15', mode: 'Hybrid', setPoint: 125 },
            ],
        },
    },
};

async function setup() {
    const root = await mkdtemp(join(tmpdir(), 'schedule-test-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const configPath = join(root, 'schedules.json');
    const statePath = join(root, 'state');
    await writeFile(configPath, JSON.stringify(config));
    const store = new WaterHeaterStore();
    const heater = await store.getCreateWaterHeater({ DeviceText: 'device-1' });
    await heater.handleUpdateRequest({
        Mode: 'Hybrid', SetPoint: '120', Units: 'F',
        AvailableModes: 'Hybrid,Efficiency', MaxSetPoint: '140',
    });
    let now = new Date('2026-12-07T11:30:00Z');
    const clock = () => now;
    const service = await ScheduleService.create(configPath, statePath, clock);
    return { root, configPath, statePath, store, heater, service, clock, setTime: (time: string) => { now = new Date(time); } };
}

test('weekday schedule spans weekends and uses Chicago daylight offsets', () => {
    const schedule = parseSchedules(config).get('device-1')!;
    const friday = transitions(schedule, new Date('2026-12-05T04:00:00Z'));
    assert.deepEqual(friday.current, { at: '2026-12-05T01:15:00Z', mode: 'Hybrid', setPoint: 125 });
    assert.equal(friday.upcoming[0]?.at, '2026-12-07T11:00:00Z');
    const monday = transitions(schedule, new Date('2026-12-07T11:00:00Z'));
    assert.equal(monday.current.setPoint, 135);
    assert.equal(monday.upcoming[0]?.at, '2026-12-07T12:45:00Z');
    assert.equal(transitions(schedule, new Date('2026-07-06T09:59:00Z')).upcoming[0]?.at, '2026-07-06T10:00:00Z');
});

test('skips spring gaps and the second occurrence of a repeated local time', () => {
    const make = (time: string) => parseSchedules({
        version: 1, devices: { heater: { timeZone: 'America/Chicago', units: 'F',
            entries: [{ days: [7], time, mode: 'Hybrid', setPoint: 125 }] } },
    }).get('heater')!;
    const spring = transitions(make('02:30'), new Date('2026-03-08T06:00:00Z'));
    assert.equal(spring.upcoming[0]?.at, '2026-03-15T07:30:00Z');
    const fall = transitions(make('01:30'), new Date('2026-11-01T07:00:00Z'));
    assert.equal(fall.current.at, '2026-11-01T06:30:00Z');
    assert.equal(fall.upcoming[0]?.at, '2026-11-08T07:30:00Z');
});

test('rejects invalid time zones and duplicate transitions', () => {
    assert.throws(() => parseSchedules({ version: 1, devices: { h: { timeZone: 'Invalid/Zone', units: 'F', entries: [{}] } } }));
    assert.throws(() => parseSchedules({ version: 1, devices: { h: { timeZone: 'UTC', units: 'F',
        entries: [{ days: [1, 1], time: '05:00', mode: 'Hybrid', setPoint: 125 }] } } }));
});

test('manual partial overrides survive restart and expire at the next transition', async () => {
    const { heater, service, configPath, statePath, clock, setTime } = await setup();
    assert.equal(service.reconcile(heater)?.override, false);
    assert.deepEqual(heater.desiredState, { mode: 'Hybrid', setPoint: 135 });
    await service.setManual(heater, { setPoint: 128 });
    await service.setManual(heater, { updateRate: 60 });
    assert.deepEqual(heater.desiredState, { mode: 'Hybrid', setPoint: 128, updateRate: 60 });
    await service.setManual(heater, { mode: 'Efficiency' });
    const restarted = await ScheduleService.create(configPath, statePath, clock);
    heater.desiredState = {};
    assert.equal(restarted.reconcile(heater)?.override, true);
    assert.deepEqual(heater.desiredState, { mode: 'Efficiency', setPoint: 128 });
    setTime('2026-12-07T12:45:00Z');
    assert.equal(restarted.reconcile(heater)?.override, false);
    assert.deepEqual(heater.desiredState, { mode: 'Efficiency', setPoint: 120 });
    const again = await ScheduleService.create(configPath, statePath, clock);
    assert.equal(again.reconcile(heater)?.override, false);
});

test('after downtime the latest transition wins instead of replaying missed events', async () => {
    const { heater, service, configPath, statePath, clock, setTime } = await setup();
    service.reconcile(heater);
    await service.setManual(heater, { setPoint: 128 });
    setTime('2026-12-09T14:00:00Z');
    const restarted = await ScheduleService.create(configPath, statePath, clock);
    heater.desiredState = {};
    assert.equal(restarted.reconcile(heater)?.override, false);
    assert.deepEqual(heater.desiredState, { mode: 'Efficiency', setPoint: 120 });
});

test('reloading an edited schedule recalculates override expiration', async () => {
    const { heater, service, configPath, statePath, clock, setTime } = await setup();
    service.reconcile(heater);
    await service.setManual(heater, { setPoint: 128 });
    const edited = structuredClone(config);
    edited.devices['device-1'].entries[1]!.time = '05:45';
    await writeFile(configPath, JSON.stringify(edited));
    setTime('2026-12-07T12:00:00Z');
    const restarted = await ScheduleService.create(configPath, statePath, clock);
    assert.equal(restarted.reconcile(heater)?.override, false);
    assert.deepEqual(heater.desiredState, { mode: 'Efficiency', setPoint: 120 });
});

test('invalid scheduled pair is suppressed and retried after capabilities change', async () => {
    const { heater, service } = await setup();
    await heater.handleUpdateRequest({ MaxSetPoint: '130' });
    assert.match(service.reconcile(heater)?.error ?? '', /out of range/);
    assert.deepEqual(heater.desiredState, {});
    await service.setManual(heater, { setPoint: 125 });
    service.reconcile(heater);
    assert.deepEqual(heater.desiredState, { setPoint: 125 });
    await heater.handleUpdateRequest({ MaxSetPoint: '140' });
    assert.equal(service.reconcile(heater)?.error, null);
    assert.deepEqual(heater.desiredState, { mode: 'Hybrid', setPoint: 125 });
});

test('requires a reported maximum and suppresses an override that becomes invalid', async () => {
    const { heater, service } = await setup();
    await heater.handleUpdateRequest({ MaxSetPoint: '' });
    assert.match(service.reconcile(heater)?.error ?? '', /not reported/);
    assert.deepEqual(heater.desiredState, {});
    await heater.handleUpdateRequest({ MaxSetPoint: '140' });
    service.reconcile(heater);
    await service.setManual(heater, { mode: 'Efficiency' });
    await heater.handleUpdateRequest({ AvailableModes: 'Hybrid' });
    assert.match(service.reconcile(heater)?.error ?? '', /not available/);
    assert.equal(heater.desiredState.mode, undefined);
    assert.equal(heater.desiredState.setPoint, 135);
});

test('an update-rate-only request does not extend an existing override', async () => {
    const { heater, service, setTime } = await setup();
    service.reconcile(heater);
    await service.setManual(heater, { setPoint: 128 });
    setTime('2026-12-07T12:44:59Z');
    await service.setManual(heater, { updateRate: 60 });
    setTime('2026-12-07T12:45:00Z');
    assert.equal(service.reconcile(heater)?.override, false);
    assert.deepEqual(heater.desiredState, { mode: 'Efficiency', setPoint: 120, updateRate: 60 });
});

test('persistence failures do not change manual desired state', async () => {
    const { heater, service, root, statePath } = await setup();
    service.reconcile(heater);
    await rename(statePath, join(root, 'old-state'));
    await writeFile(statePath, 'not a directory');
    await assert.rejects(service.setManual(heater, { setPoint: 125 }));
    assert.equal(heater.desiredState.setPoint, 135);
});

test('PATCH reports persistence failures rather than accepting an override', async () => {
    const { heater, root, statePath, store, service } = await setup();
    service.reconcile(heater);
    await rename(statePath, join(root, 'old-state'));
    await writeFile(statePath, 'not a directory');
    const writer = new CsvWriter(join(root, 'logs'));
    const app = express();
    app.use(express.json());
    app.use('/water-heaters', WaterHeatersRouter(store, writer, service));
    const server = await listen(app);
    onTestFinished(() => closeServer(server));
    const response = await fetch(`http://127.0.0.1:${serverPort(server)}/water-heaters/device-1`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setPoint: 128 }),
    });
    assert.equal(response.status, 500);
    assert.equal(heater.desiredState.setPoint, 135);
});

test('API and ingest reconcile overrides and scheduled changes', async () => {
    const { root, store, service, setTime } = await setup();
    const writer = new CsvWriter(join(root, 'logs'));
    const app = express();
    app.use(express.json());
    app.use('/water-heaters', WaterHeatersRouter(store, writer, service));
    app.use('/~branecky', IngestRouter(store, writer, service));
    const server = await listen(app);
    onTestFinished(() => closeServer(server));
    const base = `http://127.0.0.1:${serverPort(server)}`;
    const response = await fetch(`${base}/water-heaters/device-1`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setPoint: 128 }),
    });
    assert.equal(response.status, 200);
    let ingest = await fetch(`${base}/~branecky/postAll.php`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ DeviceText: 'device-1' }),
    });
    assert.deepEqual(await ingest.json(), { Success: '0', SetPoint: '128' });
    setTime('2026-12-07T12:45:00Z');
    ingest = await fetch(`${base}/~branecky/postAll.php`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ DeviceText: 'device-1' }),
    });
    assert.deepEqual(await ingest.json(), { Success: '0', Mode: 'Efficiency' });
    const details = await (await fetch(`${base}/water-heaters/device-1`)).json() as { schedule: { override: boolean } };
    assert.equal(details.schedule.override, false);
});

test('concurrent PATCH requests and ingest preserve both override fields', async () => {
    const { root, store, service, configPath, statePath, clock, heater } = await setup();
    const writer = new CsvWriter(join(root, 'logs'));
    const app = express();
    app.use(express.json());
    app.use('/water-heaters', WaterHeatersRouter(store, writer, service));
    app.use('/~branecky', IngestRouter(store, writer, service));
    const server = await listen(app);
    onTestFinished(() => closeServer(server));
    const base = `http://127.0.0.1:${serverPort(server)}`;
    const patch = (body: object) => fetch(`${base}/water-heaters/device-1`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const responses = await Promise.all([
        patch({ setPoint: 128 }),
        patch({ mode: 'Efficiency' }),
        fetch(`${base}/~branecky/postAll.php`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ DeviceText: 'device-1' }),
        }),
    ]);
    assert.ok(responses.every(response => response.status === 200));
    const restarted = await ScheduleService.create(configPath, statePath, clock);
    heater.desiredState = {};
    restarted.reconcile(heater);
    assert.deepEqual(heater.desiredState, { mode: 'Efficiency', setPoint: 128 });
});
