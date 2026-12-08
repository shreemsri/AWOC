/* ------------------------------------------------------------------
   AWoC 2027 — screen channels
   What the computer's screen shows for each section. Each channel draws
   into the screen rectangle (x, y, w, h); k = ms since it came on.
   ------------------------------------------------------------------ */
(function () {
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const shade = (c, k) => c.map(v => Math.max(0, Math.min(255, v * k)));
  const ease = t => (t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const MONO = 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace';
  const SERIF = '"Instrument Serif", Georgia, serif';

  // the organising chapters' logos, shown on the Partners screen
  const ORG_LOGOS = ['assets/org-acm.jpg', 'assets/org-acmw.jpg'].map(src => { const im = new Image(); im.src = src; return im; });
  const BARS = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0'];
  const GREEN = '#7cffa0', GOLD = '#f2c27e', DIM = 'rgba(160,255,190,.55)';
  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  const SCRIPT = ['$ git clone awoc/app', '$ git checkout -b fix', '$ git commit -m "docs"', '$ git push origin fix', '✓ PR merged · +10 pts'];
  const CH = {
    term(c, x, y, w, h, k, now) {
      bg(c, x, y, w, h, '#07130d');
      const pad = w * .08, fs = Math.max(5, w / 17), lh = fs * 1.45;
      c.fillStyle = 'rgba(124,255,160,.14)'; c.fillRect(x, y, w, lh * .95);
      c.font = `${fs * .82}px ${MONO}`; c.fillStyle = DIM; c.textBaseline = 'middle';
      c.fillText('awoc@winter: ~', x + pad, y + lh * .48);
      c.font = `${fs}px ${MONO}`;
      const total = SCRIPT.reduce((a, l) => a + l.length + 8, 0);
      const chars = Math.floor(k / 55) % (total + 40);
      let left = chars, yy = y + lh * 1.6, last = null;
      for (const line of SCRIPT) {
        if (left <= 0) break;
        const s = line.slice(0, Math.min(line.length, left));
        c.fillStyle = line.startsWith('✓') ? '#ffe27a' : GREEN; c.fillText(s, x + pad, yy);
        last = { x: x + pad + c.measureText(s).width, y: yy }; left -= line.length + 8; yy += lh;
      }
      if (!last) last = { x: x + pad, y: yy };
      blink(c, now) && (c.fillStyle = GREEN, c.fillRect(last.x + 2, last.y - fs * .45, fs * .55, fs * .9));
      const cols = 12, cs = (w - pad * 2) / cols, lit = Math.floor(chars / 9);
      for (let i = 0; i < cols; i++) {
        c.fillStyle = i < lit % (cols + 4) ? ['#1f6f3a', '#2ea44f', '#56d364'][i % 3] : 'rgba(124,255,160,.10)';
        c.fillRect(x + pad + i * cs, y + h - cs - pad * .6, cs * .78, cs * .78);
      }
    },
    cal(c, x, y, w, h, k, now) {             // About: February filling up
      bg(c, x, y, w, h, '#0a1226');
      const pad = w * .09, fs = w / 13;
      c.textBaseline = 'middle'; c.font = `${fs}px ${MONO}`; c.fillStyle = GOLD;
      c.fillText('FEB 2027', x + pad, y + pad + fs * .4);
      c.fillStyle = 'rgba(255,255,255,.5)'; c.textAlign = 'right';
      const day = Math.min(28, Math.floor(k / 140) % 36);
      c.fillText(`day ${String(Math.max(1, day)).padStart(2, '0')}`, x + w - pad, y + pad + fs * .4); c.textAlign = 'left';
      const gx = x + pad, gy = y + pad + fs * 1.4, gw = w - pad * 2, gh = h - (gy - y) - pad * .8;
      const cw = gw / 7, chh = gh / 4;
      for (let i = 0; i < 28; i++) {
        const cx = gx + (i % 7) * cw, cy = gy + Math.floor(i / 7) * chh;
        const on = i < day;
        c.fillStyle = on ? ['#1f6f3a', '#2ea44f', '#56d364', '#2ea44f'][i % 4] : 'rgba(255,255,255,.07)';
        rr(c, cx + cw * .1, cy + chh * .1, cw * .8, chh * .8, cw * .12); c.fill();
        if (i === day - 1) { c.strokeStyle = GOLD; c.lineWidth = Math.max(1, w / 120); c.stroke(); }
      }
    },
    tracks(c, x, y, w, h, k) {               // Orgs: the GSoC program, and a slot for a sponsor track
      bg(c, x, y, w, h, '#0a1226');
      const side = Math.floor(k / 1300) % 2;
      [[0, 'G', 'GSoC ORGS', 'rgba(242,194,126,'], [1, '+', 'SPONSOR', 'rgba(143,182,255,']].forEach(([i, L, lab, col]) => {
        const hx = x + i * w / 2, act = side === i;
        c.fillStyle = col + (act ? '.22)' : '.05)'); c.fillRect(hx, y, w / 2, h);
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.font = `${h * .46}px ${SERIF}`; c.fillStyle = act ? '#fff' : 'rgba(255,255,255,.35)';
        c.fillText(L, hx + w / 4, y + h * .44);
        c.font = `${w / 15}px ${MONO}`; c.fillStyle = act ? col + '1)' : 'rgba(255,255,255,.3)';
        c.fillText(lab, hx + w / 4, y + h * .8);
      });
      c.fillStyle = 'rgba(255,255,255,.25)'; c.fillRect(x + w / 2 - .5, y + h * .12, 1, h * .76);
      c.textAlign = 'left';
    },
    pipe(c, x, y, w, h, k) {                 // How it works: a PR travelling the pipeline
      bg(c, x, y, w, h, '#07130d');
      const names = ['REGISTER', 'PICK ISSUE', 'OPEN PR', 'SCORED ✓', 'LEADERBOARD'];
      const pos = (k / 1100) % 5.6, idx = Math.min(4, Math.floor(pos));
      const pad = w * .12, cy = y + h * .42, step = (w - pad * 2) / 4;
      c.strokeStyle = 'rgba(124,255,160,.25)'; c.lineWidth = Math.max(1, w / 90);
      c.beginPath(); c.moveTo(x + pad, cy); c.lineTo(x + w - pad, cy); c.stroke();
      c.strokeStyle = GREEN; c.beginPath(); c.moveTo(x + pad, cy); c.lineTo(x + pad + Math.min(4, pos) * step, cy); c.stroke();
      for (let i = 0; i < 5; i++) {
        const nx = x + pad + i * step, on = pos >= i;
        c.fillStyle = on ? GREEN : '#0f2a1b'; c.strokeStyle = GREEN;
        c.beginPath(); c.arc(nx, cy, w * .035, 0, 6.3); c.fill(); c.stroke();
      }
      const px = x + pad + Math.min(4, pos) * step;
      c.fillStyle = 'rgba(124,255,160,.3)'; c.beginPath(); c.arc(px, cy, w * .07, 0, 6.3); c.fill();
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `${w / 12}px ${MONO}`; c.fillStyle = idx === 4 ? '#ffe27a' : GREEN;
      c.fillText(names[idx], x + w / 2, y + h * .72);
      c.font = `${w / 18}px ${MONO}`; c.fillStyle = DIM; c.fillText(`step ${idx + 1}/5`, x + w / 2, y + h * .16);
      c.textAlign = 'left';
    },
    score(c, x, y, w, h, k) {                // Scoring: the worked examples ticking up
      bg(c, x, y, w, h, '#0a1226');
      const ex = [[2, 'TYPO · 2 LINES'], [11, 'DOCS · 120 LINES'], [18, 'BUG FIX · 80 LINES'], [38, 'FEATURE · HARD']], i = Math.floor(k / 1200) % ex.length;
      const f = clamp((k % 1200) / 500, 0, 1), v = Math.round(ex[i][0] * ease(f));
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `${h * .48}px ${SERIF}`; c.fillStyle = GOLD; c.fillText(`+${v}`, x + w / 2, y + h * .42);
      c.font = `${w / 15}px ${MONO}`; c.fillStyle = 'rgba(255,255,255,.55)';
      c.fillText(ex[i][1], x + w / 2, y + h * .14);
      const bw = w * .72, bx = x + (w - bw) / 2, by = y + h * .76;
      c.fillStyle = 'rgba(255,255,255,.1)'; rr(c, bx, by, bw, h * .07, h * .035); c.fill();
      c.fillStyle = GOLD; rr(c, bx, by, Math.max(h * .07, bw * (v / 38)), h * .07, h * .035); c.fill();
      c.textAlign = 'left';
    },
    call(c, x, y, w, h, k, now) {            // Mentorship: a live call
      bg(c, x, y, w, h, '#0c1328');
      const pad = w * .06, tw = (w - pad * 3) / 2, th = h * .58, ty = y + h * .16;
      const speaker = Math.floor(k / 1500) % 2;
      [['#8fb6ff', '#2b4a8a', 'GUEST'], ['#7cffa0', '#1d5a38', 'MENTOR']].forEach(([fg, bgc, lab], i) => {
        const tx = x + pad + i * (tw + pad);
        c.fillStyle = bgc; rr(c, tx, ty, tw, th, w * .03); c.fill();
        if (i === speaker) { c.strokeStyle = fg; c.lineWidth = Math.max(1.2, w / 70); rr(c, tx, ty, tw, th, w * .03); c.stroke(); }
        const hx = tx + tw / 2, hy = ty + th * .4, r = tw * .17;
        c.fillStyle = fg; c.beginPath(); c.arc(hx, hy, r, 0, 6.3); c.fill();
        c.beginPath(); c.ellipse(hx, ty + th * .98, r * 2, r * 1.3, 0, Math.PI, 0); c.fill();
        if (i === speaker) {                // speaking ripple
          const p = (now % 900) / 900; c.strokeStyle = `rgba(255,255,255,${.6 * (1 - p)})`; c.lineWidth = 1;
          c.beginPath(); c.arc(hx, hy, r * (1.2 + p * .8), 0, 6.3); c.stroke();
        }
        c.font = `${w / 22}px ${MONO}`; c.fillStyle = 'rgba(255,255,255,.75)'; c.textBaseline = 'middle';
        c.fillText(lab, tx + tw * .06, ty + th * .1);
      });
      c.font = `${w / 18}px ${MONO}`; c.textBaseline = 'middle';
      if (blink(c, now)) { c.fillStyle = '#ff5a5a'; c.beginPath(); c.arc(x + pad + w * .02, y + h * .08, w * .02, 0, 6.3); c.fill(); }
      c.fillStyle = 'rgba(255,255,255,.8)'; c.fillText('LIVE · week ' + (Math.floor(k / 3000) % 4 + 1), x + pad + w * .06, y + h * .085);
      const bx = x + w / 2, byy = y + h * .87;
      [['rgba(255,255,255,.25)', -1], ['rgba(255,255,255,.25)', 0], ['#ff5a5a', 1]].forEach(([col, o]) => {
        c.fillStyle = col; c.beginPath(); c.arc(bx + o * w * .1, byy, w * .032, 0, 6.3); c.fill();
      });
    },
    timer(c, x, y, w, h, k) {                // Hackathon: 3-hour countdown, fast-forwarded
      bg(c, x, y, w, h, '#120d07');
      const total = 3 * 3600, left = Math.max(0, total - Math.floor(k * 1.6) % (total + 400));
      const hh = Math.floor(left / 3600), mm = Math.floor(left % 3600 / 60), ss = left % 60;
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = `${w / 17}px ${MONO}`; c.fillStyle = 'rgba(255,226,122,.6)'; c.fillText('MINI HACKATHON', x + w / 2, y + h * .17);
      c.font = `${w / 6.2}px ${MONO}`; c.fillStyle = left ? '#ffe27a' : GREEN;
      c.fillText(left ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : 'DEMO!', x + w / 2, y + h * .48);
      const bw = w * .74, bx = x + (w - bw) / 2, by = y + h * .74;
      c.fillStyle = 'rgba(255,255,255,.1)'; c.fillRect(bx, by, bw, h * .05);
      c.fillStyle = '#ffe27a'; c.fillRect(bx, by, bw * (1 - left / total), h * .05);
      c.textAlign = 'left';
    },
    prog(c, x, y, w, h, k) {                 // Timeline: phases loading
      bg(c, x, y, w, h, '#07130d');
      const ph = ['groundwork', 'launch', 'registration', 'onboarding', 'coding', 'evaluation', 'closing'];
      const f = (k / 7000) % 1.15, pc = Math.min(1, f), i = Math.min(6, Math.floor(pc * 7));
      const pad = w * .1;
      c.textBaseline = 'middle'; c.font = `${w / 16}px ${MONO}`; c.fillStyle = DIM;
      c.fillText('$ awoc --timeline', x + pad, y + h * .17);
      c.font = `${w / 11}px ${MONO}`; c.fillStyle = GREEN; c.fillText(`${i}. ${ph[i]}`, x + pad, y + h * .42);
      const bw = w - pad * 2, by = y + h * .62, seg = bw / 7;
      for (let s = 0; s < 7; s++) {
        c.fillStyle = s < i ? GREEN : s === i ? 'rgba(124,255,160,.55)' : 'rgba(124,255,160,.12)';
        c.fillRect(x + pad + s * seg + 1, by, seg - 3, h * .1);
      }
      c.font = `${w / 16}px ${MONO}`; c.fillStyle = 'rgba(255,255,255,.55)'; c.textAlign = 'right';
      c.fillText(`${Math.round(pc * 100)}%`, x + w - pad, y + h * .84); c.textAlign = 'left';
    },
    bars(c, x, y, w, h, k) {                 // Partners: the organising chapters' logos, one at a time, CRT on/off
      if (k === undefined) {                             // the computer's power-on flash keeps its test bars
        const bw = w / BARS.length;
        BARS.forEach((col, i) => { c.fillStyle = col; c.fillRect(x + i * bw, y, bw + 1, h); });
        return;
      }
      bg(c, x, y, w, h, '#05070c');
      const ready = ORG_LOGOS.filter(im => im.complete && im.naturalWidth);
      if (!ready.length) return;                         // logos still loading: dark tube
      const ON = 450, SHOW = 2800, OFF = 420, DARK = 300, P = ON + SHOW + OFF + DARK;
      const t = k % P, im = ready[Math.floor(k / P) % ready.length];
      const LINE = .012;                                 // height of the thin "scan line" stage
      let sx = 1, sy = 1, glow = 0;
      if (t < ON) {                                      // turn on: dot -> line -> full picture
        const u = t / ON;
        if (u < .35) { sx = ease(u / .35); sy = LINE; glow = 1; }
        else { const v = (u - .35) / .65; sy = LINE + (1 - LINE) * ease(v); glow = 1 - v; }
      } else if (t < ON + SHOW) {
        // steady picture
      } else if (t < ON + SHOW + OFF) {                  // turn off: picture -> line -> dot
        const u = (t - ON - SHOW) / OFF;
        if (u < .6) { const v = u / .6; sy = 1 - (1 - LINE) * ease(v); glow = v; }
        else { sy = LINE; sx = 1 - ease((u - .6) / .4); glow = 1; }
      } else return;                                     // dark gap before the next logo
      const cx = x + w / 2, cy = y + h / 2;
      c.save();
      c.translate(cx, cy); c.scale(Math.max(sx, .004), sy); c.translate(-cx, -cy);
      c.fillStyle = '#fff'; c.fillRect(x, y, w, h);
      const pad = Math.min(w, h) * .12;
      const s = Math.min((w - 2 * pad) / im.naturalWidth, (h - 2 * pad) / im.naturalHeight);
      const iw = im.naturalWidth * s, ih = im.naturalHeight * s;
      c.drawImage(im, cx - iw / 2, cy - ih / 2, iw, ih);
      if (glow > 0) { c.fillStyle = `rgba(255,255,255,${glow})`; c.fillRect(x, y, w, h); }
      c.restore();
      if (sy <= LINE + .001) {                           // soft bloom around the bright line / dot
        const r = w * .5 * Math.max(sx, .02);
        const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(0, 'rgba(200,225,255,.55)'); g.addColorStop(1, 'rgba(200,225,255,0)');
        c.save(); c.translate(cx, cy); c.scale(1, .18); c.translate(-cx, -cy);
        c.fillStyle = g; c.fillRect(cx - r, cy - r, r * 2, r * 2);
        c.restore();
      }
    },
    ask(c, x, y, w, h, k, now) {             // FAQ: a blinking question
      bg(c, x, y, w, h, '#0a1226');
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.globalAlpha = .65 + .35 * Math.sin(now / 400);
      c.font = `${h * .55}px ${SERIF}`; c.fillStyle = GOLD; c.fillText('?', x + w / 2, y + h * .4);
      c.globalAlpha = 1; c.textAlign = 'left';
      const q = '> ask anything', n = Math.floor(k / 80) % (q.length + 20), s = q.slice(0, n);
      c.font = `${w / 14}px ${MONO}`; c.fillStyle = GREEN;
      const tw = c.measureText(q).width, tx = x + (w - tw) / 2;
      c.fillText(s, tx, y + h * .8);
      if (blink(c, now)) c.fillRect(tx + c.measureText(s).width + 2, y + h * .8 - w / 30, w / 26, w / 15);
    },
    power(c, x, y, w, h, k, now) {           // Footer: the power symbol, breathing
      bg(c, x, y, w, h, '#060a16');
      const cx = x + w / 2, cy = y + h * .42, r = h * .2, pulse = .55 + .45 * Math.sin(now / 700);
      c.shadowColor = `rgba(143,182,255,${pulse})`; c.shadowBlur = w * .08;
      c.strokeStyle = `rgba(200,220,255,${.6 + pulse * .4})`; c.lineWidth = Math.max(2, w / 32); c.lineCap = 'round';
      c.beginPath(); c.arc(cx, cy, r, -Math.PI / 2 + .75, -Math.PI / 2 - .75 + Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(cx, cy - r * 1.25); c.lineTo(cx, cy - r * .1); c.stroke();
      c.shadowBlur = 0; c.lineCap = 'butt';
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = `${w / 14}px ${MONO}`; c.fillStyle = 'rgba(200,220,255,.8)';
      c.fillText('see you in feb', cx, y + h * .82); c.textAlign = 'left';
    }
  };
  function bg(c, x, y, w, h, col) { c.fillStyle = col; c.fillRect(x, y, w, h); }
  function blink(c, now) { return Math.floor(now / 450) % 2 === 0; }

  window.AWOC_CHANNELS = CH;
  window.AWOC_rr = rr;
})();
