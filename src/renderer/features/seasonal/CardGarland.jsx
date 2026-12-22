import React, { memo, useMemo } from 'react';
import { REEDS } from './artwork';
import { seeded } from './random';
import useWidth from './useWidth';
import './seasonal.css';

const RADIUS = 16;
const DROP = 48;
const CORNER = (Math.PI * RADIUS) / 2;
const PHASES = [0, 1, 2];
const REED_COLORS = ['#9c27b0', '#3b82f6', '#10b981', '#fbcb2d', '#ff5f56'];
const REED_SCALE = 0.225;
const REED_BOX = { width: 28, height: 92, x: 14, top: 21 };

const radians = degrees => (degrees * Math.PI) / 180;

// Up the left side, around the corner, then straight along the top.
function along(distance) {
  if (distance < DROP) return [0, RADIUS + DROP - distance, -90];
  const turn = distance - DROP;
  if (turn < CORNER) {
    const angle = turn / RADIUS;
    return [RADIUS - RADIUS * Math.cos(angle), RADIUS - RADIUS * Math.sin(angle), -90 + (angle * 180) / Math.PI];
  }
  return [RADIUS + turn - CORNER, 0, 0];
}

function firGarland(width, seed) {
  const random = seeded(seed);
  const total = DROP + CORNER + width - 2 * RADIUS + 20;
  const needles = ['', '', ''];
  const count = Math.floor(total / 1.15);
  for (let i = 0; i < count; i += 1) {
    const s = (total * i) / count;
    const [x, y, angle] = along(s);
    const t = s / total;
    const fullness = (0.55 + 0.45 * Math.min(1, Math.min(t, 1 - t) * 7)) * (1 + 0.18 * Math.sin(s / 13 + seed)) * 0.8;
    for (let layer = 0; layer < 3; layer += 1) {
      const side = random() < 0.5 ? -1 : 1;
      const lean = radians(angle + (t < 0.5 ? 180 : 0) + side * random.between(18, 78));
      const length = random.between(6.5, 11.5) * fullness;
      needles[layer] += `M${(x + random.between(-2, 2)).toFixed(1)},${(y + random.between(-1.5, 2.2)).toFixed(1)}l${(Math.cos(lean) * length).toFixed(1)},${(Math.sin(lean) * length + 1.2).toFixed(1)}`;
    }
  }
  const lights = [];
  const berries = [];
  for (let k = 0; 14 + 27 * k < total - 10; k += 1) {
    const s = 14 + 27 * k;
    const [x, y, angle] = along(s);
    const out = radians(angle + 90);
    lights.push([x + Math.cos(out) * random.between(-1, 3), y + Math.sin(out) * random.between(-1, 3), k % 3]);
    if (k % 3 === 1 && s + 12 <= total - 8) berries.push(along(s + 12));
  }
  return { needles, lights, berries };
}

function CardGarland({ seed }) {
  const [ref, width] = useWidth();
  const { needles, lights, berries } = useMemo(() => firGarland(width, seed), [width, seed]);

  return (
    <span ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 block transition-transform duration-300 peer-hover:-translate-y-[3px]">
      {width > 0 && (
        <>
          {REEDS.map((reed, index) => (
            <Reed key={reed.body} reed={reed} index={index} seed={seed} />
          ))}
          <svg width={width} height="80" className="absolute left-0 top-0 overflow-visible" fill="none" strokeLinecap="round">
            <path d={needles[0] + needles[1]} stroke="#000" strokeWidth="1.6" opacity="0.3" transform="translate(0 3)" />
            <path d={needles[0]} stroke="#0b3a33" strokeWidth="1.5" />
            <path d={needles[1]} stroke="#1d6351" strokeWidth="1.2" />
            <path d={needles[2]} stroke="#4f9f82" strokeWidth="0.8" opacity="0.85" />
            {berries.map(([x, y]) => (
              <g key={`${x} ${y}`}>
                <circle cx={x - 2.6} cy={y} r="2.2" fill="#b93a35" />
                <circle cx={x + 2.4} cy={y + 0.8} r="2.2" fill="#b93a35" />
                <circle cx={x} cy={y - 3} r="2.2" fill="#e0524a" />
              </g>
            ))}
          </svg>
          {PHASES.map(phase => (
            <svg key={phase} width={width} height="80" className="xmas-twinkle absolute left-0 top-0 overflow-visible" style={{ animationDelay: `${-(phase * 1.7 + seed)}s` }}>
              <Glow id={`xmas-warm-${seed}-${phase}`} color="#ffb84d" />
              {lights.filter(light => light[2] === phase).map(([x, y]) => (
                <g key={`${x} ${y}`}>
                  <circle cx={x} cy={y} r="7.5" fill={`url(#xmas-warm-${seed}-${phase})`} />
                  <circle cx={x} cy={y} r="1.7" fill="#ffd98a" />
                </g>
              ))}
            </svg>
          ))}
        </>
      )}
    </span>
  );
}

export function Glow({ id, color }) {
  return (
    <defs>
      <radialGradient id={id}>
        <stop offset="0" stopColor={color} stopOpacity="0.85" />
        <stop offset="0.35" stopColor={color} stopOpacity="0.32" />
        <stop offset="1" stopColor={color} stopOpacity="0" />
      </radialGradient>
    </defs>
  );
}

function Reed({ reed, index, seed }) {
  const color = REED_COLORS[index];
  const { x, top } = REED_BOX;
  // The mouth of each reed as the logo draws it.
  const mouthX = 12.53 + 30.97 * index;
  const mouthY = -1.93 - 2.5 * index;
  const fill = `xmas-reed-${seed}-${index}`;
  return (
    <svg
      width={REED_BOX.width}
      height={REED_BOX.height}
      className="xmas-sway absolute top-0 overflow-visible opacity-[0.92]"
      style={{ right: `${81 - index * 16.5 - x}px`, animationDelay: `${-(index * 1.1 + seed * 0.7).toFixed(1)}s` }}
    >
      <defs>
        <linearGradient id={fill} gradientUnits="userSpaceOnUse" x1={mouthX - 12.2} y1={mouthY + 1.83} x2={mouthX + 12.2} y2={mouthY - 1.83}>
          <stop offset="0" stopColor={color} />
          <stop offset="1" style={{ stopColor: `color-mix(in srgb, ${color} 76%, #011419)` }} />
        </linearGradient>
      </defs>
      <path d={`M${x},0V${top - 6} M${x},${top - 6}L${x - 2.7},${top + 5.5} M${x},${top - 6}L${x + 2.7},${top + 5.5}`} stroke="#d9b765" strokeWidth="0.6" fill="none" />
      <circle cx={x} cy={top - 6} r="0.9" fill="#d9b765" />
      <g transform={`translate(${x} ${top}) scale(${REED_SCALE}) rotate(8.5) translate(${-mouthX} ${-mouthY})`}>
        <path d={reed.body} fill={`url(#${fill})`} />
        <path d={reed.lip} fill="#021a20" opacity="0.8" />
      </g>
      <rect x={x - 3.1} y={top + 4.8} width="6.2" height="2.2" rx="0.6" fill="#d9b765" />
    </svg>
  );
}

export default memo(CardGarland);
