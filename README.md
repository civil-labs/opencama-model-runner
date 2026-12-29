# OpenCAMA Model Runner

A shared web app for valuing parcels with
[openavmkit](https://github.com/larsiusprime/openavmkit), starting from a
[Civil OS](https://github.com/civil-labs/civil-os) modeling dataset.

There's no code yet. The prototype's spec is in
[`docs/prototype/spec.md`](docs/prototype/spec.md).

## Known limitations of the prototype

- **Sales that cover several parcels aren't used.** One price covers all of the
  parcels, and the prototype doesn't split it. A later version will handle these
  sales properly.
- **Everyone who can sign in sees every project.** Only a project's owner can
  change it. Finer-grained authorization is planned.
