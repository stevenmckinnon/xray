'use client';

import { useEffect, useRef, useState } from 'react';

import { useDensity, useTheme } from '@/lib/appearance';
import { useInspecting } from '@/lib/xray-client';
import { Instruments } from './Instruments';

export const EXPERIMENT_ID = 'experiment';

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** How far the visitor has got. `null` whenever xray is not running. */
type Step = 'find' | 'switch' | 'explore' | null;

/**
 * Two buttons and the switches that tell them apart.
 *
 * One is built from the page's tokens and the other hardcodes the values those tokens have at
 * blueprint and regular. The heights are read off the DOM, never written down.
 *
 * They are stacked, with the buttons near the left edge, because xray's panel opens to the
 * right of what it is pinned to. Side by side, the panel covered the Tokenised button and with
 * it the comparison.
 */
export function Experiment() {
  const theme = useTheme();
  const density = useDensity();
  const inspecting = useInspecting();
  const tokenised = useRef<HTMLButtonElement>(null);
  const forked = useRef<HTMLButtonElement>(null);
  // What both measure at the default density, so the first paint matches the server's.
  const [heights, setHeights] = useState({ tokenised: 36, forked: 36 });
  const [step, setStep] = useState<Step>(null);

  useEffect(() => {
    const read = (el: HTMLElement | null) => Math.round(el?.getBoundingClientRect().height ?? 0);
    const measure = () => setHeights({ tokenised: read(tokenised.current), forked: read(forked.current) });
    measure();
    const observer = new ResizeObserver(measure);
    if (tokenised.current) observer.observe(tokenised.current);
    if (forked.current) observer.observe(forked.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setStep(inspecting ? 'find' : null);
  }, [inspecting]);

  // On the window and always on, because the overlay lets no click past the listener it adds
  // there when it starts. This one was there before it.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (forked.current?.contains(event.target as Node)) setStep((now) => (now === 'find' ? 'switch' : now));
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, []);

  useEffect(() => {
    setStep((now) => (now === 'switch' ? 'explore' : now));
  }, [theme, density]);

  const delta = heights.forked - heights.tokenised;
  const faults = [
    delta > 0 && `${delta}px too tall`,
    delta < 0 && `${-delta}px too short`,
    theme !== 'blueprint' && 'wrong colours',
  ].filter(Boolean);
  const wrong = faults.length > 0;

  return (
    <section className="experiment" id={EXPERIMENT_ID} aria-labelledby="experiment-title">
      <h2 className="experiment-title" id="experiment-title">
        One of these buttons is hardcoded.
      </h2>
      {/* Short once xray is up: on a desktop its panel covers all but the left 200px. */}
      <p className="cue" role="status" data-active={step !== null || undefined}>
        {step === null && 'Switch the density and watch the two heights.'}
        {step === 'find' && (
          <>
            <span className="with-pointer">Click</span>
            <span className="with-touch">Tap</span> the Forked button.
          </>
        )}
        {step === 'switch' && `In the panel, try ${density === 'tight' ? 'loose' : 'tight'}.`}
        {step === 'explore' && (
          <>
            <span className="with-pointer">Now click</span>
            <span className="with-touch">Now tap</span> anything else.
          </>
        )}
      </p>
      <Instruments />

      <div className="sample">
        <p className="sample-size">{heights.tokenised}px</p>
        <div className="sample-button">
          <button className="btn-tokenised" type="button" ref={tokenised}>
            Tokenised
          </button>
        </div>
        <p className="sample-note">
          <code>height: var(--control-height)</code>
          Follows the page
        </p>
      </div>

      <div className="sample" data-wrong={wrong || undefined} data-off={delta !== 0 || undefined}>
        <p className="sample-size">{heights.forked}px</p>
        <div className="sample-button" data-find={step === 'find' || undefined}>
          <button className="btn-forked" type="button" ref={forked}>
            Forked
          </button>
        </div>
        <p className="sample-note">
          <code>height: 36px</code>
          <span className="sample-verdict">{wrong ? sentence(faults.join(', ')) : 'Looks the same, for now'}</span>
        </p>
      </div>
    </section>
  );
}
