import React, { memo, useMemo } from 'react';
import { LIGHT_COLORS } from './artwork';
import useWidth from './useWidth';
import './seasonal.css';

const SAG = 11;
const STEP = 118;
const PHASES = [0, 1, 2, 3, 4];

function StringLights({ className = '' }) {
  const [ref, width] = useWidth();
  const { wire, bulbs } = useMemo(() => {
    const spans = Math.max(1, Math.round(width / STEP));
    const span = width / spans;
    let path = 'M0,0';
    const lights = [];
    for (let i = 0; i < spans; i += 1) {
      const start = i * span;
      path += ` Q${(start + span / 2).toFixed(1)},${SAG * 2} ${(start + span).toFixed(1)},0`;
      for (const t of [0.2, 0.5, 0.8]) {
        const k = lights.length;
        lights.push({ x: start + span * t, y: 4 * SAG * t * (1 - t), tilt: (t - 0.5) * -24, color: LIGHT_COLORS[k % 5], phase: (k * 3 + Math.floor(k / 5) * 2) % 5 });
      }
    }
    return { wire: path, bulbs: lights };
  }, [width]);

  return (
    <div ref={ref} aria-hidden="true" className={`pointer-events-none h-[34px] ${className}`}>
      {width > STEP / 2 && (
        <div className="relative">
          <svg width={width} height="34" className="absolute left-0 top-0 overflow-visible">
            <path d={wire} fill="none" stroke="#5d7783" strokeOpacity="0.75" strokeWidth="1.1" />
          </svg>
          {PHASES.map(phase => (
            <svg key={phase} width={width} height="34" className="xmas-twinkle absolute left-0 top-0 overflow-visible" style={{ animationDelay: `${-phase * 1.1}s` }}>
              {bulbs.filter(bulb => bulb.phase === phase).map(bulb => (
                <g key={bulb.x} transform={`translate(${bulb.x.toFixed(1)} ${bulb.y.toFixed(1)}) rotate(${bulb.tilt.toFixed(0)})`}>
                  <circle cx="0" cy="6" r="11" fill={bulb.color} opacity="0.2" />
                  <rect x="-1.6" y="0" width="3.2" height="3" rx="0.8" fill="#4b6470" />
                  <path d="M-2.6,3 C-4,6 -2.6,9.4 0,11 C2.6,9.4 4,6 2.6,3 Z" fill={bulb.color} />
                </g>
              ))}
            </svg>
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(StringLights);
