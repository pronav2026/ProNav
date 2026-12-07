/* Interactive Real-World 3D Replay Showcase for ProNav Anonymous Project Page */
(() => {
  const ROOT = document.getElementById('real-world-replays');
  if (!ROOT) return;

  const ASSETS = 'assets/real-replays';
  const ASSET_REV = 'opt-20261207';
  const ROOM_SWATCHES = {
    'computer room': '#93C5FD',
    'hallway': '#C4B5FD',
    'corridor': '#C4B5FD',
    'bathroom': '#F9A8D4',
    'meeting room': '#A7F3D0',
    'workstation bay': '#A5F3FC',
    'engineering workshop': '#FDE68A',
    'equipment storage': '#FECACA',
    'lobby': '#FED7AA',
    'lounge': '#A7F3D0',
  };

  let manifest = [];
  let showcaseData = null;
  let gridMode = false;
  let loadedRuns = [];
  let playStepCount = 0;
  let playIntervalMs = 200;
  let curLayer = 'rooms';
  let curStepIdx = 0;
  let userYaw = 0;
  let dragging = false;
  let dragX = 0;
  let playTimer = null;
  let initialized = false;
  let selectionVersion = 0;
  const runDataCache = new Map();

  const tabsEl = ROOT.querySelector('[data-rr-tabs]');
  const stageEl = ROOT.querySelector('.rr-stage');
  const paneTemplate = ROOT.querySelector('[data-rr-pane]').cloneNode(true);
  const archiveEl = ROOT.querySelector('[data-rr-archive]');
  const subtitleEl = ROOT.querySelector('[data-rr-subtitle]');
  const legendEl = ROOT.querySelector('[data-rr-legend]');
  const scrubber = ROOT.querySelector('[data-rr-scrubber]');
  const playBtn = ROOT.querySelector('[data-rr-play]');
  const metaEl = ROOT.querySelector('[data-rr-meta]');
  const layerBtns = Array.from(ROOT.querySelectorAll('[data-rr-layer]'));
  const gridToggleBtn = ROOT.querySelector('[data-rr-grid-toggle]');

  function prepElevation(data, episode) {
    const { width, height, ppm } = episode;
    const { cellSize, columns } = data;
    const wallCut = 1.15 * ppm;
    const cells = data.cells.map(([gridIndex, metres, wall], index) => ({
      gridIndex,
      x: (gridIndex % columns) * cellSize,
      y: Math.floor(gridIndex / columns) * cellSize,
      height: wall ? wallCut : Math.min(metres, 0.65) * ppm,
      wall: Boolean(wall),
      index,
    }));
    const byGrid = new Map(cells.map(c => [c.gridIndex, c]));
    for (const c of cells) {
      c.west = c.x > 0 ? byGrid.get(c.gridIndex - 1) : undefined;
      c.east = c.x + cellSize < width ? byGrid.get(c.gridIndex + 1) : undefined;
      c.north = byGrid.get(c.gridIndex - columns);
      c.south = byGrid.get(c.gridIndex + columns);
      c.nw = c.x > 0 ? byGrid.get(c.gridIndex - columns - 1) : undefined;
      c.ne = c.x + cellSize < width ? byGrid.get(c.gridIndex - columns + 1) : undefined;
      c.sw = c.x > 0 ? byGrid.get(c.gridIndex + columns - 1) : undefined;
      c.se = c.x + cellSize < width ? byGrid.get(c.gridIndex + columns + 1) : undefined;
      c.cx = Math.min(c.x + cellSize * 0.5, width);
      c.cy = Math.min(c.y + cellSize * 0.5, height);
      c.sx = c.cx;
      c.sy = c.cy;
    }
    const maxShift = cellSize * 0.9;
    for (let pass = 0; pass < 3; pass++) {
      const nextPos = cells.map(c => {
        const n8 = [c.west, c.east, c.north, c.south, c.nw, c.ne, c.sw, c.se].filter(n => n && n.wall === c.wall);
        if (!n8.length) return [c.sx, c.sy];
        let ax = 0, ay = 0;
        for (const n of n8) { ax += n.sx; ay += n.sy; }
        const alpha = n8.length === 1 ? 0.16 : 0.45;
        let nx = c.sx + (ax / n8.length - c.sx) * alpha;
        let ny = c.sy + (ay / n8.length - c.sy) * alpha;
        const d = Math.hypot(nx - c.cx, ny - c.cy);
        if (d > maxShift) { nx = c.cx + (nx - c.cx) * (maxShift / d); ny = c.cy + (ny - c.cy) * (maxShift / d); }
        return [nx, ny];
      });
      for (let i = 0; i < cells.length; i++) { cells[i].sx = nextPos[i][0]; cells[i].sy = nextPos[i][1]; }
    }
    const runs = data.runs.map(frames => Object.fromEntries(Object.entries(frames).map(([f, b]) => [f, atob(b)])));
    return { cellSize, columns, cells, runs };
  }

  function loadImg(url) {
    return new Promise(res => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = url;
    });
  }

  function renderLegend(caseItem) {
    if (!legendEl || !caseItem || !caseItem.rooms) return;
    const seen = new Set();
    legendEl.innerHTML = '';
    for (const r of caseItem.rooms) {
      const lbl = String(r.pred_label || '').toLowerCase();
      if (!lbl || seen.has(lbl)) continue;
      seen.add(lbl);
      const chip = document.createElement('span');
      chip.className = 'rr-legend-chip';
      const dot = document.createElement('i');
      dot.style.background = ROOM_SWATCHES[lbl] || '#CBD5E1';
      chip.appendChild(dot);
      const prior = Number.isFinite(r.weighted_prior) ? ` (prior ${r.weighted_prior.toFixed(2)})` : '';
      chip.appendChild(document.createTextNode(`${lbl}${prior}`));
      legendEl.appendChild(chip);
    }
  }

  function stopPlay() {
    if (playTimer) { clearInterval(playTimer); playTimer = null; }
    if (playBtn) playBtn.textContent = 'Play';
  }

  function togglePlay() {
    if (!loadedRuns.length) return;
    if (playTimer) { stopPlay(); return; }
    if (curStepIdx >= playStepCount - 1) curStepIdx = 0;
    scrubber.value = curStepIdx;
    drawCurrent();
    playBtn.textContent = 'Pause';
    playTimer = setInterval(() => {
      if (curStepIdx >= playStepCount - 1) { stopPlay(); return; }
      curStepIdx++;
      scrubber.value = curStepIdx;
      drawCurrent();
    }, playIntervalMs);
  }

  function paneElements(pane) {
    const canvas = pane.querySelector('[data-rr-canvas]') || pane.querySelector('canvas');
    pane.querySelector('.rr-hint').textContent = 'Drag to rotate';
    canvas.title = 'Drag to rotate. Double-click to reset.';
    canvas.addEventListener('pointerdown', event => { dragging = true; dragX = event.clientX; });
    canvas.addEventListener('pointercancel', () => { dragging = false; });
    canvas.addEventListener('dblclick', () => { userYaw = 0; drawCurrent(); });
    const rgbCanvas = pane.querySelector('[data-rr-rgb]');
    return {
      pane, canvas, obstacleSurface: document.createElement('canvas'),
      rgbCanvas, rgbCtx: rgbCanvas && rgbCanvas.getContext ? rgbCanvas.getContext('2d') : null,
      mapTag: pane.querySelector('[data-rr-map-tag]'), rgbTag: pane.querySelector('[data-rr-rgb-tag]'),
    };
  }

  function sampleSheetBg(sheetIm, fallback) {
    if (!sheetIm) return fallback;
    try {
      const probe = document.createElement('canvas');
      probe.width = 2;
      probe.height = 2;
      const pctx = probe.getContext('2d', { willReadFrequently: true });
      pctx.drawImage(sheetIm, 1, 1, 1, 1, 0, 0, 1, 1);
      const px = pctx.getImageData(0, 0, 1, 1).data;
      if (px[0] >= 225 && px[1] >= 225 && px[2] >= 225) {
        return `rgb(${px[0]}, ${px[1]}, ${px[2]})`;
      }
    } catch (_) {}
    return fallback;
  }

  async function loadRun(trial, stamp = ASSET_REV) {
    const caseItem = manifest.find(item => item.id === trial.id);
    if (!caseItem) throw new Error('Missing robot trial: ' + trial.id);
    if (!runDataCache.has(trial.id)) {
      const req = (async () => {
        const getJson = async filename => {
          const response = await fetch(`${ASSETS}/${trial.id}/${filename}?v=${stamp}`);
          if (!response.ok) throw new Error(`Replay asset ${filename}: ${response.status}`);
          return response.json();
        };
        const rgbReq = caseItem.rgb_sheet?.src
          ? loadImg(`${ASSETS}/${trial.id}/${caseItem.rgb_sheet.src}?v=${stamp}`)
          : Promise.resolve(null);
        const [episode, heights, rgbSheetImg] = await Promise.all([
          getJson('episode.json'),
          getJson('obstacle-heights.json'),
          rgbReq,
        ]);
        const layers = await Promise.all(Object.entries(episode.variants[0].layers).map(async ([name, layer]) => {
          const images = await Promise.all(layer.sheets.map(filename => loadImg(`${ASSETS}/${trial.id}/${filename}?v=${stamp}`)));
          if (images.some(image => !image)) throw new Error('Could not load replay layer: ' + name);
          return [name, images];
        }));
        const sheetImgs = Object.fromEntries(layers);
        const tileBgByLayer = {};
        for (const [name, images] of layers) {
          const fallback = (name === 'rooms' || name === 'utility') ? '#f8fafc' : '#f7f7f7';
          tileBgByLayer[name] = sampleSheetBg(images[0], fallback);
        }
        return { caseItem, episode, elevation: prepElevation(heights, episode), sheetImgs, rgbSheetImg, tileBgByLayer };
      })().catch(err => {
        runDataCache.delete(trial.id);
        throw err;
      });
      runDataCache.set(trial.id, req);
    }
    const base = await runDataCache.get(trial.id);
    return { ...base, label: trial.label || base.caseItem.title, viewYaw: trial.viewYaw || 0 };
  }

  async function selectGridWall() {
    if (!showcaseData || !showcaseData.groups.length) return;
    stopPlay();
    gridMode = true;
    const version = ++selectionVersion;
    if (gridToggleBtn) gridToggleBtn.classList.add('active');
    ROOT.querySelectorAll('[data-rr-select]').forEach(button => {
      button.classList.remove('active');
      button.setAttribute('aria-pressed', 'false');
    });
    scrubber.disabled = playBtn.disabled = true;
    metaEl.textContent = 'Loading 3×3 wall…';
    subtitleEl.textContent = 'All 9 real-world 3D trials synchronized in a 3×3 live wall — click Focus on any card to inspect full-size.';
    legendEl.replaceChildren();
    try {
      const gridGroups = showcaseData.groups.slice(0, 9);
      const runs = await Promise.all(gridGroups.map(g => loadRun({ ...g.trials[0], label: g.title }, ASSET_REV)));
      if (version !== selectionVersion) return;
      runs.forEach((run, i) => { run.sourceGroup = gridGroups[i]; });
      loadedRuns = runs;
      stageEl.classList.remove('rr-comparison');
      stageEl.classList.add('rr-grid-3x3');
      stageEl.replaceChildren();
      for (const run of runs) {
        const wrapper = document.createElement('article');
        wrapper.className = 'rr-trial';
        const heading = document.createElement('h4');
        heading.className = 'rr-trial-title';
        const label = document.createElement('span');
        label.textContent = run.label;
        const expBtn = document.createElement('button');
        expBtn.type = 'button';
        expBtn.className = 'rr-expand-btn';
        expBtn.textContent = 'Focus ⤢';
        expBtn.addEventListener('click', () => selectGroup(run.sourceGroup));
        heading.append(label, expBtn);
        wrapper.appendChild(heading);
        const pane = paneTemplate.cloneNode(true);
        run.elements = paneElements(pane);
        run.elements.canvas.setAttribute('aria-label', run.label + ' exploration map');
        wrapper.appendChild(pane);
        stageEl.appendChild(wrapper);
      }
      const available = name => runs.every(run => run.episode.variants[0].layers[name]);
      if (!available(curLayer)) curLayer = 'rooms';
      layerBtns.forEach(button => {
        button.disabled = !available(button.dataset.rrLayer);
        button.title = button.disabled ? 'Not available in all 9 recordings' : '';
        button.classList.toggle('active', button.dataset.rrLayer === curLayer);
      });
      playIntervalMs = 120;
      playStepCount = 100;
      curStepIdx = playStepCount - 1;
      scrubber.max = curStepIdx;
      scrubber.value = curStepIdx;
      scrubber.disabled = playBtn.disabled = false;
      userYaw = 0;
      drawCurrent();
    } catch (error) {
      if (version === selectionVersion) metaEl.textContent = '3×3 wall could not load. Select a case to retry.';
    }
  }

  async function selectGroup(group) {
    stopPlay();
    gridMode = false;
    if (gridToggleBtn) gridToggleBtn.classList.remove('active');
    stageEl.classList.remove('rr-grid-3x3');
    const version = ++selectionVersion;
    loadedRuns = [];
    scrubber.disabled = playBtn.disabled = true;
    metaEl.textContent = 'Loading replay…';
    ROOT.querySelectorAll('[data-rr-select]').forEach(button => {
      const selected = button.dataset.id === group.id;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    subtitleEl.textContent = group.description;
    legendEl.replaceChildren();
    try {
      const runs = await Promise.all(group.trials.map(trial => loadRun(trial, ASSET_REV)));
      if (version !== selectionVersion) return;
      loadedRuns = runs;
      const paired = runs.length > 1;
      stageEl.classList.toggle('rr-comparison', paired);
      stageEl.replaceChildren();
      for (const run of runs) {
        const wrapper = document.createElement('article');
        wrapper.className = 'rr-trial';
        if (paired) {
          const heading = document.createElement('h4');
          heading.className = 'rr-trial-title';
          const label = document.createElement('span'); label.textContent = run.label;
          run.statusEl = document.createElement('span'); run.statusEl.className = 'rr-trial-status';
          heading.append(label, run.statusEl); wrapper.appendChild(heading);
        }
        const pane = paneTemplate.cloneNode(true);
        run.elements = paneElements(pane);
        run.elements.canvas.setAttribute('aria-label', run.label + ' exploration map');
        wrapper.appendChild(pane); stageEl.appendChild(wrapper);
      }
      const available = name => runs.every(run => run.episode.variants[0].layers[name]);
      if (!available(curLayer)) curLayer = 'rooms';
      layerBtns.forEach(button => {
        button.disabled = !available(button.dataset.rrLayer);
        button.title = button.disabled ? 'Not available in this recording' : '';
        button.classList.toggle('active', button.dataset.rrLayer === curLayer);
      });
      renderLegend({rooms: runs.flatMap(run => run.caseItem.rooms || [])});
      playIntervalMs = Math.min(...runs.map(run => run.episode.playbackIntervalMs ? Math.min(run.episode.playbackIntervalMs, 120) : 110));
      playStepCount = paired
        ? Math.round(Math.max(...runs.map(run => run.episode.frameTimes.at(-1))) * 1000 / playIntervalMs) + 1
        : runs[0].episode.steps.length;
      curStepIdx = playStepCount - 1;
      scrubber.max = curStepIdx;
      scrubber.value = curStepIdx;
      scrubber.disabled = playBtn.disabled = false;
      userYaw = 0;
      drawCurrent();
    } catch (error) {
      if (version === selectionVersion) metaEl.textContent = 'Replay could not load. Select a case to retry.';
    }
  }

  function indexForRun(run) {
    if (gridMode) {
      const frac = playStepCount > 1 ? curStepIdx / (playStepCount - 1) : 1;
      return Math.min(run.episode.steps.length - 1, Math.round(frac * (run.episode.steps.length - 1)));
    }
    if (loadedRuns.length === 1) return curStepIdx;
    const time = curStepIdx * playIntervalMs / 1000;
    const times = run.episode.frameTimes;
    let low = 0, high = times.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (times[mid] <= time + 1e-6) low = mid; else high = mid - 1;
    }
    return low;
  }

  function drawCurrent() {
    if (!loadedRuns.length) return;
    for (const run of loadedRuns) drawOne(run);
    const {episode, caseItem} = loadedRuns[0];
    if (gridMode) {
      const pct = Math.round((curStepIdx / Math.max(1, playStepCount - 1)) * 100);
      metaEl.textContent = `3×3 Synced Wall · ${pct}% (${loadedRuns.length} trials)`;
    } else if (loadedRuns.length > 1) {
      const duration = Math.max(...loadedRuns.map(run => run.caseItem.duration));
      metaEl.textContent = `Replay ${(curStepIdx * playIntervalMs / 1000).toFixed(1)} / ${duration.toFixed(1)} s`;
    } else if (episode.frameTimes) {
      metaEl.textContent = `${episode.frameTimes[curStepIdx].toFixed(1)} / ${caseItem.duration.toFixed(1)} s`;
    } else {
      metaEl.textContent = `Step ${episode.steps[curStepIdx]} / ${episode.steps.at(-1)} · ${caseItem.distance.toFixed(1)} m`;
    }
  }

  function findNearestSlot(steps, targetStep) {
    let lo = 0, hi = steps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (steps[mid] < targetStep) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(steps[lo - 1] - targetStep) <= Math.abs(steps[lo] - targetStep)) return lo - 1;
    return lo;
  }

  function drawOne(replay) {
    const {episode: ep, elevation: elev, caseItem: curCase, sheetImgs, rgbSheetImg, tileBgByLayer} = replay;
    const {pane, canvas, obstacleSurface, rgbCanvas, rgbCtx, mapTag, rgbTag} = replay.elements;
    const curStepIdx = indexForRun(replay);
    mapTag.textContent = `${curLayer.toUpperCase()} · ${curCase.mapLabel || '3D Map'}`;
    if (replay.statusEl) replay.statusEl.textContent = curStepIdx === ep.steps.length - 1 ? 'End of replay' : '';
    const run = ep.variants[0];
    const step = ep.steps[curStepIdx];
    const layerObj = run.layers[curLayer] || run.layers.value;
    const slotIdx = layerObj.steps.indexOf(step);
    const perSheet = layerObj.columns * layerObj.columns;
    const sIdx = Math.floor(Math.max(0, slotIdx) / perSheet);
    const inSlot = Math.max(0, slotIdx) % perSheet;
    const sheetIm = (sheetImgs[curLayer] || sheetImgs.value || [])[sIdx];

    if (rgbCtx && rgbCanvas && rgbSheetImg && curCase.rgb_sheet?.steps?.length) {
      const meta = curCase.rgb_sheet;
      const idx = findNearestSlot(meta.steps, step);
      const sx = (idx % meta.cols) * meta.w;
      const sy = Math.floor(idx / meta.cols) * meta.h;
      if (rgbCanvas.width !== meta.w || rgbCanvas.height !== meta.h) {
        rgbCanvas.width = meta.w;
        rgbCanvas.height = meta.h;
      }
      rgbCtx.drawImage(rgbSheetImg, sx, sy, meta.w, meta.h, 0, 0, rgbCanvas.width, rgbCanvas.height);
      rgbTag.textContent = ep.frameTimes
        ? `${loadedRuns.length > 1 ? 'RGB' : 'First-person RGB'} · ${ep.frameTimes[curStepIdx].toFixed(1)} s`
        : `First-person RGB · Step ${step}`;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, gridMode ? 1.5 : 2);
    const cwCss = Math.max(gridMode ? 180 : 300, pane.clientWidth);
    const chCss = Math.max(gridMode ? 140 : 260, pane.clientHeight);
    if (canvas.width !== Math.round(cwCss * dpr) || canvas.height !== Math.round(chCss * dpr)) {
      canvas.width = Math.round(cwCss * dpr);
      canvas.height = Math.round(chCss * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const defaultBg = (curLayer === 'rooms' || curLayer === 'utility') ? '#f8fafc' : '#f7f7f7';
    const tileBg = (tileBgByLayer && tileBgByLayer[curLayer]) || defaultBg;
    ctx.fillStyle = tileBg;
    ctx.fillRect(0, 0, cwCss, chCss);
    pane.style.background = tileBg;

    const { width, height, ppm } = ep;
    const yaw = -0.30 + userYaw + replay.viewYaw;
    const pitch = 0.64;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
    const zScale = 0.84;
    const cx = width * 0.5, cy = height * 0.5;
    const corners = [[0, 0, 0], [width, 0, 0], [width, height, 0], [0, height, 0], [0, 0, 1.3 * ppm], [width, height, 1.3 * ppm]];
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (const [x, y, z] of corners) {
      const rx = (x - cx) * cosY - (y - cy) * sinY;
      const ry = (x - cx) * sinY + (y - cy) * cosY;
      const sx = rx, sy = ry * sinP - z * zScale * cosP;
      minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
    }
    const scale = Math.min((cwCss * 0.90) / Math.max(1, maxX - minX), (chCss * 0.88) / Math.max(1, maxY - minY));
    const ox = cwCss * 0.5 - ((minX + maxX) * 0.5) * scale;
    const oy = chCss * 0.5 - ((minY + maxY) * 0.5) * scale;
    const project = (x, y, z = 0) => {
      const rx = (x - cx) * cosY - (y - cy) * sinY;
      const ry = (x - cx) * sinY + (y - cy) * cosY;
      return [ox + rx * scale, oy + (ry * sinP - z * zScale * cosP) * scale, ry];
    };

    const a = cosY * scale, b = sinY * sinP * scale;
    const c = -sinY * scale, d = cosY * sinP * scale;
    const e = ox - (cx * a + cy * c), f = oy - (cx * b + cy * d);
    ctx.save();
    ctx.transform(a, b, c, d, e, f);
    if (sheetIm) {
      ctx.drawImage(
        sheetIm,
        (inSlot % layerObj.columns) * layerObj.width,
        Math.floor(inSlot / layerObj.columns) * layerObj.height,
        layerObj.width,
        layerObj.height,
        0, 0,
        width,
        height
      );
    }
    ctx.restore();

    // Draw opaque obstacle faces on a reusable surface before the route overlays.
    if (obstacleSurface.width !== canvas.width || obstacleSurface.height !== canvas.height) {
      obstacleSurface.width = canvas.width;
      obstacleSurface.height = canvas.height;
    }
    const obstacleCtx = obstacleSurface.getContext('2d');
    obstacleCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    obstacleCtx.clearRect(0, 0, cwCss, chCss);
    const bitStr = elev.runs[0][String(step)] || '';
    const visCells = [];
    for (const cell of elev.cells) {
      const byteIdx = cell.index >> 3;
      const bitMask = 1 << (7 - (cell.index & 7));
      if (byteIdx < bitStr.length && (bitStr.charCodeAt(byteIdx) & bitMask)) {
        const [, , depth] = project(cell.sx, cell.sy, 0);
        visCells.push({ cell, depth });
      }
    }
    visCells.sort((p, q) => p.depth - q.depth);
    const rQuad = elev.cellSize * 0.72;
    const wallTop = '#e8eef3';
    const wallSide = '#c0cbd5';
    const obsTop = 'rgba(226, 232, 238, 0.52)';
    const obsSide = 'rgba(192, 202, 212, 0.48)';

    for (const { cell } of visCells) {
      const x0 = cell.sx - rQuad, x1 = cell.sx + rQuad;
      const y0 = cell.sy - rQuad, y1 = cell.sy + rQuad;
      const h = cell.height;
      const b0 = project(x0, y0, 0), b1 = project(x1, y0, 0), b2 = project(x1, y1, 0), b3 = project(x0, y1, 0);
      const t0 = project(x0, y0, h), t1 = project(x1, y0, h), t2 = project(x1, y1, h), t3 = project(x0, y1, h);
      obstacleCtx.fillStyle = cell.wall ? wallSide : obsSide;
      const drawFace = (p0, p1, q1, q0) => {
        obstacleCtx.beginPath();
        obstacleCtx.moveTo(p0[0], p0[1]); obstacleCtx.lineTo(p1[0], p1[1]);
        obstacleCtx.lineTo(q1[0], q1[1]); obstacleCtx.lineTo(q0[0], q0[1]);
        obstacleCtx.closePath(); obstacleCtx.fill();
      };
      if (b2[2] >= b0[2]) drawFace(b3, b2, t2, t3); else drawFace(b0, b1, t1, t0);
      if (b1[2] >= b3[2]) drawFace(b1, b2, t2, t1); else drawFace(b0, b3, t3, t0);
      obstacleCtx.fillStyle = cell.wall ? wallTop : obsTop;
      obstacleCtx.beginPath();
      obstacleCtx.moveTo(t0[0], t0[1]); obstacleCtx.lineTo(t1[0], t1[1]);
      obstacleCtx.lineTo(t2[0], t2[1]); obstacleCtx.lineTo(t3[0], t3[1]);
      obstacleCtx.closePath(); obstacleCtx.fill();
    }

    ctx.save();
    // Keep the current obstacle palette opaque for a clearer separation of surfaces.
    ctx.globalAlpha = 1;
    ctx.drawImage(obstacleSurface, 0, 0, cwCss, chCss);
    ctx.restore();

    // Frontiers (delicate fig06-style markers)
    const fr = (run.frontiers || {})[String(step)] || [];
    for (const [fx, fy] of fr) {
      const [px, py] = project(fx, fy, 0.12 * ppm);
      ctx.beginPath(); ctx.arc(px, py, 3.4, 0, Math.PI * 2); ctx.fillStyle = '#0f172a'; ctx.fill();
      ctx.beginPath(); ctx.arc(px, py, 2.3, 0, Math.PI * 2); ctx.fillStyle = '#22d3ee'; ctx.fill();
    }

    // Trajectory up to step
    const poses = run.poses.slice(0, step + 1);
    if (poses.length >= 2) {
      ctx.beginPath();
      poses.forEach(([x, y], i) => {
        const [px, py] = project(x, y, 0.14 * ppm);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.88)'; ctx.lineWidth = 4.8; ctx.stroke();
      ctx.strokeStyle = curCase.routeColor || '#007465'; ctx.lineWidth = 2.5; ctx.stroke();
    }
    if (poses.length > 0) {
      const [rx, ry, ryaw] = poses[poses.length - 1];
      const [px, py] = project(rx, ry, 0.16 * ppm);
      const [hx, hy] = project(rx + Math.cos(ryaw) * 0.45 * ppm, ry + Math.sin(ryaw) * 0.45 * ppm, 0.16 * ppm);
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(hx, hy); ctx.strokeStyle = '#16a34a'; ctx.lineWidth = 2.8; ctx.stroke();
      ctx.beginPath(); ctx.arc(px, py, 6.2, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.beginPath(); ctx.arc(px, py, 4.4, 0, Math.PI * 2); ctx.fillStyle = '#22c55e'; ctx.fill();
    }

    // Room topology graph & floating room name labels on the 'rooms' layer (skip cluttered text in compact 3x3 grid)
    if (!gridMode && curLayer === 'rooms' && run.roomGraphs) {
      const graph = run.roomGraphs[String(step)];
      if (graph && graph.nodes) {
        const roomMetaById = new Map((curCase.rooms || []).map(r => [String(r.room_id), r]));
        const nodeScreen = new Map();
        for (const [rid, [nx, ny]] of Object.entries(graph.nodes)) {
          const fy = (height - 1) - ny;
          nodeScreen.set(String(rid), project(nx, fy, 0.30 * ppm));
        }

        // Draw topology edges (white halo + sleek slate dashed link)
        ctx.save();
        for (const [aId, bId] of (graph.edges || [])) {
          const pa = nodeScreen.get(String(aId));
          const pb = nodeScreen.get(String(bId));
          if (!pa || !pb) continue;
          ctx.beginPath();
          ctx.moveTo(pa[0], pa[1]);
          ctx.lineTo(pb[0], pb[1]);
          ctx.lineCap = 'round';
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
          ctx.lineWidth = 4.2;
          ctx.setLineDash([]);
          ctx.stroke();
          ctx.strokeStyle = '#1e293b';
          ctx.lineWidth = 1.9;
          ctx.setLineDash([5, 4]);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Prepare non-overlapping top callout pills (above map so they never cover walls/floor)
        ctx.font = '650 11.5px "DM Sans", -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textBaseline = 'middle';
        const padX = 8, dotR = 3.8, gap = 6, pillH = 22, pillGap = 8;
        const leftGuard = 148;
        const rightGuard = cwCss - 12;
        const items = [];
        for (const [rid, pt] of nodeScreen.entries()) {
          const rm = roomMetaById.get(rid);
          const rawLbl = rm ? String(rm.pred_label || `Room ${rid}`) : `Room ${rid}`;
          const lbl = rawLbl.replace(/\b\w/g, ch => ch.toUpperCase());
          const swatch = ROOM_SWATCHES[rawLbl.toLowerCase()] || '#CBD5E1';
          const tw = ctx.measureText(lbl).width;
          const pillW = padX * 2 + dotR * 2 + gap + tw;
          items.push({ rid, pt, lbl, swatch, pillW, x: pt[0] - pillW * 0.5 });
        }
        items.sort((a, b) => a.pt[0] - b.pt[0]);
        // Left-to-right de-collision pass
        for (let i = 0; i < items.length; i++) {
          const minX = i === 0 ? leftGuard : items[i - 1].x + items[i - 1].pillW + pillGap;
          if (items[i].x < minX) items[i].x = minX;
        }
        // Right-to-left clamp if overflowed right edge
        for (let i = items.length - 1; i >= 0; i--) {
          const maxX = i === items.length - 1 ? rightGuard - items[i].pillW : items[i + 1].x - pillGap - items[i].pillW;
          if (items[i].x > maxX) items[i].x = Math.max(leftGuard, maxX);
        }
        const py0 = 10;

        // Draw leader lines first (behind node dots & pills)
        for (const it of items) {
          const lx = it.x + it.pillW * 0.5;
          const ly = py0 + pillH;
          ctx.beginPath();
          ctx.moveTo(it.pt[0], it.pt[1]);
          ctx.lineTo(lx, ly);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.lineWidth = 3.2;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(30, 41, 59, 0.55)';
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }

        // Draw compact topology node circles + top callout pills
        for (const it of items) {
          const { pt, lbl, swatch, pillW } = it;
          const px0 = it.x;
          const rad = pillH * 0.5;

          ctx.beginPath();
          ctx.arc(pt[0], pt[1], 5.4, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.lineWidth = 2.0;
          ctx.strokeStyle = '#0f172a';
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(pt[0], pt[1], 3.2, 0, Math.PI * 2);
          ctx.fillStyle = swatch;
          ctx.fill();

          ctx.save();
          ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
          ctx.shadowBlur = 7;
          ctx.shadowOffsetY = 2;
          ctx.beginPath();
          ctx.moveTo(px0 + rad, py0);
          ctx.arcTo(px0 + pillW, py0, px0 + pillW, py0 + pillH, rad);
          ctx.arcTo(px0 + pillW, py0 + pillH, px0, py0 + pillH, rad);
          ctx.arcTo(px0, py0 + pillH, px0, py0, rad);
          ctx.arcTo(px0, py0, px0 + pillW, py0, rad);
          ctx.closePath();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
          ctx.fill();
          ctx.restore();

          ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(px0 + padX + dotR, py0 + pillH * 0.5, dotR, 0, Math.PI * 2);
          ctx.fillStyle = swatch;
          ctx.fill();
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
          ctx.lineWidth = 0.8;
          ctx.stroke();

          ctx.fillStyle = '#0f172a';
          ctx.fillText(lbl, px0 + padX + dotR * 2 + gap, py0 + pillH * 0.5 + 0.5);
        }
        ctx.restore();
      }
    }
  }

  if (gridToggleBtn) {
    gridToggleBtn.addEventListener('click', () => {
      if (gridMode && showcaseData && showcaseData.groups.length) selectGroup(showcaseData.groups[0]);
      else selectGridWall();
    });
  }
  layerBtns.forEach(button => {
    button.addEventListener('click', () => {
      curLayer = button.dataset.rrLayer;
      layerBtns.forEach(other => other.classList.toggle('active', other === button));
      drawCurrent();
    });
  });
  playBtn.addEventListener('click', togglePlay);
  scrubber.addEventListener('input', () => { curStepIdx = parseInt(scrubber.value, 10) || 0; drawCurrent(); });
  window.addEventListener('pointermove', event => {
    if (!dragging) return;
    userYaw = Math.max(-1.2, Math.min(1.2, userYaw + (event.clientX - dragX) * 0.008));
    dragX = event.clientX;
    drawCurrent();
  });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('resize', drawCurrent);

  function addSelection(parent, group) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'rr-tab';
    button.dataset.rrSelect = ''; button.dataset.id = group.id;
    button.setAttribute('aria-pressed', 'false'); button.textContent = group.title;
    button.addEventListener('click', () => selectGroup(group));
    parent.appendChild(button);
  }

  async function init() {
    if (initialized) return;
    initialized = true;
    try {
      const [listResponse, showcaseResponse] = await Promise.all([
        fetch(`${ASSETS}/manifest.json?v=${ASSET_REV}`), fetch(`${ASSETS}/showcase.json?v=${ASSET_REV}`),
      ]);
      if (!listResponse.ok || !showcaseResponse.ok) throw new Error('Could not load robot trials');
      const [list, showcase] = await Promise.all([listResponse.json(), showcaseResponse.json()]);
      manifest = list;
      showcaseData = showcase;
      tabsEl.replaceChildren();
      if (archiveEl) archiveEl.replaceChildren();
      for (const group of showcase.groups) addSelection(tabsEl, group);
      if (archiveEl) {
        const featured = new Set(showcase.groups.flatMap(group => group.trials.map(trial => trial.id)));
        for (const item of manifest.filter(item => !featured.has(item.id))) {
          addSelection(archiveEl, {id: item.id, title: item.title,
            description: `${item.title} — ${item.subtitle}`, trials: [{id: item.id}]});
        }
      }
      if (showcase.groups.length) selectGroup(showcase.groups[0]);
    } catch (error) {
      subtitleEl.textContent = 'Could not load robot trials. Reload to retry.';
      metaEl.textContent = 'Replay unavailable';
    }
  }

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        io.disconnect();
        init();
      }
    }, { rootMargin: '250px' });
    io.observe(ROOT);
    const visIo = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting) && playTimer) stopPlay();
    }, { threshold: 0.05 });
    visIo.observe(ROOT);
  } else {
    init();
  }
})();
