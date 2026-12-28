# Third-party notices

## dsh-pet (whale-maid character assets)

The animation clips under `gui/assets/anim/` (both `.mov` and `.webp`), the
preview image `gui/assets/preview/idle_breathe.webp`, and the click sound
`gui/assets/sound/click.wav` are copied/transcoded from the
[dsh-pet](https://github.com/PC2005-cloud/dsh-pet) `whale-maid` preset and its
HEVC-alpha mirror [dsh-pet-mov](https://github.com/dsh-tauri-desk/dsh-pet-mov), both
distributed under the MIT License:

```
MIT License

Copyright (c) 2026 PC2005-cloud

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The `.mov` clips under `gui/assets/anim/` are HEVC-with-Alpha video
transcoded from dsh-pet's original VP9-alpha WebM:
most come from `dsh-tauri-desk/dsh-pet-mov` (`mov/`), while newer clips not yet
present there were converted with dsh-pet's `scripts/encode_hevc_alpha.sh`
(AVFoundation `hevcWithAlpha`). The `.webp` clips under `gui/assets/anim/` are
animated WebP fallbacks for non-macOS platforms, transcoded from the same
upstream WebM at 640x360, sampled every 4th frame (6 fps sampling) and stored at
12 fps playback (2× speed, half duration) and q30 with `ffmpeg`/`libwebp_anim`. The single preview image
`gui/assets/preview/idle_breathe.webp` was transcoded from the upstream WebM
with `ffmpeg`; clip names and action categories come from dsh-pet's
`assets/config.jsonc`.

## Rust crates

DSPet's Rust engine depends on `serde` and `serde_json` (MIT / Apache-2.0).
See `Cargo.lock` for the exact versions.
