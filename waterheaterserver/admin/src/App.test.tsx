import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from './App';

const response = (data: unknown, status = 200) => {
  if (typeof data === 'object' && data !== null && 'data' in data
    && typeof data.data === 'object' && data.data !== null && 'deviceId' in data.data) {
    data = {
      desiredState: {},
      limits: { setPoint: { min: 60, max: 140 }, updateRate: { min: 30, max: 600 } },
      ...data,
    };
  }
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
};

function withEmptyLogs(fetchDetails: (url: string, options: RequestInit) => Promise<Response>) {
  return (url: string, options: RequestInit) => url.endsWith('/logs')
    ? Promise.resolve(response({ success: true, data: [] }))
    : fetchDetails(url, options);
}

class TestWebSocket extends EventTarget {
  static instances: TestWebSocket[] = [];
  readonly url: string;
  readyState = 0;

  constructor(url: string) {
    super();
    this.url = url;
    TestWebSocket.instances.push(this);
  }

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  receive(value: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }));
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  TestWebSocket.instances = [];
  vi.stubGlobal('WebSocket', TestWebSocket);
  window.history.replaceState(null, '', '/admin/');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('renders returned fields, including missing values and a zero set point', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([
    { deviceId: 'one', status: 'Hybrid', setPoint: 0, lastUpdated: '2026-01-01T00:00:00Z' },
    { deviceId: 'two', lastUpdated: 'invalid' },
  ])));
  await act(async () => { render(<App />); });
  expect(screen.getByText('one')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'one' }).getAttribute('href')).toBe('/admin/water-heaters/one');
  expect(screen.getByText('Hybrid')).toBeTruthy();
  expect(screen.getByText('0')).toBeTruthy();
  expect(screen.getByText(new Date('2026-01-01T00:00:00Z').toLocaleString())).toBeTruthy();
  expect(screen.getAllByText('Unknown')).toHaveLength(3);
});

test('retains stale data on failed refresh and recovers on the next poll', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(response([{ deviceId: 'one', lastUpdated: '2026-01-01T00:00:00Z' }]))
    .mockResolvedValueOnce(response({}, 500))
    .mockResolvedValueOnce(response([]));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.getByText('one')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('may be stale');
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('No water heaters seen yet.')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('applies valid WebSocket heater updates immediately and ignores invalid messages', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([])));
  await act(async () => { render(<App />); });
  expect(screen.getByText('No water heaters seen yet.')).toBeTruthy();

  const socket = TestWebSocket.instances[0];
  expect(socket?.url).toBe('ws://localhost:3000/updates');
  await act(async () => {
    socket?.open();
    socket?.receive({ type: 'water-heater-updated', summary: {
      deviceId: 'one', status: 'Electric', setPoint: 125, lastUpdated: '2026-01-02T00:00:00Z',
    } });
  });
  expect(screen.getByText('one')).toBeTruthy();
  expect(screen.getByText('Electric')).toBeTruthy();

  await act(async () => {
    socket?.receive({ type: 'water-heater-updated', summary: { deviceId: 'bad' } });
  });
  expect(screen.getByText('one')).toBeTruthy();
  expect(screen.queryByText('bad')).toBeNull();
});

test('reconciles the full list after an update arrives before the initial request completes', async () => {
  let resolveInitial: ((value: Response) => void) | undefined;
  const fetchMock = vi.fn()
    .mockReturnValueOnce(new Promise<Response>(resolve => { resolveInitial = resolve; }))
    .mockResolvedValueOnce(response([
      { deviceId: 'restored', lastUpdated: '2026-01-01T00:00:00Z' },
      { deviceId: 'one', status: 'Electric', setPoint: 125, lastUpdated: '2026-01-02T00:00:00Z' },
    ]));
  vi.stubGlobal('fetch', fetchMock);
  render(<App />);

  act(() => TestWebSocket.instances[0]?.receive({ type: 'water-heater-updated', summary: {
    deviceId: 'one', status: 'Electric', setPoint: 125, lastUpdated: '2026-01-02T00:00:00Z',
  } }));
  expect(screen.getByText('one')).toBeTruthy();

  await act(async () => { resolveInitial?.(response([])); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.getByText('restored')).toBeTruthy();
  expect(screen.getByText('one')).toBeTruthy();
});

test('reconnects after a WebSocket closes', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([])));
  render(<App />);
  expect(TestWebSocket.instances).toHaveLength(1);

  act(() => TestWebSocket.instances[0]?.close());
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

  expect(TestWebSocket.instances).toHaveLength(2);
  expect(TestWebSocket.instances[1]?.url).toBe('ws://localhost:3000/updates');
});

test('uses slow reconciliation polling while the WebSocket is connected', async () => {
  const fetchMock = vi.fn().mockResolvedValue(response([]));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  await act(async () => { TestWebSocket.instances[0]?.open(); });
  expect(fetchMock).toHaveBeenCalledTimes(2);

  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(100_000); });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('reports invalid initial responses and retries', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(response([{ deviceId: 'bad', setPoint: '120' }]))
    .mockResolvedValueOnce(response([])));
  await act(async () => { render(<App />); });
  expect(screen.getByRole('alert').textContent).toContain('Invalid water heater response');
  expect(screen.queryByText(/may be stale/)).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.getByText('No water heaters seen yet.')).toBeTruthy();
});

test('does not overlap requests and aborts pending requests on unmount', async () => {
  let signal: AbortSignal | undefined;
  const fetchMock = vi.fn((_url: string, options: RequestInit) => {
    signal = options.signal ?? undefined;
    return new Promise<Response>(() => {});
  });
  vi.stubGlobal('fetch', fetchMock);
  const { unmount } = render(<App />);
  expect(screen.getByRole('status').textContent).toContain('Loading');
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('reports timed-out requests and retries', async () => {
  const fetchMock = vi.fn((_url: string, options: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.getByRole('alert').textContent).toContain('Request timed out');
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('links to an encoded device URL and displays details from the per-device API', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([
    { deviceId: 'one two', lastUpdated: '2026-01-01T00:00:00Z' },
  ])));
  const { unmount } = render(<App />);
  await act(async () => {});
  const href = screen.getByRole('link', { name: 'one two' }).getAttribute('href');
  expect(href).toBe('/admin/water-heaters/one%20two');
  unmount();
  window.history.pushState(null, '', href);
  const fetchMock = vi.fn().mockResolvedValue(response({
    success: true,
    data: {
      deviceId: 'one two', lastUpdated: '2026-01-01T00:00:00Z', setPoint: 0,
      units: 'F', availableModes: ['Hybrid', 'Electric'], signalStrength: '-42',
    },
  }));
  vi.stubGlobal('fetch', withEmptyLogs(fetchMock));
  await act(async () => { render(<App />); });
  expect(fetchMock.mock.calls[0][0]).toBe('/water-heaters/one%20two');
  expect(screen.getByRole('link', { name: 'All water heaters' }).getAttribute('href')).toBe('/admin/');
  expect(screen.getByRole('rowheader', { name: 'Set point' }).nextElementSibling?.textContent).toBe('0 F');
  expect(screen.getByRole('rowheader', { name: 'Available modes' }).nextElementSibling?.textContent).toBe('Hybrid, Electric');
  expect(screen.getByRole('rowheader', { name: 'Signal strength' }).nextElementSibling?.textContent).toBe('-42');
  expect(screen.getByRole('rowheader', { name: 'Upper temperature' }).nextElementSibling?.textContent).toBe('Unknown');
  expect(screen.getByRole('rowheader', { name: 'Last updated' }).nextElementSibling?.textContent).toBe(new Date('2026-01-01T00:00:00Z').toLocaleString());
});

test('groups details into metadata, current state, and alerts and failures tables', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  vi.stubGlobal('fetch', withEmptyLogs(vi.fn().mockResolvedValue(response({
    success: true,
    data: {
      deviceId: 'one', lastUpdated: '2026-01-01', availableModes: ['Hybrid'], addressData: 'address',
      mode: 'Hybrid', setPoint: 120, maxSetPoint: 140, systemInHeating: 'yes',
      hotWaterVolume: 'full', upperTemperature: 120, lowerTemperature: 110,
      grid: 'grid', airFilterStatus: 'filter', signalStrength: '-42', unConnectNumber: '0',
      leakDetected: 'enabled', condensePumpFail: 'no', leak: 'no',
    },
  }))));
  await act(async () => { render(<App />); });

  const metadata = screen.getByRole('table', { name: 'Metadata' });
  const currentState = screen.getByRole('table', { name: 'Current state' });
  const alerts = screen.getByRole('table', { name: 'Alerts & failures' });
  expect(screen.getAllByRole('table')).toHaveLength(3);
  expect(within(metadata).getByRole('rowheader', { name: 'Available modes' })).toBeTruthy();
  expect(within(metadata).getByRole('rowheader', { name: 'Address data' })).toBeTruthy();
  for (const label of ['Mode', 'Set point', 'Maximum set point', 'System in heating', 'Hot water volume',
    'Upper temperature', 'Lower temperature', 'Grid', 'Air filter status', 'Signal strength', 'Unconnect number']) {
    expect(within(currentState).getByRole('rowheader', { name: label })).toBeTruthy();
  }
  for (const label of ['Leak detected', 'Condensate pump failure', 'Leak']) {
    expect(within(alerts).getByRole('rowheader', { name: label })).toBeTruthy();
  }
});

test('shows upcoming scheduled changes in their configured time zone and reports errors', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  vi.stubGlobal('fetch', withEmptyLogs(vi.fn().mockResolvedValue(response({
    success: true,
    data: { deviceId: 'one', lastUpdated: '2026-01-01' },
    schedule: {
      timeZone: 'America/Chicago', units: 'F', override: true, error: 'Mode unavailable',
      upcoming: [{ at: '2026-12-07T11:00:00Z', mode: 'Hybrid', setPoint: 135 }],
    },
  }))));
  await act(async () => { render(<App />); });
  expect(screen.getByText(/Manual override active/)).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Mode unavailable');
  expect(screen.getByText(/America\/Chicago/).textContent).toContain('GMT-6');
  expect(screen.getByText(/America\/Chicago/).textContent).toContain('135 F, Hybrid');
});

test('displays every known stored field without inventing temperature units', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const fields: [string, string, string | number | string[]][] = [
    ['moduleAPI', 'Module API', 'api'], ['moduleFirmwareVersion', 'Module firmware version', 'module'],
    ['masterFirmwareVersion', 'Master firmware version', 'master'], ['masterModelId', 'Master model ID', 'model'],
    ['displayFirmwareVersion', 'Display firmware version', 'display'], ['wifiFirmwareVersion', 'Wi-Fi firmware version', 'wifi'],
    ['updateRate', 'Update rate', 15], ['mode', 'Mode', 'Hybrid'], ['setPoint', 'Set point', 0],
    ['units', 'Temperature units', ''], ['leakDetected', 'Leak detected', 'detected'],
    ['maxSetPoint', 'Maximum set point', 140], ['grid', 'Grid', 'grid'],
    ['airFilterStatus', 'Air filter status', 'filter'], ['condensePumpFail', 'Condensate pump failure', 'pump'],
    ['availableModes', 'Available modes', []], ['systemInHeating', 'System in heating', 'heating'],
    ['hotWaterVolume', 'Hot water volume', 'volume'], ['leak', 'Leak', 'leak'], ['dryFire', 'Dry fire', 'dry'],
    ['elementFail', 'Element failure', 'element'], ['tankSensorFail', 'Tank sensor failure', 'tank'],
    ['ecoError', 'ECO error', 'eco'], ['masterDisplayFail', 'Master display failure', 'master display'],
    ['systemSensorFail', 'System sensor failure', 'system sensor'], ['compSensorFail', 'Compressor sensor failure', 'compressor'],
    ['systemFail', 'System failure', 'system'], ['upperTemperature', 'Upper temperature', 110],
    ['lowerTemperature', 'Lower temperature', 100], ['faultCodes', 'Fault codes', 'fault'],
    ['unConnectNumber', 'Unconnect number', 'disconnect'], ['addressData', 'Address data', 'address'],
    ['signalStrength', 'Signal strength', 'signal'],
  ];
  vi.stubGlobal('fetch', withEmptyLogs(vi.fn().mockResolvedValue(response({
    success: true,
    data: { deviceId: 'one', lastUpdated: '2026-01-01', ...Object.fromEntries(fields.map(([key, , value]) => [key, value])) },
  }))));
  await act(async () => { render(<App />); });
  for (const [, label, value] of fields) {
    const expected = value === '' || Array.isArray(value) && value.length === 0 ? 'Unknown' : String(value);
    expect(screen.getByRole('rowheader', { name: label }).nextElementSibling?.textContent).toBe(expected);
  }
});

test('detail page retains stale data on failed refresh and recovers', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01', mode: 'Hybrid' } }))
    .mockResolvedValueOnce(response({}, 404))
    .mockResolvedValueOnce(response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-02', mode: 'Electric' } }));
  vi.stubGlobal('fetch', withEmptyLogs(fetchMock));
  await act(async () => { render(<App />); });
  expect(screen.getByText('Hybrid')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.getByRole('alert').textContent).toContain('Water heater not found');
  expect(screen.getByRole('alert').textContent).toContain('may be stale');
  expect(screen.getByText('Hybrid')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Electric')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('applies detail WebSocket updates immediately', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  vi.stubGlobal('fetch', withEmptyLogs(vi.fn().mockResolvedValue(response({
    success: true,
    data: { deviceId: 'one', lastUpdated: '2026-01-01', mode: 'Hybrid' },
  }))));
  await act(async () => { render(<App />); });
  expect(screen.getByText('Hybrid')).toBeTruthy();

  await act(async () => {
    TestWebSocket.instances[0]?.receive({
      type: 'water-heater-updated',
      details: {
        success: true,
        data: { deviceId: 'one', lastUpdated: '2026-01-02', mode: 'Electric', setPoint: 125 },
        desiredState: {},
        limits: { setPoint: { min: 60, max: 140 }, updateRate: { min: 30, max: 600 } },
      },
    });
  });

  expect(screen.getByText('Electric')).toBeTruthy();
  expect(screen.queryByText('Hybrid')).toBeNull();
  expect(screen.getByRole('rowheader', { name: 'Set point' }).nextElementSibling?.textContent).toBe('125');
});

test.each([
  { success: true, data: { deviceId: 'other', lastUpdated: '2026-01-01' } },
  { success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01', setPoint: '120' } },
  { success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01', availableModes: [1] } },
  { success: false, data: { deviceId: 'one', lastUpdated: '2026-01-01' } },
])('rejects invalid detail responses', async invalid => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(invalid)));
  await act(async () => { render(<App />); });
  expect(screen.getByRole('alert').textContent).toContain('Invalid water heater response');
  expect(screen.queryByText(/may be stale/)).toBeNull();
});

test('detail page reports an initial 404 and retries', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  vi.stubGlobal('fetch', withEmptyLogs(vi.fn()
    .mockResolvedValueOnce(response({}, 404))
    .mockResolvedValueOnce(response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' } }))));
  await act(async () => { render(<App />); });
  expect(screen.getByRole('alert').textContent).toContain('Water heater not found');
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('rowheader', { name: 'Device ID' }).nextElementSibling?.textContent).toBe('one');
});

test('detail request is aborted on navigation and a new device does not show old data', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) => {
    signal = options.signal ?? undefined;
    return new Promise<Response>(() => {});
  }));
  const { unmount } = render(<App />);
  expect(screen.getByRole('status').textContent).toContain('Loading');
  unmount();
  expect(signal?.aborted).toBe(true);
  window.history.pushState(null, '', '/admin/water-heaters/two');
  render(<App />);
  expect(screen.getByRole('heading', { name: 'Water heater: two' })).toBeTruthy();
  expect(screen.queryByText('one')).toBeNull();
});

test('lists downloadable CSV logs newest first and loads them only once', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const fetchMock = vi.fn((url: string) => Promise.resolve(url.endsWith('/logs')
    ? response({ success: true, data: ['one-20260101.csv', 'one-20260103.csv', 'one-20260102.csv'] })
    : response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' } })));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  const links = screen.getAllByRole('link').filter(link => link.hasAttribute('download'));
  expect(links.map(link => link.textContent)).toEqual(['one-20260103.csv', 'one-20260102.csv', 'one-20260101.csv']);
  expect(links[0].getAttribute('href')).toBe('/water-heaters/one/logs/one-20260103.csv');
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/logs'))).toHaveLength(1);
});

test('reports invalid CSV responses without hiding heater details', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url.endsWith('/logs')
    ? response({ success: true, data: ['other-20260101.csv'] })
    : response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01', mode: 'Hybrid' } }))));
  await act(async () => { render(<App />); });
  expect(screen.getByRole('alert').textContent).toContain('Invalid CSV log response');
  expect(screen.getByText('Hybrid')).toBeTruthy();
});

test('reports CSV request errors and timeouts independently of heater details', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const detail = response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' } });
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(url.endsWith('/logs')
    ? response({}, 500) : detail.clone())));
  const { unmount } = render(<App />);
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toContain('Request failed (HTTP 500)');
  unmount();

  vi.stubGlobal('fetch', vi.fn((url: string, options: RequestInit) => url.endsWith('/logs')
    ? new Promise<Response>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    })
    : Promise.resolve(detail.clone())));
  await act(async () => { render(<App />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.getByRole('alert').textContent).toContain('Request timed out');
  expect(screen.getByRole('rowheader', { name: 'Device ID' }).nextElementSibling?.textContent).toBe('one');
});

test('requests selected desired settings using reported modes and server limits', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const detail = {
    success: true,
    data: { deviceId: 'one', lastUpdated: '2026-01-01', mode: 'Hybrid', setPoint: 120, units: 'F', availableModes: ['Hybrid', 'Electric'] },
    desiredState: { setPoint: 125 },
    limits: { setPoint: { min: 60, max: 130 }, updateRate: { min: 30, max: 600 } },
  };
  const fetchMock = vi.fn((url: string, options: RequestInit) => {
    if (url.endsWith('/logs')) return Promise.resolve(response({ success: true, data: [] }));
    if (options.method === 'PATCH') return Promise.resolve(response({ success: true, data: { mode: 'Electric', setPoint: 130, updateRate: 30 } }));
    return Promise.resolve(response(detail));
  });
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  expect(screen.getByText(/Last requested.*set point 125/)).toBeTruthy();
  const mode = screen.getByLabelText('Mode') as HTMLSelectElement;
  const setPoint = screen.getByLabelText('Set point (F) (60-130)') as HTMLInputElement;
  const rate = screen.getByLabelText('Update rate (30-600)') as HTMLInputElement;
  expect([...mode.options].map(option => option.value)).toEqual(['', 'Hybrid', 'Electric']);
  expect(setPoint.max).toBe('130');
  expect(rate.min).toBe('30');
  fireEvent.change(mode, { target: { value: 'Electric' } });
  fireEvent.change(setPoint, { target: { value: '130' } });
  fireEvent.change(rate, { target: { value: '30' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(mode.value).toBe('Electric');
  expect(setPoint.value).toBe('130');
  await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Request settings' }).closest('form')!); });
  const patch = fetchMock.mock.calls.find(([, options]) => options.method === 'PATCH');
  expect(patch?.[0]).toBe('/water-heaters/one');
  expect(JSON.parse(String(patch?.[1].body))).toEqual({ mode: 'Electric', setPoint: 130, updateRate: 30 });
  expect(screen.getByRole('status').textContent).toContain('heater must report');
  expect(screen.getByRole('rowheader', { name: 'Set point' }).nextElementSibling?.textContent).toBe('120 F');
});

test('allows partial requests without modes and reports server failures', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const fetchMock = vi.fn((url: string, options: RequestInit) => {
    if (url.endsWith('/logs')) return Promise.resolve(response({ success: true, data: [] }));
    if (options.method === 'PATCH') return Promise.resolve(response({ success: false, error: 'Desired setPoint is out of range' }, 400));
    return Promise.resolve(response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' } }));
  });
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  expect((screen.getByLabelText('Mode') as HTMLSelectElement).disabled).toBe(true);
  const setPoint = screen.getByLabelText('Set point (60-140)') as HTMLInputElement;
  fireEvent.change(setPoint, { target: { value: '140' } });
  await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Request settings' }).closest('form')!); });
  expect(screen.getByRole('alert').textContent).toContain('Desired setPoint is out of range');
  expect(setPoint.value).toBe('140');
  const patch = fetchMock.mock.calls.find(([, options]) => options.method === 'PATCH');
  expect(JSON.parse(String(patch?.[1].body))).toEqual({ setPoint: 140 });
});

test('rejects empty or invalid settings before sending a request', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  const fetchMock = vi.fn((url: string) => Promise.resolve(url.endsWith('/logs')
    ? response({ success: true, data: [] })
    : response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' } })));
  vi.stubGlobal('fetch', fetchMock);
  await act(async () => { render(<App />); });
  const form = screen.getByRole('button', { name: 'Request settings' }).closest('form')!;
  fireEvent.submit(form);
  expect(screen.getByRole('alert').textContent).toContain('Choose at least one');
  const rate = screen.getByLabelText('Update rate (30-600)');
  fireEvent.change(rate, { target: { value: '601' } });
  fireEvent.submit(form);
  expect(screen.getByRole('alert').textContent).toContain('between 30 and 600');
  fireEvent.change(rate, { target: { value: '30.5' } });
  fireEvent.submit(form);
  expect(screen.getByRole('alert').textContent).toContain('whole number');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('shows loading and empty CSV states and aborts a pending list on unmount', async () => {
  window.history.replaceState(null, '', '/admin/water-heaters/one');
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((url: string, options: RequestInit) => {
    if (!url.endsWith('/logs')) {
      return Promise.resolve(response({ success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' } }));
    }
    signal = options.signal ?? undefined;
    return new Promise<Response>(() => {});
  }));
  const { unmount } = render(<App />);
  await act(async () => {});
  expect(screen.getByRole('status').textContent).toContain('Loading CSV logs');
  unmount();
  expect(signal?.aborted).toBe(true);

  vi.stubGlobal('fetch', withEmptyLogs(vi.fn().mockResolvedValue(response({
    success: true, data: { deviceId: 'one', lastUpdated: '2026-01-01' },
  }))));
  await act(async () => { render(<App />); });
  expect(screen.getByText('No CSV logs available.')).toBeTruthy();
});
