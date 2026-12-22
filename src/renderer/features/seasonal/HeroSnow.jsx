import React from 'react';
import Snow from './Snow';
import { Glow } from './CardGarland';
import { LIGHT_COLORS, TREE_LIGHTS } from './artwork';
import { treeIsUp } from '../../../shared/season';
import tree from '../../../assets/seasonal/tree.svg';
import divideBack from '../../../assets/seasonal/divide-back.svg';
import divideFront from '../../../assets/seasonal/divide-front.svg';

const FADE = 'linear-gradient(180deg, #000 70%, transparent)';
// The bright snow keeps to the space the title, the buttons and the counts never reach.
const OPEN_SIDE = 'min(31.25rem, 100% - 52rem)';

export function HeroSnowfall() {
  return (
    <>
      <Snow count={16} seed={14} dot={[1, 2]} opacity={[0.15, 0.4]} className="inset-y-0 left-0" style={{ right: OPEN_SIDE }} />
      <Snow count={14} seed={9} dot={[0.7, 2.3]} opacity={[0.3, 0.9]} className="top-0 h-[23rem]" style={{ right: OPEN_SIDE, width: 'max(0px, min(13.75rem, 100% - 66rem))', maskImage: FADE }} />
      <Snow count={44} seed={6} dot={[0.7, 2.3]} opacity={[0.3, 0.9]} className="inset-y-0 right-0" style={{ width: OPEN_SIDE }} />
      <Snow count={10} seed={17} dot={[2.6, 4.6]} flake={null} opacity={[0.18, 0.42]} seconds={[9, 14]} blur className="inset-y-0 right-0" style={{ width: OPEN_SIDE }} />
    </>
  );
}

// Lies over the line between the highlight and the page, so it sits outside the highlight, which would cut it off.
export function HeroSnowbank() {
  const layer = 'absolute right-0 top-0 h-[16.25rem] w-full min-w-[90rem] max-w-none';
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[14.375rem] z-[2] h-[16.25rem] overflow-x-clip">
      <img src={divideBack} alt="" className={layer} />
      {treeIsUp() && <Tree />}
      <img src={divideFront} alt="" className={layer} />
    </div>
  );
}

function Tree() {
  return (
    <div className="absolute -right-[5.5rem] -top-[9.125rem] h-[23.75rem] w-[12.5rem]">
      <img src={tree} alt="" className="absolute inset-0 h-full w-full" />
      {LIGHT_COLORS.map((color, group) => (
        <svg key={color} viewBox="0 -30 200 380" className="xmas-twinkle absolute inset-0 h-full w-full overflow-visible" style={{ animationDelay: `${-group * 1.1}s` }}>
          {LIGHT_COLORS.map((tone, index) => <Glow key={tone} id={`xmas-tree-${group}-${index}`} color={tone} />)}
          {TREE_LIGHTS.filter((_, index) => (index * 3 + Math.floor(index / 5) * 2) % 5 === group).map(([x, y, tone]) => (
            <g key={`${x} ${y}`}>
              <circle cx={x} cy={y} r="14.5" fill={`url(#xmas-tree-${group}-${tone})`} />
              <circle cx={x} cy={y} r="3.1" fill={LIGHT_COLORS[tone]} />
            </g>
          ))}
        </svg>
      ))}
    </div>
  );
}
