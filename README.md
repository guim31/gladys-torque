# Torque Pro for Gladys Assistant

Gladys Assistant integration that receives the OBD2 data of your car sent by the
[Torque Pro](https://play.google.com/store/apps/details?id=org.prowl.torque)
Android app ("Upload to webserver"). Each phone running Torque becomes a car in
Gladys:

- speed, engine speed, coolant temperature, fuel level, engine load, battery
  voltage, trip average consumption, fuel used and trip distance;
- distance from home and at home, from the GPS position of the phone (the
  position itself stays in the integration unless you choose to share it);
- driving, last upload and trip start;
- scene triggers when a trip starts or ends, when the car arrives home and when
  its battery is low; a scene action that answers "where is the car, how much
  fuel"; a dashboard widget with every car.

**Developed without the hardware: feedback welcome.** The tests replay uploads in
the exact format of Torque Pro (unit tests, and the Docker image under the
sandbox constraints of Gladys); it has not run with a real car nor on a real
Gladys instance yet. Please report how it works on
[the issues](https://github.com/guim31/gladys-torque/issues).

## Requirements

- Gladys Assistant 5.2.0 or later.
- Torque Pro (not Lite) on an Android phone, with an OBD2 adapter.
- On the road: Gladys Plus, whose webhook relay brings the uploads to your
  Gladys. On the home network, the receiver of the integration is enough.

## Installation

In Gladys, **Integrations → Install from GitHub**, address
`https://github.com/guim31/gladys-torque`. Then follow the
[documentation](docs/en.md) (also in [French](docs/fr.md),
[German](docs/de.md) and [Spanish](docs/es.md)) to set the token and the URL in
Torque.

## How it works

- A `receiver` sub-container (same image, `src/receiver-main.js`) listens for
  HTTP on port 8642, published by Gladys on a host port it chooses. It checks
  the secret token (`/<token>` or `?token=`), rate-limits, answers `OK!` and
  forwards the upload to the main container over the private network of the
  integration.
- The Gladys Plus webhook `upload` (sync mode, so Torque gets its `OK!`) brings
  the uploads sent from anywhere straight to the main container.
- The main container keeps the readings in memory, publishes the changed states
  every 15 seconds, fires the scene events, and writes the list of cars (never
  the GPS position) to `/data/torque-cars.json`.

## Limits

- One car per phone (the device is keyed on the id Torque gives the phone).
- Only the values listed in the documentation are used; other PIDs are ignored.
- Torque Lite does not upload.

## Development

```bash
npm ci
npm run format:check && npm run lint && npm test
npx -y github:GladysAssistant/integration-store --skip-image-check .
```

See [CLAUDE.md](CLAUDE.md) for the project rules and the notes on Torque.

## Credits

- The upload format of Torque Pro as documented by the open-source receivers
  [econpy/torque](https://github.com/econpy/torque) (MIT, its PID list) and the
  [Home Assistant Torque integration](https://www.home-assistant.io/integrations/torque/)
  (Apache 2.0). The fixtures are rebuilt in that format, with invented ids and
  positions.
- Built from the official
  [Gladys integration template](https://github.com/GladysAssistant/integration-template-js)
  and on the architecture of [gladys-syslog](https://github.com/guim31/gladys-syslog)
  (receiver sub-container) and [gladys-owntracks](https://github.com/guim31/gladys-owntracks)
  (distance from home).

Not affiliated with Torque, its developer, nor any car maker.

## License

Apache-2.0, see [LICENSE](LICENSE).
