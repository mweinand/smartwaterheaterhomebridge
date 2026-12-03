import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import express from 'express';
import { AdminRouter } from '../../dist/src/routes/admin.js';
import { IngestRouter } from '../../dist/src/routes/ingest.js';
import { WaterHeatersRouter } from '../../dist/src/routes/water-heaters.js';
import { WaterHeaterStore } from '../../dist/src/water-heater-store.js';
import { CsvWriter } from '../../dist/src/csv-writer.js';
import { closeServer, listen, responseJson, serverPort } from '../../test/helpers.js';

type HeaterSummary = { deviceId: string; status?: string; setPoint?: number };
type HeaterDetails = {
  success: boolean;
  data: { deviceId: string; mode?: string; setPoint?: number };
};
type LogsResponse = { success: boolean; data: string[] };

test('serves admin assets without interfering with the API or ingest', async () => {
  const logs = await mkdtemp(join(tmpdir(), 'admin-test-'));
  onTestFinished(() => rm(logs, { recursive: true, force: true }));
  const store = new WaterHeaterStore();
  const app = express();
  app.use(express.json());
  const csvWriter = new CsvWriter(logs);
  app.use('/~branecky', IngestRouter(store, csvWriter));
  app.use('/water-heaters', WaterHeatersRouter(store, csvWriter));
  app.use('/admin', AdminRouter());
  const server = await listen(app);
  onTestFinished(() => closeServer(server));
  const base = `http://127.0.0.1:${serverPort(server)}`;

  const redirect = await fetch(`${base}/admin?test=1`, { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/admin/?test=1');
  const page = await fetch(`${base}/admin/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  const asset = html.match(/src="(\/admin\/assets\/[^"]+)"/)?.[1];
  assert.ok(asset);
  assert.equal((await fetch(base + asset)).status, 200);
  assert.equal((await fetch(`${base}/admin/assets/missing.js`)).status, 404);
  const detailPage = await fetch(`${base}/admin/water-heaters/test-device?reload=1`);
  assert.equal(detailPage.status, 200);
  assert.equal(await detailPage.text(), html);
  assert.equal((await fetch(`${base}/admin/other`)).status, 404);
  assert.deepEqual(await (await fetch(`${base}/water-heaters`)).json(), []);
  const ingest = await fetch(`${base}/~branecky/postAll.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ DeviceText: 'test-device', Mode: 'Hybrid', SetPoint: '120' }),
  });
  assert.equal(ingest.status, 200);
  const heaters = await responseJson<HeaterSummary[]>(await fetch(`${base}/water-heaters`));
  assert.equal(heaters.length, 1);
  const [heater] = heaters;
  assert.ok(heater);
  assert.equal(heater.deviceId, 'test-device');
  assert.equal(heater.status, 'Hybrid');
  assert.equal(heater.setPoint, 120);
  const details = await responseJson<HeaterDetails>(await fetch(`${base}/water-heaters/test-device`));
  assert.equal(details.success, true);
  assert.equal(details.data.deviceId, 'test-device');
  assert.equal(details.data.mode, 'Hybrid');
  assert.equal(details.data.setPoint, 120);
  const logsResponse = await fetch(`${base}/water-heaters/test-device/logs`);
  assert.equal(logsResponse.status, 200);
  const logsList = await responseJson<LogsResponse>(logsResponse);
  assert.equal(logsList.success, true);
  const [filename] = logsList.data;
  assert.ok(filename);
  assert.equal(logsList.data.length, 1);
  assert.match(filename, /^test-device-\d{8}\.csv$/);
  const download = await fetch(`${base}/water-heaters/test-device/logs/${filename}`);
  assert.equal(download.status, 200);
  const disposition = download.headers.get('content-disposition');
  assert.ok(disposition);
  assert.match(disposition, /^attachment;/);
  assert.match(await download.text(), /test-device/);
  assert.equal((await fetch(`${base}/water-heaters/missing`)).status, 404);
});
