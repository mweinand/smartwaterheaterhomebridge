import { useCallback, useEffect, useState } from 'react';
import { formatDate } from './formatDate';
import { useLiveData } from './useLiveData';
import { DesiredStateControls, type DesiredState, type DesiredStateLimits } from './DesiredStateControls';

type FieldValue = string | number | string[];
type HeaterDetails = Record<string, FieldValue | undefined> & { deviceId: string; lastUpdated: string; availableModes?: string[] };
type DetailField = { key: string; label: string; type: 'string' | 'number' | 'array'; temperature?: boolean };
type Schedule = {
  timeZone: string;
  units: 'F';
  override: boolean;
  error: string | null;
  upcoming: { at: string; mode: string; setPoint: number }[];
};

const detailSections: { title: string; fields: DetailField[] }[] = [
  {
    title: 'Current state',
    fields: [
      { key: 'mode', label: 'Mode', type: 'string' },
      { key: 'setPoint', label: 'Set point', type: 'number', temperature: true },
      { key: 'maxSetPoint', label: 'Maximum set point', type: 'number', temperature: true },
      { key: 'systemInHeating', label: 'System in heating', type: 'string' },
      { key: 'hotWaterVolume', label: 'Hot water volume', type: 'string' },
      { key: 'upperTemperature', label: 'Upper temperature', type: 'number', temperature: true },
      { key: 'lowerTemperature', label: 'Lower temperature', type: 'number', temperature: true },
      { key: 'grid', label: 'Grid', type: 'string' },
      { key: 'airFilterStatus', label: 'Air filter status', type: 'string' },
      { key: 'unConnectNumber', label: 'Unconnect number', type: 'string' },
      { key: 'signalStrength', label: 'Signal strength', type: 'string' },
    ],
  },
  {
    title: 'Alerts & failures',
    fields: [
      { key: 'leakDetected', label: 'Leak detected', type: 'string' },
      { key: 'condensePumpFail', label: 'Condensate pump failure', type: 'string' },
      { key: 'leak', label: 'Leak', type: 'string' },
      { key: 'dryFire', label: 'Dry fire', type: 'string' },
      { key: 'elementFail', label: 'Element failure', type: 'string' },
      { key: 'tankSensorFail', label: 'Tank sensor failure', type: 'string' },
      { key: 'ecoError', label: 'ECO error', type: 'string' },
      { key: 'masterDisplayFail', label: 'Master display failure', type: 'string' },
      { key: 'systemSensorFail', label: 'System sensor failure', type: 'string' },
      { key: 'compSensorFail', label: 'Compressor sensor failure', type: 'string' },
      { key: 'systemFail', label: 'System failure', type: 'string' },
      { key: 'faultCodes', label: 'Fault codes', type: 'string' },
    ],
  },
  {
    title: 'Metadata',
    fields: [
      { key: 'deviceId', label: 'Device ID', type: 'string' },
      { key: 'lastUpdated', label: 'Last updated', type: 'string' },
      { key: 'moduleAPI', label: 'Module API', type: 'string' },
      { key: 'moduleFirmwareVersion', label: 'Module firmware version', type: 'string' },
      { key: 'masterFirmwareVersion', label: 'Master firmware version', type: 'string' },
      { key: 'masterModelId', label: 'Master model ID', type: 'string' },
      { key: 'displayFirmwareVersion', label: 'Display firmware version', type: 'string' },
      { key: 'wifiFirmwareVersion', label: 'Wi-Fi firmware version', type: 'string' },
      { key: 'updateRate', label: 'Update rate', type: 'number' },
      { key: 'units', label: 'Temperature units', type: 'string' },
      { key: 'availableModes', label: 'Available modes', type: 'array' },
      { key: 'addressData', label: 'Address data', type: 'string' },
    ],
  },
];
const detailFields = detailSections.flatMap(section => section.fields);

function parseHeaterDetails(value: unknown, deviceId: string): { heater: HeaterDetails; desiredState: DesiredState; limits: DesiredStateLimits; schedule?: Schedule } {
  if (typeof value !== 'object' || value === null || !('success' in value) || value.success !== true
    || !('data' in value) || typeof value.data !== 'object' || value.data === null || Array.isArray(value.data)) {
    throw new Error('Invalid water heater response');
  }
  const data = value.data as Record<string, unknown>;
  if (data.deviceId !== deviceId || typeof data.lastUpdated !== 'string') {
    throw new Error('Invalid water heater response');
  }
  for (const field of detailFields) {
    const item = data[field.key];
    if (item === undefined) continue;
    const valid = field.type === 'array'
      ? Array.isArray(item) && item.every(part => typeof part === 'string')
      : field.type === 'number'
        ? typeof item === 'number' && Number.isFinite(item)
        : typeof item === 'string';
    if (!valid) throw new Error('Invalid water heater response');
  }
  if (!('desiredState' in value) || typeof value.desiredState !== 'object' || value.desiredState === null
    || Array.isArray(value.desiredState) || !('limits' in value) || typeof value.limits !== 'object'
    || value.limits === null || Array.isArray(value.limits)) {
    throw new Error('Invalid water heater response');
  }
  const desired = value.desiredState as Record<string, unknown>;
  if ((desired.mode !== undefined && typeof desired.mode !== 'string')
    || (desired.setPoint !== undefined && (typeof desired.setPoint !== 'number' || !Number.isFinite(desired.setPoint)))
    || (desired.updateRate !== undefined && (typeof desired.updateRate !== 'number' || !Number.isFinite(desired.updateRate)))) {
    throw new Error('Invalid water heater response');
  }
  const limits = value.limits as Record<string, unknown>;
  let schedule: Schedule | undefined;
  if ('schedule' in value) {
    const item = value.schedule;
    if (typeof item !== 'object' || item === null || Array.isArray(item)
      || !('timeZone' in item) || typeof item.timeZone !== 'string'
      || !('units' in item) || item.units !== 'F'
      || !('override' in item) || typeof item.override !== 'boolean'
      || !('error' in item) || (item.error !== null && typeof item.error !== 'string')
      || !('upcoming' in item) || !Array.isArray(item.upcoming)
      || !item.upcoming.every((entry: unknown) => typeof entry === 'object' && entry !== null
        && 'at' in entry && typeof entry.at === 'string' && Number.isFinite(Date.parse(entry.at))
        && 'mode' in entry && typeof entry.mode === 'string'
        && 'setPoint' in entry && typeof entry.setPoint === 'number' && Number.isFinite(entry.setPoint))) {
      throw new Error('Invalid water heater schedule response');
    }
    try { new Intl.DateTimeFormat('en-US', { timeZone: item.timeZone }); }
    catch { throw new Error('Invalid water heater schedule time zone'); }
    schedule = item as Schedule;
  }
  function parseRange(range: unknown): { min: number; max: number } {
    if (typeof range !== 'object' || range === null || !('min' in range) || !('max' in range)
      || typeof range.min !== 'number' || !Number.isFinite(range.min)
      || typeof range.max !== 'number' || !Number.isFinite(range.max)) {
      throw new Error('Invalid water heater response');
    }
    return { min: range.min, max: range.max };
  }
  return {
    heater: data as HeaterDetails,
    desiredState: desired as DesiredState,
    limits: { setPoint: parseRange(limits.setPoint), updateRate: parseRange(limits.updateRate) },
    ...(schedule ? { schedule } : {}),
  };
}

function CsvLogs({ deviceId }: { deviceId: string }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = `/water-heaters/${encodeURIComponent(deviceId)}/logs`;

  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15_000);
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(`Request failed (HTTP ${response.status})`);
        const value: unknown = await response.json();
        if (typeof value !== 'object' || value === null || !('success' in value) || value.success !== true
          || !('data' in value) || !Array.isArray(value.data)
          || !value.data.every((filename: unknown) => typeof filename === 'string'
            && filename.startsWith(`${deviceId}-`) && /^\d{8}\.csv$/.test(filename.slice(deviceId.length + 1)))) {
          throw new Error('Invalid CSV log response');
        }
        if (!disposed && !controller.signal.aborted) setFiles([...value.data].sort().reverse());
      } catch (reason) {
        if (!disposed) setError(timedOut ? 'Request timed out' : reason instanceof Error ? reason.message : 'Unable to load CSV logs');
      } finally {
        clearTimeout(timeout);
      }
    }
    void load();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
    };
  }, [deviceId, url]);

  return (
    <section>
      <h2>CSV logs</h2>
      {error && <p role="alert" className="error">Could not load CSV logs: {error}.</p>}
      {files === null && !error && <p role="status">Loading CSV logs...</p>}
      {files !== null && (files.length === 0
        ? <p>No CSV logs available.</p>
        : <ul>{files.map(filename => (
          <li key={filename}><a href={`${url}/${encodeURIComponent(filename)}`} download>{filename}</a></li>
        ))}</ul>)}
    </section>
  );
}

function ScheduleDetails({ schedule }: { schedule: Schedule }) {
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    timeZone: schedule.timeZone, dateStyle: 'medium', timeStyle: 'short',
  });
  const offsetFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: schedule.timeZone, timeZoneName: 'shortOffset',
  });
  return <>
    <p>{schedule.override ? 'Manual override active until the next scheduled change.' : 'Schedule active.'}</p>
    {schedule.error && <p role="alert" className="error">Schedule cannot be applied: {schedule.error}.</p>}
    <p>Scheduled times are targets; changes are sent when the heater next updates.</p>
    <ul>{schedule.upcoming.map(change => (
      <li key={change.at}>
        {dateFormat.format(new Date(change.at))} {schedule.timeZone} ({offsetFormat
          .formatToParts(new Date(change.at)).find(part => part.type === 'timeZoneName')?.value}):
        {' '}{change.setPoint} {schedule.units}, {change.mode}
      </li>
    ))}</ul>
  </>;
}

export function Details({ deviceId }: { deviceId: string }) {
  const url = `/water-heaters/${encodeURIComponent(deviceId)}`;
  const parseDetailResponse = useCallback((value: unknown) => parseHeaterDetails(value, deviceId), [deviceId]);
  const applyDetailUpdate = useCallback((current: ReturnType<typeof parseHeaterDetails> | null, value: unknown) => {
    if (typeof value !== 'object' || value === null || !('type' in value)
      || value.type !== 'water-heater-updated' || !('details' in value)) {
      throw new Error('Invalid water heater update');
    }
    return parseHeaterDetails(value.details, deviceId);
  }, [deviceId]);
  const { data, error } = useLiveData(url, parseDetailResponse, {
    notFoundMessage: 'Water heater not found',
    applyUpdate: applyDetailUpdate,
  });
  const heater = data?.heater ?? null;

  return (
    <main>
      <header>
        <p><a href="/admin/">All water heaters</a></p>
        <h1>Water heater: {deviceId}</h1>
        <p>Data received by this server since it started. Updates arrive when the device reports.</p>
      </header>
      {error && (
        <p role="alert" className="error">
          Could not refresh water heater: {error}.{heater !== null && ' Showing the last successful data, which may be stale.'}
        </p>
      )}
      {heater === null && !error && <p role="status">Loading water heater...</p>}
      {data !== null && (
        <DesiredStateControls deviceId={deviceId} modes={data.heater.availableModes ?? []}
          units={typeof data.heater.units === 'string' ? data.heater.units : undefined}
          desiredState={data.desiredState} limits={data.limits} />
      )}
      {data !== null && (
        <section>
          <h2>Schedule</h2>
          {data.schedule ? <ScheduleDetails schedule={data.schedule} /> : <p>No schedule configured.</p>}
        </section>
      )}
      {heater !== null && (
        detailSections.map(section => (
          <section key={section.title}>
            <h2>{section.title}</h2>
            <div className="table-container">
              <table className="detail-table" aria-label={section.title}>
                <thead><tr><th scope="col">Field</th><th scope="col">Value</th></tr></thead>
                <tbody>
                  {section.fields.map(field => {
                    const value = heater[field.key];
                    let display: string;
                    if (value === undefined || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && value.length === 0)) {
                      display = 'Unknown';
                    } else if (field.key === 'lastUpdated' && typeof value === 'string') {
                      display = formatDate(value);
                    } else if (Array.isArray(value)) {
                      display = value.filter(part => part.trim() !== '').join(', ') || 'Unknown';
                    } else {
                      display = String(value);
                      if (field.temperature && typeof heater.units === 'string' && heater.units.trim()) {
                        display += ` ${heater.units}`;
                      }
                    }
                    return <tr key={field.key}><th scope="row">{field.label}</th><td>{display}</td></tr>;
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
      {heater !== null && <CsvLogs deviceId={deviceId} />}
    </main>
  );
}
