import React from 'react';
import { X } from 'lucide-react';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import sky from '../../../assets/seasonal/new-year-sky.svg';
import land from '../../../assets/seasonal/new-year-land.svg';

const PARAGRAPHS = [
  "2026 was Kallamo's first year. It launched, made it all the way to 2.0, and Umwelt became its own project along the way. The community also grew a lot more than I expected.",
  "A lot of that came from you. Thank you to everyone who reported a bug, suggested an idea, contributed code, donated, told a friend about Kallamo or just spent some time writing and playing with it. I build this on my own, but it hasn't felt that way in a while.",
  'I hope 2027 is a good year for you, and that this community keeps growing, with more people, more worlds and more stories to share.',
];

export default function NewYearLetter({ onClose }) {
  const layer = 'absolute left-1/2 top-0 h-[14.375rem] w-[37.5rem] max-w-none -translate-x-1/2';
  return (
    <Modal onClose={onClose} size="xl" className="max-h-[calc(100vh-2rem)] !max-w-[37.5rem]">
      <div className="relative h-[14.375rem] shrink-0 overflow-hidden bg-[linear-gradient(180deg,#011419_30%,#0a2935)]">
        <img src={sky} alt="Happy 2027" className={layer} />
        <img src={land} alt="" className={layer} />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3.5 top-3.5 z-10 inline-flex min-h-8 min-w-8 items-center justify-center rounded-md bg-shade/30 text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="custom-scrollbar flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-8 pb-7 pt-[1.625rem] text-[0.9375rem] leading-[1.65] text-text-secondary">
        <h2 className="text-2xl font-bold leading-tight text-text-primary">Happy New Year, everyone!</h2>
        {PARAGRAPHS.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        <p>
          Thanks for being here for the first one,
          <strong className="block font-semibold text-text-primary">John</strong>
        </p>
      </div>
      <div className="flex shrink-0 justify-end border-t border-border-subtle px-5 py-3.5">
        <Button onClick={onClose}>Close</Button>
      </div>
    </Modal>
  );
}
