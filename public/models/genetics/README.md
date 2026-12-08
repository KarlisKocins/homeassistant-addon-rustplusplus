# Genetics Lab 3D models

These are Facepunch's own Rust models from
[Facepunch/RustRelay.Assets](https://github.com/Facepunch/RustRelay.Assets), Facepunch's library
of Rust models for web previews and tooling. They are unchanged copies, taken from the `dist`
branch of [rust-genetics-lab](https://github.com/JawadYzbk/rust-genetics-lab) (the Genetics Lab
in RustPlusDesktop), which ships the same files. Rust and its assets belong to Facepunch Studios;
this add-on is unofficial and not endorsed by Facepunch.

| File | Facepunch source |
|------|------------------|
| `planters/large.glb` | `assets/prefabs/Deployable/Planters/planter.large.deployed.glb` |
| `plants/<plant>.glb` | `assets/bundled/prefabs/autospawn/collectable/<plant>/<plant>-collectable.glb` |
| `plants/berry.glb` | `assets/bundled/prefabs/autospawn/collectable/berry-blue/berry-blue-collectable.glb` |

The files are Draco-compressed glTF with WebP textures; the decoder comes from the `three`
package. All berry bushes use `berry.glb` (the game colours the berries in a shader, so the lab
paints the pale berry texels per variety). If a file is missing, the lab draws that model from
simple shapes instead.
