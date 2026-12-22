import React from 'react';
import Snow from './Snow';
import StringLights from './StringLights';

const FADE = 'linear-gradient(180deg, #000 60%, transparent)';

export default function WhatsNewSnow() {
  return (
    <>
      {/* Stops above the title: a flake beside a word reads as punctuation. */}
      <Snow count={22} seed={51} dot={[0.8, 2.2]} opacity={[0.4, 0.9]} className="left-0 top-0 h-[66%] w-[80%]" style={{ maskImage: FADE }} />
      <Snow count={10} seed={52} dot={[0.8, 2.3]} opacity={[0.45, 0.95]} className="inset-y-0 right-0 w-1/5" />
      <StringLights className="absolute left-[14.125rem] right-[4.625rem] top-0" />
      <svg viewBox="0 0 800 44" preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-x-0 -bottom-[7px] z-[2] block h-11 w-full">
        <defs>
          <linearGradient id="xmas-line-back" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#9dbccb" /><stop offset="1" stopColor="#4d7385" /></linearGradient>
          <linearGradient id="xmas-line-front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f6fafc" /><stop offset="0.6" stopColor="#d3e2ea" /><stop offset="1" stopColor="#83a4b4" /></linearGradient>
        </defs>
        <path d="M430,30 C500,24 560,24 620,17 C690,9 740,10 800,3 L800,38 L430,38 Z" fill="url(#xmas-line-back)" />
        <path d="M0,29 C70,25 130,31 210,29 C300,26 370,32 450,29 C540,25 590,27 650,21 C710,15 760,17 800,12 L800,38 C740,41 690,36 620,38 C540,41 470,36 390,38 C300,41 220,36 140,38 C80,40 40,37 0,38 Z" fill="url(#xmas-line-front)" />
      </svg>
    </>
  );
}
