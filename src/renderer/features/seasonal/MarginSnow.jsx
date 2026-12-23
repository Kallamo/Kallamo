import React from 'react';
import Snow from './Snow';
import './seasonal.css';

const FADE = 'linear-gradient(180deg, #000 50%, transparent)';

// Fills only the empty space beside a centred column; `column` is that column's width.
export default function MarginSnow({ column, count = 26, className = '' }) {
  const width = `max(0px, calc((100% - ${column}) / 2 - 1rem))`;
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-y-0 left-0 right-2 overflow-hidden ${className}`}>
      {[['left-0', 21], ['right-0', 22]].map(([side, seed]) => (
        <div key={side} className={`xmas-margin absolute inset-y-0 ${side}`} style={{ width }}>
          <div className="xmas-margin-body absolute inset-0">
            <Snow count={count} seed={seed} className="inset-x-0 bottom-12 top-0" style={{ maskImage: FADE }} />
          </div>
        </div>
      ))}
    </div>
  );
}
