# Graphics and assets

Everything visual that isn't a token or an animation timeline: the "graphic style" of the site.
All downloaded files are **internal reference only**. Commercial fonts (Söhne, SF Pro, Switzer, General Sans…) and images are
someone else's property; never ship them in a build. `report.md` lists each with its source URL.

## SVG

- Collect inline `<svg>` and external `.svg` (img src, CSS backgrounds, `<use>` sprites). Dedupe by normalized path data.
- Classify by size, position and repetition: **icon** (≤ 32 px, repeated set), **logo** (header/footer, brand name nearby),
  **illustration** (large, many paths), **decoration** (lines, blobs, grids, noise).
- Icon set fingerprint: stroke vs fill, stroke width, corner style, grid size; match against known sets (Lucide, Heroicons,
  Phosphor, Tabler) by path similarity where possible, so the DESIGN.md can say "Lucide, 1.5 px stroke".
- Save to `assets/svg/<kind>/`. Animated SVGs (SMIL, stroke-dashoffset draws like omniroute's `highlighter-draw`) are linked to their `motion.json` entry.

## Images

- Every `<img>`, `<picture>` source, CSS `background-image`, `<video>` poster. Download the largest variant the page requested.
- Per image: role (hero, product shot, avatar, logo wall, texture), rendered size, aspect ratio, `object-fit`, radius, mask/clip-path,
  filters, blend mode, dominant colours (k-means, 5).
- Treatment detection: grayscale, duotone (two-colour mapping), consistent colour grade, rounded vs sharp, device frames,
  shadows on images. This is often the "graphic style" people mean.

## Gradients and textures

- Parse every `linear-`, `radial-`, `conic-gradient` (including repeating and layered backgrounds) into stops with positions;
  link stop colours to colour tokens.
- Mesh/blurred-orb backgrounds are usually layered radial gradients or blurred divs: record the layer stack.
- Noise/grain: tiled background images, SVG `feTurbulence` filters, canvas noise. Record type, scale, opacity, blend mode.
- Patterns: grids, dots, lines made with gradients or SVG.

## Fonts

- From `@font-face` and `document.fonts`: family, weight range, style, variable axes, `unicode-range`, src URL, format,
  `font-display`. Download the files the page actually loaded (Network domain) into `assets/fonts/`.
- Record OpenType features in use (`ss01`, `tnum`, etc.), from the type tokens.
- Note the open alternative when the face is commercial (e.g. "Switzer → closest open: Inter Display"), for the agent to cite.

## Canvas, WebGL, Lottie, Rive

- **Canvas 2D**: instrument `CanvasRenderingContext2D` at document start; per frame, count draw calls by type
  (arc, lineTo, fillRect, drawImage, gradients, globalCompositeOperation). Enough to describe "300 particles, additive
  blending, connecting lines under 120 px". Plus a frame sheet of the canvas region. treg.to has 4 canvases; start there.
- **WebGL**: hook `shaderSource` and `linkProgram` to save GLSL vertex/fragment sources, uniforms names and per-frame
  values for time-like uniforms. Shaders are the most replayable thing a WebGL site has.
- **Three.js**: if `window.THREE` or a renderer is reachable, read scene graph summary (geometries, materials, lights, camera).
- **Lottie**: catch `.json` responses with Lottie structure (`v`, `fr`, `layers`) and `.lottie` files; save them. They are
  directly playable references.
- **Rive**: save `.riv` files and the state machine names.

## Output: `graphics.json` + `assets/`

```json
{
  "svg":   [ { "id": "s1", "kind": "icon", "file": "assets/svg/icon/arrow.svg", "count": 14, "stroke": 1.5, "set_guess": "lucide" } ],
  "images":[ { "id": "i1", "role": "hero", "file": "assets/images/hero.webp", "size": [1440, 810], "treatment": ["duotone"], "colors": ["#..."] } ],
  "gradients": [ { "id": "g1", "type": "radial", "layers": 3, "stops": [...], "where": "hero background" } ],
  "textures":  [ { "type": "svg-turbulence", "opacity": 0.06, "blend": "overlay" } ],
  "fonts": [ { "family": "Switzer", "file": "assets/fonts/switzer-var.woff2", "axes": { "wght": [100, 900] }, "license": "commercial, reference only" } ],
  "canvas": [ { "id": "k1", "size": [1009, 801], "kind": "2d", "summary": "...", "frames": "refs/k1.frames.png" } ],
  "webgl":  [ { "id": "w1", "shaders": ["assets/shaders/w1.frag"], "uniforms": ["uTime", "uMouse"] } ],
  "lottie": [], "rive": []
}
```
