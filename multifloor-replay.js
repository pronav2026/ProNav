(() => {
  'use strict';

  const DATA_ROOT = 'assets/replays/multifloor_3d/';
  const DEFAULT_YAW = -Math.PI / 8;
  const DEFAULT_PITCH = Math.PI * 0.195;
  const DEFAULT_ZOOM = 1.02;

  function isDark() {
    return document.documentElement.dataset.theme === 'dark';
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function computeHeadings(poses) {
    const headings = new Array(poses.length).fill(0);
    let lastAngle = 0;
    for (let i = 0; i < poses.length; i++) {
      const j = Math.min(poses.length - 1, i + 2);
      const k = Math.max(0, i - 1);
      const dx = poses[j][0] - poses[k][0];
      const dy = poses[j][1] - poses[k][1];
      if (dx * dx + dy * dy > 0.25) {
        lastAngle = Math.atan2(dy, dx);
      }
      headings[i] = lastAngle;
    }
    return headings;
  }

  /**
   * Exact port of replay.js raisedMap.prepareReplayElevation:
   * - wallCutaway = 1.18 * ppm (razor-flat architectural cutaway height)
   * - furniture = min(metres, 0.68) * ppm + 2-pass smoothing
   * - 1-cell notch closure inside walls
   * - 4-pass 8-neighbor Laplacian centerline smoothing
   * - 8-connected smooth ribbon segments for normal-shaded continuous walls
   */
  function prepareFloorElevation(floorObj, width, height, ppm, cellSize) {
    const columns = floorObj.columns || Math.ceil(width / cellSize);
    const wallCutaway = 1.18 * ppm;
    const cells = (floorObj.cells || []).map(([gridIndex, metres, wall, firstSeen], index) => {
      const baseHeight = wall ? wallCutaway : Math.min(metres, 0.68) * ppm;
      return {
        gridIndex,
        x: (gridIndex % columns) * cellSize,
        y: Math.floor(gridIndex / columns) * cellSize,
        rawHeight: baseHeight,
        height: baseHeight,
        wall: Boolean(wall),
        firstSeen: firstSeen ?? 0,
        index,
      };
    });

    const byGrid = new Map(cells.map((c) => [c.gridIndex, c]));
    for (const cell of cells) {
      cell.west = cell.x > 0 ? byGrid.get(cell.gridIndex - 1) : undefined;
      cell.east = cell.x + cellSize < width ? byGrid.get(cell.gridIndex + 1) : undefined;
      cell.north = byGrid.get(cell.gridIndex - columns);
      cell.south = byGrid.get(cell.gridIndex + columns);
      cell.nw = cell.x > 0 ? byGrid.get(cell.gridIndex - columns - 1) : undefined;
      cell.ne = cell.x + cellSize < width ? byGrid.get(cell.gridIndex - columns + 1) : undefined;
      cell.sw = cell.x > 0 ? byGrid.get(cell.gridIndex + columns - 1) : undefined;
      cell.se = cell.x + cellSize < width ? byGrid.get(cell.gridIndex + columns + 1) : undefined;
      cell.cx = Math.min(cell.x + cellSize * 0.5, width);
      cell.cy = Math.min(cell.y + cellSize * 0.5, height);
      cell.sx = cell.cx;
      cell.sy = cell.cy;
    }

    for (const cell of cells) {
      if (cell.wall) continue;
      const wallNeighbors = [cell.west, cell.east, cell.north, cell.south].filter((n) => n && n.wall).length;
      if (wallNeighbors >= 2) {
        cell.wall = true;
        cell.height = wallCutaway;
      }
    }

    for (let pass = 0; pass < 2; pass++) {
      const nextHeights = cells.map((cell) => {
        if (cell.wall) return wallCutaway;
        const neighbors = [cell.west, cell.east, cell.north, cell.south].filter((n) => n && !n.wall);
        if (neighbors.length === 0) return Math.min(cell.height, 0.50 * ppm);
        const avg = neighbors.reduce((acc, n) => acc + n.height, 0) / neighbors.length;
        return 0.52 * cell.height + 0.48 * avg;
      });
      for (let i = 0; i < cells.length; i++) cells[i].height = nextHeights[i];
    }

    const maxShift = cellSize * 0.95;
    for (let pass = 0; pass < 4; pass++) {
      const nextPos = cells.map((cell) => {
        const n8 = [cell.west, cell.east, cell.north, cell.south, cell.nw, cell.ne, cell.sw, cell.se]
          .filter((n) => n && n.wall === cell.wall);
        if (n8.length === 0) return [cell.sx, cell.sy];
        const alpha = n8.length === 1 ? 0.16 : 0.48;
        let ax = 0, ay = 0;
        for (const n of n8) { ax += n.sx; ay += n.sy; }
        ax /= n8.length;
        ay /= n8.length;
        let nx = cell.sx + (ax - cell.sx) * alpha;
        let ny = cell.sy + (ay - cell.sy) * alpha;
        const ddx = nx - cell.cx;
        const ddy = ny - cell.cy;
        const dist = Math.hypot(ddx, ddy);
        if (dist > maxShift) {
          nx = cell.cx + ddx * (maxShift / dist);
          ny = cell.cy + ddy * (maxShift / dist);
        }
        return [nx, ny];
      });
      for (let i = 0; i < cells.length; i++) {
        cells[i].sx = nextPos[i][0];
        cells[i].sy = nextPos[i][1];
      }
    }

    const pairs = [];
    const addPair = (a, b) => {
      if (!b || b.wall !== a.wall) return;
      const dx = b.sx - a.sx;
      const dy = b.sy - a.sy;
      const len = Math.hypot(dx, dy);
      if (len < 1e-3) return;
      pairs.push({ a, b, tx: dx / len, ty: dy / len, wall: a.wall });
    };
    for (const cell of cells) {
      addPair(cell, cell.east);
      addPair(cell, cell.south);
      const hasEast = cell.east && cell.east.wall === cell.wall;
      const hasSouth = cell.south && cell.south.wall === cell.wall;
      const hasWest = cell.west && cell.west.wall === cell.wall;
      if (!hasEast || !hasSouth) addPair(cell, cell.se);
      if (!hasWest || !hasSouth) addPair(cell, cell.sw);
    }

    return { cellSize, cells, pairs };
  }

  function shadeColor(wall, nx, ny) {
    const t = 0.5 + 0.5 * Math.max(-1, Math.min(1, nx * -0.78 + ny * -0.62));
    const r0 = wall ? 104 : 88, g0 = wall ? 129 : 114, b0 = wall ? 141 : 127;
    const r1 = wall ? 124 : 110, g1 = wall ? 148 : 136, b1 = wall ? 159 : 149;
    return `rgb(${Math.round(r0 + (r1 - r0) * t)},${Math.round(g0 + (g1 - g0) * t)},${Math.round(b0 + (b1 - b0) * t)})`;
  }

  function fillElevatedFace(ctx, color, a, b, c, d) {
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.lineTo(c[0], c[1]);
    ctx.lineTo(d[0], d[1]);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function drawElevatedCells(sctx, elev, curStep, projectPx, sinY, cosY, heightScale = 1) {
    if (!elev || !elev.cells.length) return;
    const p0 = projectPx(0, 0, 0);
    const px = projectPx(1, 0, 0);
    const py = projectPx(0, 1, 0);
    const zoom = Math.hypot(px[0] - p0[0], py[0] - p0[0]);
    const capWidth = Math.max(2.0, elev.cellSize * zoom * 1.05);
    const capRadius = capWidth * 0.5;
    const halfThick = elev.cellSize * 0.48;
    const endExtend = elev.cellSize * 0.22;

    sctx.lineJoin = 'round';
    sctx.lineCap = 'round';

    const inSegment = new Uint8Array(elev.cells.length);
    const obsSegs = [];
    for (let i = 0; i < elev.pairs.length; i++) {
      const p = elev.pairs[i];
      if (p.a.firstSeen > curStep || p.b.firstSeen > curStep) continue;
      inSegment[p.a.index] = 1;
      inSegment[p.b.index] = 1;
      let nx = -p.ty;
      let ny = p.tx;
      if (nx * sinY + ny * cosY < 0) { nx = -nx; ny = -ny; }
      const ax = p.a.sx + nx * halfThick - p.tx * endExtend;
      const ay = p.a.sy + ny * halfThick - p.ty * endExtend;
      const bx = p.b.sx + nx * halfThick + p.tx * endExtend;
      const by = p.b.sy + ny * halfThick + p.ty * endExtend;
      const depth = sinY * (p.a.sx + p.b.sx) * 0.5 + cosY * (p.a.sy + p.b.sy) * 0.5;
      obsSegs.push({
        a: p.a, b: p.b, ax, ay, bx, by, depth,
        wall: p.wall,
        sideColor: shadeColor(p.wall, nx, ny),
      });
    }
    obsSegs.sort((u, v) => u.depth - v.depth);

    sctx.lineWidth = 0.8;
    for (let i = 0; i < obsSegs.length; i++) {
      const seg = obsSegs[i];
      const ha = seg.a.height * heightScale;
      const hb = seg.b.height * heightScale;
      fillElevatedFace(
        sctx, seg.sideColor,
        projectPx(seg.ax, seg.ay, ha),
        projectPx(seg.bx, seg.by, hb),
        projectPx(seg.bx, seg.by, 0),
        projectPx(seg.ax, seg.ay, 0),
      );
    }

    const isolated = [];
    const sortedIso = elev.cells
      .filter((c) => c.firstSeen <= curStep && !inSegment[c.index])
      .sort((a, b) => sinY * (a.sx - b.sx) + cosY * (a.sy - b.sy));
    for (let i = 0; i < sortedIso.length; i++) {
      const cell = sortedIso[i];
      const h = cell.height * heightScale;
      const top = projectPx(cell.sx, cell.sy, h);
      const bot = projectPx(cell.sx, cell.sy, 0);
      sctx.beginPath();
      sctx.moveTo(bot[0], bot[1]);
      sctx.lineTo(top[0], top[1]);
      sctx.strokeStyle = cell.wall ? '#708a96' : '#637e8b';
      sctx.lineWidth = capWidth * 0.92;
      sctx.stroke();
      isolated.push([cell.wall, top]);
    }

    sctx.lineWidth = capWidth;
    for (const isWall of [false, true]) {
      sctx.beginPath();
      for (let i = 0; i < obsSegs.length; i++) {
        const seg = obsSegs[i];
        if (seg.wall !== isWall) continue;
        const pa = projectPx(seg.a.sx, seg.a.sy, seg.a.height * heightScale);
        const pb = projectPx(seg.b.sx, seg.b.sy, seg.b.height * heightScale);
        sctx.moveTo(pa[0], pa[1]);
        sctx.lineTo(pb[0], pb[1]);
      }
      sctx.strokeStyle = isWall ? '#b4c7cf' : '#9eb6c2';
      sctx.stroke();
      sctx.fillStyle = isWall ? '#b4c7cf' : '#9eb6c2';
      for (let i = 0; i < isolated.length; i++) {
        const [w, top] = isolated[i];
        if (w !== isWall) continue;
        sctx.beginPath();
        sctx.arc(top[0], top[1], capRadius, 0, Math.PI * 2);
        sctx.fill();
      }
    }
  }

  function strokePath(ctx, pts, color, width) {
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function dot(ctx, x, y, r, fill, stroke) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  }

  function drawStar(ctx, cx, cy, outerR, innerR) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = -Math.PI / 2 + (i * Math.PI) / 5;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function drawSlabFrame(ctx, corners, accent, dark) {
    const [p0, p1, p2, p3] = corners;
    const rim = 3.2;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1] + 5);
    ctx.lineTo(p1[0], p1[1] + 5);
    ctx.lineTo(p2[0], p2[1] + 5);
    ctx.lineTo(p3[0], p3[1] + 5);
    ctx.closePath();
    ctx.fillStyle = dark ? 'rgba(2, 6, 23, 0.36)' : 'rgba(15, 23, 42, 0.06)';
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(p3[0], p3[1]);
    ctx.lineTo(p2[0], p2[1]);
    ctx.lineTo(p2[0], p2[1] + rim);
    ctx.lineTo(p3[0], p3[1] + rim);
    ctx.closePath();
    ctx.fillStyle = accent;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(p2[0], p2[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineTo(p1[0], p1[1] + rim);
    ctx.lineTo(p2[0], p2[1] + rim);
    ctx.closePath();
    ctx.fillStyle = dark ? 'rgba(148, 163, 184, 0.30)' : 'rgba(71, 85, 105, 0.32)';
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineTo(p2[0], p2[1]);
    ctx.lineTo(p3[0], p3[1]);
    ctx.closePath();
    ctx.fillStyle = dark ? 'rgba(30, 41, 59, 0.86)' : 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(100, 116, 139, 0.42)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
  }

  function drawStackLabel(ctx, num, title, corners, dark) {
    const leftEdgeX = Math.min(corners[0][0], corners[1][0], corners[2][0], corners[3][0]);
    const centerY = (
      Math.min(corners[0][1], corners[1][1], corners[2][1], corners[3][1]) +
      Math.max(corners[0][1], corners[1][1], corners[2][1], corners[3][1])
    ) / 2;
    const x = 14;
    const leaderEnd = Math.max(94, leftEdgeX - 6);
    ctx.save();
    ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.38)' : 'rgba(100, 116, 139, 0.42)';
    ctx.lineWidth = 1.0;
    ctx.setLineDash([2.5, 2.5]);
    ctx.beginPath();
    ctx.moveTo(88, centerY);
    ctx.lineTo(leaderEnd, centerY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = dark ? '#5eead4' : '#0f766e';
    ctx.font = '700 10px "DM Sans", system-ui, sans-serif';
    ctx.fillText(num, x, centerY - 3);
    ctx.fillStyle = dark ? '#e2e8f0' : '#1e293b';
    ctx.font = '600 11px "DM Sans", system-ui, sans-serif';
    ctx.fillText(title, x, centerY + 10);
    ctx.restore();
  }

  function drawGroundScale(ctx, ppm, cssH, projectPx, dark) {
    const p0 = projectPx(0, 0, 0);
    const p1 = projectPx(ppm, 0, 0);
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (len < 6) return;
    const x = 16;
    const y = cssH - 36;
    const tick = 3.2;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y - tick);
    ctx.lineTo(x, y + tick);
    ctx.moveTo(x, y);
    ctx.lineTo(x + len, y);
    ctx.moveTo(x + len, y - tick);
    ctx.lineTo(x + len, y + tick);
    ctx.strokeStyle = dark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.strokeStyle = dark ? '#cbd5e1' : '#334155';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.font = '600 10.5px "DM Sans", system-ui, sans-serif';
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = dark ? 'rgba(15, 23, 42, 0.88)' : 'rgba(255, 255, 255, 0.88)';
    ctx.fillStyle = dark ? '#cbd5e1' : '#334155';
    ctx.strokeText('1 m', x + len + 7, y + 3.5);
    ctx.fillText('1 m', x + len + 7, y + 3.5);
    ctx.restore();
  }

  function initMultiFloorViewer(root) {
    const canvas = root.querySelector('[data-mf3d-canvas]');
    const pipCanvas = root.querySelector('[data-mf3d-pip]');
    const pipBadge = root.querySelector('[data-mf3d-pip-badge]');
    const playBtn = root.querySelector('[data-mf3d-play]');
    const scrubber = root.querySelector('[data-mf3d-scrubber]');
    const metaEl = root.querySelector('[data-mf3d-meta]');
    const statusBadge = root.querySelector('[data-mf3d-status]');
    const descEl = root.querySelector('[data-mf3d-desc]');
    const caseBtns = Array.from(root.querySelectorAll('[data-mf3d-case]'));
    const layerBtns = Array.from(root.querySelectorAll('[data-mf3d-layer]'));
    const f2Btn = root.querySelector('[data-mf3d-f2mode]');
    const explodeBtn = root.querySelector('[data-mf3d-explode]');
    const resetBtn = root.querySelector('[data-mf3d-reset]');
    const milestoneContainer = root.querySelector('[data-mf3d-milestones]');

    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const pipCtx = pipCanvas ? pipCanvas.getContext('2d') : null;
    const surfCanvas = document.createElement('canvas');
    const surfCtx = surfCanvas.getContext('2d');
    const caseCache = new Map();

    const urlParams = new URLSearchParams(window.location.search);
    const paramNum = (k, fallback) => {
      const v = urlParams.get(k);
      const n = v !== null ? Number(v) : NaN;
      return Number.isFinite(n) ? n : fallback;
    };

    const state = {
      caseId: root.dataset.mf3dCase || caseBtns.find((b) => b.classList.contains('active'))?.dataset.mf3dCase || 'mL8_ep21',
      loadSeq: 0,
      data: null,
      headings: [],
      elevations: {},
      textures: {},
      rgbSheet: null,
      layer: urlParams.get('mf3d_layer') || 'rooms',
      step: 0,
      playing: false,
      lastTick: 0,
      fps: 15,
      yaw: paramNum('mf3d_yaw', DEFAULT_YAW),
      pitch: paramNum('mf3d_pitch', DEFAULT_PITCH),
      zoom: paramNum('mf3d_zoom', DEFAULT_ZOOM),
      exploded: urlParams.get('mf3d_exploded') === '1',
      f2Mode: urlParams.get('mf3d_f2') || 'auto',
      dragging: false,
      dragX: 0,
      dragY: 0,
      rafId: null,
      dirty: true,
    };

    const F2_MODES = ['auto', 'solid', 'ghost', 'hide'];
    const F2_LABELS = {
      auto: 'Upper floor: Auto',
      solid: 'Upper floor: Solid',
      ghost: 'Upper floor: Ghost',
      hide: 'Upper floor: Hidden',
    };

    function getLowerFloor() {
      const d = state.data;
      const idx = d.lowerFloorIdx ?? 1;
      return d.floors.find((f) => f.index === idx) || d.floors[d.floors.length - 1];
    }

    function getUpperFloor() {
      const d = state.data;
      const idx = d.upperFloorIdx ?? 0;
      return d.floors.find((f) => f.index === idx) || d.floors[0];
    }

    function getFloorLiftM() {
      const d = state.data;
      const realSpan = d ? Math.max(2.0, Math.abs(getUpperFloor().world_y - getLowerFloor().world_y)) : 2.6;
      return state.exploded ? Math.max(4.2, realSpan * 1.65) : realSpan;
    }

    function worldYToVisualZ(wy) {
      const lo = getLowerFloor().world_y;
      const hi = getUpperFloor().world_y;
      const span = Math.max(0.1, hi - lo);
      const t = Math.max(0, Math.min(1, (wy - lo) / span));
      return t * getFloorLiftM();
    }

    function getUpperOpacity(curStep) {
      if (state.f2Mode === 'solid') return 0.98;
      if (state.f2Mode === 'ghost') return 0.30;
      if (state.f2Mode === 'hide') return 0.0;
      // Auto: ghost upper floor smoothly whenever robot is on the lower floor!
      const d = state.data;
      const lowerIdx = d.lowerFloorIdx ?? 1;
      const curFloor = d.poses[Math.min(curStep, d.poses.length - 1)]?.[4] ?? 0;
      const st = d.stairs;
      if (!st) return curFloor === lowerIdx ? 0.30 : 0.98;
      // Smooth transition across stair steps
      if (st.direction === 'down') {
        if (curStep <= st.startStep + 2) return 0.98;
        if (curStep >= st.endStep) return 0.30;
        const t = (curStep - (st.startStep + 2)) / Math.max(1, st.endStep - (st.startStep + 2));
        return 0.98 - t * 0.68;
      } else {
        // Climbing UP: ghost upper floor while robot starts on lower floor, solidify as it climbs up!
        if (curStep <= st.startStep) return 0.30;
        if (curStep >= st.endStep) return 0.98;
        const t = (curStep - st.startStep) / Math.max(1, st.endStep - st.startStep);
        return 0.30 + t * 0.68;
      }
    }

    function makeProjector(w, h) {
      const d = state.data;
      const cx0 = d.width * 0.5;
      const cy0 = d.height * 0.5;
      const ppm = d.ppm;
      const liftPx = getFloorLiftM() * ppm;

      const cosY = Math.cos(state.yaw);
      const sinY = Math.sin(state.yaw);
      const sinP = Math.sin(state.pitch);
      const cosP = Math.cos(state.pitch);

      const leftGutter = w > 580 ? 94 : 14;
      const rightGutter = w > 580 ? 142 : 14;
      const availW = Math.max(200, w - leftGutter - rightGutter);
      const baseSpan = Math.hypot(d.width, d.height) * 0.88;
      const scale = (Math.min(availW * 0.94, h * 0.82) / baseSpan) * state.zoom;
      const ox = leftGutter + availW * 0.5;
      const oy = h * 0.57 + liftPx * 0.33 * cosP * scale;

      function projectPx(col, row, zPx = 0) {
        const x = col - cx0;
        const y = row - cy0;
        const rx = x * cosY - y * sinY;
        const ry = x * sinY + y * cosY;
        return [ox + rx * scale, oy + (ry * sinP - zPx * cosP) * scale];
      }

      function projectM(col, row, zM = 0) {
        return projectPx(col, row, zM * ppm);
      }

      function planeMatrix(zM) {
        const z = zM * ppm;
        const a = cosY * scale;
        const b = sinY * sinP * scale;
        const c = -sinY * scale;
        const dMat = cosY * sinP * scale;
        const e = ox - (cx0 * a + cy0 * c);
        const f = oy - z * cosP * scale - (cx0 * b + cy0 * dMat);
        return [a, b, c, dMat, e, f];
      }

      function floorProjectPx(zBaseM) {
        const basePx = zBaseM * ppm;
        return (col, row, zPx = 0) => projectPx(col, row, basePx + zPx);
      }

      return { projectPx, projectM, planeMatrix, floorProjectPx, scale, cosY, sinY, sinP, cosP };
    }

    function findSpriteSlot(stepsArr, curStep) {
      if (!stepsArr || !stepsArr.length) return 0;
      let idx = 0;
      for (let i = 0; i < stepsArr.length; i++) {
        if (stepsArr[i] <= curStep) idx = i;
        else break;
      }
      return idx;
    }

    function drawFloorLayer(proj, zMeters, floorObj, alpha, curStep, isUpper, cssW, cssH, dpr, dark, labelNum, labelTitle) {
      if (!floorObj || alpha <= 0.01) return;
      const d = state.data;
      const W = d.width;
      const H = d.height;
      const corners = [
        proj.projectM(0, 0, zMeters),
        proj.projectM(W, 0, zMeters),
        proj.projectM(W, H, zMeters),
        proj.projectM(0, H, zMeters),
      ];

      ctx.save();
      ctx.globalAlpha = alpha;

      const accent = isUpper ? 'rgba(103, 137, 168, 0.55)' : 'rgba(15, 118, 110, 0.55)';
      drawSlabFrame(ctx, corners, accent, dark);

      const sheetImg = state.textures[floorObj.index]?.[state.layer];
      if (sheetImg) {
        const slot = findSpriteSlot(floorObj.steps, curStep);
        const scols = floorObj.sheetCols || 10;
        const sx = (slot % scols) * W;
        const sy = Math.floor(slot / scols) * H;
        ctx.save();
        ctx.transform(...proj.planeMatrix(zMeters));
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(sheetImg, sx, sy, W, H, 0, 0, W, H);
        ctx.restore();
      }

      const elev = state.elevations[floorObj.index];
      if (elev && elev.cells.length) {
        const sw = Math.round(cssW * dpr);
        const sh = Math.round(cssH * dpr);
        if (surfCanvas.width !== sw || surfCanvas.height !== sh) {
          surfCanvas.width = sw;
          surfCanvas.height = sh;
        }
        surfCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        surfCtx.clearRect(0, 0, cssW, cssH);
        const fProj = proj.floorProjectPx(zMeters);
        const wallHScale = isUpper && alpha < 0.5 ? 0.62 : 0.85;
        drawElevatedCells(surfCtx, elev, curStep, fProj, proj.sinY, proj.cosY, wallHScale);

        const wallAlpha = (state.layer === 'rooms' ? 0.46 : 0.66) * alpha;
        ctx.save();
        ctx.globalAlpha = wallAlpha;
        ctx.drawImage(surfCanvas, 0, 0, sw, sh, 0, 0, cssW, cssH);
        ctx.restore();
      }

      if (cssW > 540) {
        drawStackLabel(
          ctx,
          labelNum || (isUpper ? '02' : '01'),
          labelTitle || (isUpper ? 'Upper floor' : 'Lower floor'),
          corners,
          dark
        );
      }

      ctx.restore();
    }

    function drawAlignmentRails(proj, dark) {
      if (state.f2Mode === 'hide') return;
      const d = state.data;
      const lift = getFloorLiftM();
      ctx.save();
      ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.24)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([3, 3]);
      for (const [cx, cy] of [[0, 0], [d.width, 0], [0, d.height]]) {
        const lo = proj.projectM(cx, cy, 0);
        const hi = proj.projectM(cx, cy, lift);
        ctx.beginPath();
        ctx.moveTo(lo[0], lo[1]);
        ctx.lineTo(hi[0], hi[1]);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawStaircase3D(proj, curStep, dark) {
      const st = state.data.stairs;
      if (state.f2Mode === 'hide' || !st) return;

      const treadTop = dark ? '#94a3b8' : '#e2e8f0';
      const treadStroke = dark ? 'rgba(241, 245, 249, 0.35)' : 'rgba(71, 85, 105, 0.48)';
      const riserFill = dark ? '#475569' : '#94a3b8';
      const sideFill = dark ? '#334155' : '#64748b';
      const railColor = dark ? '#fbbf24' : '#b45309';

      function drawStepBox(p0, p1, p2, p3, zHigh, zLow) {
        const t0 = proj.projectM(p0[0], p0[1], zHigh);
        const t1 = proj.projectM(p1[0], p1[1], zHigh);
        const t2 = proj.projectM(p2[0], p2[1], zHigh);
        const t3 = proj.projectM(p3[0], p3[1], zHigh);
        const b0 = proj.projectM(p0[0], p0[1], zLow);
        const b1 = proj.projectM(p1[0], p1[1], zLow);
        const b2 = proj.projectM(p2[0], p2[1], zLow);
        const b3 = proj.projectM(p3[0], p3[1], zLow);

        const faces = [
          [t2, t3, b3, b2, riserFill],
          [t1, t2, b2, b1, sideFill],
          [t3, t0, b0, b3, sideFill],
          [t0, t1, b1, b0, riserFill],
        ];
        for (const [a, b, c, e, col] of faces) {
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
          ctx.lineTo(c[0], c[1]); ctx.lineTo(e[0], e[1]);
          ctx.closePath();
          ctx.fillStyle = col;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(t0[0], t0[1]); ctx.lineTo(t1[0], t1[1]);
        ctx.lineTo(t2[0], t2[1]); ctx.lineTo(t3[0], t3[1]);
        ctx.closePath();
        ctx.fillStyle = treadTop;
        ctx.fill();
        ctx.strokeStyle = treadStroke;
        ctx.lineWidth = 0.85;
        ctx.stroke();
      }

      function drawFlight(fl) {
        const alpha = Math.max(0, Math.min(1, (curStep - fl.revealStep) / 7));
        if (alpha <= 0.01) return;
        const zStart = worldYToVisualZ(fl.wy0);
        const zEnd = worldYToVisualZ(fl.wy1);
        const dx = fl.x1 - fl.x0;
        const dy = fl.y1 - fl.y0;
        const len = Math.hypot(dx, dy) || 1;
        const halfW = fl.halfW || 8.5;
        const nx = (-dy / len) * halfW;
        const ny = (dx / len) * halfW;
        const numSteps = fl.steps || 7;
        const stepDz = (zStart - zEnd) / numSteps;

        ctx.save();
        ctx.globalAlpha = alpha;
        for (let s = numSteps - 1; s >= 0; s--) {
          const tA = s / numSteps;
          const tB = (s + 1) / numSteps;
          const ax = fl.x0 + dx * tA, ay = fl.y0 + dy * tA;
          const bx = fl.x0 + dx * tB, by = fl.y0 + dy * tB;
          const zHi = zStart - s * stepDz;
          const zLo = Math.max(zEnd, zHi - stepDz * 1.15);
          drawStepBox(
            [ax - nx, ay - ny], [ax + nx, ay + ny],
            [bx + nx, by + ny], [bx - nx, by - ny],
            zHi, zLo
          );
        }
        ctx.strokeStyle = railColor;
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = alpha * 0.72;
        for (const side of [-1, 1]) {
          const rStart = proj.projectM(fl.x0 + nx * side, fl.y0 + ny * side, zStart + 0.55);
          const rEnd = proj.projectM(fl.x1 + nx * side, fl.y1 + ny * side, zEnd + 0.55);
          const pStart = proj.projectM(fl.x0 + nx * side, fl.y0 + ny * side, zStart);
          const pEnd = proj.projectM(fl.x1 + nx * side, fl.y1 + ny * side, zEnd);
          ctx.beginPath();
          ctx.moveTo(pStart[0], pStart[1]); ctx.lineTo(rStart[0], rStart[1]);
          ctx.lineTo(rEnd[0], rEnd[1]); ctx.lineTo(pEnd[0], pEnd[1]);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Sort flights & landings from lowest elevation up so upper elements overlap lower ones cleanly
      const parts = [];
      for (const fl of (st.flights || [])) {
        parts.push({ type: 'flight', z: (fl.wy0 + fl.wy1) * 0.5, obj: fl });
      }
      for (const ld of (st.landings || [])) {
        parts.push({ type: 'landing', z: ld.wy, obj: ld });
      }
      parts.sort((a, b) => a.z - b.z);

      for (const part of parts) {
        if (part.type === 'flight') {
          drawFlight(part.obj);
        } else {
          const ld = part.obj;
          const alpha = Math.max(0, Math.min(1, (curStep - ld.revealStep) / 6));
          if (alpha <= 0.01) continue;
          const zm = worldYToVisualZ(ld.wy);
          ctx.save();
          ctx.globalAlpha = alpha;
          drawStepBox(ld.poly[0], ld.poly[1], ld.poly[2], ld.poly[3], zm, zm - 0.16);
          ctx.restore();
        }
      }
    }

    /**
     * Exact replay.js drawRoomGraph elevated room-topology canopy + external leader-line room labels
     * (only discovered rooms <= curStep, active floor only).
     */
    function drawRoomLabels(proj, floorObj, zMeters, alpha, curStep, dark, cssW, cssH) {
      if (!floorObj || alpha < 0.25 || !floorObj.rooms || !floorObj.rooms.length) return;
      const visibleRooms = floorObj.rooms.filter((rm) => (rm.firstSeen ?? 0) <= curStep);
      if (!visibleRooms.length) return;

      const d = state.data;
      const targetReveal = d.targetRevealStep ?? (d.numSteps - 5);
      const zCanopy = zMeters + 1.38;

      // 1. Elevated Room-Graph Canopy (matching replay.js drawRoomGraph L740-L773)
      const floorPts = {};
      const canopyPts = {};
      const displayIdx = {};
      visibleRooms.forEach((rm, idx) => {
        floorPts[rm.id] = proj.projectM(rm.x, rm.y, zMeters + 0.04);
        canopyPts[rm.id] = proj.projectM(rm.x, rm.y, zCanopy);
        displayIdx[rm.id] = idx + 1;
      });

      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha + 0.12);

      // Vertical anchor pins connecting canopy nodes down to room centroids
      const pinColor = dark ? 'rgba(217, 159, 98, 0.52)' : 'rgba(124, 74, 29, 0.42)';
      const nodeColor = dark ? '#d99f62' : '#7c4a1d';
      const haloColor = dark ? '#0f172a' : '#fff9ed';
      const labelColor = dark ? '#fde68a' : '#633607';

      for (const rm of visibleRooms) {
        const bp = floorPts[rm.id];
        const tp = canopyPts[rm.id];
        strokePath(ctx, [bp, tp], pinColor, 1.0);
        dot(ctx, bp[0], bp[1], 2.0, pinColor, haloColor);
      }

      // Dashed warm-bronze topology edges between adjacent discovered rooms
      const edges = floorObj.roomEdges || [];
      ctx.setLineDash([4.5, 3]);
      for (const [a, b] of edges) {
        if (canopyPts[a] && canopyPts[b]) {
          strokePath(ctx, [canopyPts[a], canopyPts[b]], haloColor, 3.2);
          strokePath(ctx, [canopyPts[a], canopyPts[b]], nodeColor, 1.5);
        }
      }
      ctx.setLineDash([]);

      // Canopy node dots + R1/R2 badges
      for (const rm of visibleRooms) {
        const [tx, ty] = canopyPts[rm.id];
        const isGoalRoom = rm.state !== 'DEFERRED' && floorObj.index !== 0 && curStep >= targetReveal;
        dot(ctx, tx, ty, 3.5, isGoalRoom ? '#007465' : nodeColor, haloColor);
        const rTag = `R${displayIdx[rm.id]}`;
        ctx.font = '700 10.5px "DM Sans", system-ui, sans-serif';
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = haloColor;
        ctx.strokeText(rTag, tx + 6, ty - 4);
        ctx.fillStyle = isGoalRoom ? (dark ? '#34d399' : '#007465') : labelColor;
        ctx.fillText(rTag, tx + 6, ty - 4);
      }

      // 2. External Right-Margin Leader-Line Room Callouts (from canopy nodes, zero map occlusion)
      if (cssW > 580) {
        const corners = [
          proj.projectM(0, 0, zMeters),
          proj.projectM(d.width, 0, zMeters),
          proj.projectM(d.width, d.height, zMeters),
          proj.projectM(0, d.height, zMeters),
        ];
        const slabRightX = Math.max(corners[0][0], corners[1][0], corners[2][0], corners[3][0]);
        const labelX = Math.min(cssW - 130, Math.max(slabRightX + 14, cssW - 140));

        const items = visibleRooms.map((rm) => {
          const [cx, cy] = canopyPts[rm.id];
          return { rm, rTag: `R${displayIdx[rm.id]}`, ax: cx, ay: cy, ly: cy };
        });
        items.sort((a, b) => a.ay - b.ay);

        const minGap = 21;
        const minY = 34;
        const maxY = !floorObj.isUpper ? Math.max(120, cssH - 196) : cssH - 40;
        for (let i = 0; i < items.length; i++) {
          items[i].ly = Math.max(minY, Math.min(maxY, items[i].ly));
          if (i > 0 && items[i].ly - items[i - 1].ly < minGap) {
            items[i].ly = items[i - 1].ly + minGap;
          }
        }
        for (let i = items.length - 1; i >= 0; i--) {
          if (items[i].ly > maxY) items[i].ly = maxY;
          if (i > 0 && items[i].ly - items[i - 1].ly < minGap) {
            items[i - 1].ly = items[i].ly - minGap;
          }
        }

        for (const it of items) {
          const { rm, rTag, ax, ay, ly } = it;
          const isGoalRoom = rm.state !== 'DEFERRED' && floorObj.index !== 0;
          const kneeX = Math.min(labelX - 8, Math.max(ax + 18, slabRightX + 2));

          ctx.save();
          ctx.setLineDash([2.5, 2.5]);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(ax + 5, ay);
          ctx.lineTo(kneeX, ly);
          ctx.lineTo(labelX - 4, ly);
          ctx.strokeStyle = dark ? 'rgba(15, 23, 42, 0.70)' : 'rgba(255, 255, 255, 0.85)';
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.strokeStyle = isGoalRoom
            ? 'rgba(0, 116, 101, 0.72)'
            : (dark ? 'rgba(217, 159, 98, 0.48)' : 'rgba(124, 74, 29, 0.44)');
          ctx.lineWidth = 0.95;
          ctx.stroke();
          ctx.restore();

          // "R1  corridor · deferred"
          ctx.font = '700 10px "DM Sans", system-ui, sans-serif';
          ctx.fillStyle = isGoalRoom ? (dark ? '#34d399' : '#007465') : nodeColor;
          ctx.fillText(rTag, labelX, ly + 3.5);
          const wTag = ctx.measureText(rTag + ' ').width;

          ctx.font = '600 10.5px "DM Sans", system-ui, sans-serif';
          ctx.fillStyle = isGoalRoom ? (dark ? '#34d399' : '#007465') : (dark ? '#f1f5f9' : '#1e293b');
          ctx.fillText(rm.label, labelX + wTag, ly + 3.5);
          const sub = rm.state === 'DEFERRED' ? ' · deferred' : (isGoalRoom && curStep >= targetReveal ? ' · target' : '');
          if (sub) {
            const wLbl = ctx.measureText(rm.label).width;
            ctx.fillStyle = isGoalRoom ? (dark ? '#6ee7b7' : '#0f766e') : (dark ? '#94a3b8' : '#64748b');
            ctx.font = '500 9.5px "DM Sans", system-ui, sans-serif';
            ctx.fillText(sub, labelX + wTag + wLbl, ly + 3.5);
          }
        }
      }
      ctx.restore();
    }

    function drawTrajectoryAndMarkers(proj, curStep, dark, cssW) {
      const d = state.data;
      const poses = d.poses;
      if (!poses.length) return;
      const upperIdx = d.upperFloorIdx ?? 0;
      const targetReveal = d.targetRevealStep ?? (d.numSteps - 5);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (let i = 1; i <= curStep && i < poses.length; i++) {
        const a = poses[i - 1];
        const b = poses[i];
        const isStair = a[5] === 'climb_stair' || b[5] === 'climb_stair' || a[4] !== b[4] || Math.abs(b[2] - a[2]) > 0.08;
        const isOnUpper = b[4] === upperIdx && !isStair;
        if (isOnUpper && state.f2Mode === 'hide') continue;

        const pa = proj.projectM(a[0], a[1], worldYToVisualZ(a[2]) + 0.08);
        const pb = proj.projectM(b[0], b[1], worldYToVisualZ(b[2]) + 0.08);

        ctx.globalAlpha = isOnUpper ? Math.max(0.38, getUpperOpacity(curStep)) : 0.98;
        strokePath(ctx, [pa, pb], dark ? 'rgba(15, 23, 42, 0.85)' : '#ffffff', isStair ? 5.2 : 4.0);
        strokePath(ctx, [pa, pb], isStair ? '#d97706' : (b[4] === 0 ? '#2563eb' : '#007465'), isStair ? 3.0 : 2.3);
      }
      ctx.restore();

      // Start dot
      const p0 = poses[0];
      if (!(p0[4] === upperIdx && state.f2Mode === 'hide')) {
        const sp = proj.projectM(p0[0], p0[1], worldYToVisualZ(p0[2]) + 0.08);
        ctx.save();
        ctx.globalAlpha = p0[4] === upperIdx ? Math.max(0.4, getUpperOpacity(curStep)) : 1.0;
        dot(ctx, sp[0], sp[1], 3.2, '#2563eb', '#ffffff');
        ctx.restore();
      }

      // External left-margin STAIRS leader-line callout
      const st = d.stairs;
      if (st && st.labelPt && curStep >= st.revealStep && cssW > 540) {
        const stairAlpha = Math.max(0, Math.min(1, (curStep - st.revealStep + 1) / 6));
        const sPt = proj.projectM(st.labelPt[0], st.labelPt[1], worldYToVisualZ(st.labelPt[2]));
        ctx.save();
        ctx.globalAlpha = stairAlpha;
        const labelX = 14;
        const labelY = sPt[1];
        const leaderStart = 88;
        ctx.strokeStyle = dark ? 'rgba(251, 191, 36, 0.55)' : 'rgba(180, 83, 9, 0.55)';
        ctx.lineWidth = 1.0;
        ctx.setLineDash([2.5, 2.5]);
        ctx.beginPath();
        ctx.moveTo(leaderStart, labelY);
        ctx.lineTo(sPt[0] - 4, labelY);
        ctx.stroke();
        ctx.setLineDash([]);
        dot(ctx, sPt[0], sPt[1], 2.6, '#d97706', dark ? '#0f172a' : '#ffffff');
        ctx.fillStyle = dark ? '#fbbf24' : '#b45309';
        ctx.font = '700 9.5px "DM Sans", system-ui, sans-serif';
        ctx.fillText('STAIRS', labelX, labelY - 3);
        ctx.fillStyle = dark ? '#e2e8f0' : '#1e293b';
        ctx.font = '600 10.5px "DM Sans", system-ui, sans-serif';
        const sign = st.dzM >= 0 ? '+' : '−';
        ctx.fillText(`Δz = ${sign}${Math.abs(st.dzM).toFixed(1)} m`, labelX, labelY + 10);
        ctx.restore();
      }

      // Target marker: exact replay.js drawTargetMarker, reveals only at targetRevealStep+
      if (d.targetPos && curStep >= targetReveal) {
        const [tx, ty, twy] = d.targetPos;
        const tzBase = worldYToVisualZ(twy);
        const tAlpha = Math.max(0, Math.min(1, (curStep - targetReveal + 1) / 4));
        const tBase = proj.projectM(tx, ty, tzBase + 0.04);
        const tTop = proj.projectM(tx, ty, tzBase + 1.45);
        const targetLabel = (d.target || 'Target').replace(/^\w/, (c) => c.toUpperCase());
        ctx.save();
        ctx.globalAlpha = tAlpha;
        dot(ctx, tBase[0], tBase[1], 4.4, 'rgba(225, 29, 72, 0.20)');
        dot(ctx, tBase[0], tBase[1], 2.0, '#e11d48', '#ffffff');
        strokePath(ctx, [tBase, tTop], 'rgba(255, 255, 255, 0.85)', 2.4);
        strokePath(ctx, [tBase, tTop], '#e11d48', 1.2);
        dot(ctx, tTop[0], tTop[1], 5.4, '#e11d48', '#ffffff');
        drawStar(ctx, tTop[0], tTop[1], 3.3, 1.45);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.font = '700 10px "DM Sans", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.lineWidth = 2.8;
        ctx.strokeStyle = dark ? 'rgba(15, 23, 42, 0.94)' : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeText(targetLabel, tTop[0], tTop[1] - 7.5);
        ctx.fillStyle = dark ? '#fda4af' : '#9f1239';
        ctx.fillText(targetLabel, tTop[0], tTop[1] - 7.5);
        ctx.restore();
      }

      // Live Robot marker (exact replay.js #102421 circle + crisp white arrow)
      const cur = poses[Math.min(curStep, poses.length - 1)];
      const curZ = worldYToVisualZ(cur[2]);
      const baseZ = cur[4] === upperIdx ? getFloorLiftM() : 0;
      const rPt = proj.projectM(cur[0], cur[1], curZ + 0.12);
      const heading = state.headings[Math.min(curStep, state.headings.length - 1)] || 0;
      const ahead = proj.projectM(cur[0] + Math.cos(heading), cur[1] + Math.sin(heading), curZ + 0.12);
      const displayHeading = Math.atan2(ahead[1] - rPt[1], ahead[0] - rPt[0]);

      if (Math.abs(curZ - baseZ) > 0.12) {
        const rFloor = proj.projectM(cur[0], cur[1], baseZ + 0.04);
        ctx.save();
        ctx.setLineDash([3, 2.5]);
        strokePath(ctx, [rFloor, rPt], 'rgba(255, 255, 255, 0.85)', 2.6);
        strokePath(ctx, [rFloor, rPt], '#d97706', 1.3);
        ctx.setLineDash([]);
        ctx.restore();
      }

      dot(ctx, rPt[0], rPt[1], 5.6, '#102421', '#f4f9f3');
      ctx.save();
      ctx.translate(rPt[0], rPt[1]);
      ctx.rotate(displayHeading);
      ctx.beginPath();
      ctx.moveTo(4.2, 0);
      ctx.lineTo(-2.7, -2.9);
      ctx.lineTo(-1.5, 0);
      ctx.lineTo(-2.7, 2.9);
      ctx.closePath();
      ctx.fillStyle = '#f4f9f3';
      ctx.fill();
      ctx.restore();
    }

    function drawPip(curStep) {
      if (!pipCtx || !state.rgbSheet || !state.data) return;
      const rgb = state.data.rgb;
      const idx = findSpriteSlot(rgb.steps, curStep);
      const col = idx % rgb.cols;
      const row = Math.floor(idx / rgb.cols);
      pipCtx.drawImage(
        state.rgbSheet,
        col * rgb.w, row * rgb.h, rgb.w, rgb.h,
        0, 0, pipCanvas.width, pipCanvas.height
      );

      if (pipBadge) {
        const d = state.data;
        const p = d.poses[Math.min(curStep, d.poses.length - 1)];
        const isUp = p[4] === (d.upperFloorIdx ?? 0);
        const phase = p[5] === 'climb_stair'
          ? (d.stairs?.direction === 'up' ? 'Stair climb' : 'Stair descent')
          : (curStep >= d.numSteps - 2
            ? 'Target reached'
            : (isUp ? 'Floor 2 · Upper' : 'Floor 1 · Lower'));
        pipBadge.textContent = `RGB · ${phase}`;
      }
    }

    function updateMeta(curStep) {
      if (!state.data) return;
      const d = state.data;
      const p = d.poses[Math.min(curStep, d.poses.length - 1)];
      const maxS = d.numSteps - 1;
      const dz = (p[2] - d.poses[0][2]).toFixed(2);
      if (metaEl) metaEl.textContent = `Step ${curStep} / ${maxS} · Δz ${dz} m`;
      if (statusBadge) {
        const tName = (d.target || 'Target').replace(/^\w/, (c) => c.toUpperCase());
        const isUp = p[4] === (d.upperFloorIdx ?? 0);
        statusBadge.textContent = p[5] === 'climb_stair'
          ? (d.stairs?.direction === 'up' ? 'Climbing stairs' : 'Descending stairs')
          : (curStep >= maxS - 1
            ? `${tName} confirmed (${d.dtgM.toFixed(2)} m)`
            : (isUp ? 'Floor 2 · Upper floor search' : 'Floor 1 · Lower floor search'));
      }
      if (scrubber && Number(scrubber.value) !== curStep) scrubber.value = String(curStep);
      if (milestoneContainer) {
        const btns = milestoneContainer.querySelectorAll('[data-ms-step]');
        let activeIdx = 0;
        btns.forEach((b, i) => { if (curStep >= Number(b.dataset.msStep)) activeIdx = i; });
        btns.forEach((b, i) => b.classList.toggle('active', i === activeIdx));
      }
    }

    function updateDescription(d) {
      if (!descEl) return;
      const dz = d.stairs ? d.stairs.dzM : (getUpperFloor().world_y - getLowerFloor().world_y);
      const sign = dz >= 0 ? '+' : '−';
      const totalRooms = d.floors.reduce((acc, f) => acc + (f.rooms?.length || 0), 0);
      const actionVerb = d.stairs?.direction === 'up' ? 'climbs' : 'descends';
      descEl.innerHTML =
        `Zero-online-LLM two-story search on <code>${d.scene}</code> (target: <strong>${d.target}</strong>, ` +
        `Δz = ${sign}${Math.abs(dz).toFixed(2)} m). ProNav maps the starting floor, ${actionVerb} the stairs cleanly, ` +
        `navigates across <strong>${totalRooms} mapped rooms</strong>, and confirms the ${d.target} in ` +
        `<strong>${d.pathLengthM.toFixed(1)} m</strong> (<strong>${d.numSteps} steps</strong>, ` +
        `<strong>${(d.spl * 100).toFixed(1)}% SPL</strong>, <strong>${d.dtgM.toFixed(2)} m</strong> to goal).`;
    }

    function render() {
      if (!state.data) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(320, Math.round(rect.width));
      const cssH = Math.max(360, Math.round(rect.height));
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      const dark = isDark();
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = dark ? '#0f172a' : '#f7f7f7';
      ctx.fillRect(0, 0, cssW, cssH);

      const proj = makeProjector(cssW, cssH);
      const curStep = Math.min(state.step, state.data.numSteps - 1);
      const activeFloorIdx = state.data.poses[curStep]?.[4] ?? 0;

      // Sort ALL floors bottom-to-top by world_y (supports both 2-story and 3-level split-level houses!)
      const sortedFloors = [...state.data.floors].sort((a, b) => a.world_y - b.world_y);
      const upperFl = sortedFloors[sortedFloors.length - 1];
      const upperAlpha = getUpperOpacity(curStep);

      // 1. Draw lower & intermediate floors (everything below upperFl)
      for (let i = 0; i < sortedFloors.length - 1; i++) {
        const fl = sortedFloors[i];
        const zFl = worldYToVisualZ(fl.world_y);
        const isMid = i > 0;
        const flAlpha = isMid ? (activeFloorIdx === fl.index ? 0.96 : 0.48) : 1.0;
        drawFloorLayer(proj, zFl, fl, flAlpha, curStep, false, cssW, cssH, dpr, dark, isMid ? 'MID' : '01', isMid ? 'Mid level' : 'Lower floor');
        if (activeFloorIdx === fl.index) {
          drawRoomLabels(proj, fl, zFl, flAlpha, curStep, dark, cssW, cssH);
        }
      }

      // 2. Vertical alignment rails + real 3D progressive staircase
      drawAlignmentRails(proj, dark);
      drawStaircase3D(proj, curStep, dark);

      // 3. Upper floor (topmost) with smart auto-ghosting
      if (upperFl) {
        const zTop = worldYToVisualZ(upperFl.world_y);
        drawFloorLayer(proj, zTop, upperFl, upperAlpha, curStep, true, cssW, cssH, dpr, dark, '02', 'Upper floor');
        if (activeFloorIdx === upperFl.index && state.f2Mode !== 'hide') {
          drawRoomLabels(proj, upperFl, zTop, upperAlpha, curStep, dark, cssW, cssH);
        }
      }

      // 4. 3D trajectory, external STAIRS callout, crimson star target & live robot
      drawTrajectoryAndMarkers(proj, curStep, dark, cssW);

      // 5. Ground 1 m scale bar
      drawGroundScale(ctx, state.data.ppm, cssH, proj.floorProjectPx(0), dark);

      ctx.restore();

      drawPip(curStep);
      updateMeta(curStep);
    }

    function ensureLoop() {
      if (!state.rafId) state.rafId = requestAnimationFrame(tick);
    }

    function markDirty() {
      state.dirty = true;
      ensureLoop();
    }

    function tick(now) {
      state.rafId = null;
      if (state.playing && state.data) {
        if (!state.lastTick) state.lastTick = now;
        if (now - state.lastTick >= 1000 / state.fps) {
          state.lastTick = now;
          if (state.step < state.data.numSteps - 1) {
            state.step += 1;
            state.dirty = true;
          } else {
            state.playing = false;
            if (playBtn) playBtn.textContent = 'Replay';
          }
        }
      }
      if (state.dirty) {
        state.dirty = false;
        render();
      }
      if (state.playing || state.dirty) ensureLoop();
    }

    async function loadCase(caseId) {
      const seq = ++state.loadSeq;
      state.caseId = caseId;
      state.playing = false;
      if (playBtn) { playBtn.disabled = true; playBtn.textContent = 'Play'; }
      if (scrubber) scrubber.disabled = true;
      if (statusBadge) statusBadge.textContent = 'Loading 2-floor 3D replay…';

      caseBtns.forEach((b) => {
        const active = b.dataset.mf3dCase === caseId;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });

      try {
        let entry = caseCache.get(caseId);
        if (!entry) {
          const base = `${DATA_ROOT}${caseId}/`;
          const rev = 'opt-20261207';
          const resp = await fetch(`${base}data.json?v=${rev}`);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const data = await resp.json();
          const headings = computeHeadings(data.poses);
          const elevations = {};
          const textures = {};
          const tasks = [];
          for (const fl of data.floors) {
            elevations[fl.index] = prepareFloorElevation(fl, data.width, data.height, data.ppm, data.cellSize || 3);
            textures[fl.index] = {};
            for (const [lname, fname] of Object.entries(fl.layers)) {
              tasks.push(
                loadImage(`${base}${fname}?v=${rev}`).then((img) => {
                  textures[fl.index][lname] = img;
                })
              );
            }
          }
          let rgbSheet = null;
          if (data.rgb && data.rgb.sheet) {
            tasks.push(
              loadImage(`${base}${data.rgb.sheet}?v=${rev}`).then((img) => {
                rgbSheet = img;
              })
            );
          }
          await Promise.all(tasks);
          entry = { data, headings, elevations, textures, rgbSheet };
          caseCache.set(caseId, entry);
        }
        if (seq !== state.loadSeq) return;

        state.data = entry.data;
        state.headings = entry.headings;
        state.elevations = entry.elevations;
        state.textures = entry.textures;
        state.rgbSheet = entry.rgbSheet;
        state.step = entry.data.numSteps - 1;

        if (scrubber) {
          scrubber.min = '0';
          scrubber.max = String(entry.data.numSteps - 1);
          scrubber.value = String(state.step);
          scrubber.disabled = false;
        }
        if (playBtn) {
          playBtn.disabled = false;
          playBtn.textContent = 'Play';
        }
        if (explodeBtn) {
          const realSpan = Math.abs(getUpperFloor().world_y - getLowerFloor().world_y).toFixed(1);
          explodeBtn.textContent = state.exploded ? 'Spacing: Exploded' : `Spacing: True ${realSpan} m`;
        }
        updateDescription(entry.data);

        if (milestoneContainer && Array.isArray(entry.data.milestones)) {
          milestoneContainer.innerHTML = '';
          entry.data.milestones.forEach((ms) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'rr-tab mf3d-ms-btn';
            b.dataset.msStep = String(ms.step);
            b.textContent = `Step ${ms.step} · ${ms.label}`;
            b.addEventListener('click', () => {
              state.playing = false;
              if (playBtn) playBtn.textContent = 'Play';
              state.step = ms.step;
              markDirty();
            });
            milestoneContainer.appendChild(b);
          });
        }

        markDirty();
      } catch (err) {
        if (seq === state.loadSeq && statusBadge) {
          statusBadge.textContent = `3D data load error: ${err.message}`;
        }
      }
    }

    // Bind controls
    caseBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.mf3dCase !== state.caseId) {
          loadCase(btn.dataset.mf3dCase);
        }
      });
    });
    if (playBtn) {
      playBtn.addEventListener('click', () => {
        if (!state.data) return;
        if (state.step >= state.data.numSteps - 1) state.step = 0;
        state.playing = !state.playing;
        state.lastTick = 0;
        playBtn.textContent = state.playing ? 'Pause' : 'Play';
        markDirty();
      });
    }
    if (scrubber) {
      scrubber.addEventListener('input', () => {
        state.playing = false;
        if (playBtn) playBtn.textContent = 'Play';
        state.step = Number(scrubber.value) || 0;
        markDirty();
      });
    }
    layerBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.layer = btn.dataset.mf3dLayer;
        layerBtns.forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        markDirty();
      });
    });
    if (f2Btn) {
      f2Btn.addEventListener('click', () => {
        const next = F2_MODES[(F2_MODES.indexOf(state.f2Mode) + 1) % F2_MODES.length];
        state.f2Mode = next;
        f2Btn.textContent = F2_LABELS[next];
        markDirty();
      });
    }
    if (explodeBtn) {
      explodeBtn.addEventListener('click', () => {
        state.exploded = !state.exploded;
        const realSpan = state.data ? Math.abs(getUpperFloor().world_y - getLowerFloor().world_y).toFixed(1) : '2.6';
        explodeBtn.textContent = state.exploded ? 'Spacing: Exploded' : `Spacing: True ${realSpan} m`;
        explodeBtn.classList.toggle('active', state.exploded);
        markDirty();
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        state.yaw = DEFAULT_YAW;
        state.pitch = DEFAULT_PITCH;
        state.zoom = DEFAULT_ZOOM;
        markDirty();
      });
    }

    canvas.addEventListener('pointerdown', (e) => {
      state.dragging = true;
      state.dragX = e.clientX;
      state.dragY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      const dx = e.clientX - state.dragX;
      const dy = e.clientY - state.dragY;
      state.dragX = e.clientX;
      state.dragY = e.clientY;
      state.yaw += dx * 0.0085;
      state.pitch = Math.max(0.28, Math.min(1.28, state.pitch + dy * 0.0065));
      markDirty();
    });
    const endDrag = () => { state.dragging = false; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('dblclick', () => {
      state.yaw = DEFAULT_YAW;
      state.pitch = DEFAULT_PITCH;
      state.zoom = DEFAULT_ZOOM;
      markDirty();
    });
    canvas.addEventListener('wheel', (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      state.zoom = Math.max(0.65, Math.min(2.2, state.zoom * (e.deltaY > 0 ? 0.92 : 1.08)));
      markDirty();
    }, { passive: false });

    new ResizeObserver(() => { markDirty(); }).observe(canvas);
    new MutationObserver(() => { markDirty(); }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    if ('IntersectionObserver' in window) {
      const visIo = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting) && state.playing) {
          state.playing = false;
          if (playBtn) playBtn.textContent = 'Play';
        }
      }, { threshold: 0.05 });
      visIo.observe(root);
    }

    loadCase(state.caseId);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const viewers = document.querySelectorAll('[data-mf3d-viewer]');
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          io.unobserve(entry.target);
          initMultiFloorViewer(entry.target);
        }
      }, { rootMargin: '300px' });
      viewers.forEach((v) => io.observe(v));
    } else {
      viewers.forEach(initMultiFloorViewer);
    }
  });
})();
