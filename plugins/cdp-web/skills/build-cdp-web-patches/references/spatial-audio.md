# SAF spatial patches

Use graph mode. Inspect each type with `node scripts/catalog.mjs spatialHoaEncode` from the skill folder. Static options go in `spatial`. For movement, use `values` and `envs` in the authoring spec. These become `state.values` and `state.envs` on disk. A Breakpoint can drive a `param:<name>` socket instead. Positive azimuth points left.

| Node type | Routing | Typical controls |
| --- | --- | --- |
| spatialBinauralPanner | Mono to stereo headphones | azimuth, elevation, hrirUrl |
| spatialVbap | Mono to speakers | azimuth, elevation, layout, dimension |
| spatialHoaEncode | Mono to ACN HOA | azimuth, elevation, order, norm |
| spatialHoaRotate | HOA to HOA | yaw, pitch, roll, rollPitchYaw |
| spatialHoaBinaural | HOA to stereo headphones | order, norm, hrirUrl |
| spatialHoaDecode | HOA to speaker feeds | order, norm, layout |
| spatialRoom | Mono to reverberant HOA | srcX, srcY, srcZ, dimensions, material, irTime |
| spatialConvolver | Signal plus impulse response | wet, dry, normalise |

## Headphone orbit

Use a mono source. Encode, rotate, then decode for headphones. Order 1 carries four ACN channels, order 2 carries nine. Leave the downstream order empty to infer it. Keep normalization consistent throughout (`norm: 1` for SN3D, `0` for N3D).

```json
{
  "kind": "graph",
  "name": "Headphone orbit",
  "nodes": [
    { "id": "src", "type": "generator", "generatorId": "noise", "values": { "dur": 2 } },
    { "id": "field", "type": "spatialHoaEncode", "spatial": { "order": 1 }, "values": { "azimuth": 30 } },
    { "id": "turn", "type": "spatialHoaRotate", "envs": { "yaw": "0 -180\n2 180" } },
    { "id": "ears", "type": "spatialHoaBinaural" },
    { "id": "out", "type": "output" }
  ],
  "edges": [["src", "field"], ["field", "turn"], ["turn", "ears"], ["ears", "out"]]
}
```

## Variations

- For a room, replace the encoder with `spatialRoom`. Animate `srcY` from 0.1 to 0.9. Source and listener coordinates are fractions of the room dimensions.
- For speakers, swap the headphone decoder for `spatialHoaDecode` and use `"spatial":{"layout":"quad"}`. For custom layouts supply `speakerText` as azimuth/elevation pairs in channel order.
- For convolution, connect the dry signal to `in` and use `["impulse","conv","out","ir"]` for the IR. A mono signal with a multichannel IR takes the IR's channel layout. Decode HOA before monitoring.
- For a single moving mono sound, use `spatialBinauralPanner` directly between the source and Output.

Offline validation checks structure and controls. Verify channel counts and audio by rendering in cdp-web with SAF enabled. The app loads the SAF module and headphone HRIR assets on demand.
