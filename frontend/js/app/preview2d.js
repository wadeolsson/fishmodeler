/**
 * Left pane: the cutout with the fitted body outline and each fin region drawn
 * on top. Clicking a region opens a menu to reassign it, so the automatic split
 * can always be corrected by hand.
 */

import { pointInPolygon, polygonCentroid } from '../lib/mask.js';

const BODY_TINT = [74, 163, 200];
const ROLE_TINT = {
  fin: [242, 161, 84],
  paired: [180, 124, 224],
  body: [110, 132, 150],
  none: [90, 96, 104],
};

export function createPreview2d(canvas, menu, { onAssign, onCut }) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let view = null;
  let selected = null;
  let cutting = false;
  let cutStart = null;

  function hide() {
    menu.hidden = true;
    selected = null;
  }

  canvas.addEventListener('click', (event) => {
    if (!view) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((event.clientY - rect.top) / rect.height) * canvas.height;

    if (cutting) {
      if (!cutStart) {
        cutStart = [x, y];
      } else {
        const cut = [cutStart[0], cutStart[1], x, y];
        cutStart = null;
        onCut(cut);
      }
      view.render();
      return;
    }

    // Smallest region wins, so a finlet inside a big fin's bounding box is still
    // reachable.
    const hits = view.fins.filter((fin) => pointInPolygon(x, y, fin.contour));
    if (!hits.length) {
      hide();
      view.render();
      return;
    }
    hits.sort((a, b) => a.area - b.area);
    selected = hits[0];

    const wrap = menu.parentElement.getBoundingClientRect();
    menu.hidden = false;
    menu.querySelector('.finmenu-title').textContent =
      `#${selected.id} · ${Math.round(selected.area)} px`;
    const role = view.roles.get(selected.id) || 'fin';
    for (const button of menu.querySelectorAll('button')) {
      button.classList.toggle('on', button.dataset.role === role);
    }
    const mx = event.clientX - wrap.left;
    const my = event.clientY - wrap.top;
    menu.style.left = `${Math.min(Math.max(8, mx), wrap.width - menu.offsetWidth - 8)}px`;
    menu.style.top = `${Math.min(Math.max(8, my + 12), wrap.height - menu.offsetHeight - 8)}px`;
    view.render();
  });

  for (const button of menu.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      if (selected) onAssign(selected.id, button.dataset.role);
      hide();
    });
  }

  return {
    hideMenu: hide,
    setCutting(on) {
      cutting = on;
      cutStart = null;
      hide();
      canvas.parentElement.parentElement.classList.toggle('cutting', on);
      if (view) view.render();
    },
    selectedId: () => (selected ? selected.id : null),
    render(state) {
      view = { ...state, render: () => this.render(state) };
      const { image, width, height, bodyMask, fins, roles, outline, cuts } = state;
      canvas.width = width;
      canvas.height = height;

      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#0c0f13';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0, width, height);

      if (bodyMask) {
        const overlay = ctx.getImageData(0, 0, width, height);
        tintMask(overlay.data, bodyMask, BODY_TINT, 0.3);
        ctx.putImageData(overlay, 0, 0);
      }

      for (const fin of fins) {
        const role = roles.get(fin.id) || 'fin';
        const tint = ROLE_TINT[role] || ROLE_TINT.fin;
        const isSelected = selected && fin.id === selected.id;
        const muted = role === 'body' || role === 'none';

        ctx.beginPath();
        trace(ctx, fin.contour);
        ctx.closePath();
        ctx.fillStyle = `rgba(${tint.join(',')},${muted ? 0.16 : 0.34})`;
        ctx.fill();
        ctx.lineWidth = isSelected ? 4 : muted ? 1 : 2;
        ctx.strokeStyle = isSelected ? '#ffffff' : `rgba(${tint.join(',')},${muted ? 0.7 : 0.95})`;
        ctx.setLineDash(muted && !isSelected ? [6, 5] : []);
        ctx.stroke();
        ctx.setLineDash([]);

        if (!muted || isSelected) {
          const [cx, cy] = polygonCentroid(fin.contour);
          label(ctx, String(fin.id), cx, cy);
        }
      }

      if (outline) drawOutline(ctx, outline);

      for (const cut of cuts || []) {
        ctx.beginPath();
        ctx.moveTo(cut[0], cut[1]);
        ctx.lineTo(cut[2], cut[3]);
        ctx.strokeStyle = 'rgba(242, 161, 84, 0.95)';
        ctx.lineWidth = 3;
        ctx.setLineDash([9, 6]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (cutStart) {
        ctx.beginPath();
        ctx.arc(cutStart[0], cutStart[1], 7, 0, Math.PI * 2);
        ctx.fillStyle = '#f2a154';
        ctx.fill();
      }
    },
  };
}

function drawOutline(ctx, outline) {
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(86, 184, 216, 0.95)';
  for (const key of ['top', 'bottom']) {
    ctx.beginPath();
    for (let i = 0; i < outline[key].length; i++) {
      const x = outline.x0 + i;
      const y = outline[key][i];
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function trace(ctx, contour) {
  ctx.moveTo(contour[0][0], contour[0][1]);
  for (let i = 1; i < contour.length; i++) ctx.lineTo(contour[i][0], contour[i][1]);
}

function label(ctx, text, x, y) {
  ctx.font = 'bold 18px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = 4;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x, y);
}

function tintMask(data, mask, color, alpha) {
  for (let i = 0; i < mask.data.length; i++) {
    if (!mask.data[i]) continue;
    const o = i * 4;
    for (let c = 0; c < 3; c++) {
      data[o + c] = data[o + c] + (color[c] - data[o + c]) * alpha;
    }
    data[o + 3] = 255;
  }
}
