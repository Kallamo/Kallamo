import React from 'react';

// x, y, radius, opacity. Placed clear of the text in a wide window.
const STARS = [
  [473, 122, 1, 0.33], [770, 210, 1, 0.71], [321, 95, 1.8, 0.33], [147, 234, 1, 0.73],
  [575, 460, 1, 0.55], [206, 232, 1, 0.56], [914, 213, 1, 0.55], [440, 263, 1.5, 0.63],
  [423, 462, 1, 0.53], [251, 200, 1.8, 0.49], [1367, 92, 1.5, 0.45], [510, 264, 1.8, 0.33],
  [151, 171, 1, 0.33], [560, 334, 1, 0.72], [518, 310, 1.8, 0.33], [1096, 113, 1.2, 0.48],
  [1304, 264, 1.2, 0.5], [410, 230, 1.5, 0.61], [553, 155, 1, 0.38], [345, 156, 1.8, 0.67],
  [275, 176, 1.2, 0.49], [537, 292, 1.2, 0.61], [1239, 450, 1.8, 0.48], [572, 257, 1.8, 0.33],
  [114, 146, 1.2, 0.35], [861, 102, 1.2, 0.54], [1349, 312, 1, 0.69], [880, 121, 1.5, 0.73],
  [1410, 251, 1.8, 0.44], [222, 367, 1.5, 0.52], [760, 120, 1, 0.64], [437, 324, 1, 0.61],
  [386, 210, 1.2, 0.46], [681, 139, 1.5, 0.5], [1332, 465, 1.5, 0.34], [163, 253, 1.5, 0.39],
];

/** The lighthouse with its lamp out. It keeps trying to catch, and `lit` turns it on, starting at the `from` opacity. */
export default function ErrorScene({ lit = false, from = 0 }) {
  const lamp = lit ? 'error-lamp error-lamp-lit' : 'error-lamp';
  return (
    <svg viewBox="0 0 1440 904" preserveAspectRatio="xMinYMid slice" className="absolute inset-0 h-full w-full" style={{ '--lamp-from': from }} aria-hidden="true">
      <defs>
        <linearGradient id="error-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#011419" />
          <stop offset="0.5" stopColor="#062029" />
          <stop offset="1" stopColor="#0e3140" />
        </linearGradient>
        <linearGradient id="error-sea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0c2a37" />
          <stop offset="1" stopColor="#020f14" />
        </linearGradient>
        <linearGradient id="error-beam" gradientUnits="userSpaceOnUse" x1="372" y1="0" x2="1440" y2="0">
          <stop offset="0" stopColor="#f4e7c1" stopOpacity="0.42" />
          <stop offset="0.25" stopColor="#f4e7c1" stopOpacity="0.17" />
          <stop offset="1" stopColor="#f4e7c1" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="error-halo">
          <stop offset="0" stopColor="#f4e7c1" stopOpacity="0.5" />
          <stop offset="1" stopColor="#f4e7c1" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="1440" height="904" fill="url(#error-sky)" />
      <g fill="#cfe3ea">
        {STARS.map(([x, y, r, opacity]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} opacity={opacity} />)}
      </g>
      <rect y="652" width="1440" height="252" fill="url(#error-sea)" />
      <path d="M0,704 H1440 M0,752 H1440 M0,812 H1440" stroke="#3b6b80" strokeWidth="2" opacity="0.22" />
      <g className={`error-beam ${lamp}`}>
        <path d="M370,321 L1440,130 V560 L370,351 Z" fill="url(#error-beam)" />
        <circle cx="352" cy="336" r="120" fill="url(#error-halo)" />
      </g>
      <path d="M0,690 L96,640 L176,664 L262,606 L430,606 L486,664 L520,742 L598,802 L640,904 L0,904 Z" fill="#021016" />
      <path d="M314,610 L332,378 H372 L390,610 Z" fill="#0e2c38" />
      <path d="M330.4,398 H373.6 L375.1,418 H328.9 Z M325.8,458 H378.2 L379.8,478 H324.2 Z M321.1,518 H382.9 L384.4,538 H319.6 Z" fill="#1a4153" />
      <rect x="322" y="362" width="60" height="16" rx="3" fill="#143645" />
      <rect x="334" y="318" width="36" height="44" fill="#0a222c" />
      <rect className={lamp} x="334" y="318" width="36" height="44" fill="#f4e7c1" />
      <path d="M326,318 L352,284 L378,318 Z" fill="#143645" />
    </svg>
  );
}
