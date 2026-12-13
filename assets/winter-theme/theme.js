'use strict';

// Presentation only: never writes game, skin, profile or accent settings.
(() => {
  const storageKey = 'xLauncherSeasonalTheme', legacyKey = 'xLauncherWinterTheme';
  const automaticKey = 'xLauncherAutomaticSeason';
  const root = document.documentElement;
  const themes = [
    ['normal', 'Original', 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'],
    ['summer', 'Summer', 'M3 17h18M5 21h14M6 13a6 6 0 0 1 12 0M12 2v2M3 6l2 2M21 6l-2 2'],
    ['autumn', 'Autumn', 'M20 3C9 2 3 7 4 14c1 7 11 9 14 1 2-5 2-12 2-12ZM4 21 16 8M8 17l-1-6M12 13l5 1'],
    ['spring', 'Spring', 'M12 22V10M12 16C4 17 2 12 3 7c6 0 9 3 9 9ZM12 11c0-6 4-9 9-9 1 6-2 10-9 9Z'],
    ['winter', 'Winter', 'M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3M3 11l5-1-1-5M17 19l-1-5 5-1'],
    ['christmas', 'Christmas', 'm12 2 5 6h-3l5 6h-4l6 6H3l6-6H5l5-6H7ZM12 20v3']
  ];
  const normalize = value => themes.some(theme => theme[0] === value) ? value : 'normal';
  function readTheme() {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved !== null ? normalize(saved) : localStorage.getItem(legacyKey) === 'true' ? 'winter' : 'normal';
    } catch { return 'normal'; }
  }
  function readAutomatic() {
    try { return localStorage.getItem(automaticKey) === 'true'; } catch { return false; }
  }
  function seasonalTheme(date = new Date()) {
    const month = Number(new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Europe/Zurich' }).format(date));
    if (month === 12) return 'christmas';
    if (month <= 2) return 'winter';
    if (month <= 5) return 'spring';
    if (month <= 8) return 'summer';
    return 'autumn';
  }
  let manualTheme = readTheme(), automatic = readAutomatic();
  let selected = automatic ? seasonalTheme() : manualTheme;
  function applyRoot() {
    root.dataset.launcherTheme = selected;
    root.classList.toggle('seasonal-theme', selected !== 'normal');
    root.classList.toggle('winter-theme', ['winter', 'christmas'].includes(selected));
  }
  applyRoot(); // Restore before first paint, including the old winter preference.
  document.addEventListener('DOMContentLoaded', () => {
    const picker = document.getElementById('theme-picker'), automaticToggle = document.getElementById('seasonal-auto-toggle');
    const options = document.getElementById('theme-options'), canvas = document.getElementById('winter-snow');
    const context = canvas.getContext('2d', { alpha: true }), launchButton = document.getElementById('launch-btn');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const constrained = (navigator.hardwareConcurrency || 4) <= 4 || (navigator.deviceMemory || 8) <= 4;
    let particles = [], width = 1, height = 1, frame = null, lastTime = null, growth = 0;
    let focused = document.hasFocus(), disposed = false, slowFrames = 0, adaptiveLimit = constrained ? 24 : 56;
    let seasonTimer = null;
    const buttons = themes.map(([id, name, icon]) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'theme-option';
      button.dataset.theme = id;
      button.setAttribute('aria-label', name);
      // Icons and names are fixed local constants.
      button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon}"/></svg><span>${name}</span>`;
      button.addEventListener('click', () => select(id)); options.appendChild(button);
      return button;
    });
    function updateButtons() {
      automaticToggle.checked = automatic;
      automaticToggle.closest?.('.setting-toggle')?.classList.toggle('is-checked', automatic);
      buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.theme === selected)));
      const colorControls = document.getElementById('theme-color-controls');
      const colorHint = document.getElementById('theme-color-hint');
      const colorSettings = document.getElementById('theme-color-settings');
      if (colorControls) colorControls.disabled = selected !== 'normal';
      if (colorHint) colorHint.hidden = selected === 'normal';
      if (colorSettings) colorSettings.hidden = selected !== 'normal';
    }
    picker.addEventListener('keydown', event => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
      const index = buttons.indexOf(document.activeElement);
      if (index < 0) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : event.key === 'ArrowRight' ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
      buttons[next].focus();
    });
    function refreshSeason() {
      clearTimeout(seasonTimer);
      seasonTimer = null;
      const next = automatic ? seasonalTheme() : manualTheme;
      if (next !== selected) { stop(); selected = next; growth = 0; applyRoot(); }
      sync();
      // No date polling when disabled or hidden; focus/visibility also refresh the date.
      if (automatic && !document.hidden && !disposed) seasonTimer = window.setTimeout(refreshSeason, 3600000 - (Date.now() % 3600000));
    }
    automaticToggle.addEventListener('change', () => {
      automatic = automaticToggle.checked;
      try { localStorage.setItem(automaticKey, String(automatic)); } catch { /* Session fallback. */ }
      refreshSeason();
    });
    function canAnimate() {
      const state = launchButton?.dataset.minecraftState;
      return !disposed && context && selected !== 'normal' && !document.hidden && focused
        && !reducedMotion.matches && !root.classList.contains('low-performance-mode')
        && !root.classList.contains('modrinth-active')
        && state !== 'launching' && state !== 'running';
    }
    function resize() {
      width = Math.max(1, window.innerWidth); height = Math.max(1, window.innerHeight);
      const scale = Math.min(1, 1280 / width, 800 / height);
      canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      const limit = selected === 'autumn' ? 20 : selected === 'summer' ? 12 : adaptiveLimit;
      const count = Math.min(limit, adaptiveLimit, Math.max(12, Math.round(width * height / 24000)));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * width, y: Math.random() * height,
        radius: .7 + Math.random() * 1.7, speed: 14 + Math.random() * 24,
        drift: -5 + Math.random() * 10, phase: Math.random() * Math.PI * 2,
        color: ['#efb34f', '#d16b3c', '#d2a44b', '#b8543d'][Math.floor(Math.random() * 4)]
      }));
    }
    function stop() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null; lastTime = null; context?.clearRect(0, 0, width, height);
    }
    function leaf(x, y, radius, angle, color) {
      context.save(); context.translate(x, y); context.rotate(angle); context.fillStyle = color;
      context.beginPath(); context.ellipse(0, 0, radius, radius * .44, 0, 0, Math.PI * 2);
      context.fill(); context.restore();
    }
    function spring(delta) {
      growth = Math.min(1, growth + delta / 45);
      const scale = Math.max(width / 1600, height / 1000);
      const offsetX = (width - 1600 * scale) / 2, offsetY = height - 1000 * scale;
      for (const [treeX, treeY, size] of [[140, 945, .9], [1470, 950, 1.05]]) {
        for (let i = 0; i < 28; i++) {
          const angle = i * 2.39996;
          const radius = Math.sqrt((i + 1) / 28) * 107;
          const x = treeX + Math.cos(angle) * radius * size;
          const y = treeY + (-278 + Math.sin(angle) * radius * .85) * size;
          const progress = Math.max(.15, Math.min(1, growth * 1.5 - (i % 7) * .045));
          leaf(offsetX + x * scale, offsetY + y * scale, (7 + i % 5) * scale * progress,
            angle * .3, i % 6 === 0 ? '#e2bec7' : i % 2 ? '#aace94' : '#c7dda7');
        }
      }
    }
    function draw(time) {
      frame = null;
      if (!canAnimate()) { stop(); return; }
      const elapsed = lastTime === null ? 50 : time - lastTime;
      if (elapsed >= 50) {
        slowFrames = elapsed > 100 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
        if (slowFrames >= 8 && particles.length > 12) {
          adaptiveLimit = Math.max(12, Math.floor(particles.length * .7)); particles.length = adaptiveLimit; slowFrames = 0;
        }
        const delta = Math.min(elapsed, 100) / 1000; lastTime = time;
        context.clearRect(0, 0, width, height);
        if (selected === 'spring') spring(delta);
        else {
          context.fillStyle = selected === 'summer' ? 'rgba(255,218,157,.65)' : 'rgba(222,245,255,.62)'; context.beginPath();
          for (const particle of particles) {
            particle.phase += delta * .6;
            particle.x += (particle.drift + Math.sin(particle.phase) * 7) * delta;
            particle.y += (selected === 'summer' ? -particle.speed * .2 : particle.speed) * delta;
            if (particle.y > height + 12) { particle.y = -12; particle.x = Math.random() * width; }
            if (particle.y < -14) particle.y = height + 10;
            if (particle.x > width + 12) particle.x = -12;
            else if (particle.x < -12) particle.x = width + 12;
            if (selected === 'autumn') leaf(particle.x, particle.y, particle.radius * 3.8, particle.phase * 2, particle.color);
            else { context.moveTo(particle.x + particle.radius, particle.y); context.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2); }
          }
          if (selected !== 'autumn') context.fill();
        }
      }
      frame = window.requestAnimationFrame(draw);
    }
    function sync() {
      updateButtons();
      if (!canAnimate()) {
        stop();
        // Keep a mature, still tree when motion is disabled or the game is running.
        if (context && selected === 'spring' && !document.hidden && !disposed) {
          resize();
          const previousGrowth = growth;
          growth = 1; spring(0); growth = previousGrowth;
        }
        return;
      }
      if (frame === null) { resize(); frame = window.requestAnimationFrame(draw); }
    }
    function select(id) {
      if (normalize(id) === selected && !automatic) return;
      const apply = () => {
        stop(); automatic = false; manualTheme = normalize(id); selected = manualTheme; growth = 0; applyRoot();
        try { localStorage.setItem(storageKey, manualTheme); localStorage.setItem(automaticKey, 'false'); } catch { /* Session fallback. */ }
        refreshSeason();
      };
      if (!document.hidden && !reducedMotion.matches && typeof document.startViewTransition === 'function') document.startViewTransition(apply);
      else apply();
    }
    const onFocus = () => { focused = true; refreshSeason(); }, onBlur = () => { focused = false; sync(); };
    const onResize = () => { if (canAnimate()) resize(); };
    const onStorage = event => {
      if (![storageKey, legacyKey, automaticKey, null].includes(event.key)) return;
      manualTheme = readTheme(); automatic = readAutomatic(); refreshSeason();
    };
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    if (launchButton) observer.observe(launchButton, { attributes: true, attributeFilter: ['data-minecraft-state'] });
    document.addEventListener('visibilitychange', refreshSeason);
    window.addEventListener('focus', onFocus); window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize); window.addEventListener('storage', onStorage);
    reducedMotion.addEventListener('change', sync);
    window.addEventListener('pagehide', event => {
      stop(); clearTimeout(seasonTimer); if (event.persisted) return;
      disposed = true; observer.disconnect();
      document.removeEventListener('visibilitychange', refreshSeason);
      window.removeEventListener('focus', onFocus); window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize); window.removeEventListener('storage', onStorage);
      reducedMotion.removeEventListener('change', sync);
    });
    window.addEventListener('pageshow', refreshSeason); refreshSeason();
  }, { once: true });
})();
