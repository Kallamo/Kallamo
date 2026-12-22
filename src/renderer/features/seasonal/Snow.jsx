import React, { memo, useMemo } from 'react';
import { FLAKE_PATH } from './artwork';
import { seeded } from './random';
import './seasonal.css';

// How far a sheet wanders sideways; flakes start at least this far in, so the layer's edge never cuts them.
const DRIFT = 22;
const FLAKES_PER_SHEET = 7;

function Snow({ count, seed, dot = [1, 2.6], flake = [11, 17], opacity = [0.25, 0.8], seconds = [14, 26], blur = false, className = '', style }) {
  const sheets = useMemo(() => {
    const random = seeded(seed);
    const total = Math.max(2, Math.round(count / FLAKES_PER_SHEET));
    const result = Array.from({ length: total }, (_, index) => {
      const duration = seconds[0] + ((seconds[1] - seconds[0]) * (index + random())) / total;
      return {
        flakes: [],
        style: {
          '--drift': `${Math.round((index % 2 ? -1 : 1) * random.between(DRIFT / 2, DRIFT))}px`,
          animationDuration: `${duration.toFixed(1)}s`,
          animationDelay: `${(-duration * random()).toFixed(1)}s`,
        },
      };
    });
    for (let index = 0; index < count; index += 1) {
      const drawn = Boolean(flake) && index % 4 === 1;
      const size = drawn ? random.between(...flake) : 2 * (dot[0] + (dot[1] - dot[0]) * random() ** 1.8);
      result[index % total].flakes.push({
        drawn,
        turn: { animationDuration: `${Math.round(random.between(16, 28))}s`, animationDirection: random() < 0.5 ? 'reverse' : 'normal' },
        style: {
          left: `calc(${DRIFT}px + (100% - ${(size + 2 * DRIFT).toFixed(1)}px) * ${random().toFixed(3)})`,
          top: `${(random() * 100).toFixed(1)}%`,
          width: `${size.toFixed(1)}px`,
          opacity: random.between(drawn ? opacity[0] + (opacity[1] - opacity[0]) * 0.6 : opacity[0], opacity[1]).toFixed(2),
          filter: blur ? 'blur(1.6px)' : undefined,
        },
      });
    }
    return result;
  }, [count, seed]);

  return (
    <div aria-hidden="true" className={`pointer-events-none absolute overflow-hidden ${className}`} style={style}>
      {sheets.map((sheet, index) => (
        <div key={index} className="xmas-sheet" style={sheet.style}>
          {/* The same flakes twice, one above the other, so the fall repeats without a jump. */}
          {[0, 1].map(copy => (
            <div key={copy} className="relative h-1/2">
              {sheet.flakes.map((item, position) => (
                <span key={position} className="absolute" style={item.style}>
                  {item.drawn ? (
                    <svg viewBox="-12 -12 24 24" className="xmas-turn block w-full" style={item.turn}>
                      <path d={FLAKE_PATH} fill="none" stroke="#f1f7fb" strokeWidth="1.35" strokeLinecap="round" />
                    </svg>
                  ) : <span className="xmas-dot block aspect-square w-full" />}
                </span>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export default memo(Snow);
