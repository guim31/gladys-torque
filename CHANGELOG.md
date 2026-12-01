# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [1.0.0] - 2026-12-01

### Added

- Gladys becomes the web server of the Torque Pro Android app: each phone that
  uploads becomes a car, with speed, engine speed, coolant temperature, fuel
  level, engine load, battery voltage, average consumption, fuel used, trip
  distance, distance from home, at home, driving, last upload and trip start.
- Uploads on the home network through a receiver on a port chosen by Gladys,
  protected by a secret token; from anywhere through the Gladys Plus webhook.
- Imperial units (mph, °F, miles, gallons, miles per gallon) converted.
- Scene triggers: car starts a trip, ends a trip (duration, distance, fuel
  used), arrives home, battery low.
- Scene action "Get the status of a car", with a ready-made sentence.
- Dashboard widget "Cars": status, fuel level, last upload, details.
- Action "Forget the cars not added".
- Documentation in English, French, German and Spanish.

[Unreleased]: https://github.com/guim31/gladys-torque/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/guim31/gladys-torque/releases/tag/v1.0.0
