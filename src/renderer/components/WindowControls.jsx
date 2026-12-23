import React from 'react';

export default function WindowControls({ api }) {
  return (
    <>
      <button
        onClick={() => api.minimize()}
        className="p-1.5 hover:bg-gray-700/50 rounded-md transition-colors group cursor-pointer flex items-center justify-center"
        aria-label="Minimize"
        data-tooltip="Minimize"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M1 6H11" stroke="currentColor" className="text-accent group-hover:text-text-primary transition-colors" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      <button
        onClick={() => api.maximize()}
        className="p-1.5 hover:bg-gray-700/50 rounded-md transition-colors group cursor-pointer flex items-center justify-center"
        aria-label="Maximize"
        data-tooltip="Maximize"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="1.5" y="1.5" width="9" height="9" stroke="currentColor" className="text-accent group-hover:text-text-primary transition-colors" strokeWidth="1.5" />
        </svg>
      </button>
      <button
        onClick={() => api.close()}
        className="p-1.5 hover:bg-danger-solid rounded-md transition-colors group cursor-pointer flex items-center justify-center"
        aria-label="Close"
        data-tooltip="Close"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M2 2L10 10M10 2L2 10" stroke="currentColor" className="text-accent group-hover:text-text-primary transition-colors" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </>
  );
}
