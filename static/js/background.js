(() => {
  const canvas = document.getElementById('bg');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  let w, h, t = 0, mx = 0, my = 0;

  // 3D points on a sphere
  const pts = Array.from({ length: 110 }, () => {
    const u = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    return { x: s * Math.cos(a), y: u, z: s * Math.sin(a), c: Math.random() < 0.5 ? '124,92,255' : '34,211,238' };
  });

  const resize = () => { w = canvas.width = innerWidth; h = canvas.height = innerHeight; };
  addEventListener('resize', resize);
  resize();
  addEventListener('mousemove', e => { mx = e.clientX / w - 0.5; my = e.clientY / h - 0.5; });

  function draw() {
    t += 0.0025;
    ctx.clearRect(0, 0, w, h);
    const R = Math.min(w, h) * 0.42;
    const cx = w / 2 + mx * 60, cy = h / 2 + my * 40;
    const cosT = Math.cos(t), sinT = Math.sin(t), cosU = Math.cos(t * 0.6), sinU = Math.sin(t * 0.6);

    const P = pts.map(p => {
      const x = p.x * cosT + p.z * sinT;
      const z0 = -p.x * sinT + p.z * cosT;
      const y = p.y * cosU - z0 * sinU;
      const z = p.y * sinU + z0 * cosU;
      const d = 1 / (1.8 - z * 0.55);           // perspective scale
      return { sx: cx + x * R * d, sy: cy + y * R * d, d, z, c: p.c };
    });

    for (let i = 0; i < P.length; i++) {
      for (let j = i + 1; j < P.length; j++) {
        const a = P[i], b = P[j];
        const dist = Math.hypot(a.sx - b.sx, a.sy - b.sy);
        if (dist < 90) {
          ctx.strokeStyle = `rgba(124,92,255,${0.25 * (1 - dist / 90)})`;
          ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
        }
      }
    }
    for (const p of P) {
      ctx.fillStyle = `rgba(${p.c},${0.35 + 0.5 * (p.z + 1) / 2})`;
      ctx.beginPath(); ctx.arc(p.sx, p.sy, 1.6 * p.d + 0.6, 0, Math.PI * 2); ctx.fill();
    }
    requestAnimationFrame(draw);
  }
  draw();

  // 3D tilt for every element with the .tilt class
  let last = null;
  document.addEventListener('mousemove', e => {
    const el = e.target.closest ? e.target.closest('.tilt') : null;
    if (last && last !== el) {
      last.style.setProperty('--rx', '0deg');
      last.style.setProperty('--ry', '0deg');
    }
    if (!el) { last = null; return; }
    const r = el.getBoundingClientRect();
    el.style.setProperty('--ry', ((e.clientX - r.left) / r.width - 0.5) * 12 + 'deg');
    el.style.setProperty('--rx', (0.5 - (e.clientY - r.top) / r.height) * 12 + 'deg');
    last = el;
  });
})();