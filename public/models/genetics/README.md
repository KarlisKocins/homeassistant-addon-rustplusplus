# Genetics Lab 3D models

The Genetics Lab draws its planter and plants from simple shapes. When real Rust models are
placed here, it uses them instead:

| File | What it is |
|------|------------|
| `planters/large.glb` | Large planter box |
| `plants/<plant>.glb` | One grown plant: `hemp`, `corn`, `wheat`, `sunflower`, `rose`, `orchid`, `pumpkin`, `potato`, `blue-berry`, `red-berry`, `yellow-berry`, `green-berry`, `white-berry` |

glTF binary (`.glb`), optionally Draco-compressed (the decoder ships with the add-on). Size and
position do not matter: the lab centres the planter on its slot grid and scales each plant to
its usual grown height. For berry bushes, mesh materials whose name contains "berr" are
recoloured per variety.
