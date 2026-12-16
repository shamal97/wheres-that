# Where's that?

Point your phone's camera at a distant spot, tap it, and see where it is on a map.

It combines GPS, the compass (with automatic magnetic declination from the World Magnetic Model 2025), the phone's tilt, and 30 m terrain elevation tiles to trace your line of sight, allowing for the earth's curvature and refraction, and marks where the line meets the ground.

- `index.html` is the whole app (built from `src/` with `python3 src/build.py`, run from a folder that has `app/` and `dist/`).
- Open it over https on a phone and tap **Start**.
- Use **Calibrate** once with a landmark you can find on the map to correct compass error.

Live at https://shamal97.github.io/wheres-that/
