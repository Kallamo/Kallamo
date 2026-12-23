import React from 'react';
import kofiCup from '../../../assets/kofi-cup.png';

export const KOFI_URL = 'https://ko-fi.com/kallamo/tiers';

// Mirrors the Discord button on the other side, in Ko-fi's own colours.
export default function KofiButton() {
  return (
    <a
      href={KOFI_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="absolute bottom-9 left-12 z-30 inline-flex items-center gap-2.5 rounded-[0.875rem] border border-kofi-edge/40 bg-kofi-soft/76 py-2 pl-2 pr-[1.125rem] text-sm font-semibold text-kofi-text shadow-[0_10px_30px_color-mix(in_srgb,var(--theme-shade)_35%,transparent)] backdrop-blur-xl transition-[background-color,border-color] duration-300 hover:border-kofi-edge/70 hover:bg-kofi-soft-hover/88 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kofi-edge/65"
    >
      <span className="inline-flex h-8 w-8 items-center justify-center rounded-[0.5625rem] bg-kofi">
        <img src={kofiCup} alt="" className="block h-auto w-[1.5625rem]" />
      </span>
      Support us on Ko-fi
    </a>
  );
}
