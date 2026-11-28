# The test VRM

`test.vrm` is `VRMC_vrm_expressions_isBinary_Overrides.vrm` from
[three-vrm](https://github.com/pixiv/three-vrm) (`(c) 2025 pixiv Inc.`, VRM 1.0 `meta`
`allowRedistribution: true`, `creditNotation: "unnecessary"`,
`licenseUrl: "https://vrm.dev/licenses/1.0/"`).

- 21,184 bytes, sha256 `574171bca604608dd8b3197b3424d4b46b1ca0e8a417c4ab5547c011439a4fda`.
- VRM 1.0 (`VRMC_vrm` `1.0`, `VRMC_materials_mtoon`, `asset.generator: "Handwritten"`).
- 22 human bones, four mesh-bearing nodes (`Validation Window`, `Meter Text` on mesh `Text`,
  `Meter Happy`, `Meter Blink`), preset expressions `happy` (`isBinary: true`,
  `overrideBlink: "blend"`) and `blink` (`textureTransformBinds`), `lookAt.type: "expression"`, and
  three embedded PNG images.

It lives under `apps/bot/test/local/`, which the production image leaves out; the SDK's tests read
it by path.
