// Paired 3D trajectory replay for Scale-Aware Target Verification (#target-check).
// Uses real per-step dynamic map sheets (rooms, occupancy, utility) and real per-step
// 3D obstacle visibility from Habitat .steps.npz recordings, reusing drawMap and raisedMap from replay.js.
(function () {
  const ASSET_REV = '?v=opt-20261207';
  const LAYER_OPTIONS = [
    {id: 'rooms', label: 'Room map'},
    {id: 'occupancy', label: 'Free space'},
    {id: 'utility', label: 'Search value'},
  ];

  async function setupVerificationReplay(host) {
    try {
      const baseUrl = `${replayAssets}/scale_verification`;
      const data = await fetch(`${baseUrl}/case.json${ASSET_REV}`).then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      });
      const episode = data.episode;
      const elevation = raisedMap.prepare('scale_verification_real', data.elevation, episode);

      const imgCache = new Map();
      const loadImg = src => {
        if (!imgCache.has(src)) {
          imgCache.set(src, new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(`Failed to load ${src}`));
            img.src = src;
          }));
        }
        return imgCache.get(src);
      };

      const rgbSheets = (data.rgbSheets || [
        {src: `${baseUrl}/rgb-pro.webp`, frames: 84, cols: 10, w: 240, h: 180},
        {src: `${baseUrl}/rgb-ref.webp`, frames: 61, cols: 10, w: 240, h: 180},
      ]).map(s => ({...s}));

      const withRev = src => src.includes('?') ? src : `${src}${ASSET_REV}`;
      const [proRgbSheet, refRgbSheet] = await Promise.all([
        loadImg(withRev(rgbSheets[0].src)),
        loadImg(withRev(rgbSheets[1].src)),
      ]);
      rgbSheets[0].img = proRgbSheet;
      rgbSheets[1].img = refRgbSheet;

      const maxSteps = Math.max(...episode.variants.map(v => v.poses.length));
      const triggerStep = 50; // Step 51 (0-based 50): false "sink" detection on far-right countertop edge
      const stopStep = Math.min(59, episode.variants[1].poses.length - 1); // Step 60: ablation premature stop
      const confirmStep = data.confirmStep ?? (episode.variants[0].poses.length - 1); // Step 85: ProNav confirms real sink
      let currentStep = confirmStep;
      let activeLayer = 'rooms';
      let playing = false;
      let timer = null;
      let renderVersion = 0;

      const layerBtnsHtml = LAYER_OPTIONS.map(opt =>
        `<button type="button" class="ver-jump-btn${opt.id === activeLayer ? ' is-active' : ''}" data-ver-layer="${opt.id}" aria-pressed="${opt.id === activeLayer}">${opt.label}</button>`
      ).join('');

      host.innerHTML = `
        <div class="replay-shell">
          <div class="replay-figures verification-map-grid"></div>
          <div class="ver-controls">
            <button type="button" class="ver-play-btn" data-ver-play>Play</button>
            <input type="range" class="ver-slider" data-ver-slider min="0" max="${maxSteps - 1}" value="${currentStep}" aria-label="Verification replay step" />
            <span class="ver-step-readout" data-ver-step>Step ${currentStep + 1} / ${maxSteps}</span>
            <div class="ver-jumps" role="group" aria-label="Map layer">${layerBtnsHtml}</div>
            <div class="ver-jumps" role="group" aria-label="Jump to key verification events">
              <button type="button" class="ver-jump-btn" data-ver-jump="${triggerStep}">Step ${triggerStep + 1} · False trigger</button>
              <button type="button" class="ver-jump-btn" data-ver-jump="${stopStep}">Step ${stopStep + 1} · Ablation stops</button>
              <button type="button" class="ver-jump-btn is-active" data-ver-jump="${confirmStep}">Step ${confirmStep + 1} · Confirmed</button>
            </div>
          </div>
        </div>
      `;

      const grid = host.querySelector('.verification-map-grid');
      const playBtn = host.querySelector('[data-ver-play]');
      const slider = host.querySelector('[data-ver-slider]');
      const stepOut = host.querySelector('[data-ver-step]');
      const layerBtns = [...host.querySelectorAll('[data-ver-layer]')];
      const jumpBtns = [...host.querySelectorAll('[data-ver-jump]')];

      const views = episode.variants.map((run, index) => {
        const node = document.querySelector('#replay-run-template').content.firstElementChild.cloneNode(true);
        const canvas = node.querySelector('canvas.replay-map');
        canvas.width = episode.width * 2;
        canvas.height = episode.height * 2;
        canvas.setAttribute('aria-label', `${run.label} 3D floor map for sink verification`);
        node.style.setProperty('--run-color', raisedRouteColors[index] ?? colors[index]);
        node.querySelector('[data-run-name]').textContent = run.label;
        const pipWrap = node.querySelector('.pip-rgb');
        const pipCanvas = node.querySelector('[data-pip-rgb]');
        const pipTag = pipWrap?.querySelector('span');
        if (pipWrap && pipCanvas) {
          pipWrap.hidden = false;
          pipCanvas.width = 240;
          pipCanvas.height = 180;
        }
        const distances = [0];
        for (let s = 1; s < run.poses.length; s++) {
          const [x0, y0] = run.poses[s - 1];
          const [x, y] = run.poses[s];
          distances.push(distances[s - 1] + Math.hypot(x - x0, y - y0) / episode.ppm);
        }
        grid.append(node);
        return {
          node, canvas, ctx: canvas.getContext('2d'), run, index, color: colors[index], distances,
          progress: node.querySelector('[data-run-state]'),
          step: node.querySelector('[data-run-step]'),
          distance: node.querySelector('[data-run-distance]'),
          spl: node.querySelector('[data-run-spl]'),
          pipCanvas, pipCtx: pipCanvas?.getContext('2d'), pipTag,
        };
      });

      function tileFor(view, frame, layerName) {
        const layer = view.run.layers[layerName];
        const clamped = Math.max(0, Math.min(view.run.poses.length - 1, frame));
        let idx = layer.steps.indexOf(clamped);
        if (idx < 0) {
          idx = 0;
          for (let k = 0; k < layer.steps.length; k++) {
            if (layer.steps[k] <= clamped) idx = k;
            else break;
          }
        }
        const perSheet = layer.columns * layer.columns;
        const sheetIdx = Math.floor(idx / perSheet);
        const filename = layer.sheets[sheetIdx];
        if (!filename) return Promise.reject(new Error(`Missing ${layerName} sheet for step ${clamped}`));
        // Prefetch next sheet when approaching sheet boundary
        if (idx % perSheet > perSheet - 5 && sheetIdx + 1 < layer.sheets.length) {
          loadImg(`${baseUrl}/${layer.sheets[sheetIdx + 1]}${ASSET_REV}`).catch(() => {});
        }
        return loadImg(`${baseUrl}/${filename}${ASSET_REV}`).then(image => ({
          image,
          layer,
          slot: idx % perSheet,
          frame: clamped,
          name: layerName,
          roomStyled: layerName === 'rooms',
        }));
      }

      function warmLayerSheets(layerName) {
        for (const view of views) {
          const layer = view.run.layers?.[layerName];
          if (!layer) continue;
          for (const filename of layer.sheets) {
            loadImg(`${baseUrl}/${filename}${ASSET_REV}`).catch(() => {});
          }
        }
      }

      function drawPipRgbFrame(view, sheet, frameIdx, label) {
        if (!view.pipCtx || !view.pipCanvas || !sheet?.img) return;
        const idx = Math.max(0, Math.min(sheet.frames - 1, frameIdx));
        const sx = (idx % sheet.cols) * sheet.w;
        const sy = Math.floor(idx / sheet.cols) * sheet.h;
        view.pipCtx.drawImage(sheet.img, sx, sy, sheet.w, sheet.h, 0, 0, view.pipCanvas.width, view.pipCanvas.height);
        if (view.pipTag) view.pipTag.textContent = label;
      }

      const project = point => elevation
        ? elevation.camera.project(point[0], point[1], 0.16 * episode.ppm)
        : point;

      function drawCallout(ctx, pt, text, fill, stroke, placement = 'top-left') {
        const [px, py] = project(pt);
        ctx.save();
        ctx.scale(2, 2);

        ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
        const padX = 8;
        const tw = ctx.measureText(text).width;
        const boxW = tw + padX * 2;
        const boxH = 21;
        const margin = 12;
        const bx = placement === 'top-right'
          ? Math.max(margin, episode.width - boxW - margin)
          : margin;
        const by = margin;

        // Clean elbow leader line from map point to outer margin badge
        const attachX = placement === 'top-right' ? bx : bx + boxW;
        const attachY = by + boxH / 2;
        const kneeX = placement === 'top-right'
          ? Math.min(attachX - 10, Math.max(px + 12, (px + attachX) * 0.5))
          : Math.max(attachX + 10, Math.min(px - 12, (px + attachX) * 0.5));
        const kneeY = attachY;

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // Subtle light halo so the leader line stays crisp over walls & rooms
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(attachX, attachY);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.lineWidth = 3.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(attachX, attachY);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        // Compact anchor dot on the map point
        ctx.beginPath();
        ctx.arc(px, py, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = stroke;
        ctx.stroke();

        // Outer margin pill badge (never covers the floorplan)
        ctx.fillStyle = 'rgba(16, 36, 33, 0.92)';
        ctx.beginPath();
        ctx.roundRect(bx, by, boxW, boxH, 4);
        ctx.fill();
        ctx.strokeStyle = fill;
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5);
        ctx.restore();
      }

      function pipLabelFor(view, frame) {
        if (!view.run.success && frame >= stopStep) return 'RGB · Premature stop (0.006 m²)';
        if (!view.run.success && frame >= triggerStep) return 'RGB · False sink trigger (Step 51)';
        if (view.run.success && frame >= confirmStep) return 'RGB · Confirmed 0.184 m² (0.85)';
        if (view.run.success && frame >= triggerStep && frame < stopStep) return 'RGB · Inspect 0.006 m² (0.16)';
        if (view.run.success && frame >= stopStep) return `RGB · Rejected · Step ${frame + 1}`;
        return `RGB · Step ${frame + 1}`;
      }

      async function renderStep(step) {
        currentStep = Math.max(0, Math.min(maxSteps - 1, step));
        slider.value = String(currentStep);
        stepOut.textContent = `Step ${currentStep + 1} / ${maxSteps}`;

        for (const btn of jumpBtns) {
          btn.classList.toggle('is-active', Number(btn.dataset.verJump) === currentStep);
        }

        for (let i = 0; i < views.length; i++) {
          const view = views[i];
          const frame = Math.min(currentStep, view.run.poses.length - 1);
          drawPipRgbFrame(view, rgbSheets[view.index], frame, pipLabelFor(view, frame));
        }

        const version = ++renderVersion;
        const layerName = activeLayer;
        const tiles = await Promise.all(
          views.map(view => tileFor(view, Math.min(currentStep, view.run.poses.length - 1), layerName))
        );
        if (version !== renderVersion) return;

        for (let i = 0; i < views.length; i++) {
          const view = views[i];
          const tile = tiles[i];
          const frame = tile.frame;
          drawMap(view, tile, episode, {elevation});
          view.progress.classList.remove('is-premature');
          if (!view.run.success && frame >= stopStep) {
            view.progress.textContent = 'Premature stop';
            view.progress.classList.add('is-premature');
            drawCallout(view.ctx, view.run.poses.at(-1), 'Premature stop (0.006 m²)', '#f5ab85', '#102421', 'top-left');
          } else if (!view.run.success && frame >= triggerStep) {
            view.progress.textContent = 'Locking onto edge';
            drawCallout(view.ctx, data.inspection, 'False trigger · 0.006 m²', '#f5ab85', '#102421', 'top-left');
          } else if (view.run.success) {
            if (frame >= triggerStep && frame < stopStep) {
              view.progress.textContent = 'Active inspection';
              drawCallout(view.ctx, data.inspection, 'Inspect · 0.006 m² (<0.60)', '#ffc09d', '#102421', 'top-right');
            } else if (frame >= stopStep && frame < confirmStep) {
              view.progress.textContent = 'Rejected · exploring';
              drawCallout(view.ctx, data.inspection, 'Rejected edge (0.006 m²)', '#ffc09d', '#102421', 'top-right');
            } else if (frame >= confirmStep) {
              view.progress.textContent = 'Confirmed sink';
              drawCallout(view.ctx, data.inspection, 'Rejected edge (0.006 m²)', '#ffc09d', '#102421', 'top-right');
              drawCallout(view.ctx, view.run.poses.at(-1), 'Confirmed · 0.184 m²', '#8be6c0', '#102421', 'top-left');
            }
          }
        }
      }

      function stopAnim() {
        playing = false;
        if (timer) { clearTimeout(timer); timer = null; }
        playBtn.textContent = 'Play';
      }

      const STEP_MS = 75;
      const KEY_STEP_DWELL_MS = new Map([
        [triggerStep, 1400], // Pause on Step 51 false countertop-edge trigger
        [stopStep, 1500],    // Pause on Step 60 ablation premature stop / ProNav rejection
      ]);

      function scheduleNextFrame() {
        if (!playing) return;
        const delay = KEY_STEP_DWELL_MS.get(currentStep) ?? STEP_MS;
        timer = setTimeout(async () => {
          timer = null;
          if (!playing || currentStep >= maxSteps - 1) { stopAnim(); return; }
          await renderStep(currentStep + 1);
          if (!playing || currentStep >= maxSteps - 1) { stopAnim(); return; }
          scheduleNextFrame();
        }, delay);
      }

      playBtn.addEventListener('click', () => {
        if (playing) { stopAnim(); return; }
        if (currentStep >= maxSteps - 1) renderStep(0);
        playing = true;
        playBtn.textContent = 'Pause';
        scheduleNextFrame();
      });

      slider.addEventListener('input', () => { stopAnim(); renderStep(Number(slider.value)); });
      for (const btn of jumpBtns) {
        btn.addEventListener('click', () => { stopAnim(); renderStep(Number(btn.dataset.verJump)); });
      }
      for (const btn of layerBtns) {
        btn.addEventListener('click', () => {
          const nextLayer = btn.dataset.verLayer;
          if (!nextLayer || nextLayer === activeLayer) return;
          activeLayer = nextLayer;
          for (const b of layerBtns) {
            const active = b.dataset.verLayer === activeLayer;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', String(active));
          }
          warmLayerSheets(activeLayer);
          renderStep(currentStep);
        });
      }

      await renderStep(confirmStep);
      warmLayerSheets(activeLayer);
    } catch (err) {
      console.error('Verification replay error:', err);
      host.innerHTML = '';
    }
  }

  const hosts = document.querySelectorAll('[data-verification-replay]');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        io.unobserve(entry.target);
        setupVerificationReplay(entry.target);
      }
    }, {rootMargin: '300px'});
    hosts.forEach(host => io.observe(host));
  } else {
    hosts.forEach(host => setupVerificationReplay(host));
  }
})();
