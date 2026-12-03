import { useEffect, useRef, useState, type FormEvent } from 'react';

export type DesiredState = { mode?: string; setPoint?: number; updateRate?: number };
export type DesiredStateLimits = { setPoint: { min: number; max: number }; updateRate: { min: number; max: number } };

export function DesiredStateControls({ deviceId, modes, units, desiredState, limits }: {
  deviceId: string;
  modes: string[];
  units?: string;
  desiredState: DesiredState;
  limits: DesiredStateLimits;
}) {
  const [mode, setMode] = useState('');
  const [setPoint, setSetPoint] = useState('');
  const [updateRate, setUpdateRate] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const changes: DesiredState = {};
    if (mode) changes.mode = mode;
    if (setPoint !== '') changes.setPoint = Number(setPoint);
    if (updateRate !== '') changes.updateRate = Number(updateRate);
    if (Object.keys(changes).length === 0) {
      setError('Choose at least one setting to update.');
      return;
    }
    if (changes.mode !== undefined && !modes.includes(changes.mode)) {
      setError('The selected mode is no longer available.');
      return;
    }
    for (const [label, value, range] of [
      ['Set point', changes.setPoint, limits.setPoint],
      ['Update rate', changes.updateRate, limits.updateRate],
    ] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < range.min || value > range.max)) {
        setError(`${label} must be a whole number between ${range.min} and ${range.max}.`);
        return;
      }
    }

    const controller = new AbortController();
    request.current = controller;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15_000);
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch(`/water-heaters/${encodeURIComponent(deviceId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
        signal: controller.signal,
      });
      const result: unknown = response.ok || response.headers.get('content-type')?.includes('application/json')
        ? await response.json() : null;
      if (!response.ok) {
        const detail = typeof result === 'object' && result !== null && 'error' in result && typeof result.error === 'string'
          ? result.error : `HTTP ${response.status}`;
        throw new Error(detail);
      }
      if (typeof result !== 'object' || result === null || !('success' in result) || result.success !== true
        || !('data' in result) || typeof result.data !== 'object' || result.data === null || Array.isArray(result.data)) {
        throw new Error('Invalid desired state response');
      }
      if (!controller.signal.aborted) {
        setMode('');
        setSetPoint('');
        setUpdateRate('');
        setMessage('Settings requested. The heater must report them applied on a later update.');
      }
    } catch (reason) {
      if (!controller.signal.aborted || timedOut) {
        setError(timedOut ? 'Request timed out; the settings may still have been saved.' : reason instanceof Error ? reason.message : 'Unable to save settings');
      }
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted || timedOut) setSaving(false);
      }
    }
  }

  const availableModes = [...new Set(modes.filter(item => item.trim() !== ''))];
  return (
    <section>
      <h2>Desired settings</h2>
      <p>Changes are sent when the heater next updates; reported values below do not change until the heater applies them. Scheduled-device mode and set point overrides survive restarts until the next transition; other desired settings are lost on restart. Numeric settings use whole numbers.</p>
      <p>Last requested (as of the last refresh): mode {desiredState.mode ?? 'not set'}, set point {desiredState.setPoint ?? 'not set'}, update rate {desiredState.updateRate ?? 'not set'}.</p>
      <form className="desired-settings" onSubmit={submit}>
        <label>
          Mode
          <select value={mode} onChange={event => setMode(event.target.value)} disabled={saving || availableModes.length === 0}>
            <option value="">Leave unchanged</option>
            {availableModes.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        {availableModes.length === 0 && <p>No modes have been reported by the heater.</p>}
        <label>
          Set point{units?.trim() ? ` (${units})` : ''} ({limits.setPoint.min}-{limits.setPoint.max})
          <input type="number" step="1" min={limits.setPoint.min} max={limits.setPoint.max}
            value={setPoint} onChange={event => setSetPoint(event.target.value)} disabled={saving || limits.setPoint.max < limits.setPoint.min} placeholder="Leave unchanged" />
        </label>
        {limits.setPoint.max < limits.setPoint.min && <p>The reported maximum is below the minimum set point.</p>}
        <label>
          Update rate ({limits.updateRate.min}-{limits.updateRate.max})
          <input type="number" step="1" min={limits.updateRate.min} max={limits.updateRate.max}
            value={updateRate} onChange={event => setUpdateRate(event.target.value)} disabled={saving} placeholder="Leave unchanged" />
        </label>
        <button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Request settings'}</button>
      </form>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="error">Could not request settings: {error}</p>}
    </section>
  );
}
