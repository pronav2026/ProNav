# ProNav project page

A lightweight static project website for:

**ProNav: Structured Commonsense Priors for Room-Conditioned Zero-Shot Object Navigation**

## Preview locally

Serve this directory over HTTP so the browser can load the replay data:

```bash
python -m http.server 8000
```

Then visit `http://localhost:8000`.
Use a static server with HTTP byte-range support to verify seeking in the project film and supplemental videos.

## Media and results

- `assets/research/pronav-film.mp4` comes from the 4:35 Remotion export in `videoo/pronav-remotion` in the research workspace. The Chinese track is converted from the accompanying SRT.
- The interactive replays draw routes and poses in the browser using recorded HM3Dv2 maps and trajectories. The slider visits every third recorded step, plus bookmarked actions and each run's final step. The mapping replay gives each layer one third of the playback unless a visitor selects a layer. The Adaptive Density tab opens at the living-room comparison. The Travel Cost tab overlays the graph on the cost-enabled run. Nodes use the in-room cells nearest the region centroids, and edges follow the policy's eight-neighbor adjacency rule.
- Regenerate `assets/replays` from the recorded map arrays with `python3 scripts/export-replays.py /path/to/research/checkout`. The exporter requires Pillow, NumPy, and SciPy. The Remotion project's `public/provenance.json` records the source episodes.
- Regenerate the bed replay's dashed HM3D room outlines with `python3 scripts/export-room-reference.py /path/to/research/checkout` in the manuscript figure environment. The labels use HM3D region IDs.
- The interactive 3D maps extrude observed cells using heights matched to each case's HM3D semantic mesh. The height data is bundled in `replay.js`. Regenerate with `python3 scripts/export-obstacle-heights.py /path/to/research/checkout` in the manuscript figure environment after exporting the replays.
- Benchmark means, seed-matched room-policy results, and paired office results follow Tables I, II, and VI of the revised manuscript. The qualitative replay metrics follow the specific episodes shown in the film.
- Supplemental simulation and office replays retain the original page's videos and key frames. They are separate examples from the interactive HM3Dv2 cases.

## Publish with GitHub Pages

1. Create a public repository, for example `pronav`.
2. Upload all files in this folder to the repository root.
3. Open **Settings → Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**.
5. Select the `main` branch and `/ (root)`, then save.

The page will usually appear at:

`https://<your-github-username>.github.io/pronav/`

For a user site at `https://<username>.github.io/`, name the repository exactly `<username>.github.io`.
