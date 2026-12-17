# Notes for working on this repository

- Plain ES modules, no build step, no runtime dependencies. Keep it that way.
- English identifiers, comments, UI text and docs. Indent with tabs (YAML: 2 spaces).
- Every device interaction must be bounded in time; a timeout returns partial
  data and becomes a fact in the profile, never a hang or an unhandled error.
- Separate transport, framing and protocol layers (see docs/architecture.md).
- Protocol knowledge goes into docs/protocols/ together with the code that
  implements it. Mark anything not verified on real hardware as **unverified**.
- Run `npm test` before committing.
