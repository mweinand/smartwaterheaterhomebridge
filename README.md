# smartwaterheaterhomebridge

Build and start the services with `docker compose up --build -d`. The water heater
server is available on port 8001.

View proxy access logs with `docker compose logs proxy`. The proxy logs TCP
connections, not individual HTTP requests.

## Admin UI

Open [http://localhost:8001/admin](http://localhost:8001/admin) to view the
water heaters restored from logs or seen by the server. New device reports are
pushed to open admin pages over WebSocket. The UI also fetches periodically to
reconcile missed updates and retains the last successful data with a warning if
a refresh fails. Select a device ID to view its stored details; the details page
shows `Unknown` for fields the device has not reported. On the details page,
request a mode, set point, and/or update rate under Desired settings; fields left
unchanged are not submitted.
Available modes and limits come from the server. Requests are queued until a
subsequent device update, and the reported values do not change until the
device applies them. The UI accepts whole numbers for numeric settings because
controller commands are rounded to whole numbers. In-memory data does not
establish whether a device is currently connected. The list API does not provide
temperature units; the detail page shows them only when reported by the device.

The admin UI and API do not require authentication. Do not expose port 8001
to untrusted networks.

For local development, use Node 26 (see `waterheaterserver/.nvmrc`) and run:

```sh
npm ci --prefix waterheaterserver
npm ci --prefix waterheaterserver/admin
npm --prefix waterheaterserver start
# In a second terminal:
npm --prefix waterheaterserver/admin run dev
```

Open the `/admin/` URL printed by Vite. Its development server proxies API
requests to the server on port 8001. To serve the production UI directly from
Express outside Docker, run `npm --prefix waterheaterserver run build:admin`
first. Docker Compose builds the frontend as part of the server image.

## Testing

Send a sample device update to the server:

```sh
curl -k -X POST https://energysmartwaterheater.com/ \
  -H 'Content-Type: application/json' \
  -d '{"DeviceText":"sample-device","Mode":"Electric","SetPoint":"120","Units":"F"}'
```

The server normally responds with `{"Success":"0"}`. This sample creates or
updates an in-memory device. If desired changes are pending, the response also
contains the corresponding controller commands.

## Desired state API

Send `PATCH /water-heaters/{deviceId}` with a JSON object containing any of
`mode` (string), `setPoint` (number), and `updateRate` (number), for example:

```sh
curl -X PATCH http://localhost:8001/water-heaters/sample-device \
  -H 'Content-Type: application/json' \
  -d '{"setPoint":125,"updateRate":60}'
```

The response contains the merged desired state in `data`. The per-device GET
also returns `desiredState` and `limits` alongside the reported state in `data`.
A mode must be among the device's reported available modes; the set point must be between 60 and
the reported maximum (or 140 if none was reported), and the update rate must
be between 30 and 600. Invalid requests return HTTP 400; an unknown device
returns HTTP 404. Changes are sent in subsequent device update responses until
the device reports them applied; they do not immediately change the reported
state. For devices without a schedule, desired state is held in memory and is lost
when the server restarts. For scheduled devices, manual mode and setpoint
overrides persist until the next scheduled transition; update rate remains
in memory only.
This unauthenticated API can change heater settings and must only be accessible
on a trusted network.

## Weekly schedules

Copy `waterheaterserver/schedule-config/schedules.sample.json` to
`waterheaterserver/schedule-config/schedules.json` and edit it for your device before
starting the server. The real configuration is ignored by Git; the sample uses
`America/Chicago` for `sample-device`: weekdays at 05:00 use 135 F Hybrid, 06:45 use 120 F Efficiency,
and 19:15 use 125 F Hybrid. There are no weekend transitions, so the Friday
evening setting remains until Monday morning unless manually overridden.

Each device has `timeZone`, `units` (`F`), and `entries`; each entry has
`days` (1 = Monday through 7 = Sunday), a 24-hour `HH:MM` `time`, `mode`, and
whole-number `setPoint`. Edit the file and restart the server to apply changes.
Invalid configuration prevents startup. A missing spring-forward time is
skipped; a repeated fall-back time runs only at its first occurrence.

Manual mode or setpoint requests override only the requested fields until the
next scheduled transition, which replaces both. A request changing only the
update rate does not extend an override. The saved override survives restart;
on restart or after downtime, the server uses the latest scheduled transition
instead of replaying missed transitions. Editing a schedule recalculates the
override's expiration from its last manual request using the new schedule.
Removing a device from the file disables its schedule.

Schedule changes are sent on the next device update and retried until reported
applied. The server requires the device to report Fahrenheit units, the desired
mode as available, and a compatible reported maximum setpoint before sending
a scheduled pair. Otherwise it sends neither scheduled field and reports the error in the
details page and server log. The details API includes `schedule` with the time
zone, override status, any error, and upcoming transitions as UTC instants;
the admin page displays them in the schedule's local time zone. These are
planned times, not evidence that the device is online or has applied a change.

**Safety:** Water at 135 F can cause scalding. Use appropriate temperature
controls and follow local safety guidance.

Override records live separately from CSV logs in `waterheaterserver/schedule-state`.
Create this directory before starting Compose and make it writable by the
container's non-root user (UID 1000), as with the logs directory. Compose mounts
the schedule configuration directory read-only and the override directory writable. Outside
Compose, the defaults are `schedule-config/schedules.json` and `schedule-state` relative to the
server's working directory; `SCHEDULE_CONFIG` and `SCHEDULE_STATE_DIRECTORY`
override these paths. Back up the override directory if overrides must survive
host replacement.

Run the automated server tests with `npm --prefix waterheaterserver test`.
Run frontend tests with `npm --prefix waterheaterserver/admin test` and the
admin/server integration test with `npm --prefix waterheaterserver run test:admin`.
Server and admin/server integration tests use Vitest.

## State logs

Each successful update appends a state snapshot to
`waterheaterserver/logs/{deviceId}/{deviceId}-{YYYYmmdd}.csv`. Dates and the
`timestamp` column use UTC. Columns contain the recognized device state,
including previously received values omitted from an update; credentials and
unrecognized fields are excluded. Missing values are empty, and lists are
JSON-encoded within their CSV field. Device IDs must contain only ASCII letters,
digits, underscores, and hyphens.

Before accepting requests, the server restores each device from the last valid
complete snapshot in its newest matching daily CSV file. Restored timestamps
remain the original UTC snapshot times; empty CSV fields are restored as missing
because the format cannot distinguish them from empty strings. Updates continue
to retain previously reported fields. Restoration does not write new snapshots.

A missing logs directory starts with an empty store. If an existing logs root
cannot be listed, startup fails. Invalid or unreadable device logs are reported
in the server log and skipped without trying older daily files. Invalid records
are reported and earlier valid records in the same file are used when possible.
Devices with no valid snapshot will appear only after a new device update.

Compose bind-mounts `waterheaterserver/logs` into the server container, so logs
remain on the host when the container is recreated and are ignored by Git.
Create the directory before starting Compose and ensure it is writable by the
container's non-root `node` user (UID 1000):

```sh
mkdir -p waterheaterserver/logs waterheaterserver/schedule-state
# On Linux, if needed:
sudo chown 1000:1000 waterheaterserver/logs waterheaterserver/schedule-state
```

The server keeps the newest 90 daily CSV files per device by default. Set
`CSV_LOG_RETENTION` to a positive integer before running Compose to change this
limit. Cleanup runs after each write and only removes older matching daily CSV
files for that device.

The details page lists downloadable daily CSV logs newest first by UTC date.
The list is loaded when the page opens. The API provides
`GET /water-heaters/{deviceId}/logs` (a JSON object with `success` and a
`data` array of filenames) and
`GET /water-heaters/{deviceId}/logs/{filename}` (a CSV attachment). Only
matching daily files for that device are available. Both endpoints require the
device to have been restored or reported since startup. A previously listed
file may no longer be available if retention removes it. Like the rest of the
API, these endpoints have no authentication and must remain on a trusted network.

If writing or cleanup fails, the server logs the error and returns HTTP 500
instead of acknowledging the update. A cleanup error may occur after a row was
written, so retrying the update can produce a duplicate row.

## Quirks

### TLS

The proxy allows the legacy water-heater client to connect using TLS 1.0.
`proxy/nginx.conf` explicitly enables TLS 1.0 (and also lists SSLv3, TLS 1.1,
and TLS 1.2), and sets the cipher security level to 0 with
`@SECLEVEL=0`. This relaxes OpenSSL's security checks for older clients and
cryptographic algorithms. The proxy's self-signed certificate is also
generated with SHA-1 in `proxy/Dockerfile`.

These settings weaken TLS security and this proxy should not be exposed to the outside internet.

## Acknowledgements

Heavily based on:

- https://github.com/excaliburpartners/EnergySmartBridge
- https://github.com/mcurcio/energysmartbridge