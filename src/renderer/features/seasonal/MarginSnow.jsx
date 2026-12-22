import React from 'react';
import Snow from './Snow';
import moundLeft from '../../../assets/seasonal/mound-left.svg';
import moundRight from '../../../assets/seasonal/mound-right.svg';
import './seasonal.css';

const FADE = 'linear-gradient(180deg, #000 50%, transparent)';

// Fills only the empty space beside a centred column; `column` is that column's width.
// The right side is the left one mirrored, so its snow is deepest against the window too.
export default function MarginSnow({ column, mounds = false, count = 26, className = '' }) {
  const width = `max(0px, calc((100% - ${column}) / 2 - 1rem))`;
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-y-0 left-0 right-2 overflow-hidden ${className}`}>
      {[['left-0', moundLeft, 21], ['right-0 -scale-x-100', moundRight, 22]].map(([side, mound, seed]) => (
        <div key={side} className={`xmas-margin absolute inset-y-0 ${side}`} style={{ width }}>
          <div className="xmas-margin-body absolute inset-0">
            <Snow count={count} seed={seed} className="inset-x-0 bottom-12 top-0" style={{ maskImage: FADE }} />
            {mounds && <img src={mound} alt="" className="absolute bottom-0 left-0 h-[3.5rem] w-full max-w-[24rem]" />}
          </div>
        </div>
      ))}
    </div>
  );
}
